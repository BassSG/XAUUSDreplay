import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {brokerTimeToUtc} from '../src/lib/engine.ts';
import {advanceDualPaper, brokerTime, paperTradingDay, startDualPaper} from '../src/lib/paper-trade.ts';
import {
  GOLD_DUAL, GOLD_SELL_NOTE, MAGIC_EDGE, backtestGoldDual, evaluateMagicEdge,
  magicEdgeBars, magicEdgeDrawings, magicEdgeGroup, magicEdgeOverdue, magicEdgeTooEarly, tradingStopped,
} from '../src/lib/magic-edge.ts';

const H4 = 14400;
const calendar = [];
for (let day = Date.parse('2023-01-03') / 86400000; calendar.length < 420; day++) if (paperTradingDay(day)) calendar.push(day);
const slots = calendar.slice(300).flatMap(day => [1, 5, 9, 13, 17, 21].map(hour => brokerTimeToUtc(day * 86400 + hour * 3600)));
const daily = (step = 0.1, start = 100) => calendar.map((day, i) => {
  const close = start + i * step;
  return {time: brokerTimeToUtc(day * 86400), open: close, high: close + 1, low: close - 1, close};
});
const flat = (price = 100) => slots.map(time => ({time, open: price, high: price + 1, low: price - 1, close: price}));
const S = 300, closeAt = i => slots[i] + H4;
const brokenUp = () => { const h4 = flat(); h4[S] = {...h4[S], high: 103.5, close: 103}; return h4; };
const brokenDown = () => { const h4 = flat(); h4[S] = {...h4[S], low: 96.5, close: 97}; return h4; };
const at = (h4, i, now = closeAt(i), d1 = daily(), chart) =>
  evaluateMagicEdge(magicEdgeBars({h4: h4.slice(0, i + 1), d1}, now, chart), now);
const candle = (time, values) => ({time, volume: 0, open: 103, high: 103.2, low: 102.8, close: 103, ...values});

test('bull mode: always returns main + alt Buy Trail plans with estimated waiting levels; wick alone never confirms', () => {
  const h4 = flat();
  h4[S] = {...h4[S], high: 108, close: 100.5};
  const wait = at(flat(), S);
  assert.equal(wait.state, 'wait');
  assert.equal(wait.regime, 'bull');
  assert.equal(wait.trendUp, true);
  assert.ok(wait.main && wait.alt);
  assert.equal(wait.options.length, 2);
  for (const opt of wait.options) {
    assert.equal(opt.side, 'long');
    assert.equal(opt.status, 'wait');
    assert.equal(opt.estimate, true);
    assert.equal(opt.riskR, 0.5);
    assert.equal(opt.exit.kind, 'trail');
    assert.equal(opt.exit.trailAtr, 5);
    assert.equal('target' in opt.exit, false, 'Trail plan must never invent a fixed TP');
    assert.ok(opt.condition && opt.invalidation);
  }
  assert.equal(at(h4, S).state, 'wait');
  assert.equal(at(brokenUp(), S - 1).state, 'wait');
});

test('bull breakout: confirmed H4 close above 30-bar high gives Buy 0.5R, SL 2 ATR, Trail 5 ATR (no fake TP)', () => {
  const h4 = brokenUp(), ready = at(h4, S);
  assert.equal(ready.state, 'go');
  assert.equal(ready.main.id, 'breakout-long');
  assert.equal(ready.main.status, 'ready');
  assert.equal(ready.main.estimate, true);
  assert.equal(ready.main.riskR, 0.5);
  assert.equal(ready.main.entry, 103);
  assert.equal(ready.main.exit.kind, 'trail');
  assert.equal(ready.main.exit.trailAtr, 5);
  assert.equal(ready.levels.target, undefined);
  const risk = ready.main.entry - ready.main.stop;
  assert.ok(risk > 4 && risk < 4.8);

  // Forming next H4 candle fixes entry at real open and keeps SL from signal close.
  const chart = {bars: [candle(slots[S]), candle(slots[S + 1], {open: 104, high: 104.2, low: 103.8, close: 104})], seconds: H4, live: true, settled: closeAt(S)};
  const liveReady = at(h4, S, slots[S + 1] + 60, daily(), chart);
  assert.equal(liveReady.state, 'go');
  assert.equal(liveReady.main.estimate, false);
  assert.equal(liveReady.main.entry, 104);
  assert.equal(liveReady.main.stop, ready.main.stop);
  assert.equal(liveReady.main.validUntil, slots[S + 1] + H4);
});

test('bull pullback: 5-bar low < EMA20 then close > EMA20 and > prev high triggers pullback Buy 0.5R', () => {
  const h4 = flat();
  // Create a gentle dip below EMA20 (~100) then reclaim above prev high without breaking 30-bar high (105).
  h4[S - 10] = {...h4[S - 10], high: 105, close: 100};
  h4[S - 2] = {...h4[S - 2], low: 97, close: 99};
  h4[S - 1] = {...h4[S - 1], open: 99, high: 100.2, low: 98.5, close: 99.5};
  h4[S] = {...h4[S], open: 99.6, high: 101.5, low: 99.4, close: 101.2};
  const plan = at(h4, S);
  assert.equal(plan.state, 'go');
  assert.equal(plan.main.slot, 'pullback');
  assert.equal(plan.main.side, 'long');
  assert.equal(plan.main.riskR, 0.5);
  assert.equal(plan.main.exit.kind, 'trail');
  // Breakout slot stays waiting as alt plan.
  assert.equal(plan.alt.slot, 'breakout');
  assert.equal(plan.alt.status, 'wait');
});

test('bear-confirmed mode: provides Sell 0.25R TP 2R with disclaimer + Reversal Buy 0.25R Trail backup', () => {
  const d1Bear = daily(-0.5, 400);
  const wait = at(flat(), S, closeAt(S), d1Bear);
  assert.equal(wait.regime, 'bear-confirmed');
  assert.equal(wait.bearConfirmed, true);
  assert.equal(wait.state, 'wait');
  assert.ok(wait.main && wait.alt);
  assert.equal(wait.main.side, 'short');
  assert.equal(wait.main.riskR, 0.25);
  assert.equal(wait.main.exit.kind, 'tp');
  assert.equal(wait.main.sellNote, GOLD_SELL_NOTE);
  assert.equal(wait.alt.side, 'long');
  assert.equal(wait.alt.kind, 'reversal');
  assert.equal(wait.alt.riskR, 0.25);
  assert.equal(wait.alt.exit.kind, 'trail');
  assert.ok(wait.options.length === 3, 'both Sell slots and Reversal Buy are exposed');

  // Breakout Sell confirmed on close < L30.
  const sellGo = at(brokenDown(), S, closeAt(S), d1Bear);
  assert.equal(sellGo.state, 'go');
  assert.equal(sellGo.main.side, 'short');
  assert.equal(sellGo.main.status, 'ready');
  assert.equal(sellGo.main.riskR, 0.25);
  assert.equal(sellGo.main.exit.kind, 'tp');
  assert.ok(sellGo.main.stop > sellGo.main.entry);
  assert.ok(sellGo.main.exit.target < sellGo.main.entry);
  assert.equal(sellGo.main.sellNote, GOLD_SELL_NOTE);

  // Reversal Buy confirmed on close > H30 even in bear-confirmed mode.
  const revGo = at(brokenUp(), S, closeAt(S), d1Bear);
  assert.equal(revGo.state, 'go');
  assert.equal(revGo.main.id, 'reversal-long');
  assert.equal(revGo.main.side, 'long');
  assert.equal(revGo.main.riskR, 0.25);
  assert.equal(revGo.main.exit.kind, 'trail');
});

test('bear-unconfirmed mode (D1 <= EMA50, EMA20 >= EMA50): allows Reversal Buy, blocks Sell trigger, still gives main + alt', () => {
  // Uptrend D1 so EMA20 > EMA50, then last closed D1 dips right below EMA50.
  const d1 = daily(0.3, 100);
  const lastD1Idx = d1.findLastIndex(bar => bar.time + 86400 <= closeAt(S));
  d1[lastD1Idx] = {...d1[lastD1Idx], close: d1[lastD1Idx].close - 25};
  const plan = at(brokenDown(), S, closeAt(S), d1);
  assert.equal(plan.regime, 'bear-unconfirmed');
  assert.equal(plan.bearConfirmed, false);
  // Sell must NOT fire without D1 EMA20 < EMA50 confirmation!
  assert.equal(plan.state, 'wait');
  assert.equal(plan.main.id, 'reversal-long');
  assert.equal(plan.main.side, 'long');
  assert.equal(plan.alt.side, 'short');
  assert.equal(plan.alt.needsD1BearConfirm, true);
  assert.equal(plan.alt.sellNote, GOLD_SELL_NOTE);
  // Reversal Buy DOES fire on close > H30.
  const rev = at(brokenUp(), S, closeAt(S), d1);
  assert.equal(rev.state, 'go');
  assert.equal(rev.main.id, 'reversal-long');
  assert.equal(rev.main.riskR, 0.25);
});

test('an unfinished daily candle never changes regime', () => {
  const d1 = daily(0.2, 100);
  const formingIdx = d1.findIndex(bar => bar.time + 86400 > closeAt(S - 3));
  d1[formingIdx] = {...d1[formingIdx], close: 1};
  const plan = at(flat(), S - 3, closeAt(S - 3), d1);
  assert.equal(plan.regime, 'bull');
  assert.equal(plan.trendUp, true);
});

test('open Trail position is separated into systemPositions while free pullback slot stays main waiting plan; skip falls back cleanly', () => {
  const h4 = brokenUp();
  // Keep 5-bar low strictly above EMA20 (~100.29 on bar S) and close <= prev.high (103.5) on S+1 so only breakout opens while pullback stays waiting.
  for (let i = S - 4; i <= S; i++) h4[i] = {...h4[i], open: 100.6, low: 100.5, high: Math.max(h4[i].high, 101), close: i === S ? 103 : 100.6};
  h4[S + 1] = {...h4[S + 1], open: 103, high: 118, low: 102.8, close: 103.2};
  const opened = at(h4, S + 1);
  // Breakout has an open simulated position, but Pullback is still enterable (waiting), so main answers what to play next.
  assert.equal(opened.state, 'wait');
  assert.equal(opened.main.slot, 'pullback');
  assert.equal(opened.main.status, 'wait');
  assert.equal(opened.options.every(o => o.status !== 'open'), true);
  assert.equal(opened.systemPositions.length, 1);
  assert.equal(opened.systemPositions[0].slot, 'breakout');
  assert.equal(opened.systemPositions[0].openedAt, slots[S + 1]);
  assert.equal(opened.systemPositions[0].exit.kind, 'trail');
  // Trail stop moved up from initial stop after high=118.
  assert.ok(opened.systemPositions[0].stop > opened.systemPositions[0].initialStop);

  // Gap open right at SL skips the breakout signal and falls back to waiting plans (never blank).
  const skip = at(brokenUp(), S, slots[S + 1] + 60, daily(),
    {bars: [candle(slots[S]), candle(slots[S + 1], {open: 98.8, high: 99, low: 98.7, close: 98.9})], seconds: H4, live: true, settled: closeAt(S)});
  assert.equal(skip.state, 'wait');
  assert.equal(skip.lastEvent?.kind, 'skip');
  assert.ok(skip.main && skip.alt);
});

test('bear-confirmed: one slot open (pullback Sell) + breakout flat puts enterable breakout Sell as main and Reversal Buy as alt, with Sell note accurate for main', () => {
  const d1Bear = daily(-0.5, 400);
  const h4 = flat();
  // Trigger a pullback Sell on bar S-2 without breaking the 30-bar low (90).
  h4[S - 12] = {...h4[S - 12], low: 90, close: 100};
  h4[S - 4] = {...h4[S - 4], high: 103, close: 101};
  h4[S - 3] = {...h4[S - 3], open: 101, high: 101.5, low: 99.8, close: 100.4};
  h4[S - 2] = {...h4[S - 2], open: 100.2, high: 100.5, low: 98.5, close: 98.8};
  // Bar S-1 opens the pullback Sell and stays open without hitting SL or TP.
  h4[S - 1] = {...h4[S - 1], open: 98.8, high: 99.5, low: 98.2, close: 98.6};
  h4[S] = {...h4[S], open: 98.6, high: 99.2, low: 98.0, close: 98.4};
  const plan = at(h4, S, closeAt(S), d1Bear);
  assert.equal(plan.regime, 'bear-confirmed');
  assert.equal(plan.state, 'wait');
  assert.equal(plan.systemPositions.length, 1);
  assert.equal(plan.systemPositions[0].slot, 'pullback');
  assert.equal(plan.systemPositions[0].side, 'short');
  assert.equal(plan.systemPositions[0].entry, 98.8);
  assert.equal(plan.systemPositions[0].exit.kind, 'tp');
  // Main and alt come ONLY from enterable breakout plans (wait Sell + wait Reversal Buy).
  assert.equal(plan.main.slot, 'breakout');
  assert.equal(plan.main.side, 'short');
  assert.equal(plan.main.status, 'wait');
  assert.equal(plan.main.sellNote, GOLD_SELL_NOTE);
  assert.doesNotMatch(GOLD_SELL_NOTE, /แผนสำรอง/, 'Sell warning must remain accurate when Sell is main');
  assert.equal(plan.alt.slot, 'breakout');
  assert.equal(plan.alt.id, 'reversal-long');
  assert.equal(plan.alt.status, 'wait');
  assert.equal(plan.options.every(o => o.status === 'wait'), true);
});

test('both slots open: returns no fabricated enterable plan, lists both systemPositions, and states condition for a new plan', () => {
  const h4 = flat();
  // Bar S-2 triggers pullback Buy (dip below EMA20 then close > EMA20 and > prev high, staying below 30-bar high 105).
  h4[S - 12] = {...h4[S - 12], high: 105, close: 100};
  h4[S - 4] = {...h4[S - 4], low: 97, close: 99};
  h4[S - 3] = {...h4[S - 3], open: 99, high: 100.2, low: 98.5, close: 99.5};
  h4[S - 2] = {...h4[S - 2], open: 99.6, high: 101.5, low: 99.4, close: 101.2};
  // Bar S-1 opens pullback Buy AND closes above 30-bar high (105) to trigger breakout Buy.
  h4[S - 1] = {...h4[S - 1], open: 101.2, high: 106.5, low: 101.0, close: 106.0};
  // Bar S opens breakout Buy while pullback Buy stays open.
  h4[S] = {...h4[S], open: 106.0, high: 107.0, low: 105.5, close: 106.5};
  const plan = at(h4, S);
  assert.equal(plan.state, 'open');
  assert.equal(plan.main, undefined);
  assert.equal(plan.alt, undefined);
  assert.deepEqual(plan.options, []);
  assert.equal(plan.levels, undefined);
  assert.equal(plan.systemPositions.length, 2);
  assert.deepEqual(plan.systemPositions.map(p => p.slot), ['breakout', 'pullback']);
  assert.match(plan.nextPlanCondition, /ไม้จำลองของระบบ/);
});

test('ready alongside an open system position: ready plan becomes main (state go) while open position stays in systemPositions', () => {
  const h4 = flat();
  // Bar S-2 triggers pullback Buy; Bar S-1 opens pullback Buy AND closes above 30-bar high (105) -> breakout Buy is ready!
  h4[S - 12] = {...h4[S - 12], high: 105, close: 100};
  h4[S - 4] = {...h4[S - 4], low: 97, close: 99};
  h4[S - 3] = {...h4[S - 3], open: 99, high: 100.2, low: 98.5, close: 99.5};
  h4[S - 2] = {...h4[S - 2], open: 99.6, high: 101.5, low: 99.4, close: 101.2};
  h4[S - 1] = {...h4[S - 1], open: 101.2, high: 106.5, low: 101.0, close: 106.0};
  const plan = at(h4, S - 1);
  assert.equal(plan.state, 'go');
  assert.equal(plan.main.slot, 'breakout');
  assert.equal(plan.main.status, 'ready');
  assert.equal(plan.alt, undefined);
  assert.equal(plan.options.length, 1);
  assert.equal(plan.systemPositions.length, 1);
  assert.equal(plan.systemPositions[0].slot, 'pullback');
});

test('rewinding Replay sees no future candles and every timeframe yields the identical gold plan', () => {
  const h4 = brokenUp(), d1 = daily(), source = {h4, d1};
  for (const i of [S - 1, S, S + 1]) {
    assert.deepEqual(evaluateMagicEdge(magicEdgeBars(source, closeAt(i)), closeAt(i)), at(h4, i));
  }
  assert.equal(magicEdgeBars(source, closeAt(S) - 1).h4.at(-1).time, slots[S - 1]);

  // Same gold answer regardless of whether chart delivers 4h, 1h, 15m, or 5m bars.
  const cut = S - 14, oldD1 = d1.filter(bar => bar.time + 86400 <= closeAt(cut)), now = closeAt(S);
  const h4Slice = h4.slice(cut - 3, S + 1).map(bar => ({...bar, volume: 0}));
  const makeSub = (count, sec) => h4Slice.flatMap(bar => Array.from({length: count}, (_, n) => ({
    time: bar.time + n * sec, volume: 0, open: bar.open, high: bar.high, low: bar.low, close: n === count - 1 ? bar.close : bar.open,
  })));
  const baseline = evaluateMagicEdge(magicEdgeBars({h4: h4.slice(0, cut + 1), d1: oldD1}, now, {bars: h4Slice, seconds: H4, live: false}), now);
  for (const [bars, seconds] of [[makeSub(4, 3600), 3600], [makeSub(16, 900), 900], [makeSub(48, 300), 300]]) {
    const got = evaluateMagicEdge(magicEdgeBars({h4: h4.slice(0, cut + 1), d1: oldD1}, now, {bars, seconds, live: false}), now);
    assert.deepEqual(got, baseline, `timeframe ${seconds}s must match 4h plan exactly`);
  }
});

test('H4 live bars supply only the open; closed lower-timeframe bars close normally and early holiday close counts once trading stops', () => {
  const h4 = brokenUp(), bars = h4.slice(S - 3, S + 1).map(bar => ({...bar, volume: 0})), source = {h4: h4.slice(0, S), d1: daily()};
  const before = magicEdgeBars(source, closeAt(S) + 1, {bars, seconds: H4, live: true, settled: closeAt(S - 1)});
  assert.equal(before.h4.at(-1).time, slots[S - 1]);
  assert.equal(before.forming.close, before.forming.open, 'an H4 chart bar may supply only its open while lower-timeframe data is absent');
  assert.equal(magicEdgeBars(source, closeAt(S) + 1, {bars, seconds: H4, live: true, settled: closeAt(S)}).h4.at(-1).time, slots[S - 1], 'an H4 candle cannot provide high/low/close, even after its feed marks it settled');

  const friday = slots.findIndex((time, i) => i > S && slots[i + 1] - time > 2 * 86400), d1 = daily(), now = closeAt(friday) + 86400;
  const src2 = {h4: flat().slice(0, friday), d1: d1.filter(bar => bar.time <= slots[friday - 6])};
  const mins = Array.from({length: 276}, (_, i) => ({time: slots[friday - 1] + i * 60, volume: 0, open: 100, high: 101, low: 99, close: i === 275 ? 100.5 : 100}));
  const chart = {bars: mins, seconds: 60, live: true};
  const open = magicEdgeBars(src2, now, {...chart, settled: mins.at(-1).time + 60});
  const closed = magicEdgeBars(src2, now, chart);
  assert.equal(open.h4.at(-1).time, slots[friday - 1]);
  assert.equal(closed.h4.at(-1).time, slots[friday - 1], 'an incomplete early-close H4 bucket must not be counted as a closed signal bar');
  assert.equal(closed.d1.length, open.d1.length, 'the incomplete H4 bucket cannot complete a daily signal bar');
});

test('tradingStopped, magicEdgeTooEarly, insufficient history and stale data checks', () => {
  const quote = {status: 'closed', time: 10000};
  assert.equal(tradingStopped(quote, 9900), true);
  assert.equal(tradingStopped(quote, 9780), false);
  assert.equal(tradingStopped({...quote, status: 'live'}, 9900), false);
  assert.equal(magicEdgeTooEarly(Date.UTC(2021, 0, 20) / 1000), true);
  assert.equal(magicEdgeTooEarly(Date.UTC(2021, 2, 1) / 1000), false);

  const h4 = flat(), d1 = daily();
  assert.equal(evaluateMagicEdge(magicEdgeBars({h4: h4.slice(S - 30, S + 1), d1}, closeAt(S)), closeAt(S)), undefined);
  assert.equal(evaluateMagicEdge(magicEdgeBars({h4: h4.slice(0, S + 1), d1: d1.slice(-40)}, closeAt(S)), closeAt(S)), undefined);
  assert.equal(at(h4, S, closeAt(S + 2)).state, 'data');
  assert.equal(at(h4.filter((_, i) => i < S - 25 || i > S - 15), S - 10, closeAt(S)).state, 'data');
  assert.equal(magicEdgeOverdue(slots[S], closeAt(S)), false);
  assert.equal(magicEdgeOverdue(slots[S], closeAt(S + 1)), true);
});

test('pinning drawings: Trail Buy never draws a fake TP; Sell 2R draws short position in Live and 3 rays in Replay', () => {
  const buyTrail = at(brokenUp(), S).main;
  const liveBuy = magicEdgeDrawings(buyTrail, 1000, 60, false, {scope: 'chart', chartPeriod: '4h'}, () => 'a');
  assert.equal(liveBuy.length, 2);
  assert.ok(liveBuy.every(d => d.kind === 'hray'));
  assert.match(liveBuy[0].text, /^BUY /);
  assert.match(liveBuy[1].text, /^SL \(Trail 5 ATR\) /);
  assert.ok(liveBuy.every(d => !/^TP /.test(d.text)), 'Trail must never pin a fake TP');

  const sellTp = at(brokenDown(), S, closeAt(S), daily(-0.5, 400)).main;
  const liveSell = magicEdgeDrawings(sellTp, 1000, 60, false, {scope: 'chart'}, () => 'b');
  assert.equal(liveSell.length, 1);
  assert.equal(liveSell[0].kind, 'short');
  assert.equal(liveSell[0].points[0].price, sellTp.entry);
  assert.equal(liveSell[0].points[1].price, sellTp.exit.target);
  assert.equal(liveSell[0].points[2].price, sellTp.stop);

  const replaySell = magicEdgeDrawings(sellTp, 1000, 60, true);
  assert.equal(replaySell.length, 3);
  assert.match(replaySell[0].text, /^SELL /);
  assert.match(replaySell[1].text, /^SL /);
  assert.match(replaySell[2].text, /^TP /);
  assert.equal(liveSell[0].group, magicEdgeGroup(sellTp));
  assert.equal(MAGIC_EDGE.trailAtr, GOLD_DUAL.trailAtr);
});

const researchDir = 'C:/Users/bazz1/OpenBot/Agents/agent-d9e69709-78bf-47fb-a5fe-2684a2e397da/r-research/homework-20261228';
const mergedPath = `${researchDir}/merged-20261228.json`;
const metaPath = `${researchDir}/meta.json`;
const refPath = `${researchDir}/phase4-final.json`;

test('parity against original run-phase4-final.mjs on merged-20261228.json (2017–7 Oct 2026 +91.0R)', {
  skip: !(fs.existsSync(mergedPath) && fs.existsSync(metaPath) && fs.existsSync(refPath)) && 'local merged-20261228.json not present',
}, () => {
  const agg = (rows, sec) => {
    const out = [];
    for (const b of rows) {
      const t = Math.floor(b[0] / sec) * sec, last = out.at(-1);
      if (last && last[0] === t) { last[2] = Math.max(last[2], b[2]); last[3] = Math.min(last[3], b[3]); last[4] = b[4]; }
      else out.push([t, b[1], b[2], b[3], b[4]]);
    }
    return out;
  };
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const raw = JSON.parse(fs.readFileSync(mergedPath, 'utf8'));
  const ref = JSON.parse(fs.readFileSync(refPath, 'utf8'));
  const latestRaw = Object.fromEntries(meta.status.timeframes.map(x => [x.timeframe.toLowerCase(), x.latest_raw]));
  const h1Rows = raw.h1.filter(b => b[0] <= latestRaw['1h']);
  const h4Utc = agg(h1Rows, H4).filter(b => b[0] <= latestRaw['4h']).map(([t, o, h, l, c]) => ({time: brokerTimeToUtc(t), open: o, high: h, low: l, close: c}));
  const d1Utc = agg(h1Rows, 86400).filter(b => b[0] <= latestRaw['1d']).map(([t, o, h, l, c]) => ({time: brokerTimeToUtc(t), open: o, high: h, low: l, close: c}));

  const T = s => Date.parse(s + 'T00:00:00Z') / 1000;
  const oos = backtestGoldDual(h4Utc, d1Utc, {from: T('2017-01-01'), to: T('2026-10-07'), clock: 'utc'});
  const oosSum = oos.all.reduce((s, t) => s + t.weightedR, 0);
  const oosRef = ref.summary.PORT_H4_DUAL.oos;
  assert.equal(oos.all.length, oosRef.n, 'trade count must match 589');
  assert.ok(Math.abs(oosSum - oosRef.sum) < 1e-6, `OOS sum ${oosSum} must match ${oosRef.sum}`);
  assert.equal(Number(oosSum.toFixed(1)), 91.0);

  const full17 = backtestGoldDual(h4Utc, d1Utc, {from: T('2017-01-01'), to: T('2026-12-29'), clock: 'utc'});
  const full17Sum = full17.all.reduce((s, t) => s + t.weightedR, 0);
  const sell17 = full17.all.filter(t => t.side < 0).reduce((s, t) => s + t.weightedR, 0);
  assert.equal(full17.all.length, ref.summary.PORT_H4_DUAL.full17.n);
  assert.ok(Math.abs(full17Sum - ref.summary.PORT_H4_DUAL.full17.sum) < 1e-6);
  assert.ok(Math.abs(sell17 - ref.summary.PORT_H4_DUAL.full17.sell.sum) < 1e-6);
});

const auditDay = 86400;
const auditDays = [];
for (let day = Date.parse('2024-01-02') / 86400000; auditDays.length < 210; day++) {
  if (paperTradingDay(day)) auditDays.push(day);
}
const auditBar = (time, open, high = open + 1, low = open - 1, close = open) => ({time, open, high, low, close});
const auditDaily = (step, start) => auditDays.map((day, i) => auditBar(brokerTimeToUtc(day * auditDay), start + i * step));
const auditH4 = auditDays.slice(80).flatMap(day => Array.from({length: 6}, (_, i) =>
  auditBar(brokerTimeToUtc(day * auditDay + i * H4), 100)));
const auditBear = auditDaily(-0.5, 200);
const auditSignal = 62;
const auditDown = () => {
  const rows = auditH4.slice(0, auditSignal + 3);
  rows[auditSignal] = auditBar(rows[auditSignal].time, 100, 101, 96.5, 97);
  rows[auditSignal + 1] = auditBar(rows[auditSignal + 1].time, 97);
  return rows;
};
const auditAt = (h4, d1, now, chart) => evaluateMagicEdge(magicEdgeBars({h4, d1}, now, chart), now);
const auditWindow = i => {
  const from = brokerTime(auditH4[i].time) + H4;
  return {from, to: from + 1, minStartIndex: 30};
};

test('Sell through TP at open exits at TP even if the same H4 later crosses SL', () => {
  const rows = auditDown();
  const window = auditWindow(auditSignal);
  const [entry] = backtestGoldDual(rows.slice(0, -1), auditBear, window).breakout;
  const tp = entry.entry - 2 * entry.risk;
  const time = rows.at(-1).time;
  const open = tp - 1;
  assert.equal(Number(open.toFixed(3)), 87.286);
  rows[rows.length - 1] = auditBar(time, open, entry.initialStop + 1, open - 1, entry.entry);
  const [closed] = backtestGoldDual(rows, auditBear, window).breakout;
  assert.equal(closed.reason, 'tp');
  assert.equal(closed.exitPrice, tp);
  assert.ok(Math.abs(closed.grossR - 2) < 1e-9);
  const justOpened = auditBar(time, open, open, open);
  assert.equal(auditAt(rows, auditBear, time + 60, {bars: [justOpened], seconds: H4, live: false}).lastEvent.kind, 'target');
  assert.equal(auditAt(rows, auditBear, time + H4).lastEvent.kind, 'target');
});

test('Paper Trade v3 books the same Sell gap at TP without reversing to SL', () => {
  const rows = auditDown();
  const signal = rows[auditSignal];
  const entered = rows[auditSignal + 1];
  const initial = startDualPaper('replay', 'XAUUSD', signal.time, rows, auditBear);
  const opened = advanceDualPaper(initial, rows, auditBear, entered.time + H4);
  const ticket = opened.books.breakout.rounds[0].tickets[0];
  assert.equal(ticket.side, 'short');
  const time = rows.at(-1).time;
  rows[rows.length - 1] = auditBar(time, ticket.target - 1, ticket.stop + 1, ticket.target - 2, ticket.entry);
  const closed = advanceDualPaper(opened, rows, auditBear, time + H4);
  const result = closed.books.breakout.rounds[0].tickets[0];
  assert.equal(result.closePrice, ticket.target);
  assert.ok(Math.abs(result.grossR - 2) < 1e-9);
});

test('a missing scheduled H4 cancels entry in backtest and web reconstruction', () => {
  const rows = auditDown();
  const late = rows[auditSignal + 1].time + auditDay;
  const missing = [...rows.slice(0, auditSignal + 1), auditBar(late, 97)];
  assert.equal(backtestGoldDual(missing, auditBear, auditWindow(auditSignal)).breakout.length, 0);
  const adjacent = [...rows.slice(0, auditSignal + 1), auditBar(rows[auditSignal + 2].time, 97)];
  const plan = auditAt(adjacent, auditBear, adjacent.at(-1).time + H4);
  assert.notEqual(plan.state, 'data');
  assert.equal(plan.lastEvent.kind, 'skip');
  assert.ok(!plan.systemPositions?.some(pos => pos.signalTime === rows[auditSignal].time));
});

test('next H4 skips scheduled weekend and New Year closures in both clock modes', () => {
  for (const [last, next] of [['2020-12-31', '2021-01-04'], ['2025-06-13', '2025-06-16']]) {
    const signal = Date.parse(last + 'T20:00:00Z') / 1000;
    const entry = Date.parse(next + 'T00:00:00Z') / 1000;
    const h4 = Array.from({length: 41}, (_, i) => auditBar(signal - (40 - i) * H4, 100));
    h4[40] = auditBar(signal, 100, 101, 96.5, 97);
    h4.push(auditBar(entry, 97));
    const d1 = Array.from({length: 90}, (_, i) => auditBar(signal + H4 - (90 - i) * auditDay, 200 - i * 0.5));
    for (const clock of ['broker', 'utc']) {
      const time = clock === 'utc' ? brokerTimeToUtc : t => t;
      const convert = rows => rows.map(row => ({...row, time: time(row.time)}));
      const result = backtestGoldDual(convert(h4), convert(d1), {from: signal + H4, to: signal + H4 + 1, minStartIndex: 30, clock});
      assert.equal(result.breakout[0]?.entryTime, time(entry));
    }
  }
});

test('a missing last H4 at day rollover pauses the plan and cannot create a daily candle', () => {
  const day = auditDays[90];
  const dayFinal = brokerTimeToUtc(day * auditDay + 5 * H4);
  const nextOpen = brokerTimeToUtc(auditDays[91] * auditDay);
  const d1 = auditDaily(0.2, 100);
  const complete = auditH4.filter(bar => bar.time <= nextOpen);
  const now = nextOpen + H4;
  const missing = complete.filter(bar => bar.time !== dayFinal);
  for (const nativeDaily of [d1.slice(0, 90), d1]) {
    const collected = magicEdgeBars({h4: missing, d1: nativeDaily}, now);
    if (nativeDaily.length === 90) assert.ok(!collected.d1.some(bar => brokerTime(bar.time) === day * auditDay));
    assert.equal(evaluateMagicEdge(collected, now).state, 'data');
  }
  const restored = magicEdgeBars({h4: complete, d1: d1.slice(0, 90)}, now);
  assert.ok(restored.d1.some(bar => brokerTime(bar.time) === day * auditDay));
  assert.notEqual(evaluateMagicEdge(restored, now).state, 'data');
});
