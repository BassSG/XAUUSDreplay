import test from 'node:test';
import assert from 'node:assert/strict';
import {brokerTimeToUtc} from '../src/lib/engine.ts';
import {paperTradingDay} from '../src/lib/paper-trade.ts';
import {evaluateMagicEdge, magicEdgeBars, nextH4Slot} from '../src/lib/magic-edge.ts';
import {
  DEFAULT_GOLD_LOT_SETTINGS,
  GOLD_BROKER_SPEC_NOTE,
  GOLD_CLOSE_MISSING_NOTE,
  GOLD_LEG_STATS,
  GOLD_LEG_STATS_ROWS,
  GOLD_LOT_STORAGE_KEY,
  GOLD_NO_CHASE_HELD_NOTE,
  GOLD_TOO_CLOSE_HELD_NOTE,
  GOLD_PRACTICE_HEADING,
  GOLD_TREND_BUY_REALITY_NOTE,
  calculateGoldLot,
  clearGoldLotSettings,
  evaluateMagicRealUse,
  followWindowUntil,
  formatGoldCopyTicket,
  formatThaiShortDateTime,
  goldLegSideTag,
  goldPracticeStatusLabel,
  isGoldPractice,
  isGoldPracticeLeg,
  readGoldLotSettings,
  writeGoldLotSettings,
} from '../src/lib/magic-real-use.ts';
import {magicEdgeWhen, magicWhenText} from '../src/lib/magic-when.ts';
import {goldScene} from '../src/lib/magic-chart-layout.ts';
import {formatDualCodexOpinion, goldQuestion} from '../src/lib/codex-helper.ts';
import {buildGoldHistoryEntry} from '../src/lib/desk-history.ts';

const H4 = 14400;
const DAY = 86400;
const price2 = v => v.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const iso = t => new Date(t * 1000).toISOString().slice(0, 16) + 'Z';

// Synthetic broker trading calendar (no bars.json committed).
const calendar = [];
for (let day = Date.parse('2025-01-02') / 86400000; calendar.length < 430; day++) {
  if (paperTradingDay(day)) calendar.push(day);
}
const slots = calendar.slice(300).flatMap(day => [0, 4, 8, 12, 16, 20].map(h => brokerTimeToUtc(day * DAY + h * 3600)));
const makeD1 = (step = 0.2, start = 3000) => calendar.map((day, i) => {
  const c = start + i * step;
  return {time: brokerTimeToUtc(day * DAY), open: c, high: c + 5, low: c - 5, close: c};
});
const makeFlatH4 = (price = 3200) => slots.map(time => ({time, open: price, high: price + 8, low: price - 8, close: price}));
const S = 300;
const closeAt = i => slots[i] + H4;

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: k => map.has(k) ? map.get(k) : null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
    _map: map,
  };
}

function makeBullBreakoutPlan(extraBars = 0, d1Override) {
  const h4 = makeFlatH4(3200);
  const d1 = d1Override ?? makeD1(0.5, 3000);
  // Keep 5-bar low strictly above EMA20 on S and keep S+k closes below prior high so pullback stays flat while only breakout opens.
  for (let i = S - 4; i <= S; i++) {
    h4[i] = {...h4[i], open: 3206, high: i === S ? 3240 : 3208, low: 3205, close: i === S ? 3228 : 3206};
  }
  for (let k = 1; k <= extraBars; k++) {
    const px = 3228;
    h4[S + k] = {...h4[S + k], open: px, high: 3236, low: 3226, close: 3232};
  }
  const idx = S + extraBars;
  const now = closeAt(idx);
  const known = magicEdgeBars({h4: h4.slice(0, idx + 1), d1}, now);
  return {plan: evaluateMagicEdge(known, now), known, now, h4, d1};
}

// ============================================================================
// 1. barsSinceOpen from simulateSlotLive without altering prior outputs
// ============================================================================
test('MagicEdgeSystemPosition exposes exact barsSinceOpen (1 after open bar closes, 2, 3...) without altering rule outputs', () => {
  const b1 = makeBullBreakoutPlan(1); // S+1 opened & closed -> barsSinceOpen = 1
  assert.equal(b1.plan.systemPositions.length, 1);
  assert.equal(b1.plan.systemPositions[0].slot, 'breakout');
  assert.equal(b1.plan.systemPositions[0].openedAt, slots[S + 1]);
  assert.equal(b1.plan.systemPositions[0].barsSinceOpen, 1);

  const b2 = makeBullBreakoutPlan(2); // S+2 closed -> barsSinceOpen = 2
  assert.equal(b2.plan.systemPositions[0].barsSinceOpen, 2);

  const b3 = makeBullBreakoutPlan(3); // S+3 closed -> barsSinceOpen = 3
  assert.equal(b3.plan.systemPositions[0].barsSinceOpen, 3);
});

// ============================================================================
// 2. Rules 1..6 + 2 slots ready together + D1 flip down while holding Buy
// ============================================================================
test('Rule 1: missing plan or state=data shows pause message, no held list, and NEVER shows close-missing warning', () => {
  for (const plan of [undefined, {state: 'data', reason: 'รอแท่ง H4 ล่าสุด', options: []}]) {
    const view = evaluateMagicRealUse({plan, price: 3500, quoteStatus: 'live', marketOpen: true, mode: 'live', now: closeAt(S)});
    assert.equal(view.newTrade.rule, 1);
    assert.equal(view.newTrade.badge, 'พัก');
    assert.equal(view.newTrade.message, 'ข้อมูลไม่ครบ อย่าเพิ่งเปิดหรือปิดไม้ตามการ์ด');
    assert.deepEqual(view.heldPositions, []);
    assert.equal(view.closeMissingNote, undefined, 'Rule 1 must never show close-missing sentence');
    assert.equal(view.d1Distance, undefined);
  }
});

test('Rule 2 & Rule 3: fresh ready Buy, followable Buy (barsSinceOpen <= 2), waiting-next-open ready (Rule 3), and 2 slots actionable together', () => {
  // Rule 3: signal just closed, forming bar not opened yet (estimate: true) -> no ticket, no lot.
  const r3 = makeBullBreakoutPlan(0);
  const view3 = evaluateMagicRealUse({
    plan: r3.plan, price: 3228, quoteStatus: 'live', marketOpen: true, mode: 'live', now: r3.now,
    lotSettings: {unitUsd: 200},
  });
  assert.equal(view3.newTrade.rule, 3);
  assert.equal(view3.newTrade.badge, 'เข้า Buy ได้');
  assert.match(view3.newTrade.message, /แท่ง 4 ชม\. ถัดไปเปิด/);
  assert.equal(view3.newTrade.entries.length, 0);
  assert.equal(view3.newTrade.pendingOpenEntries.length, 1);
  assert.equal(view3.slots.breakout.show, 'รอเปิดแท่ง');

  // Rule 2: followable Buy with barsSinceOpen = 2 -> actionable, lot calculated, copy ticket generated.
  const r2 = makeBullBreakoutPlan(2);
  const view2 = evaluateMagicRealUse({
    plan: r2.plan, price: 3236, quoteStatus: 'live', marketOpen: true, mode: 'live', now: r2.now,
    lotSettings: {unitUsd: 200},
  });
  assert.equal(view2.newTrade.rule, 2);
  assert.equal(view2.newTrade.badge, 'เข้า Buy ได้');
  assert.equal(view2.newTrade.entries.length, 1);
  assert.equal(view2.newTrade.entries[0].show, 'ตามได้');
  assert.equal(view2.newTrade.entries[0].canCopyTicket, true);
  assert.match(view2.newTrade.entries[0].ticketText, /^XAUUSD Buy ราคาตลาด ≈ /);
  assert.equal(view2.slots.breakout.show, 'ตามได้');
  assert.equal(view2.heldPositions.length, 1);
  assert.equal(view2.heldPositions[0].followStatus, 'followable');
  assert.equal(view2.closeMissingNote, GOLD_CLOSE_MISSING_NOTE);

  // Two slots actionable at the same time: separate ticket per slot, each 0.5 unit.
  const twoReadyPlan = {
    ...r2.plan,
    state: 'go',
    options: [
      {
        id: 'pullback-long', role: 'main', slot: 'pullback', kind: 'pullback', label: 'ย่อ EMA20 Buy',
        side: 'long', status: 'ready', estimate: false, riskR: 0.5,
        entry: 3235, stop: 3200, initialStop: 3200, exit: {kind: 'trail', trailAtr: 5},
        condition: 'c', invalidation: 'i', signalTime: slots[S + 1], openedAt: slots[S + 2], validUntil: slots[S + 2] + H4,
      },
    ],
    systemPositions: [r2.plan.systemPositions[0]],
  };
  const viewTwo = evaluateMagicRealUse({
    plan: twoReadyPlan, price: 3250, quoteStatus: 'live', marketOpen: true, mode: 'live', now: r2.now,
    lotSettings: {unitUsd: 500},
  });
  assert.equal(viewTwo.newTrade.rule, 2);
  assert.equal(viewTwo.newTrade.entries.length, 2);
  assert.deepEqual(viewTwo.newTrade.entries.map(e => e.slot), ['breakout', 'pullback']);
  assert.ok(viewTwo.newTrade.entries.every(e => e.riskR === 0.5 && e.canCopyTicket && e.ticketText));
});

test('Price too close to SL (<= 0.15 ATR): slot counts as not enterable; free other slot -> Rule 4, both occupied -> Rule 5', () => {
  const b2 = makeBullBreakoutPlan(2);
  const pos = b2.plan.systemPositions[0];
  const minDist = 0.15 * b2.plan.h4Atr14;
  const exactEdgePrice = pos.stop + minDist; // distance === 0.15 ATR -> must be rejected (requires strictly > 0.15 ATR)

  // Pullback is waiting (free) -> Rule 4 ("รอ Buy").
  const viewRule4 = evaluateMagicRealUse({
    plan: b2.plan, price: exactEdgePrice, quoteStatus: 'live', marketOpen: true, mode: 'live', now: b2.now,
    lotSettings: {unitUsd: 500},
  });
  assert.equal(viewRule4.newTrade.rule, 4);
  assert.equal(viewRule4.newTrade.badge, 'รอ Buy');
  assert.equal(viewRule4.newTrade.entries.length, 0);
  assert.equal(viewRule4.newTrade.tooCloseSlots.length, 1);
  assert.equal(viewRule4.slots.breakout.show, 'ชิด SL');
  assert.equal(viewRule4.heldPositions[0].followStatus, 'too_close_sl');

  // Both slots occupied (pullback expired, breakout within window but too close to SL) -> Rule 5 ("ยังไม่เปิดไม้ใหม่").
  const bothOccupied = {
    ...b2.plan,
    state: 'open',
    main: undefined,
    alt: undefined,
    options: [],
    systemPositions: [
      pos,
      {...pos, id: 'pullback-pullback-long', slot: 'pullback', kind: 'pullback', label: 'ย่อ EMA20 Buy', barsSinceOpen: 5},
    ],
  };
  const viewRule5 = evaluateMagicRealUse({
    plan: bothOccupied, price: pos.stop + minDist * 0.5, quoteStatus: 'live', marketOpen: true, mode: 'live', now: b2.now,
    lotSettings: {unitUsd: 500},
  });
  assert.equal(viewRule5.newTrade.rule, 5);
  assert.equal(viewRule5.newTrade.badge, 'ยังไม่เปิดไม้ใหม่');
  assert.equal(viewRule5.newTrade.entries.length, 0);
  assert.equal(viewRule5.newTrade.tooCloseSlots.length, 1);

  // Fresh ready signal (barsSinceOpen = 0) with price <= stop + 0.15 ATR is also blocked.
  const readyPlan = {
    ...b2.plan,
    state: 'go',
    systemPositions: [],
    options: [
      {
        id: 'breakout-long', role: 'main', slot: 'breakout', kind: 'breakout', label: 'เบรก 30 แท่ง Buy',
        side: 'long', status: 'ready', estimate: false, riskR: 0.5,
        entry: 3230, stop: 3200, initialStop: 3200, exit: {kind: 'trail', trailAtr: 5},
        condition: 'c', invalidation: 'i', signalTime: slots[S], openedAt: slots[S + 1], validUntil: slots[S + 1] + H4,
      },
      {
        id: 'pullback-long', role: 'alt', slot: 'pullback', kind: 'pullback', label: 'ย่อ EMA20 Buy',
        side: 'long', status: 'wait', estimate: true, riskR: 0.5,
        entry: 3220, stop: 3190, initialStop: 3190, exit: {kind: 'trail', trailAtr: 5},
        trigger: 3220, triggerDir: 'above', condition: 'c', invalidation: 'i', signalTime: slots[S],
      },
    ],
  };
  const viewReadyTooClose = evaluateMagicRealUse({
    plan: readyPlan, price: 3200 + minDist * 0.9, quoteStatus: 'live', marketOpen: true, mode: 'live', now: b2.now,
    lotSettings: {unitUsd: 500},
  });
  assert.equal(viewReadyTooClose.newTrade.rule, 4);
  assert.equal(viewReadyTooClose.newTrade.entries.length, 0);
  assert.equal(viewReadyTooClose.slots.breakout.show, 'ชิด SL');
});

test('Quote not live, market closed, unset unitUsd, and Replay mode: still show SL/plan but hide lot & forbid copy ticket', () => {
  const b2 = makeBullBreakoutPlan(2);
  const cases = [
    ['stale quote', {quoteStatus: 'stale', marketOpen: true, mode: 'live', lotSettings: {unitUsd: 500}}, 'quote_not_live', /ราคายังไม่สด/],
    ['market closed', {quoteStatus: 'closed', marketOpen: false, mode: 'live', lotSettings: {unitUsd: 500}}, 'market_closed', /ตลาดปิด/],
    ['live quote but marketOpen=false', {quoteStatus: 'live', marketOpen: false, mode: 'live', lotSettings: {unitUsd: 500}}, 'market_closed', /ตลาดปิด/],
    ['unset unitUsd', {quoteStatus: 'live', marketOpen: true, mode: 'live', lotSettings: {unitUsd: null}}, 'unset', /กรอกเงินที่ยอมเสีย/],
    ['replay mode', {quoteStatus: 'live', marketOpen: true, mode: 'replay', lotSettings: {unitUsd: 500}}, 'replay', /Replay/],
  ];
  for (const [name, overrides, expectedLotState, pattern] of cases) {
    const view = evaluateMagicRealUse({plan: b2.plan, price: 3236, now: b2.now, ...overrides});
    assert.equal(view.newTrade.rule, 2, name);
    assert.equal(view.newTrade.entries.length, 1, name);
    const entry = view.newTrade.entries[0];
    assert.ok(entry.stop > 0, `${name}: SL must still be shown`);
    assert.equal(entry.lot, undefined, `${name}: lot must not be shown`);
    assert.equal(entry.lotState, expectedLotState, name);
    assert.equal(entry.canCopyTicket, false, `${name}: must not allow copy ticket`);
    assert.equal(entry.ticketText, undefined, `${name}: must not emit ticketText`);
    assert.match(entry.lotNotice, pattern, name);
    if (overrides.mode === 'replay') {
      assert.equal(view.newTrade.tone, 'practice');
      assert.match(view.newTrade.badge, /ซ้อม/);
    }
  }
});

test('D1 flips down while a Trend Buy is still open: Rule 6 on newTrade + held Trend Buy still shown with SL + practice legs folded', () => {
  const b2 = makeBullBreakoutPlan(2);
  const flippedPlan = {
    ...b2.plan,
    regime: 'bear-confirmed',
    trendUp: false,
    bearConfirmed: true,
    d1Close: 3180,
    d1Ema50: 3260,
    options: [
      {
        id: 'pullback-short', role: 'main', slot: 'pullback', kind: 'pullback', label: 'เด้ง EMA20 Sell',
        side: 'short', status: 'wait', estimate: true, riskR: 0.25,
        entry: 3170, stop: 3220, initialStop: 3220, exit: {kind: 'tp', rr: 2, target: 3070},
        trigger: 3170, triggerDir: 'below', condition: 'c', invalidation: 'i',
      },
    ],
  };

  // Price below D1 EMA50.
  const below = evaluateMagicRealUse({
    plan: flippedPlan, price: 3190, quoteStatus: 'live', marketOpen: true, mode: 'live', now: b2.now,
    lotSettings: {unitUsd: 500},
  });
  assert.equal(below.newTrade.rule, 6);
  assert.equal(below.newTrade.badge, 'ยังไม่มีไม้เงินจริง');
  assert.equal(below.newTrade.entries.length, 0);
  assert.equal(below.d1Distance.needD1CloseAbove, 3260);
  assert.equal(below.d1Distance.aboveLine, false);
  assert.equal(below.d1Distance.fromPrice, 70);
  assert.equal(below.d1Distance.percent, 2.2);
  assert.match(below.newTrade.message, /3,260\.00/);
  assert.match(below.newTrade.message, /\$70\.00/);
  assert.match(below.newTrade.message, /2\.2%/);
  assert.equal(below.heldPositions.length, 1, 'held Trend Buy must still show even after D1 flips down');
  assert.equal(below.heldPositions[0].stop, Number(b2.plan.systemPositions[0].stop.toFixed(2)));
  assert.equal(below.heldPositions[0].followStatus, 'trend_down');
  assert.equal(below.heldPositions[0].noChaseNote, GOLD_NO_CHASE_HELD_NOTE);
  assert.equal(below.closeMissingNote, GOLD_CLOSE_MISSING_NOTE);
  assert.equal(below.practice.heading, GOLD_PRACTICE_HEADING);
  assert.equal(below.practice.options.length, 1);
  assert.match(below.practice.options[0].sideTag, /ซ้อม/);

  // Live price already above D1 EMA50 while closed D1 is still below -> says wait for D1 close confirmation.
  const above = evaluateMagicRealUse({
    plan: flippedPlan, price: 3275, quoteStatus: 'live', marketOpen: true, mode: 'live', now: b2.now,
  });
  assert.equal(above.newTrade.rule, 6);
  assert.equal(above.d1Distance.aboveLine, true);
  assert.match(above.newTrade.message, /รอ D1 ปิดยืนยัน/);
});

// ============================================================================
// 3. Lot sizing: unit too small, 1 oz contract, 0.1 step, copy ticket 4 lines
// ============================================================================
test('Lot calculation: default 100 oz, unit too small (skip + needUnit), 1 oz contract, 0.1 lot step, and exact SPEC ticket format', () => {
  // Matches SPEC example: 7 Jan 2026 09:00 Thai, price 4465.53, SL 4416.82, unit $200.
  const ex2 = calculateGoldLot(4465.53 - 4416.82, {unitUsd: 200});
  assert.equal(ex2.status, 'ok');
  assert.equal(ex2.lot, 0.02);
  assert.equal(ex2.lotText, '0.02');
  assert.equal(ex2.risk, 97.42);

  const ticket = formatGoldCopyTicket({
    price: 4465.53,
    stop: 4416.82,
    lotText: ex2.lotText,
    risk: ex2.risk,
    untilThai: formatThaiShortDateTime(Date.parse('2026-01-07T06:00:00Z') / 1000),
  });
  assert.equal(ticket, [
    'XAUUSD Buy ราคาตลาด ≈ 4,465.53',
    'SL 4,416.82 · ไม่มี TP',
    '0.02 lot · เสี่ยงจริง $97.42',
    'ใช้ได้ถึง 7 ม.ค. 13:00 น. หลังจากนี้ไม่ไล่ตาม',
  ].join('\n'));

  // Unit too small -> skip + needUnit = min * contract * distance / 0.5
  const small = calculateGoldLot(5157.13 - 4979.42, {unitUsd: 200});
  assert.equal(small.status, 'skip');
  assert.equal(small.needUnit, 355.42);
  assert.match(small.message, /ข้ามไม้นี้/);

  // 1 oz contract (contractSize = 1) with default 0.01 step.
  const oneOz = calculateGoldLot(50, {unitUsd: 200, contractSize: 1, minLot: 0.01, lotStep: 0.01});
  assert.equal(oneOz.status, 'ok');
  assert.equal(oneOz.lot, 2);
  assert.equal(oneOz.lotText, '2.00');
  assert.equal(oneOz.risk, 100);

  // 0.1 lot step & 0.1 minLot.
  const step01 = calculateGoldLot(40, {unitUsd: 500, contractSize: 10, minLot: 0.1, lotStep: 0.1});
  assert.equal(step01.status, 'ok');
  assert.equal(step01.lot, 0.6); // floor_0.1(250 / 400 = 0.625) = 0.6
  assert.equal(step01.lotText, '0.6');
  assert.equal(step01.risk, 240);

  // 0.1 minLot skip check.
  const step01Skip = calculateGoldLot(40, {unitUsd: 50, contractSize: 10, minLot: 0.1, lotStep: 0.1});
  assert.equal(step01Skip.status, 'skip');
  assert.equal(step01Skip.needUnit, 80); // 0.1 * 10 * 40 / 0.5 = 80
});

// ============================================================================
// 4. followWindowUntil across weekend, holidays (New Year, Good Friday, Christmas), and DST 14 Mar 2027
// ============================================================================
test('followWindowUntil uses nextH4Slot calendar across weekend, holidays, and 14 Mar 2027 DST switch', () => {
  // Weekend: Fri 22 Aug 2025 20:00 broker (17:00Z, summer) -> Mon 25 Aug 00:00 & 04:00 broker -> close 05:00Z (12:00 Thai).
  const friAug = brokerTimeToUtc(Date.UTC(2025, 7, 22, 20, 0) / 1000);
  const untilAug = followWindowUntil(friAug);
  assert.equal(iso(untilAug), '2025-08-25T05:00Z');
  assert.equal(formatThaiShortDateTime(untilAug), '25 ส.ค. 12:00 น.');

  // New Year holiday (Fri 1 Jan 2027 closed): Thu 31 Dec 2026 20:00 broker -> skips Fri/Sat/Sun -> Mon 4 Jan 2027 00:00 & 04:00 broker -> close 08:00 broker = 06:00Z (13:00 Thai).
  const nyEve = brokerTimeToUtc(Date.UTC(2026, 11, 31, 20, 0) / 1000);
  const untilNy = followWindowUntil(nyEve);
  assert.equal(iso(untilNy), '2027-01-04T06:00Z');
  assert.equal(formatThaiShortDateTime(untilNy), '4 ม.ค. 13:00 น.');

  // Christmas holiday (Fri 25 Dec 2026 closed): Thu 24 Dec 2026 20:00 broker -> Mon 28 Dec 2026 08:00 broker = 06:00Z.
  const xmasEve = brokerTimeToUtc(Date.UTC(2026, 11, 24, 20, 0) / 1000);
  assert.equal(iso(followWindowUntil(xmasEve)), '2026-12-28T06:00Z');

  // Good Friday 2026 (Fri 3 Apr 2026 closed): Thu 2 Apr 2026 20:00 broker (summer UTC+3) -> Mon 6 Apr 2026 08:00 broker = 05:00Z.
  const beforeGoodFri = brokerTimeToUtc(Date.UTC(2026, 3, 2, 20, 0) / 1000);
  assert.equal(iso(followWindowUntil(beforeGoodFri)), '2026-04-06T05:00Z');

  // Spring DST 14 Mar 2027 (second Sunday of March 2027: winter UTC+2 -> summer UTC+3):
  // Fri 12 Mar 2027 20:00 broker (18:00Z winter) -> Mon 15 Mar 2027 00:00 & 04:00 broker (summer UTC+3) -> close 08:00 broker = 05:00Z (12:00 Thai, 1h earlier than winter!).
  const friBeforeDst2027 = brokerTimeToUtc(Date.UTC(2027, 2, 12, 20, 0) / 1000);
  assert.equal(iso(friBeforeDst2027), '2027-03-12T18:00Z');
  const dstSlot1 = nextH4Slot(friBeforeDst2027);
  assert.equal(iso(dstSlot1.time), '2027-03-14T21:00Z');
  assert.equal(iso(dstSlot1.close), '2027-03-15T01:00Z');
  const untilDst2027 = followWindowUntil(friBeforeDst2027);
  assert.equal(iso(untilDst2027), '2027-03-15T05:00Z');
  assert.equal(formatThaiShortDateTime(untilDst2027), '15 มี.ค. 12:00 น.');

  // Also test Fri 12 Mar 2027 16:00 broker (14:00Z): bar1 = Fri 20:00 (winter), bar2 = Mon 00:00 (summer, closes 01:00Z = 08:00 Thai).
  const fri16BeforeDst2027 = brokerTimeToUtc(Date.UTC(2027, 2, 12, 16, 0) / 1000);
  assert.equal(iso(followWindowUntil(fri16BeforeDst2027)), '2027-03-15T01:00Z');
  assert.equal(formatThaiShortDateTime(followWindowUntil(fri16BeforeDst2027)), '15 มี.ค. 08:00 น.');
});

// ============================================================================
// 5. Local-only lot settings & verified per-leg stats constants
// ============================================================================
test('Lot settings persist locally with unset default (never guessed) and leg stats match SPEC/legs.json', () => {
  const storage = makeMemoryStorage();
  assert.deepEqual(readGoldLotSettings(storage), DEFAULT_GOLD_LOT_SETTINGS);
  assert.equal(readGoldLotSettings(storage).unitUsd, null);
  assert.equal(GOLD_BROKER_SPEC_NOTE, 'เช็กในหน้า Specification ของโบรก');

  assert.equal(writeGoldLotSettings({unitUsd: 250, contractSize: 10, minLot: 0.1, lotStep: 0.1}, storage), true);
  assert.ok(storage._map.has(GOLD_LOT_STORAGE_KEY));
  assert.deepEqual(readGoldLotSettings(storage), {unitUsd: 250, contractSize: 10, minLot: 0.1, lotStep: 0.1});

  assert.equal(clearGoldLotSettings(storage), true);
  assert.deepEqual(readGoldLotSettings(storage), DEFAULT_GOLD_LOT_SETTINGS);

  assert.equal(GOLD_LEG_STATS_ROWS.length, 3);
  assert.equal(GOLD_LEG_STATS.trendBuy.trades, 615);
  assert.equal(GOLD_LEG_STATS.trendBuy.netR, 165);
  assert.equal(GOLD_LEG_STATS.trendBuy.pf, 1.87);
  assert.equal(GOLD_LEG_STATS.trendBuy.ddR, 11);
  assert.equal(GOLD_LEG_STATS.sell.trades, 595);
  assert.equal(GOLD_LEG_STATS.sell.netR, -10.5);
  assert.equal(GOLD_LEG_STATS.reversalBuy.trades, 157);
  assert.equal(GOLD_LEG_STATS.reversalBuy.netR, -5.5);
  assert.match(GOLD_TREND_BUY_REALITY_NOTE, /แพ้ราว 2 ใน 3 ไม้/);
  assert.match(GOLD_TREND_BUY_REALITY_NOTE, /14 ไม้/);
  assert.match(GOLD_TREND_BUY_REALITY_NOTE, /87 เดือน/);
});

// ============================================================================
// 6. Shared practice classifier & aligned copy across magic-when, magic-chart-layout, codex-helper, desk-history
// ============================================================================
test('Practice classifier and copy stay consistent across magic-when, magic-chart-layout, codex-helper, and desk-history', () => {
  const trendBuyOpt = {id: 'breakout-long', slot: 'breakout', kind: 'breakout', side: 'long', status: 'ready'};
  const sellOpt = {id: 'breakout-short', slot: 'breakout', kind: 'breakout', side: 'short', status: 'ready'};
  const revOpt = {id: 'reversal-long', slot: 'breakout', kind: 'reversal', side: 'long', status: 'ready'};

  assert.equal(isGoldPracticeLeg(trendBuyOpt), false);
  assert.equal(isGoldPracticeLeg(sellOpt), true);
  assert.equal(isGoldPracticeLeg(revOpt), true);
  assert.equal(isGoldPractice(trendBuyOpt, 'replay'), true);
  assert.equal(goldLegSideTag(sellOpt), 'Sell (ซ้อม)');
  assert.equal(goldLegSideTag(revOpt), 'Buy กลับตัว (ซ้อม)');
  assert.equal(goldPracticeStatusLabel(sellOpt, 'ready'), 'ซ้อมได้');
  assert.equal(goldPracticeStatusLabel(revOpt, 'ready'), 'ซ้อมได้');
  assert.equal(goldPracticeStatusLabel(trendBuyOpt, 'ready', 'live'), 'เข้า Buy ได้');
  assert.equal(goldPracticeStatusLabel(trendBuyOpt, 'ready', 'replay'), 'ซ้อมได้');

  const openedAt = brokerTimeToUtc(Date.UTC(2026, 7, 6, 4, 0) / 1000);
  const bearReadyPlan = {
    state: 'go', regime: 'bear-confirmed', trendUp: false, bearConfirmed: true,
    d1Close: 3600, d1Ema20: 3650, d1Ema50: 3800, h4Close: 3560, h4Ema20: 3600, h4Atr14: 25,
    high30: 3700, low30: 3568, trigger: 3568, lastClosedAt: openedAt, estimate: false,
    main: {
      id: 'breakout-short', role: 'main', slot: 'breakout', kind: 'breakout', label: 'เบรกหลุด 30 แท่ง Sell',
      side: 'short', status: 'ready', estimate: false, riskR: 0.25,
      entry: 3565, stop: 3615, initialStop: 3615, exit: {kind: 'tp', rr: 2, target: 3465},
      condition: 'c', invalidation: 'i', signalTime: openedAt - H4, openedAt, validUntil: openedAt + H4,
    },
    alt: {
      id: 'reversal-long', role: 'alt', slot: 'breakout', kind: 'reversal', label: 'กลับตัว Buy (เบรก 30 แท่ง)',
      side: 'long', status: 'wait', estimate: true, riskR: 0.25,
      entry: 3700, stop: 3650, initialStop: 3650, exit: {kind: 'trail', trailAtr: 5},
      trigger: 3700, triggerDir: 'above', condition: 'c', invalidation: 'i', signalTime: openedAt - H4,
    },
    options: [],
    systemPositions: [],
  };
  bearReadyPlan.options = [bearReadyPlan.main, bearReadyPlan.alt];

  // magic-when: practice Sell says ซ้อมได้ตอนนี้ and uses 2-bar followWindowUntil.
  const when = magicEdgeWhen(bearReadyPlan, 3564, openedAt + 60, t => magicWhenText(t, openedAt + 60), price2, 'main');
  assert.match(when.title, /ซ้อมได้ตอนนี้/);
  assert.match(when.note, /ใช้ได้ถึง/);
  assert.doesNotMatch(when.note, /หมดแท่งนี้/);

  // magic-chart-layout: practice Sell ready must NOT use green 'go' tone and must include 'ซ้อม'.
  const sellScene = goldScene(bearReadyPlan, 3564, 'ซ้อมได้', false, price2, undefined, 'main');
  assert.equal(sellScene.status.tone, 'muted');
  assert.match(sellScene.status.title[0], /ซ้อม/);
  assert.match(sellScene.levels.find(l => l.key === 'entry').labels[0], /ซ้อม/);

  const revScene = goldScene(bearReadyPlan, 3564, '', false, price2, undefined, 'alt');
  assert.match(revScene.status.title[0], /ซ้อม/);

  // codex-helper: AI translation for ready Sell says "ซ้อมได้", never "พร้อมเข้า".
  const aiSell = formatDualCodexOpinion(
    {stance: 'play', choice: 'breakout-short', reasons: ['d1_bear_confirmed', 'signal_ready_sell'], watch: ['fixed_tp_2r', 'enter_within_h4_window'], caution: 'no_chase_after_open'},
    bearReadyPlan,
  );
  assert.match(aiSell.headline, /ซ้อมได้/);
  assert.doesNotMatch(aiSell.headline, /พร้อมเข้า/);
  assert.match(aiSell.watch[1], /2 แท่ง H4/);
  assert.match(aiSell.caution, /2 แท่ง H4/);

  // desk-history: practice Sell headline carries ซ้อม and never "เข้า Sell ได้".
  const hist = buildGoldHistoryEntry(bearReadyPlan, {mode: 'live', asOf: openedAt + 60, pricePrecision: 2});
  assert.match(hist.snapshot.headline, /ซ้อม/);
  assert.doesNotMatch(hist.snapshot.headline, /เข้า Sell ได้/);
});

// ============================================================================
// 7. Codex AI payload invariance: byte-for-byte identical, ZERO leakage of barsSinceOpen/unitUsd/broker specs
// ============================================================================
test('goldQuestion payload is byte-for-byte identical and never leaks barsSinceOpen, unitUsd, or broker spec settings', () => {
  const b2 = makeBullBreakoutPlan(2);
  const storage = makeMemoryStorage();
  writeGoldLotSettings({unitUsd: 999, contractSize: 10, minLot: 0.1, lotStep: 0.1}, storage);

  // Build exact baseline object without barsSinceOpen to verify identical JSON output.
  const withoutBarsSinceOpen = {
    ...b2.plan,
    systemPositions: b2.plan.systemPositions.map(({barsSinceOpen, ...rest}) => rest),
  };
  const qBefore = goldQuestion(withoutBarsSinceOpen, b2.known, undefined, 3236);
  const qAfter = goldQuestion(b2.plan, b2.known, undefined, 3236);

  assert.equal(JSON.stringify(qAfter.payload), JSON.stringify(qBefore.payload), 'AI payload JSON must be identical character-for-character');
  assert.equal(qAfter.key, qBefore.key, 'AI staleness key must stay identical');
  const rawJson = JSON.stringify(qAfter.payload);
  for (const forbidden of ['barsSinceOpen', 'unitUsd', 'contractSize', 'minLot', 'lotStep', '999']) {
    assert.equal(rawJson.includes(forbidden), false, `AI payload must never include ${forbidden}`);
  }
});

// ============================================================================
// 8. Replay is practice end to end (QC round 2: three places still looked like real money)
// ============================================================================
function replayFixture() {
  const openedAt = brokerTimeToUtc(Date.UTC(2026, 7, 6, 4, 0) / 1000);
  const buyOpt = {
    id: 'breakout-long', role: 'main', slot: 'breakout', kind: 'breakout', label: 'เบรก 30 แท่ง Buy',
    side: 'long', status: 'ready', estimate: false, riskR: 0.5,
    entry: 3565, stop: 3515, initialStop: 3515, exit: {kind: 'trail', trailAtr: 5},
    condition: 'c', invalidation: 'i', signalTime: openedAt - H4, openedAt, validUntil: openedAt + H4,
  };
  const plan = {
    state: 'go', regime: 'bull', trendUp: true, bearConfirmed: false,
    d1Close: 3900, d1Ema20: 3850, d1Ema50: 3800, h4Close: 3565, h4Ema20: 3550, h4Atr14: 25,
    high30: 3560, low30: 3400, trigger: 3560, lastClosedAt: openedAt, estimate: false,
    main: buyOpt, options: [buyOpt], systemPositions: [],
  };
  const opinion = {stance: 'play', choice: 'breakout-long', reasons: [], watch: [], caution: 'no_chase_after_open'};
  return {openedAt, buyOpt, plan, opinion};
}

test('Replay practice (2): the AI answer words say practice for the trend Buy, live words are unchanged', () => {
  const {plan, opinion} = replayFixture();

  // 2. The words of the AI answer: live trend Buy is unchanged, Replay is practice and says why.
  const live = formatDualCodexOpinion({...opinion, reasons: ['d1_bull'], watch: ['fixed_tp_2r'] }, plan);
  assert.match(live.headline, /^พร้อมเข้า /);
  assert.equal(formatDualCodexOpinion({...opinion, reasons: ['d1_bull'], watch: ['fixed_tp_2r']}, plan, 'live').headline, live.headline);
  const replay = formatDualCodexOpinion({...opinion, reasons: ['d1_bull'], watch: ['fixed_tp_2r']}, plan, 'replay');
  assert.match(replay.headline, /^ซ้อมได้/);
  assert.doesNotMatch(replay.headline + replay.summary, /พร้อมเข้า|เห็นด้วยให้เล่น/);
  assert.match(replay.summary, /โหมดดูย้อนหลัง/);
  assert.doesNotMatch(replay.summary, /ขานี้ใช้ซ้อม/);
  const replayAvoid = formatDualCodexOpinion({...opinion, stance: 'avoid', reasons: [], watch: []}, plan, 'replay');
  assert.match(replayAvoid.headline, /ซ้อม/);

});

test('Replay practice (3a): chart line and when-block say practice for the trend Buy, live stays green', () => {
  const {openedAt, buyOpt, plan} = replayFixture();

  // 3a. The chart line: live trend Buy stays green and plain, Replay says practice and is not green.
  const liveScene = goldScene(plan, 3564, 'เข้า Buy ได้', false, price2, undefined, 'main');
  assert.equal(liveScene.status.tone, 'go');
  assert.doesNotMatch(liveScene.status.title[0], /ซ้อม/);
  assert.equal(goldScene(plan, 3564, 'เข้า Buy ได้', false, price2, undefined, 'main', 'live').status.tone, 'go');
  const replayScene = goldScene(plan, 3564, 'ซ้อมได้', false, price2, undefined, 'main', 'replay');
  assert.equal(replayScene.status.tone, 'muted');
  assert.match(replayScene.status.title[0], /ซ้อม/);
  assert.match(replayScene.levels.find(l => l.key === 'entry').labels[0], /ซ้อม/);
  const waitBuy = {...buyOpt, status: 'wait', trigger: 3560};
  const replayWait = goldScene({...plan, main: waitBuy, options: [waitBuy]}, 3500, '', false, price2, undefined, 'main', 'replay');
  assert.match(replayWait.status.title[0], /ซ้อม/);

  // The when-block under it: same rule.
  const now = openedAt + 60, at = t => magicWhenText(t, now);
  assert.match(magicEdgeWhen(plan, 3564, now, at, price2, 'main').title, /^เข้าได้ตอนนี้/);
  const replayWhen = magicEdgeWhen(plan, 3564, now, at, price2, 'main', 'replay');
  assert.match(replayWhen.title, /ซ้อม/);
  assert.match(replayWhen.note, /ไม้ซ้อม ไม่ใช้เงินจริง/);

});

test('Replay practice (3b): a saved Replay press with both slots busy reads as practice, data state keeps its words', async () => {
  const {goldHistoryDisplay} = await import('../src/lib/gold-card-display.ts');
  const {openedAt, plan} = replayFixture();

  // 3b. A saved Replay press with both system slots busy has no main plan; it is still practice.
  const busy = {...plan, main: undefined, alt: undefined, options: [], systemPositions: [], state: 'go'};
  const entry = buildGoldHistoryEntry(busy, {mode: 'replay', asOf: openedAt + 60, pricePrecision: 2});
  const replayRow = goldHistoryDisplay({snapshot: entry.snapshot, context: {mode: 'replay'}});
  assert.equal(replayRow.practice, true);
  assert.equal(replayRow.status, 'PRACTICE');
  assert.match(replayRow.headline, /ซ้อม/);
  // The same press in live mode keeps its own words, and missing data keeps its words in Replay.
  const liveRow = goldHistoryDisplay({snapshot: entry.snapshot, context: {mode: 'live'}});
  assert.equal(liveRow.practice, false);
  assert.equal(liveRow.headline, entry.snapshot.headline);
  const missing = buildGoldHistoryEntry({...busy, state: 'data', reason: 'ข้อมูลไม่ครบ'}, {mode: 'replay', asOf: openedAt + 60, pricePrecision: 2});
  const missingRow = goldHistoryDisplay({snapshot: missing.snapshot, context: {mode: 'replay'}});
  assert.equal(missingRow.practice, false);
  assert.equal(missingRow.headline, missing.snapshot.headline);
});

test('Replay practice (1): practice history detail does not paint the green confirmed border (live trend Buy and other plans keep theirs)', async () => {
  const {readFileSync} = await import('node:fs');
  const tsx = readFileSync(new URL('../src/components/chart-analysis-history.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/components/chart-analysis.css', import.meta.url), 'utf8');
  assert.equal(tsx.split("shown.practice ? 'practice' : focus.kind").length - 1, 2);
  assert.match(css, /\.desk-focus\[data-focus-kind="confirmed"\] \{border-inline-start-color: #6ee7b7;\}/);
  assert.match(css, /\.desk-focus\[data-focus-kind="practice"\][^{]*\{border-inline-start-color: #64748b;\}/);
});

// ============================================================================
// Round 3: first candle after the system opens a trade, one expiry time everywhere, practice words in history
// ============================================================================
// Candle S closes with a breakout signal; candle S+1 is forming (08:10 style: the system has just opened the trade).
function firstBar(price, {high = price, low = price, offset = 600} = {}) {
  const base = makeBullBreakoutPlan(0);
  const openedAt = slots[S + 1];
  const now = openedAt + offset;
  const known = magicEdgeBars({h4: base.h4.slice(0, S + 1), d1: base.d1}, now);
  const plan = evaluateMagicEdge({...known, forming: {time: openedAt, open: price, high, low, close: price}}, now);
  return {plan, known, now, openedAt, ready: plan?.options?.find(opt => opt.status === 'ready' && !opt.estimate)};
}
const live = (fixture, price, extra = {}) => evaluateMagicRealUse({
  plan: fixture.plan, price, quoteStatus: 'live', marketOpen: true, mode: 'live', now: fixture.now, lotSettings: {unitUsd: 500}, ...extra,
});

test('Round 3 (1a): the first candle of an opened Trend Buy is a held trade with its stop (barsSinceOpen 0), listed once', () => {
  const f = firstBar(3228);
  assert.ok(f.ready, 'fixture must give a ready, non-estimate breakout Buy');
  assert.equal(f.ready.slot, 'breakout');
  const view = live(f, 3228);
  assert.equal(view.newTrade.rule, 2);
  assert.equal(view.newTrade.entries.length, 1);
  assert.equal(view.heldPositions.length, 1, 'one row, not zero and not two');
  const held = view.heldPositions[0];
  assert.equal(held.slot, 'breakout');
  assert.equal(held.barsSinceOpen, 0);
  assert.equal(held.openedAt, f.openedAt);
  assert.equal(held.stop, Number(f.ready.stop.toFixed(2)));
  assert.equal(held.entry, Number(f.ready.entry.toFixed(2)));
  assert.equal(held.stopInstruction, `ตั้ง SL ที่ ${price2(held.stop)}`);
  assert.equal(held.followStatus, 'followable');
  assert.equal(new Set(view.heldPositions.map(item => item.id)).size, view.heldPositions.length);
});

test('Round 3 (1b): first candle with the price close to the stop still lists the held trade and says the slot is too close', () => {
  const stop = firstBar(3228).ready.stop;
  // The candle opened well clear of its stop; the live price has since come down next to it.
  const f = firstBar(3228, {low: stop + 0.3});
  assert.ok(f.ready, 'the candle did not touch the stop, so the plan stays ready');
  const view = live(f, stop + 0.4);
  assert.equal(view.heldPositions.length, 1);
  assert.equal(view.heldPositions[0].stop, Number(stop.toFixed(2)));
  assert.equal(view.heldPositions[0].followStatus, 'too_close_sl');
  assert.equal(view.newTrade.tooCloseSlots.length, 1);
  assert.equal(view.newTrade.entries.length, 0, 'too close still cannot be entered');
});

test('Round 3 (1c): first candle that already hit the stop has no held trade and keeps the close-it sentence', () => {
  const stop = firstBar(3228).ready.stop;
  const f = firstBar(stop - 3, {high: 3230, low: stop - 3});
  assert.equal(f.ready, undefined, 'a trade stopped on its first candle is not a ready plan');
  const view = live(f, stop - 3);
  assert.deepEqual(view.heldPositions, []);
  assert.equal(view.closeMissingNote, GOLD_CLOSE_MISSING_NOTE);
});

test('Round 3 (1d): first candle keeps the held stop when the price is not live, the market is closed, or the chart is Replay', () => {
  const f = firstBar(3228);
  const cases = [
    {quoteStatus: 'stale'},
    {quoteStatus: 'live', marketOpen: false},
    {quoteStatus: 'closed', marketOpen: false},
    {mode: 'replay'},
  ];
  for (const extra of cases) {
    const view = live(f, 3228, extra);
    assert.equal(view.heldPositions.length, 1, JSON.stringify(extra));
    assert.equal(view.heldPositions[0].stop, Number(f.ready.stop.toFixed(2)), JSON.stringify(extra));
    assert.equal(view.heldPositions[0].barsSinceOpen, 0);
    assert.ok(view.newTrade.entries.every(entry => !entry.canCopyTicket), 'no ticket without a live price: ' + JSON.stringify(extra));
  }
  assert.equal(live(f, 3228, {mode: 'replay'}).isReplay, true);
});

test('Round 3 (1e): a signal waiting for the next candle is not a trade; the next candle lists the same trade once', () => {
  const waiting = makeBullBreakoutPlan(0);
  const waitView = evaluateMagicRealUse({plan: waiting.plan, price: 3228, quoteStatus: 'live', marketOpen: true, mode: 'live', now: waiting.now, lotSettings: {unitUsd: 500}});
  assert.equal(waitView.newTrade.rule, 3);
  assert.deepEqual(waitView.heldPositions, []);
  const first = live(firstBar(3228), 3228);
  const next = makeBullBreakoutPlan(1);
  const nextView = evaluateMagicRealUse({plan: next.plan, price: 3232, quoteStatus: 'live', marketOpen: true, mode: 'live', now: next.now, lotSettings: {unitUsd: 500}});
  assert.equal(nextView.heldPositions.length, 1);
  assert.equal(nextView.heldPositions[0].slot, first.heldPositions[0].slot);
  assert.equal(nextView.heldPositions[0].barsSinceOpen, 1);
});

test('Round 3 (2): the shown expiry is the ticket time on the card details and in history; the stored text and the AI payload keep their words', async () => {
  const {goldInvalidationShown, goldHistoryDisplay} = await import('../src/lib/gold-card-display.ts');
  const f = firstBar(3228);
  const view = live(f, 3228);
  const entry = view.newTrade.entries[0];
  const untilThai = formatThaiShortDateTime(followWindowUntil(f.openedAt));
  assert.equal(entry.untilThai, untilThai);
  assert.ok(entry.ticketText.includes(untilThai), 'ticket says: ' + entry.ticketText);
  assert.equal(entry.invalidationText, `ชน SL ที่ ${price2(entry.stop)} · เลย ${untilThai} ไม่ไล่ราคา`);
  // The plan text itself is unchanged (the AI reads it).
  assert.match(f.ready.invalidation, /หมดแท่งนี้ไม่ไล่ราคา/);
  // Card details.
  assert.equal(goldInvalidationShown(f.ready, false), entry.invalidationText);
  assert.doesNotMatch(goldInvalidationShown(f.ready, false), /หมดแท่งนี้/);
  // History.
  const built = buildGoldHistoryEntry(f.plan, {mode: 'live', asOf: f.now, pricePrecision: 2});
  const main = built.snapshot.goldPlan.main;
  assert.equal(main.openedAt, f.openedAt);
  assert.match(main.invalidation, /หมดแท่งนี้ไม่ไล่ราคา/, 'stored row keeps the original words');
  const record = {snapshot: built.snapshot, context: {mode: 'live'}};
  const shown = goldHistoryDisplay(record);
  assert.equal(shown.invalidation(main), entry.invalidationText);
  assert.doesNotMatch(shown.text(built.snapshot.reason ?? ''), /หมดแท่งนี้/);
  // An older saved row never stored the time: it opens and keeps its words.
  const {openedAt: _drop, ...older} = main;
  assert.equal(goldHistoryDisplay({snapshot: {...built.snapshot, goldPlan: {...built.snapshot.goldPlan, main: older}}, context: {mode: 'live'}}).invalidation(older), older.invalidation);
  // A practice plan keeps its own wording.
  assert.equal(goldInvalidationShown({invalidation: 'ชน SL ที่ 100.00 · หมดแท่งนี้ไม่ไล่ราคา', openedAt: f.openedAt}, true), 'ชน SL ที่ 100.00 · หมดแท่งนี้ไม่ไล่ราคา');
  // The AI payload does not carry the shown text.
  const asked = JSON.stringify(goldQuestion(f.plan, f.known, undefined, 3228).payload);
  assert.match(asked, /หมดแท่งนี้ไม่ไล่ราคา/);
  assert.doesNotMatch(asked, /เลย .* ไม่ไล่ราคา/);
});

test('Round 3 (3): history and card words for practice plans say "ซ้อม ... แท่งเปิดรอบนี้", never "เข้า ..."; real Buy keeps "เข้า"', async () => {
  const {goldHistoryDisplay, goldPracticeText, goldConditionShown} = await import('../src/lib/gold-card-display.ts');
  const word = side => `H4 ปิดยืนยันแล้ว · เข้า ${side} แท่งเปิดรอบนี้`;
  assert.equal(goldPracticeText(word('Sell')), 'H4 ปิดยืนยันแล้ว · ซ้อม Sell แท่งเปิดรอบนี้');
  assert.equal(goldPracticeText(word('Buy กลับตัว')), 'H4 ปิดยืนยันแล้ว · ซ้อม Buy กลับตัว แท่งเปิดรอบนี้');
  assert.equal(goldPracticeText('H4 ปิดยืนยันแล้ว · รอเข้า Sell ตอนแท่ง H4 ถัดไปเปิด'), 'H4 ปิดยืนยันแล้ว · รอซ้อม Sell ตอนแท่ง H4 ถัดไปเปิด');
  assert.equal(goldConditionShown(word('Buy'), false), word('Buy'));
  const opt = (side, kind) => ({
    id: kind + '-' + side, role: 'main', slot: kind === 'pullback' ? 'pullback' : 'breakout', kind, label: 'x', side,
    status: 'ready', estimate: false, riskR: 0.5, entry: 100, stop: 90, exitKind: 'trail', trailAtr: 5,
    condition: word(side === 'long' ? 'Buy' : 'Sell'), invalidation: 'ชน SL ที่ 90.00 · หมดแท่งนี้ไม่ไล่ราคา',
  });
  const show = (main, mode) => goldHistoryDisplay({
    snapshot: {headline: 'x', status: 'WAIT', goldPlan: {strategy: 'h4-dual', state: 'go', main, systemPositions: []}}, context: {mode},
  });
  // Sell and the reversal Buy are practice in Live.
  assert.match(show(opt('short', 'breakout'), 'live').condition(opt('short', 'breakout')), /ซ้อม Sell แท่งเปิดรอบนี้/);
  assert.match(show(opt('long', 'reversal'), 'live').condition(opt('long', 'reversal')), /ซ้อม Buy แท่งเปิดรอบนี้/);
  // Replay practices the trend Buy too.
  assert.match(show(opt('long', 'breakout'), 'replay').condition(opt('long', 'breakout')), /ซ้อม Buy แท่งเปิดรอบนี้/);
  assert.doesNotMatch(show(opt('long', 'breakout'), 'replay').condition(opt('long', 'breakout')), /เข้า Buy/);
  // The real-money Buy in Live is untouched.
  assert.equal(show(opt('long', 'breakout'), 'live').condition(opt('long', 'breakout')), word('Buy'));
});

test('Held trade notes clearly tell holders to keep the SL and never say "ยังไม่มีไม้นี้"', async () => {
  const {readFileSync} = await import('node:fs');
  const expectedTooClose = 'ราคาชิด SL (≤ 0.15 ATR) · ถ้าถือไม้นี้อยู่ ให้ถือต่อตาม SL นี้ · ถ้ายังไม่ได้เข้า ไม่ต้องเข้า';
  const expectedNoChase = 'ถ้าถือไม้นี้อยู่ ให้ถือต่อตาม SL นี้ · ถ้ายังไม่ได้เข้า ไม่ต้องไล่ตาม';
  assert.equal(GOLD_TOO_CLOSE_HELD_NOTE, expectedTooClose);
  assert.equal(GOLD_NO_CHASE_HELD_NOTE, expectedNoChase);

  // 1. First bar too close to SL (barsSinceOpen = 0).
  const stopFirst = firstBar(3228).ready.stop;
  const fFirst = firstBar(3228, {low: stopFirst + 0.3});
  const firstCloseView = live(fFirst, stopFirst + 0.4);
  assert.equal(firstCloseView.heldPositions.length, 1);
  assert.equal(firstCloseView.heldPositions[0].barsSinceOpen, 0);
  assert.equal(firstCloseView.heldPositions[0].followStatus, 'too_close_sl');
  assert.equal(firstCloseView.heldPositions[0].noChaseNote, expectedTooClose);

  // 2. Next bar too close to SL (barsSinceOpen = 1).
  const b1 = makeBullBreakoutPlan(1);
  const stopNext = b1.plan.systemPositions[0].stop;
  const nextCloseView = evaluateMagicRealUse({
    plan: b1.plan, price: stopNext + 0.4, quoteStatus: 'live', marketOpen: true, mode: 'live', now: b1.now,
    lotSettings: {unitUsd: 500},
  });
  assert.equal(nextCloseView.heldPositions.length, 1);
  assert.equal(nextCloseView.heldPositions[0].barsSinceOpen, 1);
  assert.equal(nextCloseView.heldPositions[0].followStatus, 'too_close_sl');
  assert.equal(nextCloseView.heldPositions[0].noChaseNote, expectedTooClose);

  // 3. Past follow window (barsSinceOpen = 3).
  const b3 = makeBullBreakoutPlan(3);
  const expiredView = evaluateMagicRealUse({
    plan: b3.plan, price: 3240, quoteStatus: 'live', marketOpen: true, mode: 'live', now: b3.now,
    lotSettings: {unitUsd: 500},
  });
  assert.equal(expiredView.heldPositions.length, 1);
  assert.equal(expiredView.heldPositions[0].barsSinceOpen, 3);
  assert.equal(expiredView.heldPositions[0].followStatus, 'expired');
  assert.equal(expiredView.heldPositions[0].noChaseNote, expectedNoChase);

  // 4. D1 flipped down while still holding a Trend Buy.
  const flippedView = evaluateMagicRealUse({
    plan: {...b1.plan, regime: 'bear-confirmed', trendUp: false, bearConfirmed: true, d1Close: 3180, d1Ema50: 3260, options: []},
    price: 3190, quoteStatus: 'live', marketOpen: true, mode: 'live', now: b1.now,
    lotSettings: {unitUsd: 500},
  });
  assert.equal(flippedView.heldPositions.length, 1);
  assert.equal(flippedView.heldPositions[0].followStatus, 'trend_down');
  assert.equal(flippedView.heldPositions[0].noChaseNote, expectedNoChase);

  // None of the held notes or magic-real-use.ts may contain the ambiguous phrase "ยังไม่มีไม้นี้".
  for (const view of [firstCloseView, nextCloseView, expiredView, flippedView]) {
    assert.doesNotMatch(view.heldPositions[0].noChaseNote ?? '', /ยังไม่มีไม้นี้/);
  }
  const src = readFileSync(new URL('../src/lib/magic-real-use.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /ยังไม่มีไม้นี้/);
});
