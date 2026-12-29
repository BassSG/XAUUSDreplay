import test, {after, afterEach, before} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import 'fake-indexeddb/auto';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {createServer} from 'vite';
import {brokerTimeToUtc} from '../src/lib/engine.ts';
import {paperTradingDay} from '../src/lib/paper-trade.ts';
import {analysisPeriods, closedCandleWindow, maxContextBars} from '../src/lib/chart-analysis.ts';
import {replayAnalysisBars, replayAnalysisContext, weeklyAnalysisBars} from '../src/lib/chart-analysis-context.ts';
import {candleWindow, joinClosedBars, mergeClosedBars, periods, readBars, recentBarsSize, shortPageSize} from '../src/lib/live-market.ts';
import {
  evaluateMagicEdge,
  magicEdgeBars,
  magicEdgeFallbackNeed,
  magicEdgeOpenFallbackNote,
  nextH4Slot,
} from '../src/lib/magic-edge.ts';
import {evaluateMagicRealUse} from '../src/lib/magic-real-use.ts';
import {goldQuestion} from '../src/lib/codex-helper.ts';

const H4 = 14400;
const DAY = 86400;
const M1 = 60;
const M5 = 300;
const M15 = 900;

const bar = (time, open, high, low, close) => ({time, open, high, low, close, volume: 100});

// Trading calendar with broker 00:00..20:00 H4 slots (00:00 slot opens at broker 01:00 = 06:00 ICT in winter).
const calendar = [];
for (let d = Date.parse('2025-10-01') / 86400000; calendar.length < 420; d++) {
  if (paperTradingDay(d)) calendar.push(d);
}
const slots = calendar.slice(300).flatMap(d => [0, 4, 8, 12, 16, 20].map(h => brokerTimeToUtc(d * DAY + h * 3600)));

// Pick a post-break 00:00 broker slot (opens at 01:00 broker = 06:00 ICT in winter, closes at 04:00 broker = 09:00 ICT).
const postBreakIdx = slots.findIndex((t, i) => {
  if (i <= 60 || i > slots.length - 10) return false;
  const s = nextH4Slot(slots[i - 1]);
  return s.time === t && s.open === t + 3600;
});
assert.ok(postBreakIdx > 60, 'must find a post-break 00:00 broker H4 slot');
const S = postBreakIdx - 1; // Previous closed H4 bar (broker 20:00)
const postBreakSlot = nextH4Slot(slots[S]);
const nextSlotAfterBreak = nextH4Slot(postBreakSlot.time); // broker 04:00 = 09:00 ICT
const middaySlotIdx = postBreakIdx + 2; // broker 08:00 = 13:00 ICT (regular 4h slot where open === time)
const middaySlot = nextH4Slot(slots[middaySlotIdx - 1]);
assert.equal(middaySlot.open, middaySlot.time, 'midday slot opens right at slot.time');

function makeBullBreakoutFixture(signalIndex = S) {
  const d1 = calendar.map((d, i) => {
    const c = 3500 + i * 0.25;
    return bar(brokerTimeToUtc(d * DAY), c, c + 8, c - 8, c);
  });
  const h4 = slots.map(t => bar(t, 3550, 3560, 3540, 3550));
  // Signal bar closes strictly above prior 30-bar high (3560) -> ready Breakout Buy on next H4 slot.
  h4[signalIndex] = bar(slots[signalIndex], 3550, 3598, 3548, 3594);
  return {h4, d1};
}

function makeBullHeldFixture(openIndex = S) {
  const d1 = calendar.map((d, i) => {
    const c = 3500 + i * 0.25;
    return bar(brokerTimeToUtc(d * DAY), c, c + 8, c - 8, c);
  });
  const h4 = slots.map(t => bar(t, 3550, 3560, 3540, 3550));
  // Keep lows > EMA20 so only Breakout opens cleanly on openIndex, leaving Pullback waiting.
  for (let i = openIndex - 5; i <= openIndex - 1; i++) {
    h4[i] = bar(slots[i], 3555, 3560, 3552, i === openIndex - 1 ? 3594 : 3556);
  }
  h4[openIndex] = bar(slots[openIndex], 3594, 3600, 3590, 3596);
  return {h4, d1};
}

function makeBearHeldFixture(openIndex = S) {
  const d1 = calendar.map((d, i) => {
    const c = 3800 - i * 0.4;
    return bar(brokerTimeToUtc(d * DAY), c, c + 8, c - 8, c);
  });
  const h4 = slots.map(t => bar(t, 3550, 3560, 3540, 3550));
  h4[openIndex - 1] = bar(slots[openIndex - 1], 3550, 3552, 3505, 3510);
  h4[openIndex] = bar(slots[openIndex], 3510, 3514, 3504, 3508);
  return {h4, d1};
}

function makeMinutes(slotOpen, fromMinute, toMinuteExclusive, price = 3592) {
  const out = [];
  for (let m = fromMinute; m < toMinuteExclusive; m++) {
    out.push(bar(slotOpen + m * M1, price, price + 1.5, price - 1.0, price + 0.5));
  }
  return out;
}

// ============================================================================
// 1. Pure engine tests: complete 1m, 5m/15m fallback, all rejection rules, SL in missing minutes,
//    other H4 slots, cross-slot rollover, Replay before/after close, AI payload purity.
// ============================================================================

test('1m complete: result and AI payload match baseline without fallback and fallbackNeed is undefined', () => {
  const {h4, d1} = makeBullBreakoutFixture(S);
  const open = postBreakSlot.open;
  const now = open + 20 * M1;
  const mins = makeMinutes(open, 0, 20, 3590.12);
  const chart = {bars: mins, seconds: M1, settled: mins.at(-1).time + M1, live: true};

  const baseSource = {h4: h4.slice(0, S + 1), d1};
  const withUnusedFallback = {
    ...baseSource,
    fallback5m: [bar(open, 3500, 3700, 3400, 3600)], // Extreme values that MUST be ignored when 1m is complete
    fallback15m: [bar(open, 3500, 3700, 3400, 3600)],
  };

  const knownBase = magicEdgeBars(baseSource, now, chart);
  const knownWithFb = magicEdgeBars(withUnusedFallback, now, chart);
  assert.deepEqual(knownWithFb, knownBase);
  assert.equal('openFallback' in knownWithFb, false);
  assert.equal(magicEdgeFallbackNeed(knownBase, now, chart), undefined);

  const planBase = evaluateMagicEdge(knownBase, now);
  const planWithFb = evaluateMagicEdge(knownWithFb, now);
  assert.deepEqual(planWithFb, planBase);
  assert.equal('openFallback' in planWithFb, false);
  assert.equal(planBase.state, 'go');
  assert.equal(planBase.main.entry, 3590.12);

  const qBase = goldQuestion(planBase, knownBase, undefined, 3608.5);
  const qWithFb = goldQuestion(planWithFb, knownWithFb, undefined, 3608.5);
  assert.deepEqual(qWithFb, qBase);
});

test('missing 06:00-06:01: uses closed 5m fallback, falls back to 15m when 5m missing, stops when neither exists', () => {
  const {h4, d1} = makeBullBreakoutFixture(S);
  const open = postBreakSlot.open;
  const now = open + 25 * M1;
  const mins = makeMinutes(open, 2, 25, 3595); // 06:00 and 06:01 missing, starts at 06:02
  const chart = {bars: mins, seconds: M1, settled: mins.at(-1).time + M1, live: true};
  const baseSource = {h4: h4.slice(0, S + 1), d1};

  // Without fallback -> missingForming -> state: 'data' (พัก)
  const noFbKnown = magicEdgeBars(baseSource, now, chart);
  assert.equal(noFbKnown.missingForming, true);
  assert.equal(noFbKnown.forming, undefined);
  assert.equal(evaluateMagicEdge(noFbKnown, now).state, 'data');
  assert.deepEqual(magicEdgeFallbackNeed(noFbKnown, now, chart), {slotOpen: open, fetchNow: ['5m', '15m']});

  // With 5m fallback (and 15m also present) -> prefers 5m!
  const m5 = bar(open, 3590.12, 3599.5, 3588.0, 3592.35);
  const m15 = bar(open, 3591.0, 3601.0, 3587.0, 3595.0);
  const k5 = magicEdgeBars({...baseSource, fallback5m: [m5], fallback15m: [m15]}, now, chart);
  assert.equal(k5.missingForming, undefined);
  assert.equal(k5.openFallback, '5m');
  assert.equal(k5.forming.open, 3590.12);
  assert.equal(k5.forming.high, 3599.5);
  assert.equal(k5.forming.low, 3588.0);
  assert.equal(k5.forming.close, mins.at(-1).close);
  assert.equal(magicEdgeFallbackNeed(k5, now, chart), undefined);

  const p5 = evaluateMagicEdge(k5, now);
  assert.equal(p5.state, 'go');
  assert.equal(p5.openFallback, '5m');
  assert.equal(p5.main.entry, 3590.12);
  assert.equal(p5.main.estimate, false);
  assert.equal(magicEdgeOpenFallbackNote(p5.openFallback), 'นาทีแรกของแท่งหาย ใช้ราคาเปิดจากแท่ง 5 นาทีแทน');

  // Verify AI payload shape is unchanged and never leaks openFallback or Thai fallback label
  const q5 = goldQuestion(p5, k5, undefined, 3608.5);
  const q5Json = JSON.stringify(q5);
  assert.equal('openFallback' in q5.payload, false);
  assert.doesNotMatch(q5Json, /openFallback|นาทีแรก|แท่ง 5 นาที|แท่ง 15 นาที/);

  // Without 5m, with 15m -> uses 15m!
  const k15 = magicEdgeBars({...baseSource, fallback15m: [m15]}, now, chart);
  assert.equal(k15.openFallback, '15m');
  assert.equal(k15.forming.open, 3591.0);
  assert.equal(k15.forming.high, 3601.0);
  assert.equal(k15.forming.low, 3587.0);
  const p15 = evaluateMagicEdge(k15, now);
  assert.equal(p15.state, 'go');
  assert.equal(p15.openFallback, '15m');
  assert.equal(p15.main.entry, 3591.0);
  assert.equal(magicEdgeOpenFallbackNote(p15.openFallback), 'นาทีแรกของแท่งหาย ใช้ราคาเปิดจากแท่ง 15 นาทีแทน');
  assert.doesNotMatch(JSON.stringify(goldQuestion(p15, k15, undefined, 3608.5)), /openFallback|นาทีแรก|15 นาที/);
});

test('rejects unclosed 5m/15m, wrong start time, and gaps longer than fallback coverage (Rule 7)', () => {
  const {h4, d1} = makeBullBreakoutFixture(S);
  const open = postBreakSlot.open;
  const baseSource = {h4: h4.slice(0, S + 1), d1};

  // (a) 5m not closed yet (now = 06:04) -> rejected!
  const mins4 = makeMinutes(open, 2, 4, 3595);
  const chart4 = {bars: mins4, seconds: M1, settled: open + 4 * M1, live: true};
  const m5 = bar(open, 3590.12, 3594, 3590, 3592);
  const unclosed = magicEdgeBars({...baseSource, fallback5m: [m5]}, open + 4 * M1, chart4);
  assert.equal(unclosed.missingForming, true);
  assert.equal(unclosed.openFallback, undefined);
  assert.equal(evaluateMagicEdge(unclosed, open + 4 * M1).state, 'data');
  assert.deepEqual(magicEdgeFallbackNeed(unclosed, open + 4 * M1, chart4), {
    slotOpen: open,
    fetchNow: [],
    nextCloseAt: open + M5,
  });

  // (b) 5m starts at wrong time (06:05 or 06:01 instead of 06:00) -> rejected!
  const mins20 = makeMinutes(open, 2, 20, 3595);
  const chart20 = {bars: mins20, seconds: M1, settled: open + 20 * M1, live: true};
  const wrongStart = magicEdgeBars({
    ...baseSource,
    fallback5m: [bar(open + M5, 3590.12, 3594, 3590, 3592), bar(open + M1, 3590.12, 3594, 3590, 3592)],
  }, open + 20 * M1, chart20);
  assert.equal(wrongStart.missingForming, true);
  assert.equal(wrongStart.openFallback, undefined);
  assert.equal(evaluateMagicEdge(wrongStart, open + 20 * M1).state, 'data');

  // (c) Gap longer than 5m: 1m starts at 06:08 -> 5m (06:00..06:05) does NOT cover 06:05..06:07 -> must try 15m!
  const minsFrom08At12 = makeMinutes(open, 8, 12, 3595);
  const chart08At12 = {bars: minsFrom08At12, seconds: M1, settled: open + 12 * M1, live: true};
  const m15 = bar(open, 3590.12, 3596, 3589, 3594);
  const before15Close = magicEdgeBars({...baseSource, fallback5m: [m5], fallback15m: [m15]}, open + 12 * M1, chart08At12);
  assert.equal(before15Close.missingForming, true, '5m cannot cover gap ending at 06:08 and 15m is not closed at 06:12');
  assert.equal(evaluateMagicEdge(before15Close, open + 12 * M1).state, 'data');
  assert.deepEqual(magicEdgeFallbackNeed(before15Close, open + 12 * M1, chart08At12), {
    slotOpen: open,
    fetchNow: [],
    nextCloseAt: open + M15,
  });

  // At 06:15, 15m closes and covers 06:00..06:15 (including 06:08) -> uses 15m!
  const minsFrom08At15 = makeMinutes(open, 8, 15, 3595);
  const chart08At15 = {bars: minsFrom08At15, seconds: M1, settled: open + 15 * M1, live: true};
  const at15Close = magicEdgeBars({...baseSource, fallback5m: [m5], fallback15m: [m15]}, open + 15 * M1, chart08At15);
  assert.equal(at15Close.openFallback, '15m');
  assert.equal(evaluateMagicEdge(at15Close, open + 15 * M1).state, 'go');

  // (d) Gap longer than 15m: 1m starts at 06:16 -> neither 5m nor 15m covers 06:15 -> stays พัก & zero fetch need!
  const minsFrom16 = makeMinutes(open, 16, 25, 3595);
  const chart16 = {bars: minsFrom16, seconds: M1, settled: open + 25 * M1, live: true};
  const tooLong = magicEdgeBars({...baseSource, fallback5m: [m5], fallback15m: [m15]}, open + 25 * M1, chart16);
  assert.equal(tooLong.missingForming, true);
  assert.equal(evaluateMagicEdge(tooLong, open + 25 * M1).state, 'data');
  assert.equal(magicEdgeFallbackNeed(tooLong, open + 25 * M1, chart16), undefined);
});

test('SL touched ONLY during missing first minutes is caught via fallback high/low for ready Buy, held Buy, and held Sell', () => {
  const open = postBreakSlot.open;
  const now = open + 20 * M1;
  // Later 1m bars (06:02..06:19) stay high and never touch SL!
  const safeLongMins = makeMinutes(open, 2, 20, 3595);
  const chartLong = {bars: safeLongMins, seconds: M1, settled: now, live: true};

  // (1) Ready Breakout Buy: compute its stop first, then make 5m.low dip below stop while 06:02+ stays at 3595.
  const fxReady = makeBullBreakoutFixture(S);
  const preview = evaluateMagicEdge(magicEdgeBars({h4: fxReady.h4.slice(0, S + 1), d1: fxReady.d1}, open), open);
  const readyStop = preview.main.stop;
  assert.ok(readyStop < 3590);
  const m5HitsReadySl = bar(open, 3594, 3596, readyStop - 1.5, 3595);
  const planReadyHit = evaluateMagicEdge(
    magicEdgeBars({h4: fxReady.h4.slice(0, S + 1), d1: fxReady.d1, fallback5m: [m5HitsReadySl]}, now, chartLong),
    now,
  );
  assert.equal(planReadyHit.openFallback, '5m');
  assert.equal(planReadyHit.state, 'wait', 'ready signal stopped out during missing minutes must not remain ready');
  assert.equal(planReadyHit.options.every(o => o.status === 'wait'), true);
  assert.equal(planReadyHit.lastEvent?.kind, 'stop');

  // (2) Open Held Buy position: SL hit ONLY in 5m.low during 06:00-06:01 -> must exit systemPositions!
  const fxHeld = makeBullHeldFixture(S);
  const beforeBreak = evaluateMagicEdge(magicEdgeBars({h4: fxHeld.h4.slice(0, S + 1), d1: fxHeld.d1}, open), open);
  assert.ok(beforeBreak.systemPositions.length >= 1);
  const heldStop = Math.min(...beforeBreak.systemPositions.map(p => p.stop));
  const m5HitsHeldSl = bar(open, 3595, 3596, heldStop - 0.5, 3595);
  const planHeldHit = evaluateMagicEdge(
    magicEdgeBars({h4: fxHeld.h4.slice(0, S + 1), d1: fxHeld.d1, fallback5m: [m5HitsHeldSl]}, now, chartLong),
    now,
  );
  assert.equal(planHeldHit.openFallback, '5m');
  assert.equal(planHeldHit.systemPositions.length, 0, 'held Buy stopped out in missing minutes must be closed');
  assert.equal(planHeldHit.lastEvent?.kind, 'stop');
  const realHeldHit = evaluateMagicRealUse({plan: planHeldHit, price: 3595, quoteStatus: 'live', marketOpen: true, now});
  assert.equal(realHeldHit.heldPositions.length, 0);

  // (3) Open Held Sell position: SL hit ONLY in 5m.high during 06:00-06:01 -> must exit systemPositions!
  const fxBear = makeBearHeldFixture(S);
  const beforeBear = evaluateMagicEdge(magicEdgeBars({h4: fxBear.h4.slice(0, S + 1), d1: fxBear.d1}, open), open);
  assert.ok(beforeBear.systemPositions.length >= 1);
  const shortStop = Math.max(...beforeBear.systemPositions.map(p => p.stop));
  const safeShortMins = makeMinutes(open, 2, 20, 3508);
  const m5HitsShortSl = bar(open, 3509, shortStop + 1, 3507, 3508);
  const planShortHit = evaluateMagicEdge(
    magicEdgeBars({h4: fxBear.h4.slice(0, S + 1), d1: fxBear.d1, fallback5m: [m5HitsShortSl]}, now, {bars: safeShortMins, seconds: M1, settled: now, live: true}),
    now,
  );
  assert.equal(planShortHit.systemPositions.length, 0, 'held Sell stopped out in missing minutes must be closed');
  assert.equal(planShortHit.lastEvent?.kind, 'stop');
});

test('works on other H4 slots of the day and never leaks old fallback across rollover into next H4 slot (09:00)', () => {
  // (a) Midday H4 slot (13:00 ICT / broker 08:00) missing its first 2 minutes -> uses 5m fallback.
  const fxMid = makeBullBreakoutFixture(middaySlotIdx - 1);
  const midOpen = middaySlot.open;
  const midNow = midOpen + 15 * M1;
  const midMins = makeMinutes(midOpen, 2, 15, 3595);
  const midM5 = bar(midOpen, 3592.5, 3596, 3591, 3594);
  const midPlan = evaluateMagicEdge(
    magicEdgeBars({h4: fxMid.h4.slice(0, middaySlotIdx), d1: fxMid.d1, fallback5m: [midM5]}, midNow, {bars: midMins, seconds: M1, settled: midNow, live: true}),
    midNow,
  );
  assert.equal(midPlan.state, 'go');
  assert.equal(midPlan.openFallback, '5m');
  assert.equal(midPlan.main.entry, 3592.5);

  // (b) Rollover from 06:00 (which used 5m fallback) into 09:00 H4 slot.
  const fx = makeBullBreakoutFixture(S);
  // Closed 06:00 H4 candle now exists in h4[postBreakIdx]
  fx.h4[postBreakIdx] = bar(postBreakSlot.time, 3590.12, 3610, 3590, 3608);
  const old0600Fallback = bar(postBreakSlot.open, 3590.12, 3594, 3590, 3592);
  const open0900 = nextSlotAfterBreak.open;
  const now0910 = open0900 + 10 * M1;

  // Case b1: 09:00 1m is complete -> old 06:00 fallback must NOT linger!
  const complete0900Mins = makeMinutes(open0900, 0, 10, 3608);
  const known0900Complete = magicEdgeBars(
    {h4: fx.h4.slice(0, postBreakIdx + 1), d1: fx.d1, fallback5m: [old0600Fallback]},
    now0910,
    {bars: complete0900Mins, seconds: M1, settled: now0910, live: true},
  );
  assert.equal(known0900Complete.openFallback, undefined);
  assert.equal(known0900Complete.forming.open, 3608);
  assert.equal(evaluateMagicEdge(known0900Complete, now0910).openFallback, undefined);

  // Case b2: 09:00 1m is ALSO missing -> old 06:00 fallback must NOT match 09:00!
  const missing0900Mins = makeMinutes(open0900, 2, 10, 3608);
  const known0900Missing = magicEdgeBars(
    {h4: fx.h4.slice(0, postBreakIdx + 1), d1: fx.d1, fallback5m: [old0600Fallback]},
    now0910,
    {bars: missing0900Mins, seconds: M1, settled: now0910, live: true},
  );
  assert.equal(known0900Missing.missingForming, true);
  assert.equal(known0900Missing.openFallback, undefined);
  assert.equal(evaluateMagicEdge(known0900Missing, now0910).state, 'data');
});

test('Replay pure engine: never leaks future fallback before 5m closes, uses it once closed, and drops it on rewind', () => {
  const {h4, d1} = makeBullBreakoutFixture(S);
  const open = postBreakSlot.open;
  const m5 = bar(open, 3590.12, 3595, 3589, 3593);
  const sourceWithM5 = {h4: h4.slice(0, S + 1), d1, fallback5m: [m5]};

  // Before 5m closes (06:04): must NOT see m5!
  const beforeNow = open + 4 * M1;
  const beforeMins = makeMinutes(open, 2, 4, 3594);
  const kBefore = magicEdgeBars(sourceWithM5, beforeNow, {bars: beforeMins, seconds: M1, live: false});
  assert.equal(kBefore.missingForming, true);
  assert.equal(kBefore.openFallback, undefined);
  assert.equal(evaluateMagicEdge(kBefore, beforeNow).state, 'data');

  // Right when 5m closes (06:05): uses m5!
  const atNow = open + 5 * M1;
  const atMins = makeMinutes(open, 2, 5, 3594);
  const kAt = magicEdgeBars(sourceWithM5, atNow, {bars: atMins, seconds: M1, live: false});
  assert.equal(kAt.openFallback, '5m');
  assert.equal(kAt.forming.open, 3590.12);
  assert.equal(evaluateMagicEdge(kAt, atNow).state, 'go');

  // Rewind back to 06:04 with same source object -> must return to missingForming (no future leak)!
  const kRewind = magicEdgeBars(sourceWithM5, beforeNow, {bars: beforeMins, seconds: M1, live: false});
  assert.equal(kRewind.missingForming, true);
  assert.equal(kRewind.openFallback, undefined);
});

// ============================================================================
// 2. React hook & UI tests: press vs continuation parity, zero extra fetches when 1m complete,
//    TF switch (1m/5m/15m/4h/1d), auto-update when fallback closes/arrives, backoff on failure,
//    H4 rollover, Replay step & rewind, and exact card detail wording.
// ============================================================================

const noop = () => {};
const page = {nodeType: 9, addEventListener: noop, removeEventListener: noop, activeElement: null};
const container = () => ({
  nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
  ownerDocument: page, addEventListener: noop, removeEventListener: noop, textContent: '',
});
const makeStore = () => {
  const map = new Map();
  return {getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k)};
};
const originals = new Map();
let vite, React, createRoot, renderToStaticMarkup, useMagicPlan, MagicEdgeCard, root;

before(async () => {
  const replaced = {
    window: globalThis, document: page, HTMLIFrameElement: class {}, IS_REACT_ACT_ENVIRONMENT: true,
    localStorage: makeStore(), sessionStorage: makeStore(),
    matchMedia: () => ({matches: false, addEventListener: noop, removeEventListener: noop}),
  };
  for (const [k, v] of Object.entries(replaced)) {
    originals.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, {configurable: true, writable: true, value: v});
  }
  vite = await createServer({
    configFile: false, root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'error', appType: 'custom',
    optimizeDeps: {noDiscovery: true, include: []}, server: {middlewareMode: true, watch: null, ws: false, hmr: false},
  });
  React = (await import('react')).default;
  createRoot = (await import('react-dom/client')).createRoot;
  renderToStaticMarkup = (await import('react-dom/server')).renderToStaticMarkup;
  useMagicPlan = (await vite.ssrLoadModule('/src/lib/use-magic-plan.ts')).useMagicPlan;
  MagicEdgeCard = (await vite.ssrLoadModule('/src/components/magic-edge-layer.tsx')).MagicEdgeCard;
});

after(async () => {
  await vite?.close();
  for (const [k, d] of originals) {
    if (d) Object.defineProperty(globalThis, k, d);
    else delete globalThis[k];
  }
});

afterEach(async () => {
  if (root) {
    await React.act(async () => root.unmount());
    root = undefined;
  }
});

const act = fn => React.act(async () => { await fn(); });
const tick = (ms = 20) => React.act(() => new Promise(r => setTimeout(r, ms)));

function renderCardHtml(plan, now, price = 3600) {
  return renderToStaticMarkup(
    MagicEdgeCard({
      magic: {plan, onPin() {}, onRun() {}},
      pinned: false,
      narrow: false,
      time: String,
      price,
      style: {},
    }),
  );
}

test('hook: when 1m is complete, zero 5m/15m fetches happen and card omits fallback notice', async () => {
  const {h4, d1} = makeBullBreakoutFixture(S);
  const open = postBreakSlot.open;
  const now = open + 20 * M1;
  const mins = makeMinutes(open, 0, 20, 3590.12);
  const calls = [];

  let currentPlan;
  function Probe() {
    const feed = {
      key: 'live', symbol: 'XAUUSD', timeframeSeconds: H4, calendar: 'eightcap', active: true,
      minutes: mins, livePrice: 3602, quoteStatus: 'live',
    };
    currentPlan = useMagicPlan('XAUUSD:4h:live', now, [], 'XAUUSD:4h:live', feed, 'XAUUSD:live');
    return null;
  }
  root = createRoot(container());
  await act(() => root.render(React.createElement(Probe)));

  const outcome = await React.act(async () => currentPlan.start({
    chart: {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'live', timeframeSeconds: H4, calendar: 'eightcap', pricePrecision: 2, asOf: now, bars: [], indicators: []},
    bars: [], drawings: [], livePrice: 3602,
    loadContext: async (period, snap) => {
      calls.push(period);
      if (period === '4h') return h4.filter(b => b.time + H4 <= snap.asOf);
      if (period === '1d') return d1.filter(b => b.time + DAY <= snap.asOf);
      return [];
    },
  }));
  await tick(40);

  assert.deepEqual(calls.sort(), ['1d', '4h'], 'must not fetch 5m or 15m when 1m is complete');
  assert.equal(outcome.kind, 'gold');
  assert.equal(outcome.plan.state, 'go');
  assert.equal(outcome.plan.openFallback, undefined);
  assert.deepEqual(currentPlan.edge.plan, outcome.plan);
  const html = renderCardHtml(currentPlan, now, 3602);
  assert.doesNotMatch(html, /นาทีแรกของแท่งหาย/);
});

test('hook: press path and continuation path produce identical plan across 1m/5m/15m/4h/1d and show 5m fallback notice in card details', async () => {
  const {h4, d1} = makeBullBreakoutFixture(S);
  const open = postBreakSlot.open;
  const now = open + 25 * M1;
  const mins = makeMinutes(open, 2, 25, 3595); // missing 06:00-06:01
  const m5 = bar(open, 3590.12, 3594, 3589.5, 3592.35);
  const calls = [];

  let currentPlan, setTf;
  function Probe() {
    const [tf, updateTf] = React.useState(M5); // Simulate user already on 5m chart with live 1m minutes present
    setTf = updateTf;
    const feed = {
      key: 'live', symbol: 'XAUUSD', timeframeSeconds: tf, calendar: 'eightcap', active: true,
      minutes: mins, livePrice: 3608.5, quoteStatus: 'live',
    };
    currentPlan = useMagicPlan(`XAUUSD:${tf}:live`, now, [], `XAUUSD:${tf}:live`, feed, 'XAUUSD:live');
    return null;
  }
  root = createRoot(container());
  await act(() => root.render(React.createElement(Probe)));

  const outcome = await React.act(async () => currentPlan.start({
    chart: {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'live', timeframeSeconds: M5, calendar: 'eightcap', pricePrecision: 2, asOf: now, bars: [], indicators: []},
    bars: [], drawings: [], livePrice: 3608.5,
    loadContext: async (period, snap) => {
      calls.push(period);
      if (period === '4h') return h4.filter(b => b.time + H4 <= snap.asOf);
      if (period === '1d') return d1.filter(b => b.time + DAY <= snap.asOf);
      if (period === '5m') return [m5];
      if (period === '15m') return [bar(open, 3590.12, 3596, 3589.5, 3595)];
      return [];
    },
  }));
  await tick(40);

  assert.equal(calls.filter(p => p === '5m').length, 1, 'should fetch 5m exactly once');
  assert.equal(calls.filter(p => p === '15m').length, 0, 'should not fetch 15m when 5m already satisfied fallback');
  assert.equal(outcome.kind, 'gold');
  assert.equal(outcome.plan.state, 'go');
  assert.equal(outcome.plan.openFallback, '5m');
  assert.equal(outcome.plan.main.entry, 3590.12);
  assert.deepEqual(currentPlan.edge.plan, outcome.plan, 'press path and continuation path must match identically');

  for (const tf of [M1, M5, M15, H4, DAY]) {
    await act(() => setTf(tf));
    await tick(10);
    assert.deepEqual(currentPlan.edge.plan, outcome.plan, `TF ${tf}s must match press plan identically`);
  }

  const html = renderCardHtml(currentPlan, now, 3608.5);
  assert.match(html, /นาทีแรกของแท่งหาย ใช้ราคาเปิดจากแท่ง 5 นาทีแทน/);
});

test('hook: Live auto-updates without re-pressing once 5m closes, drops fallback on 09:00 rollover, and backs off on failed fetch', async () => {
  const {h4, d1} = makeBullBreakoutFixture(S);
  h4[postBreakIdx] = bar(postBreakSlot.time, 3590.12, 3610, 3590, 3608);
  const open = postBreakSlot.open;
  const m5 = bar(open, 3590.12, 3594, 3589.5, 3592.35);
  const calls = [];
  let fail5m = false;

  let currentPlan, setState;
  function Probe() {
    const [st, update] = React.useState({
      now: open + 3 * M1, // 06:03: before 5m closes
      mins: makeMinutes(open, 2, 3, 3595),
    });
    setState = update;
    const feed = {
      key: 'live', symbol: 'XAUUSD', timeframeSeconds: M1, calendar: 'eightcap', active: true,
      minutes: st.mins, livePrice: 3602, quoteStatus: 'live',
    };
    currentPlan = useMagicPlan('XAUUSD:1m:live', st.now, [], 'XAUUSD:1m:live', feed, 'XAUUSD:live');
    return null;
  }
  root = createRoot(container());
  await act(() => root.render(React.createElement(Probe)));

  const outcome = await React.act(async () => currentPlan.start({
    chart: {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'live', timeframeSeconds: M1, calendar: 'eightcap', pricePrecision: 2, asOf: open + 3 * M1, bars: [], indicators: []},
    bars: [], drawings: [], livePrice: 3602,
    loadContext: async (period, snap) => {
      calls.push({period, asOf: snap.asOf});
      if (period === '4h') return h4.filter(b => b.time + H4 <= snap.asOf);
      if (period === '1d') return d1.filter(b => b.time + DAY <= snap.asOf);
      if (period === '5m') return fail5m ? [] : [m5].filter(b => b.time + M5 <= snap.asOf);
      return [];
    },
  }));
  await tick(30);

  // At 06:03 before 5m closes: stays data (พัก) and makes ZERO 5m/15m requests!
  assert.equal(outcome.plan.state, 'data');
  assert.equal(currentPlan.edge.plan.state, 'data');
  assert.equal(calls.filter(c => c.period === '5m' || c.period === '15m').length, 0);

  // Advance clock to 06:05 while 5m temporarily fails -> stays data, makes only 1 attempt (backed off, not spamming)
  fail5m = true;
  await act(() => setState({now: open + 5 * M1, mins: makeMinutes(open, 2, 5, 3595)}));
  await tick(50);
  assert.equal(currentPlan.edge.plan.state, 'data');
  assert.equal(calls.filter(c => c.period === '5m').length, 1, 'failed fetch must back off instead of spamming');

  // Now simulate 06:15 when 15m becomes eligible too (key changes to 5m,15m) and 5m succeeds -> auto-updates!
  fail5m = false;
  await act(() => setState({now: open + 15 * M1, mins: makeMinutes(open, 2, 15, 3595)}));
  await tick(50);
  assert.equal(currentPlan.edge.plan.state, 'go');
  assert.equal(currentPlan.edge.plan.openFallback, '5m');
  assert.equal(currentPlan.edge.plan.main.entry, 3590.12);

  // Roll over to 09:00 H4 slot (with complete 1m at 09:00) -> 4h refreshes via owed, fallback notice disappears!
  const open0900 = nextSlotAfterBreak.open;
  await act(() => setState({now: open0900 + 5 * M1, mins: makeMinutes(open0900, 0, 5, 3608)}));
  await tick(60);
  assert.equal(currentPlan.edge.plan.openFallback, undefined, 'old 06:00 fallback must not carry into 09:00');
  const html0900 = renderCardHtml(currentPlan, open0900 + 5 * M1, 3608);
  assert.doesNotMatch(html0900, /นาทีแรกของแท่งหาย/);
});

test('hook: Replay before/after fallback bar closes, rewind drops fallback, and Replay without 5m/15m stays paused', async () => {
  const {h4, d1} = makeBullBreakoutFixture(S);
  const open = postBreakSlot.open;
  const m5 = bar(open, 3590.12, 3595, 3589, 3593);

  // (a) Replay with real Eightcap 5m archive: paused at 06:04, auto-updates at 06:05, returns to paused on rewind to 06:04.
  let currentPlan, setNow;
  function Probe({has5m}) {
    const [now, updateNow] = React.useState(open + 4 * M1);
    setNow = updateNow;
    const mins = makeMinutes(open, 2, Math.floor((now - open) / M1), 3595);
    const feed = {
      key: 'replay', symbol: 'XAUUSD', timeframeSeconds: M1, calendar: 'eightcap', active: true,
      subBars: {bars: mins, seconds: M1},
    };
    currentPlan = useMagicPlan('XAUUSD:1m:replay', now, mins, 'XAUUSD:1m:replay', feed, 'XAUUSD:replay');
    void has5m;
    return null;
  }
  root = createRoot(container());
  await act(() => root.render(React.createElement(Probe, {has5m: true})));

  await React.act(async () => currentPlan.start({
    chart: {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'replay', timeframeSeconds: M1, calendar: 'eightcap', pricePrecision: 2, asOf: open + 4 * M1, bars: [], indicators: []},
    bars: [], drawings: [],
    loadContext: async (period, snap) => {
      if (period === '4h') return h4.filter(b => b.time + H4 <= snap.asOf);
      if (period === '1d') return d1.filter(b => b.time + DAY <= snap.asOf);
      if (period === '5m') return [m5].filter(b => b.time + M5 <= snap.asOf);
      return [];
    },
  }));
  await tick(30);
  assert.equal(currentPlan.edge.plan.state, 'data', 'Replay at 06:04 must stay paused before 5m closes');

  // Step forward to 06:05 -> auto-loads closed 5m and updates without re-press!
  await act(() => setNow(open + 5 * M1));
  await tick(50);
  assert.equal(currentPlan.edge.plan.state, 'go');
  assert.equal(currentPlan.edge.plan.openFallback, '5m');
  assert.equal(currentPlan.edge.plan.main.entry, 3590.12);

  // Rewind back to 06:04 -> must drop fallback immediately (no future leak)!
  await act(() => setNow(open + 4 * M1));
  await tick(20);
  assert.equal(currentPlan.edge.plan.state, 'data');
  assert.equal(currentPlan.edge.plan.openFallback, undefined);

  await act(() => root.unmount());
  root = undefined;

  // (b) Replay without real 5m/15m bars: stays paused even at 06:20!
  root = createRoot(container());
  await act(() => root.render(React.createElement(Probe, {has5m: false})));
  await act(() => setNow(open + 20 * M1));
  const noFbOutcome = await React.act(async () => currentPlan.start({
    chart: {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'replay', timeframeSeconds: M1, calendar: 'eightcap', pricePrecision: 2, asOf: open + 20 * M1, bars: [], indicators: []},
    bars: [], drawings: [],
    loadContext: async (period, snap) => {
      if (period === '4h') return h4.filter(b => b.time + H4 <= snap.asOf);
      if (period === '1d') return d1.filter(b => b.time + DAY <= snap.asOf);
      return [];
    },
  }));
  await tick(30);
  assert.equal(noFbOutcome.plan.state, 'data');
  assert.equal(currentPlan.edge.plan.state, 'data');
});

test('card details show 15m fallback notice even when both slots are occupied (state open, active undefined)', async () => {
  const d1 = calendar.map((d, i) => {
    const c = 3500 + i * 0.25;
    return bar(brokerTimeToUtc(d * DAY), c, c + 8, c - 8, c);
  });
  const h4 = slots.map(t => bar(t, 3550, 3560, 3540, 3550));
  // Setup both slots open before postBreakSlot: pullback triggers on S-2, opens on S-1 & breakout triggers on S-1, opens on S.
  h4[S - 12] = bar(slots[S - 12], 3550, 3580, 3545, 3550);
  h4[S - 4] = bar(slots[S - 4], 3548, 3550, 3530, 3542);
  h4[S - 3] = bar(slots[S - 3], 3542, 3552, 3540, 3548);
  h4[S - 2] = bar(slots[S - 2], 3548, 3565, 3547, 3562);
  h4[S - 1] = bar(slots[S - 1], 3562, 3592, 3560, 3590);
  h4[S] = bar(slots[S], 3590, 3598, 3588, 3594);

  const open = postBreakSlot.open;
  const now = open + 20 * M1;
  const mins = makeMinutes(open, 8, 20, 3595); // Gap 8m -> requires 15m fallback
  const m15 = bar(open, 3593, 3597, 3591, 3595);

  let currentPlan;
  function Probe() {
    const feed = {
      key: 'live', symbol: 'XAUUSD', timeframeSeconds: M1, calendar: 'eightcap', active: true,
      minutes: mins, livePrice: 3596, quoteStatus: 'live',
    };
    currentPlan = useMagicPlan('XAUUSD:1m:live', now, [], 'XAUUSD:1m:live', feed, 'XAUUSD:live');
    return null;
  }
  root = createRoot(container());
  await act(() => root.render(React.createElement(Probe)));

  await React.act(async () => currentPlan.start({
    chart: {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'live', timeframeSeconds: M1, calendar: 'eightcap', pricePrecision: 2, asOf: now, bars: [], indicators: []},
    bars: [], drawings: [], livePrice: 3596,
    loadContext: async (period, snap) => {
      if (period === '4h') return h4.filter(b => b.time + H4 <= snap.asOf);
      if (period === '1d') return d1.filter(b => b.time + DAY <= snap.asOf);
      if (period === '5m') return [bar(open, 3593, 3595, 3592, 3594)];
      if (period === '15m') return [m15];
      return [];
    },
  }));
  await tick(40);

  assert.equal(currentPlan.edge.plan.state, 'open');
  assert.equal(currentPlan.edge.plan.main, undefined);
  assert.equal(currentPlan.edge.plan.openFallback, '15m');
  assert.equal(currentPlan.edge.plan.systemPositions.length, 2);

  const html = renderCardHtml(currentPlan, now, 3596);
  assert.match(html, /นาทีแรกของแท่งหาย ใช้ราคาเปิดจากแท่ง 15 นาทีแทน/);
});

// ============================================================================
// 3. Real live-workspace.tsx loadAnalysisContext / loadNativeAnalysisBars tests:
//    - Post-weekend Gold D1 & H4 with hanging network: must stay ready (not พัก) with 0 extra fetches.
//    - Post-weekend EURUSD D1 & stale BTCUSDT D1: 0 extra fetches.
//    - Req 3: Gold 5m & 15m chart kept open across fallback bar close auto-updates without sticking on พัก.
//    - Fallback never trusts synthetic candlesFromMinutes bars from market.studyBars.
// ============================================================================

function buildWorkspaceContextLoader(env) {
  const source = readFileSync(new URL('../src/components/live-workspace.tsx', import.meta.url), 'utf8');
  const startMarker = '  const contextReads = new Map<string, Promise<Bar[]>>();';
  const endMarker = '  const {advance,setPlaying}=replay;';
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'must locate loadAnalysisContext/loadNativeAnalysisBars in live-workspace.tsx');
  const block = source.slice(start, end);
  const js = ts.transpileModule(block, {
    compilerOptions: {target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext},
  }).outputText;
  const factory = new Function(
    'analysisPeriods', 'closedCandleWindow', 'maxContextBars',
    'weeklyAnalysisBars', 'replayAnalysisBars', 'replayAnalysisContext',
    'periods', 'candleWindow', 'joinClosedBars', 'mergeClosedBars', 'readBars', 'recentBarsSize', 'shortPageSize',
    'env',
    `const {symbol, period, forex, spot, replaying, replay, market, timeframes, quote, requestMarket, forexSnapshot, spotSnapshot, analysisHistory} = env;\n${js}\nreturn loadAnalysisContext;`,
  );
  return factory(
    analysisPeriods, closedCandleWindow, maxContextBars,
    weeklyAnalysisBars, replayAnalysisBars, replayAnalysisContext,
    periods, candleWindow, joinClosedBars, mergeClosedBars, readBars, recentBarsSize, shortPageSize,
    env,
  );
}

const toBridgeRows = list => list.map(({time, open, high, low, close}) => ({time, open, high, low, close, tick_volume: 100}));

// Find a Monday post-break H4 slot with >= 500 prior closed H4 bars and >= 330 prior closed D1 bars,
// whose prior closed H4 bar was Friday 20:00 broker (~49h earlier).
const mondayIdx = slots.findIndex((t, i) => {
  if (i < 520 || i > slots.length - 10) return false;
  const s = nextH4Slot(slots[i - 1]);
  return s.time === t && s.open - (slots[i - 1] + H4) >= 48 * 3600;
});
assert.ok(mondayIdx >= 520, 'must find a post-weekend Monday H4 slot with >=520 prior H4 bars');
const mondayS = mondayIdx - 1;
const mondaySlot = nextH4Slot(slots[mondayS]);

function emptyTimeframes(overrides = {}) {
  const mk = closed => ({market: {archive: false, findingWindow: false, barError: false, closed}});
  return {
    '1m': mk([]), '5m': mk([]), '15m': mk([]), '1h': mk([]), '4h': mk([]), '1d': mk([]),
    ...Object.fromEntries(Object.entries(overrides).map(([k, v]) => [k, mk(v)])),
  };
}

test('workspace loadAnalysisContext: post-weekend XAUUSD D1 and H4 with hanging network stay ready (not พัก) and make zero extra fetches', async t => {
  const {h4, d1} = makeBullBreakoutFixture(mondayS);
  const open = mondaySlot.open;
  const now = open + 30 * M1; // Monday 06:30 ICT: Friday D1 & H4 closed >48h ago!
  const mins = makeMinutes(open, 0, 30, 3592);
  const closedH4 = h4.slice(0, mondayS + 1);
  const closedD1 = d1.filter(b => b.time + DAY <= now);
  assert.ok(closedH4.length >= 500, 'need >=500 closed H4 bars so open.length >= MAGIC_EDGE.h4');
  assert.ok(closedD1.length >= 330, 'need >=330 closed D1 bars so open.length >= MAGIC_EDGE.d1');

  for (const [openTf, openSec, openBars, otherRoute, otherBars] of [
    ['1d', DAY, closedD1, 'bars/4h', closedH4],
    ['4h', H4, closedH4, 'bars/1d', closedD1],
  ]) {
    await t.test(`XAUUSD post-weekend ${openTf} hang`, async () => {
      const reqs = [];
      const loadContext = buildWorkspaceContextLoader({
        symbol: 'XAUUSD',
        period: openTf,
        forex: false,
        spot: false,
        replaying: false,
        replay: {revealed: [], frames: {}, base: undefined},
        market: {archive: false, studyBars: openBars},
        timeframes: emptyTimeframes({[openTf]: openBars}),
        quote: {status: 'live', time: now, bid: 3602, ask: 3602.5, serverTime: now},
        requestMarket: (route, signal) => {
          reqs.push(route);
          if (route === 'bars/' + openTf) {
            // Simulate hung network exceeding useMagicEdge 10s timeout.
            return new Promise((_, reject) => {
              signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {once: true});
            });
          }
          if (route === otherRoute) return Promise.resolve(toBridgeRows(otherBars));
          return Promise.resolve([]);
        },
        forexSnapshot: () => { throw new Error('unexpected forexSnapshot'); },
        spotSnapshot: () => { throw new Error('unexpected spotSnapshot'); },
        analysisHistory: () => { throw new Error('unexpected analysisHistory'); },
      });

      let currentPlan;
      function Probe() {
        const feed = {
          key: 'live', symbol: 'XAUUSD', timeframeSeconds: openSec, calendar: 'eightcap', active: true,
          minutes: mins, livePrice: 3602, quoteStatus: 'live',
        };
        currentPlan = useMagicPlan(`XAUUSD:${openTf}:live`, now, openBars, `XAUUSD:${openTf}:live`, feed, 'XAUUSD:live');
        return null;
      }
      root = createRoot(container());
      await act(() => root.render(React.createElement(Probe)));

      const outcome = await React.act(async () => currentPlan.start({
        chart: {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'live', timeframeSeconds: openSec, calendar: 'eightcap', pricePrecision: 2, asOf: now, bars: openBars, indicators: []},
        bars: openBars, drawings: [], livePrice: 3602,
        loadContext,
      }));
      await tick(30);

      assert.equal(reqs.includes('bars/' + openTf), false, `XAUUSD post-weekend ${openTf} must NOT refetch open chart bars (reqs=${JSON.stringify(reqs)})`);
      assert.equal(outcome.kind, 'gold');
      assert.equal(outcome.plan.state, 'go', `XAUUSD post-weekend ${openTf} must stay ready (not พัก)`);
      assert.ok(Number.isFinite(outcome.plan.main?.stop), `XAUUSD post-weekend ${openTf} must preserve SL`);
      assert.equal(currentPlan.edge.plan.state, 'go');

      await act(() => root.unmount());
      root = undefined;
    });
  }
});

test('workspace loadAnalysisContext: EURUSD D1 post-weekend and BTCUSDT D1 stale make zero extra fetches', async t => {
  const now = mondaySlot.open + 30 * M1;

  await t.test('EURUSD D1 post-weekend', async () => {
    const eurD1 = calendar
      .filter(d => brokerTimeToUtc(d * DAY) + DAY <= now - 48 * 3600)
      .slice(-260)
      .map((d, i) => bar(brokerTimeToUtc(d * DAY), 1.08 + i * 0.0001, 1.09 + i * 0.0001, 1.07 + i * 0.0001, 1.085 + i * 0.0001));
    let eurCalls = 0;
    const loadEur = buildWorkspaceContextLoader({
      symbol: 'EURUSD',
      period: '1d',
      forex: true,
      spot: true,
      replaying: false,
      replay: {revealed: [], frames: {}, base: undefined},
      market: {archive: false, studyBars: eurD1},
      timeframes: emptyTimeframes({'1d': eurD1}),
      quote: null,
      requestMarket: () => { throw new Error('unexpected requestMarket'); },
      forexSnapshot: () => { eurCalls++; return Promise.resolve(eurD1); },
      spotSnapshot: () => { throw new Error('unexpected spotSnapshot'); },
      analysisHistory: () => { throw new Error('unexpected analysisHistory'); },
    });
    const eurSnap = {symbol: 'EURUSD', label: 'EUR/USD', mode: 'live', timeframeSeconds: DAY, calendar: 'eightcap', pricePrecision: 5, asOf: now, bars: eurD1, indicators: []};
    const eur1d = await loadEur('1d', eurSnap, AbortSignal.timeout(2000), 120);
    const eur1w = await loadEur('1w', eurSnap, AbortSignal.timeout(2000));
    assert.equal(eurCalls, 0, 'EURUSD D1 post-weekend must NOT call forexSnapshot');
    assert.equal(eur1d.length, eurD1.length);
    assert.ok(eur1w.length > 0, 'EURUSD 1w should derive from open D1 bars without refetching');
  });

  await t.test('BTCUSDT D1 stale', async () => {
    const btcStart = Math.floor((now - 90000) / DAY) * DAY - 260 * DAY;
    const btcD1 = Array.from({length: 260}, (_, i) => {
      const c = 90000 + i * 50;
      return bar(btcStart + i * DAY, c, c + 400, c - 400, c + 100);
    });
    let btcCalls = 0;
    const loadBtc = buildWorkspaceContextLoader({
      symbol: 'BTCUSDT',
      period: '1d',
      forex: false,
      spot: true,
      replaying: false,
      replay: {revealed: [], frames: {}, base: undefined},
      market: {archive: false, studyBars: btcD1},
      timeframes: emptyTimeframes({'1d': btcD1}),
      quote: {status: 'live', time: now, bid: 94000, ask: 94001, serverTime: now},
      requestMarket: () => { throw new Error('unexpected requestMarket'); },
      forexSnapshot: () => { throw new Error('unexpected forexSnapshot'); },
      spotSnapshot: () => { btcCalls++; return Promise.resolve({closed: btcD1, forming: null}); },
      analysisHistory: () => { throw new Error('unexpected analysisHistory'); },
    });
    const btcSnap = {symbol: 'BTCUSDT', label: 'BTC/USDT', mode: 'live', timeframeSeconds: DAY, calendar: 'utc', pricePrecision: 2, asOf: now, bars: btcD1, indicators: []};
    const btc1d = await loadBtc('1d', btcSnap, AbortSignal.timeout(2000), 120);
    const btc1w = await loadBtc('1w', btcSnap, AbortSignal.timeout(2000));
    assert.equal(btcCalls, 0, 'BTCUSDT stale D1 must NOT call spotSnapshot');
    assert.equal(btc1d.length, btcD1.length);
    assert.deepEqual(btc1w, weeklyAnalysisBars(btcD1, now, 'utc'));
  });
});

test('workspace loadAnalysisContext + hook (Req 3): keeping Gold 5m or 15m chart open across fallback bar close auto-updates card', async t => {
  const {h4, d1} = makeBullBreakoutFixture(S);
  const open = postBreakSlot.open;
  const closedH4 = h4.slice(0, S + 1);

  for (const cfg of [
    {
      tf: '5m', sec: M5,
      beforeNow: open + 3 * M1, afterNow: open + 5 * M1,
      gapStartMin: 2,
      fbBar: bar(open, 3590.12, 3594, 3589.5, 3592.35),
      expectedEntry: 3590.12,
    },
    {
      tf: '15m', sec: M15,
      beforeNow: open + 12 * M1, afterNow: open + 15 * M1,
      gapStartMin: 8, // 5m cannot cover 06:00..06:07 -> must use 15m!
      fbBar: bar(open, 3591.25, 3596, 3589.5, 3594.5),
      expectedEntry: 3591.25,
    },
  ]) {
    await t.test(`Gold ${cfg.tf} open across fallback close`, async () => {
      // 200 closed chart bars ending BEFORE postBreakSlot.open (e.g., 05:55 for 5m / 05:45 for 15m).
      const preOpenBars = Array.from({length: 200}, (_, i) => {
        const t = open - (200 - i) * cfg.sec;
        return bar(t, 3550, 3555, 3545, 3550);
      });
      let serverPublishedFallback = false;
      const reqs = [];

      // Closure captured at press time (before fallback bar closed), exactly like LiveWorkspace!
      const loadContext = buildWorkspaceContextLoader({
        symbol: 'XAUUSD',
        period: cfg.tf,
        forex: false,
        spot: false,
        replaying: false,
        replay: {revealed: [], frames: {}, base: undefined},
        market: {archive: false, studyBars: preOpenBars},
        timeframes: emptyTimeframes({[cfg.tf]: preOpenBars}),
        quote: {status: 'live', time: cfg.beforeNow, bid: 3602, ask: 3602.5, serverTime: cfg.beforeNow},
        requestMarket: route => {
          reqs.push(route);
          if (route === 'bars/4h') return Promise.resolve(toBridgeRows(closedH4));
          if (route === 'bars/1d') return Promise.resolve(toBridgeRows(d1.filter(b => b.time + DAY <= cfg.afterNow)));
          if (route === 'bars/' + cfg.tf) {
            return Promise.resolve(toBridgeRows(serverPublishedFallback ? [...preOpenBars, cfg.fbBar] : preOpenBars));
          }
          return Promise.resolve([]);
        },
        forexSnapshot: () => { throw new Error('unexpected forexSnapshot'); },
        spotSnapshot: () => { throw new Error('unexpected spotSnapshot'); },
        analysisHistory: () => { throw new Error('unexpected analysisHistory'); },
      });

      let currentPlan, setState;
      function Probe() {
        const [st, update] = React.useState({
          now: cfg.beforeNow,
          mins: makeMinutes(open, cfg.gapStartMin, Math.floor((cfg.beforeNow - open) / M1), 3595),
        });
        setState = update;
        const feed = {
          key: 'live', symbol: 'XAUUSD', timeframeSeconds: cfg.sec, calendar: 'eightcap', active: true,
          minutes: st.mins, livePrice: 3602, quoteStatus: 'live',
        };
        currentPlan = useMagicPlan(`XAUUSD:${cfg.tf}:live`, st.now, preOpenBars, `XAUUSD:${cfg.tf}:live`, feed, 'XAUUSD:live');
        return null;
      }
      root = createRoot(container());
      await act(() => root.render(React.createElement(Probe)));

      const pressOutcome = await React.act(async () => currentPlan.start({
        chart: {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'live', timeframeSeconds: cfg.sec, calendar: 'eightcap', pricePrecision: 2, asOf: cfg.beforeNow, bars: preOpenBars, indicators: []},
        bars: preOpenBars, drawings: [], livePrice: 3602,
        loadContext,
      }));
      await tick(30);
      assert.equal(pressOutcome.plan.state, 'data', `${cfg.tf} before fallback close must start paused`);
      assert.equal(reqs.filter(r => r === 'bars/' + cfg.tf).length, 0, `${cfg.tf} must not fetch fallback before close`);

      // Fallback bar closes on server while user keeps the same 5m/15m chart open (same captured loadContext closure!).
      serverPublishedFallback = true;
      await act(() => setState({
        now: cfg.afterNow,
        mins: makeMinutes(open, cfg.gapStartMin, Math.floor((cfg.afterNow - open) / M1), 3595),
      }));
      await tick(60);

      assert.equal(currentPlan.edge.plan.state, 'go', `keeping Gold ${cfg.tf} open across fallback close must auto-update (not stay พัก)`);
      assert.equal(currentPlan.edge.plan.openFallback, cfg.tf);
      assert.equal(currentPlan.edge.plan.main.entry, cfg.expectedEntry);
      assert.equal(reqs.filter(r => r === 'bars/' + cfg.tf).length, 1, `should fetch fresh ${cfg.tf} fallback bar once`);

      await act(() => root.unmount());
      root = undefined;
    });
  }
});

test('workspace loadAnalysisContext: Gold 5m fallback ignores synthetic candlesFromMinutes bar in studyBars', async () => {
  const {h4, d1} = makeBullBreakoutFixture(S);
  const open = postBreakSlot.open;
  const now = open + 6 * M1;
  const closedH4 = h4.slice(0, S + 1);
  const preOpen5m = Array.from({length: 200}, (_, i) => bar(open - (200 - i) * M5, 3550, 3555, 3545, 3550));
  // Synthetic 06:00 bar derived from 06:02..06:04 minutes (wrong open = 3595 instead of real broker 3590.12!)
  const synthetic5m = bar(open, 3595, 3596.5, 3594, 3595.5);
  const real5m = bar(open, 3590.12, 3594, 3589.5, 3592.35);

  const loadWithServerBar = buildWorkspaceContextLoader({
    symbol: 'XAUUSD', period: '5m', forex: false, spot: false, replaying: false,
    replay: {revealed: [], frames: {}, base: undefined},
    market: {archive: false, studyBars: [...preOpen5m, synthetic5m]},
    timeframes: emptyTimeframes({'5m': preOpen5m}), // frame.closed does NOT have 06:00 yet!
    quote: {status: 'live', time: now, bid: 3602, ask: 3602.5, serverTime: now},
    requestMarket: route => {
      if (route === 'bars/4h') return Promise.resolve(toBridgeRows(closedH4));
      if (route === 'bars/1d') return Promise.resolve(toBridgeRows(d1.filter(b => b.time + DAY <= now)));
      if (route === 'bars/5m') return Promise.resolve(toBridgeRows([...preOpen5m, real5m]));
      return Promise.resolve([]);
    },
    forexSnapshot: () => { throw new Error('unexpected'); },
    spotSnapshot: () => { throw new Error('unexpected'); },
    analysisHistory: () => { throw new Error('unexpected'); },
  });

  const mins = makeMinutes(open, 2, 6, 3595);
  let currentPlan;
  function Probe() {
    const feed = {key: 'live', symbol: 'XAUUSD', timeframeSeconds: M5, calendar: 'eightcap', active: true, minutes: mins, livePrice: 3602, quoteStatus: 'live'};
    currentPlan = useMagicPlan('XAUUSD:5m:live', now, [...preOpen5m, synthetic5m], 'XAUUSD:5m:live', feed, 'XAUUSD:live');
    return null;
  }
  root = createRoot(container());
  await act(() => root.render(React.createElement(Probe)));
  const out = await React.act(async () => currentPlan.start({
    chart: {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'live', timeframeSeconds: M5, calendar: 'eightcap', pricePrecision: 2, asOf: now, bars: [...preOpen5m, synthetic5m], indicators: []},
    bars: [...preOpen5m, synthetic5m], drawings: [], livePrice: 3602,
    loadContext: loadWithServerBar,
  }));
  await tick(30);
  assert.equal(out.plan.state, 'go');
  assert.equal(out.plan.openFallback, '5m');
  assert.equal(out.plan.main.entry, 3590.12, 'must use real broker 5m open (3590.12), NEVER synthetic studyBars open (3595)');

  // When server does NOT have 06:00 yet, must stay paused ('data') instead of falling back to synthetic studyBars bar!
  await act(() => root.unmount());
  root = undefined;
  const loadWithoutServerBar = buildWorkspaceContextLoader({
    symbol: 'XAUUSD', period: '5m', forex: false, spot: false, replaying: false,
    replay: {revealed: [], frames: {}, base: undefined},
    market: {archive: false, studyBars: [...preOpen5m, synthetic5m]},
    timeframes: emptyTimeframes({'5m': preOpen5m}),
    quote: {status: 'live', time: now, bid: 3602, ask: 3602.5, serverTime: now},
    requestMarket: route => {
      if (route === 'bars/4h') return Promise.resolve(toBridgeRows(closedH4));
      if (route === 'bars/1d') return Promise.resolve(toBridgeRows(d1.filter(b => b.time + DAY <= now)));
      if (route === 'bars/5m') return Promise.resolve(toBridgeRows(preOpen5m));
      return Promise.resolve([]);
    },
    forexSnapshot: () => { throw new Error('unexpected'); },
    spotSnapshot: () => { throw new Error('unexpected'); },
    analysisHistory: () => { throw new Error('unexpected'); },
  });
  root = createRoot(container());
  await act(() => root.render(React.createElement(Probe)));
  const outNoServer = await React.act(async () => currentPlan.start({
    chart: {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'live', timeframeSeconds: M5, calendar: 'eightcap', pricePrecision: 2, asOf: now, bars: [...preOpen5m, synthetic5m], indicators: []},
    bars: [...preOpen5m, synthetic5m], drawings: [], livePrice: 3602,
    loadContext: loadWithoutServerBar,
  }));
  await tick(30);
  assert.equal(outNoServer.plan.state, 'data', 'must stay paused when server lacks 06:00 5m bar instead of using synthetic studyBars open');
});
