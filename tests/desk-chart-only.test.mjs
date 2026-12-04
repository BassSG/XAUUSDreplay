import assert from 'node:assert/strict';
import {test} from 'node:test';
import {analysisPlanSchema, analysisSteps, captureChartAnalysis, chartAnalysisContextPeriods,
  reviewAnalysisPlan, deskExecutionBlock} from '../src/lib/chart-analysis.ts';
import {chartDeskSections, deskSections} from '../src/lib/chart-analysis-desk.ts';
import {chartDeskChecklist, chartDeskDecision, chartDeskFrameRows, chartDeskLevels, chartDeskWatchLevels,
  chartDeskReportPlanMetrics, chartDeskVisibleText} from '../src/lib/desk-chart-levels.ts';
import {chartDeskOutlook} from '../src/lib/desk-chart-outlook.ts';
import {deskEntryPlan} from '../src/lib/desk-entry-plan.ts';

const asOf = Date.parse('2026-12-03T10:00:00Z') / 1000;
const bar = (time, open, high, low, close) => ({time, open, high, low, close});
const bars = [
  bar(asOf - 4 * 900, 104, 108, 99, 105),
  bar(asOf - 3 * 900, 103, 106, 100, 102),
  bar(asOf - 2 * 900, 102, 103, 101, 102),
  bar(asOf - 900, 102, 104, 101, 102.5),
];
const d1 = [
  bar(Date.UTC(2026, 10, 27) / 1000, 3600, 3640, 3580, 3620),
  bar(Date.UTC(2026, 10, 28) / 1000, 3620, 3650, 3590, 3630),
  bar(Date.UTC(2026, 10, 29) / 1000, 3630, 3660, 3600, 3640),
  bar(Date.UTC(2026, 10, 30) / 1000, 3640, 3670, 3610, 3650),
  bar(Date.UTC(2026, 11, 1) / 1000, 3650, 3680, 3620, 3635),
];
const m5 = Array.from({length: 6}, (_, i) => bar(asOf - (6 - i) * 300, 102, 104, 101, 102.5));
const chart = captureChartAnalysis({mode: 'replay', symbol: 'XAUUSD', source: 'Eightcap MT5',
  calendar: 'utc', timeframeSeconds: 900, asOf}, bars, [], {drawings: [], tables: [], studies: [], current: true},
[{timeframeSeconds: 86400, bars: d1}, {timeframeSeconds: 300, bars: m5}]);
assert.ok(chart);

const plan = {
  bias: 'wait', direction: 'long', triggerSide: 'above', triggerTimeframe: 'M15',
  action: 'รอยืนยัน', trigger: 'M15 ปิดเหนือ 104.00', confirmation: 'ปิดเหนือ 104.00',
  invalidation: 'เลิกถ้า 101.00', reason: 'โครงสร้างยังเป็นบวก', watch: 'โซน 101.00–103.00',
  onConfirm: 'ปิดผ่านแล้วประเมิน Long ตามแผน', onFail: 'ยกเลิกถ้าไม่ผ่าน',
  markerRefs: {confirmation: 'b4.high', invalidation: 'b3.low'},
  scenario: {order: 'target-first', points: [
    {kind: 'confirm', ref: 'b4.high', label: 'ยืนยัน'}, {kind: 'target', ref: 'b1.high', label: 'เป้า'}]},
};

test('chart-only levels derive Daily SR and carry-over from the snapshot', () => {
  const levels = chartDeskLevels(chart);
  assert.ok(levels.dailySr);
  assert.match(levels.dailySr.summary, /Pivot/);
  assert.doesNotMatch(levels.dailySr.summary, /AMM/);
  assert.ok(levels.sessions.length >= 1);
});

test('watch levels use active-TF OHLC references and exclude candles at or after the Replay cutoff', () => {
  const forming = bar(asOf, 102, 990, 2, 102);
  const future = bar(asOf + 900, 102, 992, 1, 102);
  const replay = {...chart, asOf: asOf + 600, structureBars: [...chart.structureBars, forming, future]};
  assert.deepEqual(chartDeskWatchLevels(replay), [
    {side: 'upper', price: 108, timeframeSeconds: 900, closedAt: asOf - 2700, sourceRef: 'sb1.high'},
    {side: 'lower', price: 99, timeframeSeconds: 900, closedAt: asOf - 2700, sourceRef: 'sb1.low'},
  ]);
  assert.deepEqual(chartDeskWatchLevels(replay, asOf + 1800), chartDeskWatchLevels(replay));
});

test('M15 supplies nearby swings and H1 can fill a side with no separate M15 level', () => {
  const m15 = [
    bar(asOf - 6300, 102, 118, 91, 102),
    bar(asOf - 5400, 102, 106, 94, 102),
    bar(asOf - 4500, 102, 107, 96, 102),
    bar(asOf - 3600, 102, 113, 99, 102),
    bar(asOf - 2700, 102, 106, 94, 102),
    bar(asOf - 1800, 102, 108, 95, 102),
    bar(asOf - 900, 102, 108, 95, 102),
  ];
  const h1 = Array.from({length: 4}, (_, i) => bar(asOf - (4 - i) * 3600, 103, 115, 95, 104));
  const frames = [{timeframeSeconds: 3600, bars: h1}, {timeframeSeconds: 900, bars: m15}];
  const shortChart = {...chart, timeframeSeconds: 60, contextFrames: frames};
  assert.deepEqual(chartDeskWatchLevels(shortChart).map(level => [level.price, level.sourceRef]), [
    [113, 'b4.high'], [94, 'b5.low'],
  ]);
  const noM15Upper = {...shortChart, contextFrames: [frames[0],
    {...frames[1], bars: m15.map(item => ({...item, high: 102}))}]};
  assert.deepEqual(chartDeskWatchLevels(noM15Upper).map(level => [level.timeframeSeconds, level.price]), [
    [3600, 115], [900, 94],
  ]);
});

test('thin structural context never substitutes M1, M5, D1, indicators or model levels', () => {
  const thin = {...chart, timeframeSeconds: 60, contextFrames: [...chart.contextFrames,
    {timeframeSeconds: 900, bars: chart.bars.slice(-3)}],
    indicators: [{name: 'All Indy', drawings: [{kind: 'label', price: 666}]}]};
  assert.deepEqual(chartDeskWatchLevels(thin), []);
});

test('chart-only Entry QC requires M15/M5 but not DXY, SPDR, news or AMM', () => {
  assert.equal(deskExecutionBlock(chart), undefined);
  const noM5 = {...chart, contextFrames: chart.contextFrames.filter(frame => frame.timeframeSeconds !== 300)};
  assert.match(deskExecutionBlock(noM5), /M5/);
  assert.doesNotMatch(deskExecutionBlock(noM5), /DXY|SPDR|AMM|ข่าว/);
  const checks = chartDeskChecklist(chart, undefined);
  assert.ok(checks.some(check => check.label === 'M15 ปิดล่าสุด' && check.pass));
  assert.ok(checks.some(check => check.label === 'M5 ปิดล่าสุด' && check.pass));
  assert.ok(!checks.some(check => /DXY|SPDR|AMM|ข่าว/.test(check.label)));
});

test('a chart plan stays conditional when costs are simulated but never passes falsely', () => {
  const simulated = {...chart, costs: {spread: 0.2, commissionPerLot: 0, slippage: 0,
    contractSize: 100, source: 'chart spread', observedAt: asOf}};
  const review = reviewAnalysisPlan(simulated, plan);
  assert.equal(review.blocked, undefined);
  assert.equal(review.plan.bias, 'wait');
  assert.equal(review.deskPlan.netQuality, 'simulated');
  assert.equal(review.deskPlan.pass, false);
  const decision = chartDeskDecision(simulated, review.deskPlan);
  assert.match(decision.reason, /ยังยืนยัน Net RR/);
  const checks = chartDeskChecklist(simulated, review.deskPlan);
  assert.ok(!checks.some(check => /ต้นทุน|Net RR|Bid\/Ask/.test(check.label + ' ' + check.detail)));
  assert.equal(chartDeskReportPlanMetrics(review.deskPlan).netR, undefined);
  assert.equal(decision.decision, 'WAIT');
  assert.equal(decision.execution, 'BLOCKED');
});

test('verified chart costs expose Net RR while unverified plans expose only Gross RR and WAIT', () => {
  const verified = {...plan, grossR: 2.4, netR: 2.1, cost: 0.18, netQuality: 'verified', pass: true, notes: []};
  assert.deepEqual(chartDeskReportPlanMetrics(verified), {grossR: 2.4, netR: 2.1, pass: true});
  const unverified = {...verified, netR: undefined, cost: undefined, netQuality: 'missing', pass: false,
    notes: ['ไม่มี Bid/Ask และต้นทุนจริงครบ จึงแสดงเฉพาะ Gross RR']};
  assert.deepEqual(chartDeskReportPlanMetrics(unverified), {grossR: 2.4, netR: undefined, pass: false});
  assert.equal(chartDeskDecision(chart, unverified).rr, 'UNKNOWN');
  assert.equal(chartDeskVisibleText('โครงสร้างยังรอ. ยังไม่ยืนยันต้นทุนจริง · WAIT', false), 'โครงสร้างยังรอ.');
  assert.equal(chartDeskVisibleText('ยังไม่ยืนยันต้นทุนจริง · WAIT', false), 'WAIT');
  assert.equal(chartDeskVisibleText('รอ M15 ปิดเหนือ 3658.18 หรือใต้ 3647.80. ยังไม่ยืนยันต้นทุนจริง', false), 'รอ M15 ปิดเหนือ 3658.18 หรือใต้ 3647.80.');
  assert.equal(chartDeskVisibleText('Net RR 1.20 จากต้นทุนจริง', true), 'Net RR 1.20 จากต้นทุนจริง');
});

test('300 closed chart bars make earlier M15 swing levels available while last 24 remain unchanged', () => {
  const start = Date.parse('2026-11-01T00:00:00Z') / 1000;
  const make = (olderHigh) => Array.from({length: 300}, (_, index) => {
    const high = index === 42 ? olderHigh : 3520;
    const low = index === 76 ? 3470 : 3500;
    return {time: start + index * 900, open: 3505, high, low, close: 3508, volume: 12};
  });
  const capture = (input) => captureChartAnalysis({mode: 'live', symbol: 'XAUUSD', source: 'Eightcap MT5',
    calendar: 'utc', timeframeSeconds: 900, asOf: start + 300 * 900}, input, [],
    {drawings: [], tables: [], studies: [], current: true});
  const first = capture(make(3880));
  const second = capture(make(3800));
  assert.equal(first.structureBars.length, 300);
  assert.equal(first.bars.length, 24);
  assert.deepEqual(first.bars, second.bars, 'the detailed 24-bar tail is identical');
  assert.ok(first.structureBars.some((bar, index) => index === 42 && bar.high === 3880));
  const firstLevels = chartDeskLevels(first).structure.levels;
  const secondLevels = chartDeskLevels(second).structure.levels;
  assert.ok(firstLevels.some(level => level.kind === 'swing-high' && level.price === 3880 && level.time === start + 42 * 900));
  assert.ok(secondLevels.some(level => level.kind === 'swing-high' && level.price === 3800 && level.time === start + 42 * 900));
  assert.ok(!firstLevels.some(level => level.price === 3800 && level.kind === 'swing-high'));
});

test('verified costs below 1.10 still block the chart plan', () => {
  const verified = {...chart,
    costs: {spread: 0.16, commissionPerLot: 0, slippage: 0, contractSize: 100,
      basis: 'broker', source: 'fixture broker', observedAt: asOf},
    bidAsk: {bid: 102.42, ask: 102.58, time: asOf, status: 'live', source: 'fixture quote'}};
  const lowTarget = {...plan, scenario: {order: 'target-first', points: [
    {kind: 'confirm', ref: 'b4.high', label: 'ยืนยัน'}, {kind: 'target', ref: 'b2.high', label: 'เป้า'}]}};
  const review = reviewAnalysisPlan(verified, lowTarget);
  assert.match(review.blocked, /Net RR/);
  assert.equal(review.plan.bias, 'wait');
  const decision = chartDeskDecision(verified, review.deskPlan, review.blocked);
  assert.equal(decision.rr, 'FAIL');
  assert.equal(decision.execution, 'BLOCKED');
  assert.match(decision.next, /รอแผนที่ Net RR/);
});

test('the report keeps only chart-derived sections', () => {
  const ids = chartDeskSections.map(([id]) => id);
  assert.deepEqual(ids, ['01', '02', '03', '04', '05', '10', '11', '12', '13', '14', '15', '16', '18', '19', '20']);
  for (const forbidden of ['06', '07', '08', '09', '17']) assert.ok(!ids.includes(forbidden));
});

test('TD-v2.0 uses stable display IDs without giving external sections to the chart-only model', () => {
  assert.deepEqual(deskSections.map(([id]) => id), Array.from({length: 20}, (_, i) => String(i + 1).padStart(2, '0')));
  assert.ok(!chartDeskSections.some(([id]) => id === '06' || id === '17'));
});

test('fresh candles and passing Net RR do not verify Setup or Trigger', () => {
  const verified = {netQuality: 'verified', netR: 1.10, pass: true};
  const gate = chartDeskDecision(chart, verified);
  assert.equal(gate.rr, 'PASS');
  assert.ok(gate.bars.every(check => check.pass));
  assert.equal(gate.setup, 'PENDING');
  assert.equal(gate.trigger, 'PENDING');
  assert.equal(gate.decision, 'WAIT');
  assert.equal(gate.execution, 'BLOCKED');
  assert.match(gate.reason, /ยังไม่ยืนยัน M15 Setup และ M5 Trigger/);
  assert.match(gate.next, /M15.*M5/);
});

test('watch levels remain available with passing RR and missing M5 while Execution stays BLOCKED', () => {
  const noM5 = {...chart, contextFrames: chart.contextFrames.filter(frame => frame.timeframeSeconds !== 300),
    costs: {spread: 0.1, commissionPerLot: 0, slippage: 0, contractSize: 100,
      basis: 'broker', source: 'fixture broker', observedAt: asOf},
    bidAsk: {bid: 102.45, ask: 102.55, time: asOf, status: 'live', source: 'fixture quote'}};
  const review = reviewAnalysisPlan(noM5, plan);
  assert.equal(review.deskPlan.pass, true);
  const gate = chartDeskDecision(noM5, review.deskPlan, review.blocked);
  assert.equal(chartDeskWatchLevels(noM5).length, 2);
  assert.equal(gate.rr, 'PASS');
  assert.equal(gate.trigger, 'UNKNOWN');
  assert.equal(gate.decision, 'WAIT');
  assert.equal(gate.execution, 'BLOCKED');
});

test('a still-open bar cannot supply M5 trigger or inflate TF coverage', () => {
  const future = {...chart, contextFrames: chart.contextFrames.map(frame => frame.timeframeSeconds === 300
    ? {...frame, bars: [bar(asOf, 102, 110, 101, 110)]} : frame)};
  const gate = chartDeskDecision(future);
  assert.equal(gate.bars[1].pass, false);
  assert.equal(gate.trigger, 'UNKNOWN');
  assert.equal(gate.rr, 'UNKNOWN');
  assert.match(gate.reason, /ข้อมูลแท่งปิดล่าสุดยังไม่พร้อม \(M5\)/);
  assert.match(gate.next, /รอแท่ง M5 ปิด/);
  assert.equal(gate.execution, 'BLOCKED');
  assert.equal(chartDeskFrameRows(future).find(row => row.seconds === 300).close, undefined);
  assert.match(deskExecutionBlock(future), /M5/);
});

function outlookChart(closes, {daily = [92, 95, 97, 100], hourly = [100, 102, 104, 107]} = {}) {
  const candles = (seconds, values) => values.map((close, index) => {
    const stamp = Math.floor(asOf / seconds) * seconds - (values.length - index) * seconds;
    return bar(stamp, close, close + 2, close - 2, close);
  });
  const active = candles(900, closes);
  return {...chart, bars: active, structureBars: active, contextFrames: [
    {timeframeSeconds: 86400, bars: candles(86400, daily)},
    {timeframeSeconds: 3600, bars: candles(3600, hourly)},
  ]};
}

test('Gold keeps evidence-backed Bias when the model says wait and execution is blocked', () => {
  const snap = outlookChart([100, 102, 104, 106, 108, 109]);
  const result = analysisPlanSchema.parse({...plan, strategicBias: 'wait', tacticalBias: 'wait'});
  const outlook = chartDeskOutlook(snap, result);
  assert.equal(outlook.bias, 'long');
  assert.equal(outlook.strategic.bias, 'long');
  assert.match(outlook.strategic.reason, /D1.*H4 ขาด/);
  assert.match(outlook.tactical.reason, /H1\/M15.*ขยับขึ้น/);
  assert.match(outlook.when, /M15 ปิดเหนือ 110\.00 \(รอแท่งปิดยืนยัน\)/);
  assert.match(outlook.fail, /M15 ปิดใต้ 98\.00.*พักฝั่ง Long/);
  const touchesLevel = chartDeskOutlook(outlookChart([100, 102, 104, 106, 108, 110]), result);
  assert.match(touchesLevel.when, /ปิดเหนือ 110\.00 \(รอแท่งปิดยืนยัน\)/);
  const decision = chartDeskDecision(snap, undefined, 'แผนถูกปฏิเสธ');
  assert.equal(decision.decision, 'WAIT');
  assert.equal(decision.execution, 'BLOCKED');
});

test('Gold shows the opposing horizons and asks for fresh evidence on missing data or conflicts', () => {
  const snap = outlookChart([110, 108, 106, 104, 102, 100], {hourly: [110, 107, 104, 101]});
  const opposed = chartDeskOutlook(snap, {});
  assert.equal(opposed.strategic.bias, 'long');
  assert.equal(opposed.tactical.bias, 'short');
  assert.equal(opposed.bias, 'wait');
  assert.equal(opposed.conflict, true);
  assert.match(opposed.when, /ทวน Bias ทั้งสองกรอบ/);
  const modelConflict = chartDeskOutlook(snap, {strategicBias: 'short'});
  assert.match(modelConflict.strategic.reason, /สวนมุมมองโมเดล/);
  assert.equal(modelConflict.bias, 'wait');
  const shallow = outlookChart([102], {daily: [], hourly: []});
  const missing = chartDeskOutlook(shallow, {strategicBias: 'long', tacticalBias: 'long'});
  assert.equal(missing.bias, 'wait');
  assert.match(missing.tactical.reason, /H1\/M15 ขาดแท่งปิด/);
  assert.match(missing.when, /ไม่มีแนวยืนยัน/);
  assert.deepEqual(missing.watchLevels, []);
  const stale = chartDeskOutlook({...snap, asOf: asOf + 14400}, {});
  assert.match(stale.tactical.reason, /H1\/M15 ขาดแท่งปิด/);
});

test('M15 close across the previously known level still calls for a later M5 confirmation', () => {
  const snap = outlookChart([100, 102, 104, 106, 108, 112]);
  const outlook = chartDeskOutlook(snap, {});
  assert.match(outlook.when, /M15 ปิดเหนือ 110\.00 แล้ว \(รอให้ยืนได้\)/);
  assert.match(outlook.pass, /M5 ปิดยืนยัน.*ค่อยประเมินใหม่/);
  assert.equal(outlook.watchLevels.find(level => level.side === 'upper').price, 110);
  const readyRR = chartDeskDecision(snap, {netQuality: 'verified', netR: 1.8, pass: true});
  assert.equal(readyRR.rr, 'PASS');
  assert.equal(readyRR.trigger, 'UNKNOWN');
  assert.equal(readyRR.execution, 'BLOCKED');
  const forming = bar(asOf, 112, 999, 1, 900);
  assert.deepEqual(chartDeskOutlook({...snap, bars: [...snap.bars, forming],
    structureBars: [...snap.structureBars, forming], asOf: asOf + 60}, {}), outlook);
});


function entrySnapshot({side = 'long', m5Bars, laterM15 = [], mode = 'live', offset = 300} = {}) {
  const flip = (row) => side === 'long' ? row
    : {...row, low: 200 - row.high, high: 200 - row.low, open: 200 - row.open, close: 200 - row.close};
  const base = Array.from({length: 6}, (_, i) => bar(asOf - (7 - i) * 900, 100, 105, 95, 100));
  const active = [...base, bar(asOf - 900, 100, 108, 99, 107), ...laterM15].map(flip);
  const hour = Array.from({length: 4}, (_, i) => flip(bar(asOf - (5 - i) * 3600, 100, 125, 75, 100)));
  const path = [...m5, ...(m5Bars ?? [bar(asOf, 107, 108, 104, 106)])].map(flip);
  const time = asOf + offset;
  const bid = side === 'long' ? 105.5 : 94.5;
  return {...chart, mode, asOf: time, bars: active, structureBars: active,
    contextFrames: [{timeframeSeconds: 3600, bars: hour}, {timeframeSeconds: 300, bars: path}],
    bidAsk: {bid, ask: bid + 0.2, time, status: 'live'},
    costs: {basis: 'broker', observedAt: time, spread: 0.2, commissionPerLot: 0,
      slippage: 0, contractSize: 100, source: 'Test fixture'},
  };
}

test('the next action waits for a later closed M5 that retests the exact M15 break level', () => {
  const forming = entrySnapshot({offset: 60});
  const waiting = deskEntryPlan(forming);
  assert.equal(waiting.phase, 'retest');
  assert.equal(waiting.setup.direction, 'long');
  assert.equal(waiting.setup.level.price, 105);
  assert.equal(waiting.trigger, undefined);
  assert.equal(deskEntryPlan(entrySnapshot({m5Bars: [bar(asOf, 107, 110, 106, 109)]})).phase, 'retest');
});

test('both directions use the confirmed M5 wick, prior structural TP1 and after-cost worst entry', () => {
  for (const side of ['long', 'short']) {
    const evaluation = deskEntryPlan(entrySnapshot({side}));
    assert.equal(evaluation.phase, 'confirmed');
    assert.equal(evaluation.setup.closedAt, asOf);
    assert.equal(evaluation.trigger.closedAt, asOf + 300);
    assert.equal(evaluation.plan.stop, side === 'long' ? 104 : 96);
    assert.equal(evaluation.plan.target, side === 'long' ? 125 : 75);
    assert.equal(evaluation.plan.entryLow, side === 'long' ? 105 : 94);
    assert.equal(evaluation.plan.entryHigh, side === 'long' ? 106 : 95);
    assert.ok(Math.abs(evaluation.plan.netR - 18.8 / 2.2) < 1e-8);
  }
  const snapshot = entrySnapshot();
  assert.equal(deskEntryPlan({...snapshot, costs: undefined}).phase, 'costs');
  assert.equal(deskEntryPlan({...snapshot, costs: {...snapshot.costs, slippage: 4}}).phase, 'rejected');
});

test('a continuation candle keeps the original edge while waiting for its first retest', () => {
  const nextM15 = bar(asOf, 107, 112, 106, 111);
  const noRetest = Array.from({length: 3}, (_, i) => bar(asOf + i * 300, 107, 112, 106, 109));
  const result = deskEntryPlan(entrySnapshot({offset: 900, laterM15: [nextM15], m5Bars: noRetest}));
  assert.equal(result.phase, 'retest');
  assert.equal(result.setup.closedAt, asOf);
  assert.equal(result.setup.level.price, 105);
});

test('a gap, return through the edge, used TP1 and expired quote block the confirmed state', () => {
  assert.equal(deskEntryPlan(entrySnapshot({
    m5Bars: [bar(asOf, 106, 108, 104, 105)],
  })).phase, 'cancelled');
  assert.equal(deskEntryPlan(entrySnapshot({
    m5Bars: [bar(asOf, 106, 125, 104, 106)],
  })).phase, 'cancelled');
  assert.equal(deskEntryPlan(entrySnapshot({offset: 600,
    m5Bars: [bar(asOf + 300, 107, 108, 104, 106)],
  })).phase, 'unavailable');
  const snapshot = entrySnapshot();
  assert.equal(deskEntryPlan(snapshot, {now: snapshot.asOf + 121, quote: snapshot.bidAsk}).phase, 'unavailable');
  assert.equal(deskEntryPlan(snapshot, {now: snapshot.asOf, quote: {...snapshot.bidAsk, status: 'closed'}}).phase, 'unavailable');
  assert.equal(deskEntryPlan(snapshot, {now: snapshot.asOf, quote: {...snapshot.bidAsk, bid: 107, ask: 107.2}}).phase, 'price');
  assert.equal(deskEntryPlan({...snapshot, mode: 'replay'}).phase, 'costs');
});

test('BTC retains its general-analysis bias, four model steps and wider-only context', () => {
  const btc = {...chart, symbol: 'BTCUSDT', history: undefined};
  const response = {...plan, bias: 'short', direction: 'short', triggerSide: 'below', trigger: 'M15 ปิดใต้ 101.00',
    markerRefs: undefined, scenario: undefined, onConfirm: 'รอทดสอบใหม่', onFail: 'พักสมมติฐาน'};
  const {plan: verified, blocked} = reviewAnalysisPlan(btc, analysisPlanSchema.parse(response));
  assert.equal(verified.bias, 'short');
  assert.equal(blocked, undefined);
  const steps = analysisSteps(verified, []);
  assert.deepEqual([steps.now, steps.wait, steps.pass, steps.fail],
    [response.action, response.trigger, response.onConfirm, response.onFail]);
  assert.deepEqual(chartAnalysisContextPeriods(btc), ['1d', '4h', '1h']);
  assert.ok(chartAnalysisContextPeriods(chart).includes('5m'));
});
