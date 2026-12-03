import assert from 'node:assert/strict';
import {test} from 'node:test';
import {captureChartAnalysis, reviewAnalysisPlan, deskExecutionBlock} from '../src/lib/chart-analysis.ts';
import {chartDeskSections, deskSections} from '../src/lib/chart-analysis-desk.ts';
import {chartDeskChecklist, chartDeskDecision, chartDeskFrameRows, chartDeskLevels,
  chartDeskReportPlanMetrics, chartDeskVisibleText} from '../src/lib/desk-chart-levels.ts';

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
