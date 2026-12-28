import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {after, afterEach, before, test} from 'node:test';
import 'fake-indexeddb/auto';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {aggregate, brokerTimeToUtc} from '../src/lib/engine.ts';
import {evaluateMagicEdge, magicEdgeBars} from '../src/lib/magic-edge.ts';
import {advanceDualPaper, advancePaper, paperTradingDay, startDualPaper, startPaper} from '../src/lib/paper-trade.ts';
import {verifyOpinion, readPlan, mockAnswer, planInstructions} from '../server/codex-helper/opinion.mjs';
import * as deskHistory from '../src/lib/desk-history.ts';

const H4 = 14400;
const DAY = 86400;
const makeBar = (time, open, high, low, close) => ({time, open, high, low, close, volume: 100});

// Calendar covering 13 May 2026 16:10 ICT (09:10 UTC = 12:10 broker time during summer).
const calendar = [];
for (let d = Date.parse('2025-01-02') / 86400000; calendar.length < 420; d++) {
  if (paperTradingDay(d)) calendar.push(d);
}
const slots = calendar.slice(300).flatMap(d => [0, 4, 8, 12, 16, 20].map(h => brokerTimeToUtc(d * DAY + h * 3600)));
// Find the exact 13 May 2026 16:00 ICT (= 09:00 UTC) H4 slot.
const may13FormingUtc = Date.UTC(2026, 4, 13, 9, 0) / 1000;
const S1 = slots.findIndex(t => t === may13FormingUtc);
assert.ok(S1 > 60, '13 May 2026 16:00 ICT H4 slot must exist in calendar');
const S = S1 - 1;
const formingT = slots[S1];
const may13_1610_ICT = formingT + 10 * 60; // 13 May 2026 16:10 ICT (09:10 UTC)

function buildMay13Fixture(side) {
  const sell = side === 'short';
  const d1 = calendar.map((d, i) => {
    const c = 3000 + (sell ? -i : i) * 0.3;
    return makeBar(brokerTimeToUtc(d * DAY), c, c + 10, c - 10, c);
  });
  const h4 = slots.map(t => makeBar(t, 3000, 3010, 2990, 3000));
  h4[S] = sell
    ? makeBar(slots[S], 3000, 3010, 2960, 2970)
    : makeBar(slots[S], 3000, 3035, 2990, 3030);
  const entry = sell ? 2960 : 3040;
  h4[S1] = makeBar(formingT, entry, entry + 2, entry - 2, entry + (sell ? -1 : 1));
  h4[S1 + 1] = makeBar(slots[S1 + 1], entry + (sell ? -5 : 5), entry + 10, entry - 10, entry);

  // Build 1m sub-bars covering S-1..S1+1 so Replay can step forward/backward without seeing future candles.
  const sub1m = [];
  for (let idx = S - 1; idx <= S1; idx++) {
    const bar = h4[idx];
    for (let m = 0; m < 240; m++) {
      const t = bar.time + m * 60;
      const isSignalLast = idx === S && m === 239;
      const isFormingOpen = idx === S1 && m === 0;
      const isFutureAfter1610 = t >= may13_1610_ICT;
      // Inject extreme future move after 16:10 ICT to verify no future leakage!
      if (isFutureAfter1610) {
        sub1m.push(makeBar(t, entry, entry + 200, entry - 200, sell ? entry + 150 : entry - 150));
      } else if (idx === S1) {
        const px = isFormingOpen ? entry : entry + (sell ? -0.5 : 0.5);
        sub1m.push(makeBar(t, px, px + 1, px - 1, px));
      } else {
        const px = isSignalLast ? bar.close : bar.open;
        sub1m.push(makeBar(t, px, isSignalLast ? bar.high : px + 1, isSignalLast ? bar.low : px - 1, px));
      }
    }
  }
  return {h4, d1, entry, sub1m};
}

// --- React / Vite harness for hook-level Replay TF switching and client-side Codex checks ---
const noop = () => {};
const page = {nodeType: 9, addEventListener: noop, removeEventListener: noop, activeElement: null};
const container = () => ({nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', ownerDocument: page, addEventListener: noop, removeEventListener: noop, textContent: ''});
const makeStore = () => {
  const map = new Map();
  return {getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k)};
};
const originals = new Map();
let vite, React, createRoot, useMagicPlan, codexHelper, historyUi, root;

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
  useMagicPlan = (await vite.ssrLoadModule('/src/lib/use-magic-plan.ts')).useMagicPlan;
  codexHelper = await vite.ssrLoadModule('/src/lib/codex-helper.ts');
  historyUi = await vite.ssrLoadModule('/src/components/chart-analysis-history.tsx');
});
after(async () => {
  await vite?.close();
  for (const [k, d] of originals) {
    if (d) Object.defineProperty(globalThis, k, d);
    else delete globalThis[k];
  }
});
afterEach(async () => {
  if (root) { await React.act(async () => root.unmount()); root = undefined; }
  await codexHelper?.clearPairedVps?.();
});

const act = fn => React.act(async () => { await fn(); });
const tick = (ms = 15) => React.act(() => new Promise(r => setTimeout(r, ms)));

// ============================================================================
// ISSUE 1: Replay TF switch keeps identical status/entry/SL/exit (1m..D1),
// press from H4->D1 and D1->H4, Buy & Sell, forward/backward, honest missing data.
// ============================================================================
test('Issue 1a: Replay 13 May 2026 16:10 ICT keeps identical plan across 1m..D1 whether pressed on H4 or D1 first, Buy & Sell, forward & rewind', async () => {
  for (const side of ['long', 'short']) {
    const fx = buildMay13Fixture(side);
    const revealedAt = at => fx.sub1m.filter(b => b.time + 60 <= at);
    const barsForTf = (tfSec, at) => {
      const rev = revealedAt(at);
      return tfSec === 60 ? rev : aggregate(rev, tfSec, 'eightcap');
    };

    for (const startTf of [H4, DAY]) {
      let currentPlan, setState;
      const initialState = {tf: startTf, now: may13_1610_ICT};
      function Probe() {
        const [st, update] = React.useState(initialState);
        setState = update;
        const bars = barsForTf(st.tf, st.now);
        const sub = revealedAt(st.now);
        const feed = {
          key: 'live-replay', symbol: 'XAUUSD', timeframeSeconds: st.tf, calendar: 'eightcap', active: true,
          subBars: {bars: sub, seconds: 60},
        };
        currentPlan = useMagicPlan(`XAUUSD:${st.tf}:replay:1`, st.now, bars, `XAUUSD:${st.tf}:replay:1`, feed, 'XAUUSD:0:replay:1');
        return null;
      }
      root = createRoot(container());
      await act(() => root.render(React.createElement(Probe)));

      const press = {
        chart: {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'replay', timeframeSeconds: startTf, pricePrecision: 2, asOf: may13_1610_ICT, bars: barsForTf(startTf, may13_1610_ICT), indicators: []},
        bars: barsForTf(startTf, may13_1610_ICT),
        drawings: [],
        loadContext: async (period, snap) => period === '4h'
          ? fx.h4.filter(b => b.time + H4 <= snap.asOf)
          : fx.d1.filter(b => b.time + DAY <= snap.asOf),
      };
      await act(async () => { await currentPlan.start(press); });
      await tick(30);

      const snapshot = () => {
        const m = currentPlan.edge.plan?.main;
        return m && {id: m.id, status: m.status, estimate: m.estimate, entry: m.entry, stop: m.stop, exit: m.exit};
      };
      const first = snapshot();
      assert.ok(first, `${side} startTf=${startTf} must produce main plan`);
      assert.equal(first.status, 'ready', `${side} startTf=${startTf} must be ready`);
      assert.equal(first.estimate, false, `${side} startTf=${startTf} must use real open, not estimate`);
      assert.equal(first.entry, fx.entry, `${side} startTf=${startTf} entry must equal forming open ${fx.entry}`);

      // Switch across every TF (1m, 5m, 15m, 1h, 4h, 1d) at the same Replay timestamp.
      for (const tf of [60, 300, 900, 3600, H4, DAY]) {
        await act(() => setState(s => ({...s, tf})));
        await tick(10);
        assert.deepEqual(snapshot(), first, `${side} startTf=${startTf} switched to tf=${tf} must keep identical plan`);
      }

      // Step forward inside forming bar (16:15 ICT -> hits injected extreme SL in sub1m after 16:10): must reflect across both H4 and D1 identically.
      const forwardAt = may13_1610_ICT + 5 * 60;
      await act(() => setState({tf: DAY, now: forwardAt}));
      await tick(10);
      const forwardD1 = snapshot();
      await act(() => setState({tf: H4, now: forwardAt}));
      await tick(10);
      const forwardH4 = snapshot();
      assert.deepEqual(forwardD1, forwardH4, `${side} forward step must match on D1 and H4`);
      assert.notEqual(forwardH4?.status, 'ready', `${side} forward step after hitting SL must leave ready state`);

      // Rewind back to 16:10 ICT: plan must restore identically on both H4 and D1 (no future leak).
      await act(() => setState({tf: DAY, now: may13_1610_ICT}));
      await tick(10);
      assert.deepEqual(snapshot(), first, `${side} rewind to 16:10 on D1 must restore exact plan`);
      await act(() => setState({tf: H4, now: may13_1610_ICT}));
      await tick(10);
      assert.deepEqual(snapshot(), first, `${side} rewind to 16:10 on H4 must restore exact plan`);

      // Rewind before the press timestamp: plan must disappear (no future plan).
      await act(() => setState({tf: H4, now: may13_1610_ICT - 60}));
      await tick(10);
      assert.equal(currentPlan.edge.view, undefined, `${side} rewinding before press must hide future plan`);

      await act(() => root.unmount());
      root = undefined;
    }
  }
});

test('Issue 1b: when sub-bar source truly lacks forming bar data after entry open, every TF reports data status honestly without guessing entry price', () => {
  for (const side of ['long', 'short']) {
    const fx = buildMay13Fixture(side);
    const source = {h4: fx.h4.filter(b => b.time + H4 <= may13_1610_ICT), d1: fx.d1.filter(b => b.time + DAY <= may13_1610_ICT)};
    const missingFromD1 = evaluateMagicEdge(magicEdgeBars(source, may13_1610_ICT, {bars: fx.d1.filter(b => b.time <= may13_1610_ICT), seconds: DAY, live: false}), may13_1610_ICT);
    const missingFromEmptySub = evaluateMagicEdge(magicEdgeBars(source, may13_1610_ICT, {bars: [fx.h4[S]], seconds: 60, live: false}), may13_1610_ICT);
    assert.equal(missingFromD1?.state, 'data', `${side} coarse D1 chart without sub-bars must report data state, not guess price`);
    assert.equal(missingFromEmptySub?.state, 'data', `${side} empty forming sub-bars must report data state, not guess price`);
    assert.equal(missingFromD1?.main, undefined);
    assert.equal(missingFromEmptySub?.main, undefined);
    assert.equal(missingFromD1?.reason, missingFromEmptySub?.reason);
  }
});

test('Issue 1c: H4 opening price comes from the real H4 open or the exact scheduled first sub-bar, never a later minute', () => {
  for (const side of ['long', 'short']) {
    const fx = buildMay13Fixture(side);
    const source = {h4: fx.h4.filter(b => b.time + H4 <= may13_1610_ICT), d1: fx.d1.filter(b => b.time + DAY <= may13_1610_ICT)};
    const expectedOpen = fx.entry;
    const actualH4Open = makeBar(formingT, expectedOpen, expectedOpen + 300, expectedOpen - 300, expectedOpen + 250);
    const past = makeBar(formingT - 60, expectedOpen, expectedOpen + 1, expectedOpen - 1, expectedOpen);
    const later = makeBar(formingT + 60, expectedOpen + (side === 'long' ? 8 : -8), expectedOpen + 11, expectedOpen - 11, expectedOpen + (side === 'long' ? 9 : -9));
    const h4Source = {...source, h4: [...source.h4, actualH4Open]};

    // The actual H4 high/low/close are intentionally extreme and must never leak into Replay.
    const withH4 = magicEdgeBars(h4Source, may13_1610_ICT, {bars: [past, later], seconds: 60, live: false});
    assert.equal(withH4.forming?.time, formingT, `${side} should retain the actual H4 timestamp`);
    assert.equal(withH4.forming?.open, expectedOpen, `${side} should use actual H4 open, not the later M1 open`);
    assert.equal(withH4.forming?.high, later.high, `${side} must use only closed sub-bar highs, not future H4 high`);
    assert.equal(withH4.forming?.low, later.low, `${side} must use only closed sub-bar lows, not future H4 low`);
    assert.equal(withH4.forming?.close, later.close, `${side} must use only closed sub-bar closes, not future H4 close`);

    // Without an actual H4 candle, a sequence beginning at 16:01 is a gap, not a new H4 open.
    const missing = magicEdgeBars(source, may13_1610_ICT, {bars: [past, later], seconds: 60, live: false});
    assert.equal(missing.forming, undefined, `${side} must not aggregate a late first sub-bar`);
    assert.equal(missing.missingForming, true, `${side} must expose missing forming data`);
    const assessment = evaluateMagicEdge(missing, may13_1610_ICT);
    assert.equal(assessment?.state, 'data', `${side} must not guess the entry price`);
  }
});

// ============================================================================
// ISSUE 2: History records the exact Gold Dual plan shown on the card.
// ============================================================================
test('Issue 2: Gold history saves main+alt (side/status/entry/SL/exit), both-open, feed-drop, no fake TP on Buy Trail, and keeps legacy records readable', () => {
  assert.equal(typeof deskHistory.buildGoldHistoryEntry, 'function', 'buildGoldHistoryEntry must be exported from desk-history.ts');
  const buttonSource = readFileSync(fileURLToPath(new URL('../src/components/chart-analysis-button.tsx', import.meta.url)), 'utf8');
  assert.match(buttonSource, /buildGoldHistoryEntry/, 'chart-analysis-button must record gold plan directly in rememberPress');

  const fxSell = buildMay13Fixture('short');
  const sellPlan = evaluateMagicEdge(
    magicEdgeBars({h4: fxSell.h4.filter(b => b.time + H4 <= may13_1610_ICT), d1: fxSell.d1.filter(b => b.time + DAY <= may13_1610_ICT)}, may13_1610_ICT,
      {bars: fxSell.sub1m.filter(b => b.time + 60 <= may13_1610_ICT), seconds: 60, live: false}),
    may13_1610_ICT,
  );
  const sampleChart = {mode: 'replay', symbol: 'XAUUSD', timeframeSeconds: H4, calendar: 'eightcap', asOf: may13_1610_ICT, pricePrecision: 2, bars: fxSell.h4.slice(S - 5, S + 1), indicators: []};
  const sellEntry = deskHistory.buildGoldHistoryEntry(sellPlan, sampleChart);
  assert.equal(sellEntry.snapshot.goldPlan?.main?.side, 'short');
  assert.equal(sellEntry.snapshot.goldPlan?.main?.entry, sellPlan.main.entry);
  assert.equal(sellEntry.snapshot.goldPlan?.main?.stop, sellPlan.main.stop);
  assert.equal(sellEntry.snapshot.goldPlan?.main?.exitKind, 'tp');
  assert.equal(sellEntry.snapshot.goldPlan?.main?.target, sellPlan.main.exit.target);
  assert.equal(sellEntry.snapshot.goldPlan?.alt?.side, sellPlan.alt.side);
  assert.equal(sellEntry.snapshot.goldPlan?.alt?.entry, sellPlan.alt.entry);

  // Buy Trail must NEVER invent a fake target in goldPlan, chart.lines, or summary text.
  const fxBuy = buildMay13Fixture('long');
  const buyPlan = evaluateMagicEdge(
    magicEdgeBars({h4: fxBuy.h4.filter(b => b.time + H4 <= may13_1610_ICT), d1: fxBuy.d1.filter(b => b.time + DAY <= may13_1610_ICT)}, may13_1610_ICT,
      {bars: fxBuy.sub1m.filter(b => b.time + 60 <= may13_1610_ICT), seconds: 60, live: false}),
    may13_1610_ICT,
  );
  const buyEntry = deskHistory.buildGoldHistoryEntry(buyPlan, sampleChart);
  assert.equal(buyEntry.snapshot.goldPlan?.main?.side, 'long');
  assert.equal(buyEntry.snapshot.goldPlan?.main?.exitKind, 'trail');
  assert.equal(buyEntry.snapshot.goldPlan?.main?.target, undefined, 'Buy Trail history must never have fake target');
  assert.equal(buyEntry.snapshot.chart.lines.some(l => l.kind === 'target'), false, 'Buy Trail history lines must never draw fake TP');
  const buyRecord = {
    version: 1, id: 'gold-buy-1', ordinal: 1,
    context: {mode: 'replay', symbol: 'XAUUSD', timeframeSeconds: H4, datasetKey: 'test', calendar: 'eightcap'},
    contextKey: deskHistory.deskHistoryContextKey({mode: 'replay', symbol: 'XAUUSD', timeframeSeconds: H4, datasetKey: 'test', calendar: 'eightcap'}),
    anchorBarTime: slots[S], asOf: may13_1610_ICT, clickedAt: may13_1610_ICT * 1000, savedAt: may13_1610_ICT * 1000,
    ...buyEntry,
  };
  assert.equal(deskHistory.parseDeskHistoryStore([buyRecord]).records.length, 1);
  const buySummary = historyUi.historyLevelSummary(buyRecord);
  assert.match(buySummary, /3,040\.00/);
  assert.doesNotMatch(buySummary, /TP1|ออกที่เป้า/);

  // Both slots open systemPositions: recorded cleanly with both positions and no fabricated entry plan.
  const bothOpenPlan = {
    ...buyPlan, state: 'open', main: undefined, alt: undefined, options: [], levels: undefined,
    nextPlanCondition: 'ทั้ง 2 ช่องมีไม้จำลองของระบบเปิดอยู่',
    systemPositions: [
      {id: 'b', slot: 'breakout', kind: 'breakout', label: 'เบรก 30 แท่ง Buy', side: 'long', riskR: 0.5, entry: 3040, stop: 2990, initialStop: 2990, exit: {kind: 'trail', trailAtr: 5}, invalidation: 'SL', signalTime: slots[S], openedAt: formingT},
      {id: 'p', slot: 'pullback', kind: 'pullback', label: 'ย่อ EMA20 Buy', side: 'long', riskR: 0.5, entry: 3020, stop: 2970, initialStop: 2970, exit: {kind: 'trail', trailAtr: 5}, invalidation: 'SL', signalTime: slots[S], openedAt: formingT},
    ],
  };
  const bothEntry = deskHistory.buildGoldHistoryEntry(bothOpenPlan, sampleChart);
  assert.equal(bothEntry.snapshot.goldPlan?.state, 'open');
  assert.equal(bothEntry.snapshot.goldPlan?.systemPositions.length, 2);
  assert.equal(bothEntry.snapshot.goldPlan?.main, undefined);

  // Feed drop (undefined / state === 'data'): recorded cleanly without crashing.
  const dropEntry = deskHistory.buildGoldHistoryEntry(undefined, sampleChart);
  assert.equal(dropEntry.snapshot.goldPlan?.state, 'data');
  assert.equal(dropEntry.snapshot.status, 'NO-TRADE');
});

// ============================================================================
// ISSUE 3: Paper Trade stops showing entry preview once entry bar hits SL/TP,
// matches card for Buy & Sell and both channels, no double-count on close, v2 works.
// ============================================================================
test('Issue 3: Paper Trade clears preview when entry bar hits SL or TP (Buy/Sell, breakout/pullback), matches card, no double-count on close, v2 preserved', () => {
  for (const side of ['long', 'short']) {
    const sell = side === 'short';
    const fx = buildMay13Fixture(side);
    const started = startDualPaper('replay', 'XAUUSD', slots[S - 1] + H4, fx.h4, fx.d1);
    const pendingState = advanceDualPaper(started, fx.h4, fx.d1, slots[S] + H4);
    assert.ok(pendingState.books.breakout.pending, `${side} breakout should be pending after signal bar`);
    const stop = pendingState.books.breakout.pending.stop;
    const risk = (sell ? -1 : 1) * (fx.entry - stop);

    // 1. Entry bar hits SL before closing.
    const slBar = makeBar(formingT, fx.entry, sell ? stop + 5 : fx.entry + 1, sell ? fx.entry - 1 : stop - 5, fx.entry);
    const h4Sl = fx.h4.map(b => b.time === formingT ? slBar : b);
    const midSl = advanceDualPaper(pendingState, h4Sl, fx.d1, may13_1610_ICT);
    const entryMinutes = bar => Array.from({length: 10}, (_, minute) => makeBar(
      bar.time + minute * 60,
      minute === 0 ? bar.open : bar.close,
      minute === 0 ? bar.high : bar.close,
      minute === 1 ? bar.low : bar.close,
      bar.close,
    ));
    const cardSl = evaluateMagicEdge(magicEdgeBars({h4: h4Sl, d1: fx.d1}, may13_1610_ICT, {bars: entryMinutes(slBar), seconds: 60, live: false}), may13_1610_ICT);

    assert.equal(cardSl.main?.status === 'ready' && cardSl.main?.slot === 'breakout', false, `${side} card must drop stopped entry`);
    assert.equal(midSl.books.breakout.preview, undefined, `${side} paper trade must NOT keep preview after entry bar hits SL`);
    assert.equal(midSl.books.breakout.previewOutcome?.kind, 'stop', `${side} paper trade must report stop outcome matching card`);

    // When the bar closes, ticket is recorded ONCE (never double-counted).
    const closedSl = advanceDualPaper(midSl, h4Sl, fx.d1, formingT + H4);
    const directSl = advanceDualPaper(pendingState, h4Sl, fx.d1, formingT + H4);
    assert.equal(closedSl.books.breakout.rounds.length, 1);
    assert.equal(closedSl.books.breakout.rounds[0].tickets.length, 1);
    assert.equal(closedSl.books.breakout.previewOutcome, undefined);
    assert.deepEqual(closedSl.books.breakout, directSl.books.breakout, `${side} closing after previewOutcome must match direct close with zero double-counting`);

    // 2. Sell entry bar hits TP 2R before closing.
    if (sell) {
      const tp = fx.entry - 2 * risk;
      const tpBar = makeBar(formingT, fx.entry, fx.entry + 1, tp - 5, tp);
      const h4Tp = fx.h4.map(b => b.time === formingT ? tpBar : b);
      const midTp = advanceDualPaper(pendingState, h4Tp, fx.d1, may13_1610_ICT);
      assert.equal(midTp.books.breakout.preview, undefined, 'Sell paper trade must NOT keep preview after entry bar hits TP 2R');
      assert.equal(midTp.books.breakout.previewOutcome?.kind, 'tp');
      const closedTp = advanceDualPaper(midTp, h4Tp, fx.d1, formingT + H4);
      const directTp = advanceDualPaper(pendingState, h4Tp, fx.d1, formingT + H4);
      assert.deepEqual(closedTp.books.breakout, directTp.books.breakout);
    }

    // 3. Pullback slot also clears preview when entry bar hits SL.
    const pbH4 = slots.map(t => makeBar(t, 3000, 3010, 2990, 3000));
    if (!sell) {
      pbH4[S - 12] = makeBar(slots[S - 12], 3000, 3080, 2990, 3000);
      pbH4[S - 2] = makeBar(slots[S - 2], 2995, 3000, 2970, 2990);
      pbH4[S - 1] = makeBar(slots[S - 1], 2990, 3002, 2985, 2995);
      pbH4[S] = makeBar(slots[S], 2996, 3018, 2994, 3015);
    } else {
      pbH4[S - 12] = makeBar(slots[S - 12], 3000, 3010, 2920, 3000);
      pbH4[S - 2] = makeBar(slots[S - 2], 3005, 3030, 3000, 3010);
      pbH4[S - 1] = makeBar(slots[S - 1], 3010, 3015, 2998, 3005);
      pbH4[S] = makeBar(slots[S], 3004, 3006, 2982, 2985);
    }
    const pbPending = advanceDualPaper(startDualPaper('replay', 'XAUUSD', slots[S - 1] + H4, pbH4, fx.d1), pbH4, fx.d1, slots[S] + H4);
    assert.ok(pbPending.books.pullback.pending, `${side} pullback should be pending`);
    const pbStop = pbPending.books.pullback.pending.stop;
    const pbEntry = sell ? 2984 : 3016;
    const pbSlBar = makeBar(formingT, pbEntry, sell ? pbStop + 5 : pbEntry + 1, sell ? pbEntry - 1 : pbStop - 5, pbEntry);
    const pbH4Sl = pbH4.map(b => b.time === formingT ? pbSlBar : b);
    const pbMid = advanceDualPaper(pbPending, pbH4Sl, fx.d1, may13_1610_ICT);
    assert.equal(pbMid.books.pullback.preview, undefined, `${side} pullback must clear preview after SL`);
    assert.equal(pbMid.books.pullback.previewOutcome?.kind, 'stop');
    const pbClosed = advanceDualPaper(pbMid, pbH4Sl, fx.d1, formingT + H4);
    const pbDirect = advanceDualPaper(pbPending, pbH4Sl, fx.d1, formingT + H4);
    assert.deepEqual(pbClosed.books.pullback, pbDirect.books.pullback);
  }

  // Legacy v2 Paper Trade still opens and advances cleanly.
  const fx = buildMay13Fixture('long');
  const v2 = startPaper('replay', 'XAUUSD', slots[S - 1] + H4, fx.h4, fx.d1);
  assert.equal(v2.version, 2);
  assert.equal(advancePaper(v2, fx.h4, fx.d1, slots[S] + H4).version, 2);
});

// ============================================================================
// ISSUE 4: Codex h4-dual forbids ALL free prose (closed enums only, server + client),
// while preserving legacy format intact.
// ============================================================================
test('Issue 4: Codex h4-dual rejects ANY free prose/price text (server & client), accepts closed enums, and preserves legacy format', async () => {
  const dualPlan = readPlan({
    strategy: 'h4-dual', state: 'go', regime: 'bull', trigger: 3040, lastClosedAt: formingT, estimate: false, price: 3045,
    options: [
      {id: 'breakout-long', role: 'main', slot: 'breakout', side: 'long', status: 'ready', estimate: false, riskR: 0.5, entry: 3040, stop: 2986.43, trailAtr: 5},
      {id: 'pullback-long', role: 'alt', slot: 'pullback', side: 'long', status: 'wait', estimate: true, riskR: 0.5, entry: 3020, stop: 2966.43, trailAtr: 5, trigger: 3020},
    ],
  });
  assert.match(planInstructions(dualPlan), /ห้ามพิมพ์ข้อความอิสระ/, 'dual instructions must forbid free prose');

  const cleanDualReply = {
    stance: 'play',
    choice: 'breakout-long',
    reasons: ['d1_bull', 'signal_ready_buy'],
    watch: ['follow_card_levels', 'trail_exit_5atr'],
    caution: 'no_chase_after_open',
  };
  assert.equal(verifyOpinion(JSON.stringify(cleanDualReply), dualPlan).stance, 'play');
  assert.ok(verifyOpinion(mockAnswer(dualPlan), dualPlan));

  const badPriceReplies = [
    {...cleanDualReply, headline: 'เข้า Buy ที่ 2986.43'},
    {...cleanDualReply, summary: 'วาง SL 3040.00 และ TP ที่ 3045.00'},
    {...cleanDualReply, reasons: ['เข้า 3,040 และ SL 2,986']},
    {...cleanDualReply, reasons: ['เข้าที่ ๓,๐๔๐.๐๐ ได้เลย']},
    {...cleanDualReply, reasons: ['เข้า Buy ที่ พันเอ็ดดอลลาร์']},
    {...cleanDualReply, reasons: ['เข้า Buy ที่ three thousand forty ดอลลาร์']},
    {...cleanDualReply, watch: ['เข้าที่ 50 SL 20']},
    {...cleanDualReply, caution: 'ช่วง 3,030–3,040 รอจังหวะ'},
  ];
  for (const bad of badPriceReplies) {
    assert.throws(() => verifyOpinion(JSON.stringify(bad), dualPlan), {code: 'unverified_answer'}, `server must reject: ${JSON.stringify(bad)}`);
  }

  // Client-side verification in askGold must ALSO reject free prose/extra fields even if a tampered server lets them through.
  const realFetch = globalThis.fetch;
  try {
    const VPS = 'https://vps-box.tailnet.ts.net:8444';
    const baseHeaders = {
      model: 'Sol 6.2 High', modelId: codexHelper.REQUIRED_MODEL_ID, effort: codexHelper.REQUIRED_EFFORT,
      modelVerified: true, verificationSource: 'codex_app_server',
      authType: codexHelper.REQUIRED_AUTH_TYPE, accountLocked: true, accountVerified: true, requestId: 'XAU-AABB1122', mock: false,
    };
    const mockFetch = opinion => {
      globalThis.fetch = async url => {
        const p = new URL(url).pathname;
        if (p.endsWith('/pair')) return new Response(JSON.stringify({ok: true, deviceId: 'dev_11223344', label: 'Test', configuredModelId: codexHelper.REQUIRED_MODEL_ID, configuredEffort: codexHelper.REQUIRED_EFFORT}), {status: 200});
        if (p.endsWith('/status')) return new Response(JSON.stringify({service: 'xauusd-tv-codex-helper', version: '0.6.5', mode: 'codex', ready: true, goldStrategies: ['legacy', 'h4-dual', 'h4-dual-codes'], configuredModelId: codexHelper.REQUIRED_MODEL_ID, configuredEffort: codexHelper.REQUIRED_EFFORT, accountLocked: true, accountVerified: true, authType: codexHelper.REQUIRED_AUTH_TYPE}), {status: 200});
        return new Response(JSON.stringify({...baseHeaders, opinion}), {status: 200});
      };
    };
    mockFetch(cleanDualReply);
    await codexHelper.pairVps(VPS, 'ABCDE-12345');
    const clientPayload = {
      strategy: 'h4-dual', state: 'go', regime: 'bull', votes: 4, trigger: 3040, lastClosedAt: formingT, estimate: false, price: 3045,
      options: [
        {id: 'breakout-long', role: 'main', slot: 'breakout', side: 'long', status: 'ready', estimate: false, riskR: 0.5, entry: 3040, stop: 2986.43, trailAtr: 5, condition: 'c', invalidation: 'i'},
      ],
    };
    const okClient = await codexHelper.askGold(clientPayload);
    assert.equal(okClient.value.choice, 'breakout-long');

    for (const bad of badPriceReplies) {
      mockFetch(bad);
      await assert.rejects(codexHelper.askGold(clientPayload), {code: 'unverified_answer'}, `client must reject: ${JSON.stringify(bad)}`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }

  // Legacy plan format must remain untouched and still allow known rule prices.
  const legacyPlan = readPlan({state: 'wait', votes: 3, trigger: 2000, lastClosedAt: formingT, estimate: true, levels: {entry: 2000, stop: 1980, target: 2040}});
  const legacyGood = {headline: 'รอ H4 ปิดเหนือ 2000', summary: 'D1 ขึ้น 3/4 ข้อ ยังต้องรอ', reasons: ['เทรนด์ยังขึ้น'], watch: ['H4 ปิดเหนือ 2,000.00'], caution: 'ถ้าหลุด 1980 แผนจบ'};
  assert.equal(verifyOpinion(JSON.stringify(legacyGood), legacyPlan).headline, legacyGood.headline);
});

test('Issue 4b: legacy numeric prose filter is removed for h4-dual and no free text passes either side', () => {
  assert.equal('verifyDualOpinionText' in codexHelper, false, 'unused h4-dual numeric prose filter must be removed from web helper');
});

// ============================================================================
// ROUND 4 ISSUE 1: Exhaustive H4 boundary sweep (Live/Replay, 1m..D1, Buy/Sell,
// H4 on-time/lag-1/lag-2, missing first/mid/last minute, before/at/after H4 close,
// daily break, weekend reopen, and Spring/Fall DST transitions).
// ============================================================================
test('Round 4 Issue 1: H4 open sweep matches full-data answer or reports data/wait across Live/Replay, 1m..D1, Buy/Sell, H4 lag, gaps, breaks, weekends, and DST', () => {
  const buildCalendarDays = (startIso, count) => {
    const days = [];
    for (let d = Date.parse(startIso) / 86400000; days.length < count; d++) {
      if (paperTradingDay(d)) days.push(d);
    }
    return days;
  };
  const slotOpen = (slotTime) => {
    const b = brokerTimeToUtc(Math.floor(slotTime)); // unused helper guard
    return b;
  };
  void slotOpen;

  const makeScenario = ({startIso, count, targetPredicate, side}) => {
    const sell = side === 'short';
    const days = buildCalendarDays(startIso, count);
    const s = days.slice(300).flatMap(d => [0, 4, 8, 12, 16, 20].map(h => ({
      day: d,
      hour: h,
      time: brokerTimeToUtc(d * DAY + h * 3600),
      openAt: brokerTimeToUtc(d * DAY + (h === 0 ? 3600 : h * 3600)),
      closeAt: brokerTimeToUtc(d * DAY + (h + 4) * 3600),
    })));
    const idx = s.findIndex((item, i) => i > 80 && i + 3 < s.length && targetPredicate(item, s[i - 1], s[i + 1]));
    assert.ok(idx > 80, `scenario target not found for ${startIso}`);
    const d1 = days.map((d, i) => {
      const c = 3000 + (sell ? -i : i) * 0.3;
      return makeBar(brokerTimeToUtc(d * DAY), c, c + 10, c - 10, c);
    });
    const h4 = s.map(item => makeBar(item.time, 3000, 3010, 2990, 3000));
    const entry = sell ? 2960 : 3040;
    h4[idx] = sell
      ? makeBar(s[idx].time, 3000, 3010, 2960, 2970)
      : makeBar(s[idx].time, 3000, 3035, 2990, 3030);
    h4[idx + 1] = makeBar(s[idx + 1].time, entry, entry + 2, entry - 2, entry + (sell ? -0.5 : 0.5));
    h4[idx + 2] = makeBar(s[idx + 2].time, entry + (sell ? -4 : 4), entry + 6, entry - 6, entry + (sell ? -3 : 3));

    const minutesForSlot = (i) => {
      const slot = s[i];
      const bar = h4[i];
      const mins = [];
      for (let t = slot.openAt; t < slot.closeAt; t += 60) {
        const isFirst = t === slot.openAt;
        const isLast = t === slot.closeAt - 60;
        const px = isFirst ? bar.open : bar.close;
        mins.push(makeBar(t, px, isFirst ? bar.high : Math.max(px, bar.close), isFirst ? bar.low : Math.min(px, bar.close), isLast ? bar.close : px));
      }
      return mins;
    };
    const allMins = [...minutesForSlot(idx - 2), ...minutesForSlot(idx - 1), ...minutesForSlot(idx), ...minutesForSlot(idx + 1), ...minutesForSlot(idx + 2)];
    return {s, idx, h4, d1, entry, allMins, minutesForSlot};
  };

  const snapPlan = (plan) => plan && {
    state: plan.state,
    main: plan.main && {
      id: plan.main.id,
      status: plan.main.status,
      estimate: plan.main.estimate,
      entry: plan.main.entry,
      stop: plan.main.stop,
      exit: plan.main.exit,
      validUntil: plan.main.validUntil,
    },
  };

  const assertMatchOrSafeWait = (got, ref, label) => {
    assert.ok(got, `${label}: plan must not be undefined`);
    if (got.state === 'data') return;
    if (got.main?.status === 'wait' || (got.main?.status === 'ready' && got.main?.estimate === true)) return;
    assert.deepEqual(got, ref, `${label}: actionable entry/SL/TP/validUntil must exactly match full-data reference`);
  };

  const scenarios = [
    // Normal intraday slot (12:00 signal -> 16:00 forming)
    {name: 'normal-intraday', startIso: '2025-01-02', count: 420, targetPredicate: (cur) => cur.hour === 12},
    // Daily break reopen: signal on 20:00 -> forming on 00:00 (opens 01:00..04:00)
    {name: 'daily-break-forming', startIso: '2025-01-02', count: 420, targetPredicate: (cur, _p, next) => cur.hour === 20 && next.hour === 0 && next.day === cur.day + 1},
    // After first H4 post-break closes: signal on 00:00 (180 mins 01:00..04:00) -> forming on 04:00
    {name: 'after-daily-break-close', startIso: '2025-01-02', count: 420, targetPredicate: (cur, prev) => cur.hour === 0 && prev.hour === 20 && cur.day === prev.day + 1},
    // Weekend reopen: Friday 20:00 signal -> Monday 00:00 forming (opens 01:00)
    {name: 'weekend-reopen', startIso: '2025-01-02', count: 420, targetPredicate: (cur, _p, next) => cur.hour === 20 && next.day - cur.day >= 3},
    // Spring DST transition (March 2026: Friday Mar 6 winter -> Monday Mar 9 summer)
    {name: 'dst-spring', startIso: '2024-11-01', count: 420, targetPredicate: (cur, _p, next) => {
      const d1 = new Date(cur.day * DAY * 1000), d2 = new Date(next.day * DAY * 1000);
      return cur.hour === 20 && d1.getUTCMonth() === 2 && d2.getUTCMonth() === 2 && d2.getUTCDate() - d1.getUTCDate() >= 3 && d2.getUTCDate() >= 8 && d2.getUTCDate() <= 14;
    }},
    // Fall DST transition (November 2026: Friday Oct 30 summer -> Monday Nov 2 winter)
    {name: 'dst-fall', startIso: '2025-07-01', count: 420, targetPredicate: (cur, _p, next) => {
      const d1 = new Date(cur.day * DAY * 1000), d2 = new Date(next.day * DAY * 1000);
      return cur.hour === 20 && d1.getUTCMonth() === 9 && d2.getUTCMonth() === 10 && d2.getUTCDate() <= 7;
    }},
  ];

  for (const sc of scenarios) {
    for (const side of ['long', 'short']) {
      const fx = makeScenario({...sc, side});
      const sigSlot = fx.s[fx.idx];
      const formSlot = fx.s[fx.idx + 1];
      const afterOpenNow = formSlot.openAt + 120; // 2 minutes after market open of forming H4

      // Full-data ground truth (on-time H4 + full M1).
      const fullSource = {h4: fx.h4.slice(0, fx.idx + 1), d1: fx.d1};
      const fullMinsUntilNow = fx.allMins.filter(b => b.time + 60 <= afterOpenNow);
      const refPlan = snapPlan(evaluateMagicEdge(
        magicEdgeBars(fullSource, afterOpenNow, {bars: fullMinsUntilNow, seconds: 60, live: false, settled: afterOpenNow}),
        afterOpenNow,
      ));
      assert.equal(refPlan?.state, 'go', `${sc.name}/${side}: full data must be go, never data`);
      assert.equal(refPlan?.main?.entry, fx.entry, `${sc.name}/${side}: full data entry must be ${fx.entry}`);
      assert.equal(refPlan?.main?.estimate, false);
      assert.equal(refPlan?.main?.validUntil, formSlot.closeAt);

      // Sweep Live & Replay, H4 lag 0/1/2, complete sub-bars across 1m..D1.
      for (const live of [true, false]) {
        for (const lag of [0, 1, 2]) {
          const laggedSource = {h4: fx.h4.slice(0, fx.idx + 1 - lag), d1: fx.d1};
          for (const sec of [60, 300, 900, 3600, H4, DAY]) {
            const now = sec < H4 ? Math.max(afterOpenNow, formSlot.openAt + sec) : afterOpenNow;
            const visibleMins = fx.allMins.filter(b => b.time + 60 <= now);
            const tfBars = sec === 60 ? visibleMins : sec === DAY ? fx.d1.filter(b => b.time + DAY <= now) : aggregate(visibleMins, sec, 'eightcap');
            const chart = {bars: tfBars, seconds: sec, live, settled: now};
            const got = snapPlan(evaluateMagicEdge(magicEdgeBars(laggedSource, now, chart), now));
            const label = `${sc.name}/${side}/live=${live}/lag=${lag}/sec=${sec}`;
            if (sec < H4) {
              // Complete sub-bars of any TF < H4 MUST reconstruct lagged H4 and match full-data exactly (never become data!).
              assert.deepEqual(got, refPlan, `${label}: complete sub-bars must match full-data exactly`);
            } else if (lag === 0 && sec === H4) {
              // Direct H4 bar with no lag: check match or safe data/wait.
              assertMatchOrSafeWait(got, refPlan, label);
            } else {
              assertMatchOrSafeWait(got, refPlan, label);
            }
          }
        }

        // Gap tests on 1m: missing first / middle / last minute of the lagged closed H4 or forming H4.
        const lagged1 = {h4: fx.h4.slice(0, fx.idx), d1: fx.d1};
        const sigMins = fx.minutesForSlot(fx.idx);
        const formMins = fx.minutesForSlot(fx.idx + 1).filter(b => b.time + 60 <= afterOpenNow);
        const gapCases = [
          ['lag1-missing-first-closed', [...sigMins.slice(1), ...formMins]],
          ['lag1-missing-mid-closed', [...sigMins.filter((_, i) => i !== Math.floor(sigMins.length / 2)), ...formMins]],
          ['lag1-missing-last-closed', [...sigMins.slice(0, -1), ...formMins]],
          ['lag1-missing-first-forming', [...sigMins, ...formMins.slice(1)]],
          ['ontime-missing-first-forming', [...sigMins, ...formMins.slice(1)]],
        ];
        for (const [gapName, bars] of gapCases) {
          const src = gapName.startsWith('ontime-') ? fullSource : lagged1;
          const got = snapPlan(evaluateMagicEdge(magicEdgeBars(src, afterOpenNow, {bars, seconds: 60, live, settled: afterOpenNow}), afterOpenNow));
          assert.equal(got?.state, 'data', `${sc.name}/${side}/live=${live}/${gapName}: gap must report data, never wrong price`);
        }

        // Before / at / after H4 close boundary around sigSlot.closeAt.
        const beforeClose = sigSlot.closeAt - 60;
        const atClose = sigSlot.closeAt;
        const beforePlan = snapPlan(evaluateMagicEdge(magicEdgeBars(lagged1, beforeClose, {bars: fx.allMins.filter(b => b.time + 60 <= beforeClose), seconds: 60, live, settled: beforeClose}), beforeClose));
        assert.notEqual(beforePlan?.main?.entry, fx.entry, `${sc.name}/${side}/live=${live}: before H4 close must not leak next entry`);
        const atClosePlan = snapPlan(evaluateMagicEdge(magicEdgeBars(lagged1, atClose, {bars: fx.allMins.filter(b => b.time + 60 <= atClose), seconds: 60, live, settled: atClose}), atClose));
        assertMatchOrSafeWait(atClosePlan, refPlan, `${sc.name}/${side}/live=${live}/at-close`);
        assert.notEqual(atClosePlan?.state, 'data', `${sc.name}/${side}/live=${live}/at-close: complete bars at close must not become data`);
      }

      // Live settled guard: if settled < sigSlot.closeAt and no bar after sigSlot.closeAt, lagged signal bar must stay unsettled.
      const unsettled = magicEdgeBars({h4: fx.h4.slice(0, fx.idx), d1: fx.d1}, sigSlot.closeAt + 30, {
        bars: fx.allMins.filter(b => b.time < sigSlot.closeAt),
        seconds: 60,
        live: true,
        settled: sigSlot.closeAt - 60,
      });
      assert.equal(unsettled.h4.at(-1)?.time, fx.s[fx.idx - 1].time, `${sc.name}/${side}: unsettled Live H4 must not close prematurely`);

      // Future HLC injection on direct forming H4 must never leak into Replay.
      const poisonedH4 = [...fullSource.h4, makeBar(formSlot.time, fx.entry, fx.entry + 500, fx.entry - 500, fx.entry + 400)];
      const cleanForming = magicEdgeBars({...fullSource, h4: [...fullSource.h4, makeBar(formSlot.time, fx.entry, fx.entry + 5, fx.entry - 5, fx.entry)]}, afterOpenNow, {bars: fx.allMins.filter(b => b.time + 60 <= afterOpenNow).filter(b => b.time !== formSlot.openAt), seconds: 60, live: false});
      const poisonedForming = magicEdgeBars({...fullSource, h4: poisonedH4}, afterOpenNow, {bars: fx.allMins.filter(b => b.time + 60 <= afterOpenNow).filter(b => b.time !== formSlot.openAt), seconds: 60, live: false});
      assert.deepEqual(poisonedForming.forming, cleanForming.forming, `${sc.name}/${side}: direct forming H4 must supply only time/open`);
    }
  }
});

// ============================================================================
// ROUND 4 ISSUE 2: Codex h4-dual uses closed enums only (no free prose,
// no extra fields, plan-consistency enforcement on both sides, web Thai rendering,
// old-format notice while keeping rule plan visible, legacy & zone untouched).
// ============================================================================
test('Round 4 Issue 2: Codex h4-dual accepts only closed enum codes matching the plan, rejects ALL free prose/extra fields on server & web, renders Thai on web, and flags old helper', async () => {
  const bullReadyPlan = readPlan({
    strategy: 'h4-dual', state: 'go', regime: 'bull', trigger: 3040, lastClosedAt: formingT, estimate: false, price: 3045,
    options: [
      {id: 'breakout-long', role: 'main', slot: 'breakout', side: 'long', status: 'ready', estimate: false, riskR: 0.5, entry: 3040, stop: 2986.43, trailAtr: 5},
      {id: 'pullback-long', role: 'alt', slot: 'pullback', side: 'long', status: 'wait', estimate: true, riskR: 0.5, entry: 3020, stop: 2966.43, trailAtr: 5, trigger: 3020},
    ],
  });
  const bearWaitPlan = readPlan({
    strategy: 'h4-dual', state: 'wait', regime: 'bear-confirmed', trigger: 2960, lastClosedAt: formingT, estimate: true, price: 2980,
    options: [
      {id: 'breakout-short', role: 'main', slot: 'breakout', side: 'short', status: 'wait', estimate: true, riskR: 0.25, entry: 2960, stop: 3014.29, target: 2851.43, trigger: 2960},
      {id: 'reversal-long', role: 'alt', slot: 'breakout', side: 'long', status: 'wait', estimate: true, riskR: 0.25, entry: 3040, stop: 2985.71, trailAtr: 5, trigger: 3040},
    ],
  });

  // Valid closed-enum response (NO headline, NO summary, NO free text).
  const validBullPlay = {
    stance: 'play',
    choice: 'breakout-long',
    reasons: ['d1_bull', 'signal_ready_buy'],
    watch: ['follow_card_levels', 'trail_exit_5atr'],
    caution: 'no_chase_after_open',
  };
  const verifiedServer = verifyOpinion(JSON.stringify(validBullPlay), bullReadyPlan);
  assert.deepEqual(verifiedServer, validBullPlay);
  assert.equal('headline' in verifiedServer, false, 'h4-dual server reply must not contain free-text headline');
  assert.equal('summary' in verifiedServer, false, 'h4-dual server reply must not contain free-text summary');

  // Mock answer must also return closed enums only.
  const mocked = verifyOpinion(mockAnswer(bullReadyPlan), bullReadyPlan);
  assert.equal('headline' in mocked, false);
  assert.equal('summary' in mocked, false);

  // Reject ALL free prose, extra fields, unknown codes, duplicate codes, and plan-contradicting codes!
  const invalidReplies = [
    // Old prose format / extra fields
    {...validBullPlay, headline: 'เข้า Buy ได้'},
    {...validBullPlay, summary: 'เข้า Buy ที่ พันเอ็ดดอลลาร์'},
    {...validBullPlay, extra: 'anything'},
    // Free prose inside code slots
    {...validBullPlay, reasons: ['เข้า Buy ที่ พันเอ็ดดอลลาร์']},
    {...validBullPlay, reasons: ['เข้า Buy ที่ three thousand forty ดอลลาร์']},
    {...validBullPlay, watch: ['รอแท่ง H4 ปิดทะลุกรอบ 30 แท่ง']},
    {...validBullPlay, caution: 'ห้ามไล่ราคา'},
    // Duplicate codes
    {...validBullPlay, reasons: ['d1_bull', 'd1_bull']},
    // Plan contradictions: bear/sell/both-open codes on bull plan
    {...validBullPlay, reasons: ['d1_bear_confirmed']},
    {...validBullPlay, reasons: ['sell_unproven_history']},
    {...validBullPlay, watch: ['fixed_tp_2r']},
    {...validBullPlay, caution: 'sell_10y_unproven'},
    {...validBullPlay, reasons: ['both_slots_system_open']},
    // Play on wait option
    {...validBullPlay, stance: 'play', choice: 'pullback-long'},
  ];
  for (const bad of invalidReplies) {
    assert.throws(() => verifyOpinion(JSON.stringify(bad), bullReadyPlan), {code: 'unverified_answer'}, `server must reject ${JSON.stringify(bad)}`);
  }

  // Client-side: askGold enforces identical closed-enum + plan-consistency checks, and formats Thai copy on web.
  assert.equal(typeof codexHelper.formatDualCodexOpinion, 'function', 'formatDualCodexOpinion must exist to map codes to web-authored Thai text');
  const realFetch = globalThis.fetch;
  try {
    const VPS = 'https://vps-box.tailnet.ts.net:8444';
    const baseHeaders = {
      model: 'Sol 6.2 High', modelId: codexHelper.REQUIRED_MODEL_ID, effort: codexHelper.REQUIRED_EFFORT,
      modelVerified: true, verificationSource: 'codex_app_server',
      authType: codexHelper.REQUIRED_AUTH_TYPE, accountLocked: true, accountVerified: true, requestId: 'XAU-AABB1122', mock: false,
    };
    const setMock = (opinion, statusOverride = {}) => {
      globalThis.fetch = async url => {
        const p = new URL(url).pathname;
        if (p.endsWith('/pair')) return new Response(JSON.stringify({ok: true, deviceId: 'dev_11223344', label: 'Test', configuredModelId: codexHelper.REQUIRED_MODEL_ID, configuredEffort: codexHelper.REQUIRED_EFFORT}), {status: 200});
        if (p.endsWith('/status')) return new Response(JSON.stringify({
          service: 'xauusd-tv-codex-helper', version: '0.6.5', mode: 'codex', ready: true,
          goldStrategies: ['legacy', 'h4-dual', 'h4-dual-codes'],
          configuredModelId: codexHelper.REQUIRED_MODEL_ID, configuredEffort: codexHelper.REQUIRED_EFFORT,
          accountLocked: true, accountVerified: true, authType: codexHelper.REQUIRED_AUTH_TYPE,
          ...statusOverride,
        }), {status: 200});
        return new Response(JSON.stringify({...baseHeaders, opinion}), {status: 200});
      };
    };
    setMock(validBullPlay);
    await codexHelper.pairVps(VPS, 'ABCDE-12345');

    const clientPlan = {
      strategy: 'h4-dual', state: 'go', regime: 'bull', votes: 4, trigger: 3040, lastClosedAt: formingT, estimate: false, price: 3045,
      options: [
        {id: 'breakout-long', role: 'main', slot: 'breakout', side: 'long', status: 'ready', estimate: false, riskR: 0.5, entry: 3040, stop: 2986.43, trailAtr: 5, condition: 'c', invalidation: 'i'},
        {id: 'pullback-long', role: 'alt', slot: 'pullback', side: 'long', status: 'wait', estimate: true, riskR: 0.5, entry: 3020, stop: 2966.43, trailAtr: 5, trigger: 3020, condition: 'c', invalidation: 'i'},
      ],
    };
    const ok = await codexHelper.askGold(clientPlan);
    assert.deepEqual(ok.value, validBullPlay);

    // Web maps codes into web-authored Thai sentences.
    const rendered = codexHelper.formatDualCodexOpinion(ok.value, {
      options: [{id: 'breakout-long', label: 'เบรก 30 แท่ง Buy', side: 'long', status: 'ready'}],
      regime: 'bull',
    });
    assert.match(rendered.headline, /เบรก 30 แท่ง Buy/);
    assert.ok(rendered.reasons.length === 2 && rendered.reasons.every(r => /[\u0E00-\u0E7F]/.test(r)));
    assert.ok(rendered.watch.length === 2 && rendered.watch.every(w => /[\u0E00-\u0E7F]/.test(w)));
    assert.ok(/[\u0E00-\u0E7F]/.test(rendered.caution));

    for (const bad of invalidReplies) {
      setMock(bad);
      await assert.rejects(codexHelper.askGold(clientPlan), {code: 'unverified_answer'}, `web must reject ${JSON.stringify(bad)}`);
    }

    // Old helper (0.6.4 without h4-dual-codes) must report vps_outdated (must update helper).
    setMock(validBullPlay, {version: '0.6.4', goldStrategies: ['legacy', 'h4-dual']});
    await assert.rejects(codexHelper.askGold(clientPlan), err => err.code === 'vps_outdated' && /อัปเดตตัวช่วย|รุ่นเก่า/.test(err.message));

    // Bear wait plan with valid Sell codes passes.
    const validBearWait = {
      stance: 'wait',
      choice: 'breakout-short',
      reasons: ['d1_bear_confirmed', 'waiting_breakout_sell', 'sell_unproven_history'],
      watch: ['wait_h4_close_sell', 'fixed_tp_2r'],
      caution: 'sell_10y_unproven',
    };
    assert.deepEqual(verifyOpinion(JSON.stringify(validBearWait), bearWaitPlan), validBearWait);
  } finally {
    globalThis.fetch = realFetch;
  }
});
