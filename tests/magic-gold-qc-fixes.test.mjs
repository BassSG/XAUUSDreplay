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
// ISSUE 4: Codex h4-dual prose forbids ANY price numbers (server + client),
// allows H4/EMA20 & rule constants like 30 แท่ง, keeps legacy format intact.
// ============================================================================
test('Issue 4: Codex h4-dual rejects ANY price numbers in prose (server & client), allows rule constants/names, and preserves legacy format', async () => {
  const dualPlan = readPlan({
    strategy: 'h4-dual', state: 'go', regime: 'bull', trigger: 3040, lastClosedAt: formingT, estimate: false, price: 3045,
    options: [
      {id: 'breakout-long', role: 'main', slot: 'breakout', side: 'long', status: 'ready', estimate: false, riskR: 0.5, entry: 3040, stop: 2986.43, trailAtr: 5},
      {id: 'pullback-long', role: 'alt', slot: 'pullback', side: 'long', status: 'wait', estimate: true, riskR: 0.5, entry: 3020, stop: 2966.43, trailAtr: 5, trigger: 3020},
    ],
  });
  assert.match(planInstructions(dualPlan), /ห้าม.*ตัวเลขราคา/, 'dual instructions must forbid price numbers');

  const cleanDualReply = {
    stance: 'play',
    choice: 'breakout-long',
    headline: 'พร้อมเล่น Buy ตามแผนเบรก 30 แท่ง',
    summary: 'D1 ขาขึ้นเหนือ EMA50 และ H4 ปิดยืนยันเบรก 30 แท่งแล้ว ใช้เสี่ยง 0.5R ตัดขาดทุน 2 ATR และเลื่อน SL ตาม 5 ATR',
    reasons: ['แท่ง H4 ปิดผ่านแนวเบรก 30 แท่งในโหมดขาขึ้น', 'โครงสร้างเหนือ EMA20 และ ATR14 สอดคล้องกับแผน'],
    watch: ['ยึดจุดเข้า SL และทางออกจากกฎในการ์ด', 'คุมระยะเสี่ยงไม่ต่ำกว่า 0.15 ATR'],
    caution: 'ห้ามไล่ราคาหากพ้นรอบแท่ง H4 นี้',
  };
  assert.equal(verifyOpinion(JSON.stringify(cleanDualReply), dualPlan).stance, 'play');
  assert.ok(verifyOpinion(mockAnswer(dualPlan), dualPlan));

  const badPriceReplies = [
    {...cleanDualReply, headline: 'เข้า Buy ที่ 2986.43'},
    {...cleanDualReply, summary: 'วาง SL 3040.00 และ TP ที่ 3045.00'},
    {...cleanDualReply, summary: 'เข้า 3,040 และ SL 2,986'},
    {...cleanDualReply, summary: 'เข้าที่ ๓,๐๔๐.๐๐ ได้เลย'},
    {...cleanDualReply, summary: 'เข้า ๓๐๔๐ ตามแผน'},
    {...cleanDualReply, summary: 'โซนราคา 2986-3040 น่าสนใจ'},
    {...cleanDualReply, summary: 'ช่วง 3,030–3,040 รอจังหวะ'},
    {...cleanDualReply, summary: 'ราคาอยู่ระหว่าง 20 ถึง 30'},
    {...cleanDualReply, summary: 'รอผ่าน 3040 ก่อนค่อยเข้า'},
    {...cleanDualReply, summary: 'ตั้งจุดเข้าที่ 30.00'},
    {...cleanDualReply, watch: ['เข้าที่ 50 SL 20']},
  ];
  for (const bad of badPriceReplies) {
    assert.throws(() => verifyOpinion(JSON.stringify(bad), dualPlan), {code: 'unverified_answer'}, `server must reject: ${JSON.stringify(bad)}`);
  }

  // Client-side verification in askGold must ALSO reject price numbers even if a tampered/old server lets them through.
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
        if (p.endsWith('/status')) return new Response(JSON.stringify({service: 'xauusd-tv-codex-helper', version: '0.6.4', mode: 'codex', ready: true, goldStrategies: ['legacy', 'h4-dual'], configuredModelId: codexHelper.REQUIRED_MODEL_ID, configuredEffort: codexHelper.REQUIRED_EFFORT, accountLocked: true, accountVerified: true, authType: codexHelper.REQUIRED_AUTH_TYPE}), {status: 200});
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

test('Issue 4b: h4-dual prose only allows named identifiers or explicitly unit-qualified rule numbers on both sides', () => {
  const plan = readPlan({
    strategy: 'h4-dual', state: 'go', regime: 'bull', votes: 4, trigger: 3040, lastClosedAt: formingT, estimate: false, price: 3045,
    options: [{id: 'breakout-long', role: 'main', slot: 'breakout', side: 'long', status: 'ready', estimate: false,
      riskR: 0.5, entry: 3040, stop: 2986.43, trailAtr: 5, condition: 'c', invalidation: 'i'}],
  });
  const allow = ['H4', 'เหนือ EMA20', 'ใช้ ATR14', 'เบรก 30 แท่ง', 'เลื่อน SL 5 ATR', 'เป้า 2R', 'ขาดทุน -1.5R', 'ข้อมูล 10 ปี'];
  const reject = ['ทะลุ 50', 'ทะลุ ๕๐', 'ที่ ３０４０', 'แนว 30', '3040', '3,040.00', '3040-3050', 'ระดับ 30\u200b40', 'ราคา สามพันสี่สิบ'];
  const reply = summary => ({stance: 'wait', choice: null, headline: 'รอ H4 ปิด', summary, reasons: ['ยึดกฎ'], watch: ['ติดตาม'], caution: 'ไม่ไล่ราคา'});
  for (const text of allow) {
    const value = reply(text);
    assert.equal(verifyOpinion(JSON.stringify(value), plan).summary, text, `server should allow ${JSON.stringify(text)}`);
    assert.equal(codexHelper.verifyDualOpinionText(value, plan), true, `web should allow ${JSON.stringify(text)}`);
  }
  for (const text of reject) {
    const value = reply(text);
    assert.throws(() => verifyOpinion(JSON.stringify(value), plan), {code: 'unverified_answer'}, `server should reject ${JSON.stringify(text)}`);
    assert.equal(codexHelper.verifyDualOpinionText(value, plan), false, `web should reject ${JSON.stringify(text)}`);
  }
});
