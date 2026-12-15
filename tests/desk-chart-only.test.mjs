import assert from 'node:assert/strict';
import {test} from 'node:test';
import {analysisPlanSchema, analysisSteps, captureChartAnalysis, chartAnalysisContextPeriods,
  reviewAnalysisPlan, deskExecutionBlock} from '../src/lib/chart-analysis.ts';
import {chartDeskSections, deskSections} from '../src/lib/chart-analysis-desk.ts';
import {chartDeskChecklist, chartDeskDecision, chartDeskFrameRows, chartDeskLevels, chartDeskWatchLevels,
  chartDeskReportPlanMetrics, chartDeskVisibleText} from '../src/lib/desk-chart-levels.ts';
import {chartDeskOutlook} from '../src/lib/desk-chart-outlook.ts';
import {deskEntryPlan, deskStatus} from '../src/lib/desk-entry-plan.ts';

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


const verifiedSources = [
  {key: 'dxy', state: 'verified', detail: 'fixture verified DXY', source: 'fixture'},
  {key: 'macro', state: 'verified', detail: 'fixture verified news calendar', source: 'fixture'},
  {key: 'spdr', state: 'verified', detail: 'fixture verified SPDR', source: 'fixture'},
];

function entrySnapshot({side = 'long', m5Bars, laterM15 = [], mode = 'live', offset = 300,
  deskStatus = verifiedSources, setupBar, bidAsk, deskSessionRanges} = {}) {
  const flip = (row) => side === 'long' ? row
    : {...row, low: 200 - row.high, high: 200 - row.low, open: 200 - row.open, close: 200 - row.close};
  const base = Array.from({length: 6}, (_, i) => bar(asOf - (7 - i) * 900, 100, 105, 95, 100));
  const active = [...base, setupBar ?? bar(asOf - 900, 100, 108, 99, 107), ...laterM15].map(flip);
  const hour = Array.from({length: 4}, (_, i) => flip(bar(asOf - (5 - i) * 3600, 100, 125, 75, 100)));
  const path = [...m5, ...(m5Bars ?? [bar(asOf, 107, 108, 104, 106)])].map(flip);
  const time = asOf + offset;
  const bid = side === 'long' ? 105.5 : 94.5;
  return {...chart, mode, asOf: time, bars: active, structureBars: active,
    contextFrames: [{timeframeSeconds: 3600, bars: hour}, {timeframeSeconds: 300, bars: path}],
    bidAsk: bidAsk ?? {bid, ask: bid + 0.2, time, status: 'live'},
    deskStatus, ...(deskSessionRanges ? {deskSessionRanges} : {}),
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
  const targetInTrigger = deskEntryPlan(entrySnapshot({
    m5Bars: [bar(asOf, 106, 125, 104, 106)],
  }));
  assert.equal(targetInTrigger.phase, 'completed');
  assert.equal(targetInTrigger.outcome, 'ambiguous');
  assert.equal(deskStatus(targetInTrigger.phase), 'NO-TRADE');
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

test('desk status maps a confirmed plan to PASS and a finished plan to NO-TRADE', () => {
  assert.equal(deskStatus('confirmed'), 'PASS');
  assert.equal(deskStatus('completed'), 'NO-TRADE');
  assert.equal(deskStatus('cancelled'), 'REJECT');
  assert.equal(deskStatus('rejected'), 'REJECT');
  assert.equal(deskStatus('retest'), 'WAIT');
  assert.equal(deskStatus('unavailable'), 'WAIT');
});

test('the setup wait names both chart boundaries before the detail report', () => {
  const watching = deskEntryPlan(chart);
  assert.equal(watching.phase, 'setup');
  assert.match(watching.next, /ใต้ 99\.00/);
  assert.match(watching.next, /เหนือ 108\.00/);
});

test('a target touched before the M5 retest cancels without a confirmed trigger', () => {
  const before = deskEntryPlan(entrySnapshot({offset: 600, m5Bars: [
    bar(asOf, 107, 126, 106, 109),
    bar(asOf + 300, 107, 108, 104, 106),
  ]}));
  assert.equal(before.phase, 'cancelled');
  assert.equal(before.trigger, undefined);
  assert.match(before.reason, /ก่อน M5 ยืนยัน/);
});

test('a target after the M5 retest is a finished plan, not a cancellation', () => {
  const after = deskEntryPlan(entrySnapshot({offset: 600, m5Bars: [
    bar(asOf, 107, 108, 104, 106),
    bar(asOf + 300, 107, 126, 106, 109),
  ]}));
  assert.equal(after.phase, 'completed');
  assert.equal(after.outcome, 'target');
  assert.equal(after.trigger.closedAt, asOf + 300);
  assert.match(after.reason, /หลัง M5 ยืนยัน/);
  assert.equal(deskStatus(after.phase), 'NO-TRADE');
});

test('a stop after the M5 retest is a finished plan with no fill claim', () => {
  const after = deskEntryPlan(entrySnapshot({offset: 600, m5Bars: [
    bar(asOf, 107, 108, 104, 106),
    bar(asOf + 300, 107, 108, 103, 105.5),
  ]}));
  assert.equal(after.phase, 'completed');
  assert.equal(after.outcome, 'stop');
  assert.match(after.reason, /หลัง M5 ยืนยัน/);
});

test('Friday D1 closes remain fresh through the weekend while a missing Monday is stale', () => {
  const monday = Date.parse('2026-12-14T14:35:00Z') / 1000;
  const d1 = [
    bar(Date.parse('2026-12-07T22:00:00Z') / 1000, 3600, 3650, 3580, 3640),
    bar(Date.parse('2026-12-08T22:00:00Z') / 1000, 3640, 3660, 3590, 3650),
    bar(Date.parse('2026-12-09T22:00:00Z') / 1000, 3650, 3670, 3600, 3660),
    bar(Date.parse('2026-12-10T22:00:00Z') / 1000, 3660, 3680, 3610, 3670),
  ];
  const h4 = Array.from({length: 4}, (_, i) => bar(monday - (4 - i) * 14400, 3670, 3685, 3650, 3675));
  const m15 = Array.from({length: 4}, (_, i) => bar(monday - (4 - i) * 900, 3670, 3680, 3660, 3675));
  const snap = {...chart, asOf: monday, calendar: 'eightcap', bars: m15, structureBars: m15,
    contextFrames: [{timeframeSeconds: 86400, bars: d1}, {timeframeSeconds: 14400, bars: h4}]};
  const outlook = chartDeskOutlook(snap, {});
  assert.match(outlook.strategic.reason, /D1/);
  assert.doesNotMatch(outlook.strategic.reason, /D1 ขาด/);
  const stale = chartDeskOutlook({...snap, asOf: monday + 86400}, {});
  assert.match(stale.strategic.reason, /ขาดแท่งปิด/);
});

test('stale closed bars say the report is stale instead of saying no bar exists', () => {
  const snapshot = entrySnapshot();
  const now = snapshot.asOf + 600;
  const stale = deskEntryPlan(snapshot, {now, quote: {...snapshot.bidAsk, time: now}});
  assert.equal(stale.phase, 'unavailable');
  assert.match(stale.reason, /M5/);
  assert.doesNotMatch(stale.reason, /ยังไม่มี/);
});

test('a target touched on the M15 setup candle cancels both sides and clears trigger', () => {
  for (const side of ['long', 'short']) {
    const hit = deskEntryPlan(entrySnapshot({side, setupBar: bar(asOf - 900, 100, 126, 99, 107)}));
    assert.equal(hit.phase, 'cancelled');
    assert.equal(hit.trigger, undefined);
    assert.match(hit.reason, /ตอน M15 ยืนยัน/);
  }
});

test('after M5 confirmation the earliest closed bar decides between stop and target on both sides', () => {
  for (const side of ['long', 'short']) {
    const laterM15 = [bar(asOf, 107, 128, 106, 108)];
    const stopFirst = deskEntryPlan(entrySnapshot({side, offset: 900, laterM15, m5Bars: [
      bar(asOf, 107, 108, 104, 106),
      bar(asOf + 300, 107, 108, 103, 106),
      bar(asOf + 600, 107, 126, 106, 109),
    ]}));
    assert.equal(stopFirst.phase, 'completed');
    assert.equal(stopFirst.outcome, 'stop');
    assert.equal(stopFirst.outcomeAt, asOf + 600);
    assert.match(stopFirst.reason, /SL/);
    const targetFirst = deskEntryPlan(entrySnapshot({side, offset: 900, laterM15, m5Bars: [
      bar(asOf, 107, 108, 104, 106),
      bar(asOf + 300, 107, 126, 106, 109),
      bar(asOf + 600, 107, 108, 103, 106),
    ]}));
    assert.equal(targetFirst.phase, 'completed');
    assert.equal(targetFirst.outcome, 'target');
    assert.equal(targetFirst.outcomeAt, asOf + 600);
    assert.match(targetFirst.reason, /ไม่มีหลักฐาน fill/);
    const sameBar = deskEntryPlan(entrySnapshot({side, offset: 600, m5Bars: [
      bar(asOf, 107, 108, 104, 106),
      bar(asOf + 300, 107, 126, 103, 106),
    ]}));
    assert.equal(sameBar.phase, 'completed');
    assert.equal(sameBar.outcome, 'ambiguous');
    assert.equal(sameBar.outcomeAt, asOf + 600);
    assert.match(sameBar.reason, /ลำดับราคาไม่ชัด/);
  }
});

test('pre-trigger validity and post-trigger structure invalidation keep event order on both sides', () => {
  for (const side of ['long', 'short']) {
    const earlyM5Target = deskEntryPlan(entrySnapshot({side, offset: 600, m5Bars: [
      bar(asOf, 107, 126, 106, 109),
      bar(asOf + 300, 107, 108, 104, 106),
    ]}));
    assert.equal(earlyM5Target.phase, 'cancelled');
    assert.equal(earlyM5Target.trigger, undefined);
    const m5BreakAfterTrigger = deskEntryPlan(entrySnapshot({side, offset: 600, m5Bars: [
      bar(asOf, 107, 108, 104, 106),
      bar(asOf + 300, 107, 108, 104.5, 104.8),
    ]}));
    assert.equal(m5BreakAfterTrigger.phase, 'completed');
    assert.equal(m5BreakAfterTrigger.outcome, 'invalidated');
    assert.equal(m5BreakAfterTrigger.outcomeAt, asOf + 600);
    assert.ok(m5BreakAfterTrigger.trigger);
    assert.match(m5BreakAfterTrigger.reason, /เสียโครงสร้าง/);
    const m15BreakAfterTrigger = deskEntryPlan(entrySnapshot({side, offset: 900,
      laterM15: [bar(asOf, 107, 108, 104, 104)], m5Bars: [
        bar(asOf, 107, 108, 104, 106),
        bar(asOf + 300, 107, 108, 106, 107),
        bar(asOf + 600, 107, 108, 106, 107),
      ]}));
    assert.equal(m15BreakAfterTrigger.phase, 'completed');
    assert.equal(m15BreakAfterTrigger.outcome, 'invalidated');
    assert.equal(m15BreakAfterTrigger.outcomeAt, asOf + 900);
    assert.ok(m15BreakAfterTrigger.trigger);
    const targetBeforeM15Break = deskEntryPlan(entrySnapshot({side, offset: 900,
      laterM15: [bar(asOf, 107, 128, 106, 104)], m5Bars: [
        bar(asOf, 107, 108, 104, 106),
        bar(asOf + 300, 107, 126, 106, 109),
        bar(asOf + 600, 107, 108, 106, 107),
      ]}));
    const oldBreakout = targetBeforeM15Break.candidates.find(candidate =>
      candidate.kind === 'breakout-retest' && candidate.direction === side);
    assert.equal(oldBreakout.status, 'terminal');
    assert.equal(oldBreakout.phase, 'completed');
    assert.equal(oldBreakout.outcome, 'target');
    assert.equal(oldBreakout.outcomeAt, asOf + 600, 'the finished breakout keeps its earlier target event in the audit');
    assert.equal(targetBeforeM15Break.phase, 'retest');
    assert.equal(targetBeforeM15Break.setup.kind, 'reversal');
    assert.equal(targetBeforeM15Break.trigger, undefined);
    assert.match(targetBeforeM15Break.reason, /M15 ปิดกลับที่ขอบ/);
  }
});

test('a quote before the M5 close cannot become a post-trigger outcome', () => {
  for (const side of ['long', 'short']) {
    const bid = side === 'long' ? 126 : 74;
    const beforeClose = deskEntryPlan(entrySnapshot({side, offset: 300, bidAsk: {
      bid, ask: bid + 0.2, time: asOf + 275, status: 'live', source: 'fixture quote',
    }}));
    assert.notEqual(beforeClose.phase, 'completed');
    assert.equal(beforeClose.outcome, undefined);
    assert.equal(beforeClose.phase, 'price');
    assert.equal(beforeClose.trigger.closedAt, asOf + 300);
    const insideBeforeClose = deskEntryPlan(entrySnapshot({side, offset: 300, bidAsk: {
      bid: side === 'long' ? 105.5 : 94.5, ask: side === 'long' ? 105.7 : 94.7,
      time: asOf + 275, status: 'live', source: 'fixture quote',
    }}));
    assert.equal(insideBeforeClose.phase, 'price');
    assert.match(insideBeforeClose.reason, /ก่อนแท่ง M5 ปิดยืนยัน/);
    assert.equal(insideBeforeClose.outcome, undefined);
    const afterClose = deskEntryPlan(entrySnapshot({side, offset: 400, bidAsk: {
      bid, ask: bid + 0.2, time: asOf + 325, status: 'live', source: 'fixture quote',
    }}));
    assert.equal(afterClose.phase, 'completed');
    assert.equal(afterClose.outcome, 'target');
    assert.equal(afterClose.outcomeAt, asOf + 325);
    assert.match(afterClose.reason, /ยังไม่มีแท่งปิดยืนยัน/);
    assert.match(afterClose.reason, /ไม่มีหลักฐาน fill/);
  }
});

test('unverified DXY or news keeps a passing price plan in WAIT context', () => {
  const pending = deskEntryPlan(entrySnapshot({deskStatus: []}));
  assert.equal(pending.phase, 'context');
  assert.equal(deskStatus(pending.phase), 'WAIT');
  assert.match(pending.reason, /DXY/);
  assert.match(pending.reason, /ข่าว\/ปฏิทิน/);
  const dxyMissing = deskEntryPlan(entrySnapshot({deskStatus: [
    {key: 'dxy', state: 'missing', detail: 'no DXY feed'},
    {key: 'macro', state: 'verified', detail: 'fixture verified news calendar'},
  ]}));
  assert.equal(dxyMissing.phase, 'context');
  assert.match(dxyMissing.reason, /DXY/);
  assert.doesNotMatch(dxyMissing.reason, /ข่าว\/ปฏิทิน/);
  const newsPartial = deskEntryPlan(entrySnapshot({deskStatus: [
    {key: 'dxy', state: 'verified', detail: 'fixture verified DXY'},
    {key: 'macro', state: 'partial', detail: 'schedule only'},
  ]}));
  assert.equal(newsPartial.phase, 'context');
  assert.match(newsPartial.reason, /ข่าว\/ปฏิทิน/);
  const spdrPending = deskEntryPlan(entrySnapshot({deskStatus: [
    {key: 'dxy', state: 'verified', detail: 'fixture verified DXY'},
    {key: 'macro', state: 'verified', detail: 'fixture verified news calendar'},
  ]}));
  assert.equal(spdrPending.phase, 'confirmed');
  assert.equal(spdrPending.context.spdr.state, 'pending');
  assert.equal(spdrPending.context.yields.state, 'missing');
  assert.match(spdrPending.context.yields.detail, /ไม่ประเมิน/);
});

test('the report links prior session barriers, M15 range and structural TP1 evidence', () => {
  const sessions = [{session: 'asia', count: 24, firstTime: asOf - 12 * 900, lastTime: asOf - 4 * 900,
    open: 100, close: 102, high: 110, low: 80, highTime: asOf - 8 * 900, lowTime: asOf - 10 * 900}];
  const planned = deskEntryPlan(entrySnapshot({deskSessionRanges: sessions}));
  assert.equal(planned.phase, 'confirmed');
  assert.equal(planned.plan.target, 110);
  assert.match(planned.plan.targetSource, /Asia session high/);
  assert.equal(planned.plan.rewardDistance, 4);
  assert.equal(planned.plan.riskDistance, 2);
  assert.ok(planned.plan.m15RangeAvg > 0);
  assert.ok(planned.volatility.m15RangeAvg > 0);
});

test('an early M5 TP1 touch cancels the setup at that bar on both sides and does not change when a later bar arrives', () => {
  for (const side of ['long', 'short']) {
    const tp = side === 'long' ? '125.00' : '75.00';
    const atFirst = deskEntryPlan(entrySnapshot({side, offset: 300, m5Bars: [
      bar(asOf, 107, 126, 106, 109),
    ]}));
    const afterLater = deskEntryPlan(entrySnapshot({side, offset: 600, m5Bars: [
      bar(asOf, 107, 126, 106, 109),
      bar(asOf + 300, 107, 108, 104, 106),
    ]}));
    for (const result of [atFirst, afterLater]) {
      assert.equal(result.phase, 'cancelled');
      assert.equal(result.outcome, undefined);
      assert.equal(result.trigger, undefined);
      assert.equal(result.plan, undefined);
      assert.equal(result.setup.level.price, side === 'long' ? 105 : 95);
      assert.equal(result.outcomeAt, asOf + 300);
      assert.match(result.reason, new RegExp('TP1 ' + tp.replace('.', '\\.')));
      assert.match(result.reason, /ก่อน M5 ยืนยัน/);
      assert.equal(deskStatus(result.phase), 'REJECT');
    }
    assert.equal(atFirst.reason, afterLater.reason);
    assert.equal(atFirst.outcomeAt, afterLater.outcomeAt);
    assert.deepEqual(atFirst.setup, afterLater.setup);
  }
});

test('an earlier pre-trigger TP1 touch is not rewritten by a later close back across the edge', () => {
  for (const side of ['long', 'short']) {
    const tp = side === 'long' ? '125.00' : '75.00';
    const result = deskEntryPlan(entrySnapshot({side, offset: 900, laterM15: [bar(asOf, 107, 110, 100, 104)], m5Bars: [
      bar(asOf, 107, 126, 106, 109),
      bar(asOf + 300, 107, 108, 104, 106),
      bar(asOf + 600, 107, 108, 101, 103),
    ]}));
    const oldBreakout = result.candidates.find(candidate =>
      candidate.kind === 'breakout-retest' && candidate.direction === side);
    assert.equal(oldBreakout.status, 'terminal');
    assert.equal(oldBreakout.phase, 'cancelled');
    assert.equal(oldBreakout.outcome, undefined);
    assert.equal(oldBreakout.outcomeAt, asOf + 300);
    assert.match(oldBreakout.excludedReason, new RegExp('TP1 ' + tp.replace('.', '\\.')));
    assert.match(oldBreakout.excludedReason, /ก่อน M5 ยืนยัน/);
    assert.equal(result.phase, 'retest', 'a newer valid reversal setup can become primary; the old breakout stays terminal history');
    assert.equal(result.setup.kind, 'reversal');
    assert.equal(result.outcome, undefined);
    assert.equal(result.trigger, undefined);
    assert.equal(result.plan, undefined);
    assert.match(result.reason, /M15 ปิดกลับที่ขอบ/);
  }
});

test('missing pre-confirmation barrier reports WAIT without trigger or RR on both sides', () => {
  for (const side of ['long', 'short']) {
    const snapshot = entrySnapshot({side});
    snapshot.contextFrames = snapshot.contextFrames.filter(frame => frame.timeframeSeconds !== 3600);
    snapshot.deskSessionRanges = [];
    const result = deskEntryPlan(snapshot);
    assert.equal(result.phase, 'structure');
    assert.equal(deskStatus(result.phase), 'WAIT');
    assert.match(result.reason, /แนวกั้น TP1/);
    assert.match(result.reason, /ก่อนยืนยัน/);
    assert.equal(result.trigger, undefined);
    assert.equal(result.plan, undefined);
    assert.equal(result.setup.level.price, side === 'long' ? 105 : 95);
  }
});

// Market-data slice from the Live Eightcap fixture (14 Dec 2026, 15:15-21:30 ICT).
// Tuples are [minutes from 15:15, open, high, low, close]; sessions are the fixture's.
const liveBase = Date.parse('2026-12-14T08:00:00Z') / 1000;
const liveM5Raw = [[0,3694.88,3695.42,3688.2,3691.33],[5,3691.4,3691.94,3688.72,3689.95],[10,3689.98,3693.1,3689.36,3691.77],[15,3691.77,3694.91,3689.37,3692.18],[20,3692.52,3693.09,3688.68,3690.88],[25,3690.89,3691.08,3688.12,3689.36],[30,3689.35,3690.45,3688.22,3688.68],[35,3688.76,3694.9,3688.2,3692.66],[40,3692.71,3696.14,3692.71,3693.68],[45,3693.73,3694.93,3692.44,3692.62],[50,3692.65,3693.16,3691.4,3692.19],[55,3692.2,3692.59,3689.65,3692.34],[60,3692.44,3695.67,3691.81,3693.11],[65,3693,3694.36,3691.85,3692.34],[70,3692.36,3694.21,3691.58,3694.03],[75,3693.93,3697.34,3692.29,3696.15],[80,3696.19,3697.34,3694.73,3696.44],[85,3696.44,3696.69,3692.71,3693.51],[90,3693.5,3695.24,3692.92,3694.64],[95,3694.61,3695.04,3689.52,3689.52],[100,3689.52,3690.69,3689.19,3690.11],[105,3690.33,3694.48,3689.91,3691.75],[110,3691.75,3691.9,3690.26,3690.53],[115,3690.52,3691.67,3689.31,3689.95],[120,3689.86,3690.29,3683.29,3683.86],[125,3683.79,3687.84,3682.69,3685.73],[130,3685.68,3686.99,3680.13,3680.85],[135,3681.17,3682.98,3677.17,3678.08],[140,3678.09,3679.22,3675.59,3679.18],[145,3679.15,3684.5,3678.59,3684.49],[150,3684.61,3687.98,3683.65,3684.86],[155,3684.86,3686.09,3682.81,3683.19],[160,3683.22,3683.41,3680.05,3680.84],[165,3680.72,3682.06,3679.37,3680.02],[170,3680.02,3685.5,3679.18,3684.3],[175,3684.31,3685.91,3683.77,3685.61],[180,3685.64,3688.26,3685.51,3686.04],[185,3686.02,3687.31,3683.54,3687.2],[190,3687.21,3688.07,3686.11,3686.39],[195,3686.47,3688.82,3685.31,3688.15],[200,3688.09,3692.38,3687.86,3690.05],[205,3690.02,3690.45,3686.51,3686.52],[210,3686.73,3689.72,3686.25,3688.28],[215,3688.27,3691.79,3688.27,3690.76],[220,3690.85,3692.13,3690.37,3690.55],[225,3690.56,3691.38,3686.25,3689.67],[230,3689.73,3692.57,3689.71,3692.56],[235,3692.5,3698.4,3691.68,3697.74],[240,3697.75,3700.43,3697.27,3699.71],[245,3699.76,3700.44,3697.81,3698.23],[250,3698.14,3704.49,3698.14,3703.4],[255,3703.4,3703.99,3700.83,3703.9],[260,3703.9,3708.02,3703.87,3707.17],[265,3707.24,3708.56,3703.47,3706.19],[270,3706.12,3712.77,3705.32,3712.77],[275,3712.93,3718.09,3712.93,3713.66],[280,3713.64,3714.97,3710.66,3710.66],[285,3710.72,3711.19,3701.87,3702.94],[290,3702.99,3707.75,3701.98,3702.08],[295,3701.96,3702.68,3694.36,3697.08],[300,3696.79,3700.6,3694.49,3700.43],[305,3700.43,3706.64,3698.34,3700.92],[310,3701.01,3705.63,3699.56,3705.36],[315,3705.15,3711.04,3704.67,3709.05],[320,3708.92,3711.01,3705.78,3709.15],[325,3709.16,3710.62,3704.88,3705.36],[330,3705.36,3706.79,3703.3,3706.79],[335,3706.87,3712.52,3706.2,3710.46],[340,3710.78,3711.06,3707.87,3708.19],[345,3708.01,3709.57,3703.37,3704.14],[350,3704.18,3705.16,3702.04,3704.43],[355,3704.43,3706.25,3704.11,3705.26],[360,3705.69,3705.81,3699.1,3701.22],[365,3701.17,3703.8,3699.31,3699.93],[370,3699.92,3699.92,3696.26,3696.49],[375,3696.6,3697.39,3691.05,3694.69]];
const liveSessions = [{"count":96,"firstTime":1796860800,"lastTime":1796889300,"highTime":1796860800,"lowTime":1796867100,"open":3823.49,"high":3830.71,"low":3754.3,"close":3765.97,"session":"asia"},{"count":60,"firstTime":1796889600,"lastTime":1796907300,"highTime":1796905500,"lowTime":1796890200,"open":3766.02,"high":3791.04,"low":3756.12,"close":3776.63,"session":"london"},{"count":96,"firstTime":1796907600,"lastTime":1796936100,"highTime":1796909400,"lowTime":1796935800,"open":3776.52,"high":3831.45,"low":3692.16,"close":3692.98,"session":"newyork"},{"count":96,"firstTime":1796947200,"lastTime":1796975700,"highTime":1796975700,"lowTime":1796961900,"open":3666.13,"high":3702.67,"low":3641.5,"close":3700.12,"session":"asia"},{"count":60,"firstTime":1796976000,"lastTime":1796993700,"highTime":1796989800,"lowTime":1796976000,"open":3700.18,"high":3740.07,"low":3699.52,"close":3715.15,"session":"london"},{"count":96,"firstTime":1796994000,"lastTime":1797022500,"highTime":1796995800,"lowTime":1797002100,"open":3715.1,"high":3733.61,"low":3683.73,"close":3720.34,"session":"newyork"},{"count":96,"firstTime":1797206400,"lastTime":1797234900,"highTime":1797207600,"lowTime":1797224400,"open":3737.81,"high":3747.64,"low":3699.98,"close":3701.55,"session":"asia"},{"count":60,"firstTime":1797235200,"lastTime":1797252900,"highTime":1797252600,"lowTime":1797244500,"open":3701.47,"high":3718.09,"low":3675.59,"close":3710.66,"session":"london"},{"count":19,"firstTime":1797253200,"lastTime":1797258600,"highTime":1797256200,"lowTime":1797258600,"open":3710.72,"high":3712.52,"low":3691.05,"close":3694.69,"session":"newyork"}];
const liveM5Bars = liveM5Raw.map(([minute, open, high, low, close]) =>
  bar(liveBase + 15 * 60 + minute * 60, open, high, low, close));

function liveFixtureAt(cutoffText) {
  const cutoff = Date.parse(cutoffText) / 1000;
  const m5 = liveM5Bars.filter(item => item.time + 300 <= cutoff);
  const m15 = [];
  for (let i = 0; i + 2 < m5.length; i += 3) {
    const [a, b, c] = [m5[i], m5[i + 1], m5[i + 2]];
    if (b.time !== a.time + 300 || c.time !== b.time + 300 || a.time % 900 !== 0) continue;
    m15.push(bar(a.time, a.open, Math.max(a.high, b.high, c.high), Math.min(a.low, b.low, c.low), c.close));
  }
  return {...chart, mode: 'replay', asOf: cutoff, calendar: 'eightcap', timeframeSeconds: 300,
    source: 'Eightcap MT5', symbol: 'XAUUSD', pricePrecision: 2, history: undefined,
    bars: m5.slice(-24), structureBars: m5, contextFrames: [{timeframeSeconds: 900, bars: m15.slice(-16)}],
    deskSessionRanges: liveSessions.filter(range => range.lastTime < cutoff), deskStatus: [], indicators: []};
}

test('Live fixture preserves the cancelled old plan in the candidate audit when newer usable setups replace it as primary', () => {
  const at2000 = liveFixtureAt('2026-12-14T20:00:00+07:00');
  const at2135 = liveFixtureAt('2026-12-14T21:35:00+07:00');
  const watchAt = Date.parse('2026-12-14T19:00:00+07:00') / 1000;
  const levels2000 = chartDeskWatchLevels(at2000, watchAt);
  const levels2135 = chartDeskWatchLevels(at2135, watchAt);
  assert.deepEqual(levels2000, levels2135);
  assert.deepEqual(levels2000.map(level => [level.side, level.price, level.sourceRef, level.closedAt]), [
    ['upper', 3696.14, 'b3.high', Date.parse('2026-12-14T16:00:00+07:00') / 1000],
    ['lower', 3675.59, 'b10.low', Date.parse('2026-12-14T17:45:00+07:00') / 1000],
  ]);
  const plan2000 = deskEntryPlan(at2000);
  const plan2135 = deskEntryPlan(at2135);
  const oldCandidate = plan => plan.candidates.find(candidate => candidate.kind === 'breakout-retest' &&
    candidate.direction === 'long' && candidate.edge === 3696.14);
  const auditFields = candidate => ({
    kind: candidate.kind, direction: candidate.direction, edge: candidate.edge,
    setupClosedAt: candidate.setupClosedAt, phase: candidate.phase, status: candidate.status,
    outcome: candidate.outcome, outcomeAt: candidate.outcomeAt, target: candidate.target,
    excludedReason: candidate.excludedReason,
  });
  for (const plan of [plan2000, plan2135]) {
    const old = oldCandidate(plan);
    assert.ok(old, 'the old setup remains auditable in both windows');
    assert.equal(old.status, 'terminal');
    assert.equal(old.phase, 'cancelled');
    assert.equal(old.outcome, undefined);
    assert.equal(old.setupClosedAt, Date.parse('2026-12-14T19:15:00+07:00') / 1000);
    assert.equal(old.outcomeAt, Date.parse('2026-12-14T19:30:00+07:00') / 1000);
    assert.equal(old.target, 3702.67);
    assert.match(old.excludedReason, /TP1 3702\.67/);
    assert.match(old.excludedReason, /ก่อน M5 ยืนยัน/);
    assert.equal(plan.candidates.filter(candidate => candidate.selected).length, 1);
  }
  assert.deepEqual(auditFields(oldCandidate(plan2000)), auditFields(oldCandidate(plan2135)));

  assert.equal(plan2000.phase, 'retest', '20:00 selects the still-usable breakout-retest setup with the best structural room');
  assert.equal(plan2000.setup.kind, 'breakout-retest');
  assert.equal(plan2000.setup.level.price, 3698.4);
  assert.equal(plan2000.trigger, undefined);
  assert.equal(plan2000.plan, undefined);
  assert.equal(deskStatus(plan2000.phase), 'WAIT');
  assert.ok(plan2135.candidates.every(candidate => candidate.status === 'terminal'),
    'at 21:35 the fresh window has no eligible setup; the latest finished plan is shown as history');
  assert.equal(plan2135.phase, 'cancelled');
  assert.equal(plan2135.trigger, undefined);
  assert.equal(plan2135.plan, undefined);
  assert.equal(deskStatus(plan2135.phase), 'REJECT');
});

test('rolling time forward re-ranks prior history with a newer setup and keeps frozen evidence when the window rolls', () => {
  const t = text => Date.parse(text) / 1000;
  const at1920 = deskEntryPlan(liveFixtureAt('2026-12-14T19:20:00+07:00'));
  assert.equal(at1920.phase, 'retest');
  assert.equal(at1920.setup.level.price, 3696.14);
  assert.equal(at1920.trigger, undefined);
  const rolled1930 = deskEntryPlan(liveFixtureAt('2026-12-14T19:30:00+07:00'), undefined, at1920);
  assert.equal(rolled1930.phase, 'retest', 'a usable current setup wins by ranking after the prior plan cancels');
  assert.equal(rolled1930.setup.level.price, 3698.4);
  assert.equal(rolled1930.setup.closedAt, t('2026-12-14T19:30:00+07:00'));
  assert.equal(rolled1930.trigger, undefined);
  assert.equal(rolled1930.plan, undefined);
  assert.deepEqual({closedAt: rolled1930.previousPlan.closedAt, direction: rolled1930.previousPlan.direction,
    level: rolled1930.previousPlan.level, phase: rolled1930.previousPlan.phase, outcomeAt: rolled1930.previousPlan.outcomeAt},
    {closedAt: at1920.setup.closedAt, direction: 'long', level: 3696.14, phase: 'cancelled',
      outcomeAt: t('2026-12-14T19:30:00+07:00')});
  assert.match(rolled1930.reason, /Setup ใหม่/);
  assert.match(rolled1930.reason, /คนละแผนกับ Setup เดิม Long 3696\.14 ปิด 19:15/);
  const prior1930 = rolled1930.candidates.find(candidate => candidate.edge === 3696.14 && candidate.direction === 'long');
  assert.equal(prior1930.status, 'terminal');
  assert.equal(prior1930.phase, 'cancelled');
  assert.equal(prior1930.outcomeAt, t('2026-12-14T19:30:00+07:00'));
  assert.match(prior1930.excludedReason, /TP1 3702\.67/);
  assert.equal(rolled1930.candidates.filter(candidate => candidate.selected).length, 1);
  assert.equal(rolled1930.candidates.find(candidate => candidate.selected).edge, 3698.4);
  const fresh2000 = deskEntryPlan(liveFixtureAt('2026-12-14T20:00:00+07:00'));
  assert.equal(fresh2000.phase, 'retest', 'new usable setups become primary after the old plan finished');
  assert.equal(fresh2000.setup.level.price, 3698.4);
  const oldAfterRoll = fresh2000.candidates.find(candidate => candidate.edge === 3696.14 && candidate.direction === 'long');
  assert.equal(oldAfterRoll.phase, 'cancelled');
  assert.equal(oldAfterRoll.status, 'terminal');
  assert.equal(oldAfterRoll.outcomeAt, t('2026-12-14T19:30:00+07:00'), 'the old cancellation timestamp is stable without previous state');
  assert.match(oldAfterRoll.excludedReason, /TP1 3702\.67/);
  const fresh2135 = deskEntryPlan(liveFixtureAt('2026-12-14T21:35:00+07:00'));
  const rolled2135 = deskEntryPlan(liveFixtureAt('2026-12-14T21:35:00+07:00'), undefined, fresh2000);
  assert.equal(rolled2135.phase, fresh2135.phase);
  assert.deepEqual(rolled2135.setup, fresh2135.setup, 'the current ranking selects the same finished history as a fresh load');
  assert.equal(rolled2135.outcomeAt, fresh2135.outcomeAt);
  const prior2135 = rolled2135.candidates.find(candidate => candidate.edge === 3698.4 && candidate.direction === 'long');
  assert.equal(prior2135.phase, 'cancelled', 'the pinned active setup keeps its frozen evidence and closes at the later M5 close back');
  assert.equal(prior2135.status, 'terminal');
  assert.equal(prior2135.outcomeAt, t('2026-12-14T20:15:00+07:00'));
  assert.equal(prior2135.selected, false);
  // Prior result that was already terminal + a newer usable setup labels the replacement.
  // Keep the 19:30 close time but flatten the new setup bar so only the old plan is terminal.
  const terminalSnapshot = liveFixtureAt('2026-12-14T19:30:00+07:00');
  const terminalM15 = terminalSnapshot.contextFrames.find(frame => frame.timeframeSeconds === 900);
  terminalM15.bars[terminalM15.bars.length - 1] = {...terminalM15.bars.at(-1),
    open: 3697.75, high: 3697.75, low: 3694, close: 3695};
  const terminalPrior = deskEntryPlan(terminalSnapshot, undefined, at1920);
  assert.equal(terminalPrior.phase, 'cancelled');
  assert.equal(terminalPrior.setup.level.price, 3696.14);
  assert.equal(terminalPrior.outcomeAt, t('2026-12-14T19:30:00+07:00'));
  const replaced = deskEntryPlan(liveFixtureAt('2026-12-14T20:00:00+07:00'), undefined, terminalPrior);
  assert.equal(replaced.phase, 'retest');
  assert.equal(replaced.setup.closedAt, t('2026-12-14T19:30:00+07:00'));
  assert.equal(replaced.setup.level.price, 3698.4);
  assert.match(replaced.reason, /Setup ใหม่/);
  assert.match(replaced.reason, /คนละแผนกับ Setup เดิม Long 3696\.14 ปิด 19:15/);
  assert.deepEqual({closedAt: replaced.previousPlan.closedAt, direction: replaced.previousPlan.direction,
    level: replaced.previousPlan.level, phase: replaced.previousPlan.phase, outcomeAt: replaced.previousPlan.outcomeAt},
    {closedAt: terminalPrior.setup.closedAt, direction: 'long', level: 3696.14, phase: 'cancelled',
      outcomeAt: terminalPrior.outcomeAt});
  assert.notEqual(replaced.setup.closedAt, terminalPrior.setup.closedAt);
});

test('Replay cutoff ignores bars appended after asOf for fresh and rolled plans', () => {
  const base = liveFixtureAt('2026-12-14T21:35:00+07:00');
  const baseResult = deskEntryPlan(base);
  const future = structuredClone(base);
  const lastM5 = future.structureBars.at(-1).time;
  for (let i = 1; i <= 12; i++) future.structureBars.push(bar(lastM5 + i * 300, 3700, 3800, 3500, 3790));
  const m15frame = future.contextFrames.find(frame => frame.timeframeSeconds === 900);
  const lastM15 = m15frame.bars.at(-1).time;
  for (let i = 1; i <= 4; i++) m15frame.bars.push(bar(lastM15 + i * 900, 3700, 3900, 3400, 3890));
  assert.deepEqual(deskEntryPlan(future), baseResult);
  const early = liveFixtureAt('2026-12-14T19:20:00+07:00');
  const earlyResult = deskEntryPlan(early);
  assert.equal(earlyResult.phase, 'retest');
  const earlyFuture = structuredClone(early);
  const lastEarly = earlyFuture.structureBars.at(-1).time;
  earlyFuture.structureBars.push(bar(lastEarly + 300, 108, 130, 90, 100));
  assert.deepEqual(deskEntryPlan(earlyFuture), earlyResult);
  const rolled = deskEntryPlan(liveFixtureAt('2026-12-14T19:30:00+07:00'), undefined, earlyResult);
  assert.deepEqual(deskEntryPlan(liveFixtureAt('2026-12-14T19:30:00+07:00'), undefined, deskEntryPlan(earlyFuture)), rolled);
});

test('missing pre-plan history or a missing M5 sequence yields WAIT instead of a fabricated edge', () => {
  const missingM15 = liveFixtureAt('2026-12-14T21:35:00+07:00');
  missingM15.structureBars = missingM15.structureBars.slice(-30);
  missingM15.bars = missingM15.structureBars.slice(-24);
  assert.deepEqual(chartDeskWatchLevels(missingM15, Date.parse('2026-12-14T19:00:00+07:00') / 1000), []);
  const missing = deskEntryPlan(missingM15);
  assert.equal(missing.phase, 'unavailable');
  assert.equal(deskStatus(missing.phase), 'WAIT');
  assert.equal(missing.setup, undefined);
  assert.equal(missing.trigger, undefined);
  assert.equal(missing.plan, undefined);
  assert.match(missing.reason, /ประวัติ M15 ก่อนแท่ง Setup ไม่ครบ/);
  const at1920 = deskEntryPlan(liveFixtureAt('2026-12-14T19:20:00+07:00'));
  const gap = liveFixtureAt('2026-12-14T21:35:00+07:00');
  gap.structureBars = gap.structureBars.slice(-20);
  gap.bars = gap.structureBars.slice(-24);
  const rolledGap = deskEntryPlan(gap, undefined, at1920);
  assert.equal(rolledGap.phase, 'unavailable');
  assert.equal(deskStatus(rolledGap.phase), 'WAIT');
  assert.equal(rolledGap.trigger, undefined);
  assert.equal(rolledGap.plan, undefined);
  assert.deepEqual(rolledGap.setup, at1920.setup);
  assert.match(rolledGap.reason, /แท่ง M5 หลัง Setup ขาดช่วง/);
});

function liveM15FixtureAt(cutoffText) {
  const cutoff = Date.parse(cutoffText) / 1000;
  const m15all = [];
  for (let i = 0; i + 2 < liveM5Bars.length; i += 3) {
    const [a, b, c] = [liveM5Bars[i], liveM5Bars[i + 1], liveM5Bars[i + 2]];
    if (b.time !== a.time + 300 || c.time !== b.time + 300 || a.time % 900 !== 0) continue;
    m15all.push(bar(a.time, a.open, Math.max(a.high, b.high, c.high), Math.min(a.low, b.low, c.low), c.close));
  }
  const m15 = m15all.filter(item => item.time + 900 <= cutoff);
  const m5 = liveM5Bars.filter(item => item.time + 300 <= cutoff).slice(-16);
  return {...chart, mode: 'replay', asOf: cutoff, calendar: 'eightcap', timeframeSeconds: 900,
    source: 'Eightcap MT5', symbol: 'XAUUSD', pricePrecision: 2, history: undefined,
    bars: m15.slice(-24), structureBars: m15, contextFrames: [{timeframeSeconds: 300, bars: m5}],
    deskSessionRanges: liveSessions.filter(range => range.lastTime < cutoff), deskStatus: [], indicators: []};
}

test('M15 chart keeps its setup while M5 context covers it and re-ranks prior history with a fresh setup', () => {
  const t = text => Date.parse(text) / 1000;
  const at1920 = deskEntryPlan(liveM15FixtureAt('2026-12-14T19:20:00+07:00'));
  assert.equal(at1920.phase, 'retest');
  assert.equal(at1920.setup.level.price, 3696.14);
  assert.equal(at1920.setup.closedAt, t('2026-12-14T19:15:00+07:00'));
  const fresh2000 = deskEntryPlan(liveM15FixtureAt('2026-12-14T20:00:00+07:00'));
  assert.equal(fresh2000.phase, 'retest');
  assert.equal(fresh2000.setup.kind, 'breakout-retest');
  assert.equal(fresh2000.setup.level.price, 3698.4);
  assert.equal(fresh2000.setup.closedAt, t('2026-12-14T19:30:00+07:00'));
  const oldAt2000 = fresh2000.candidates.find(candidate => candidate.direction === 'long' && candidate.edge === 3696.14);
  assert.equal(oldAt2000.status, 'terminal');
  assert.equal(oldAt2000.phase, 'cancelled');
  assert.equal(oldAt2000.outcomeAt, t('2026-12-14T19:30:00+07:00'));
  assert.match(oldAt2000.excludedReason, /TP1 3702\.67/);
  assert.equal(fresh2000.trigger, undefined);
  assert.equal(fresh2000.plan, undefined);
  const rolled2000 = deskEntryPlan(liveM15FixtureAt('2026-12-14T20:00:00+07:00'), undefined, at1920);
  assert.equal(rolled2000.phase, 'retest', 'the current usable setup is selected while the prior becomes terminal history');
  assert.equal(rolled2000.setup.closedAt, t('2026-12-14T19:30:00+07:00'));
  assert.equal(rolled2000.setup.level.price, 3698.4);
  assert.match(rolled2000.reason, /Setup ใหม่/);
  assert.equal(rolled2000.previousPlan.level, 3696.14);
  assert.equal(rolled2000.previousPlan.phase, 'cancelled');
  assert.equal(rolled2000.previousPlan.outcomeAt, oldAt2000.outcomeAt);
  const priorAt2000 = rolled2000.candidates.find(candidate => candidate.direction === 'long' && candidate.edge === 3696.14);
  assert.equal(priorAt2000.status, 'terminal');
  assert.equal(priorAt2000.phase, 'cancelled');
  assert.equal(priorAt2000.outcomeAt, oldAt2000.outcomeAt);
  assert.equal(rolled2000.candidates.filter(candidate => candidate.selected).length, 1);
  assert.equal(rolled2000.candidates.find(candidate => candidate.selected).edge, 3698.4);
  assert.equal(rolled2000.trigger, undefined);
  assert.equal(rolled2000.plan, undefined);
  const fresh2135 = deskEntryPlan(liveM15FixtureAt('2026-12-14T21:35:00+07:00'));
  assert.equal(fresh2135.phase, 'cancelled');
  assert.equal(fresh2135.setup.closedAt, t('2026-12-14T20:30:00+07:00'));
  assert.equal(fresh2135.setup.level.price, 3697.34);
  assert.notEqual(fresh2135.setup.closedAt, fresh2000.setup.closedAt);
  assert.equal(fresh2135.trigger, undefined);
  assert.equal(fresh2135.plan, undefined);
  assert.equal(fresh2135.candidates.some(candidate => candidate.edge === 3698.4), false,
    'the rolled window cannot rediscover the older setup by itself');
  const rolled2135 = deskEntryPlan(liveM15FixtureAt('2026-12-14T21:35:00+07:00'), undefined, fresh2000);
  assert.equal(rolled2135.phase, fresh2135.phase);
  assert.deepEqual(rolled2135.setup, fresh2135.setup);
  assert.equal(rolled2135.outcomeAt, fresh2135.outcomeAt);
  assert.equal(rolled2135.trigger, undefined);
  assert.equal(rolled2135.plan, undefined);
  assert.equal(rolled2135.previousPlan, undefined);
  const priorAt2135 = rolled2135.candidates.find(candidate => candidate.direction === 'long' &&
    candidate.edge === 3698.4 && candidate.setupClosedAt === fresh2000.setup.closedAt);
  assert.ok(priorAt2135, 'the frozen prior setup stays in the candidate audit after its window bar rolled out');
  assert.equal(priorAt2135.status, 'unavailable');
  assert.equal(priorAt2135.phase, 'unavailable');
  assert.equal(priorAt2135.selected, false);
  assert.match(priorAt2135.excludedReason, /แท่ง M5 หลัง Setup ขาดช่วง/);
});
