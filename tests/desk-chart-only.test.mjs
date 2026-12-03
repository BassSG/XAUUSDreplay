import assert from 'node:assert/strict';
import {test} from 'node:test';
import {captureChartAnalysis, reviewAnalysisPlan, deskExecutionBlock} from '../src/lib/chart-analysis.ts';
import {chartDeskSections} from '../src/lib/chart-analysis-desk.ts';
import {chartDeskChecklist, chartDeskExecutionWait, chartDeskLevels} from '../src/lib/desk-chart-levels.ts';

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
  assert.match(chartDeskExecutionWait(simulated, review.deskPlan), /ต้นทุนจริง/);
  const checks = chartDeskChecklist(simulated, review.deskPlan);
  assert.equal(checks.find(check => check.label === 'Net RR หลังต้นทุน').pass, false);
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
});

test('the report keeps only chart-derived sections', () => {
  const ids = chartDeskSections.map(([id]) => id);
  assert.deepEqual(ids, ['01', '02', '03', '04', '05', '10', '11', '12', '13', '14', '15', '16', '18', '19', '20']);
  for (const forbidden of ['06', '07', '08', '09', '17']) assert.ok(!ids.includes(forbidden));
});
