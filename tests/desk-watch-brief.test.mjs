import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {captureChartAnalysis} from '../src/lib/chart-analysis.ts';
import {chartDeskOutlook} from '../src/lib/desk-chart-outlook.ts';
import {chartDeskWatchLevels} from '../src/lib/desk-chart-levels.ts';
import {deskEntryPlan} from '../src/lib/desk-entry-plan.ts';
import {deskWatchBrief} from '../src/lib/desk-watch-brief.ts';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/eightcap-20261215-watch-brief.json', import.meta.url), 'utf8'));
const snapshotOf = (key) => structuredClone(fixture.cases[key].snapshot);
const epoch = (iso) => Date.parse(iso) / 1000;
function evaluate(snapshot, live, prior) {
  const entry = deskEntryPlan(snapshot, live, prior);
  return {entry, brief: deskWatchBrief(snapshot, entry)};
}
const lineOf = (brief, kind) => brief.chart.lines.filter(line => line.kind === kind);

test('real Eightcap case A 11:50:34: old Long plan ended before M5; close levels stay reference only', () => {
  const snapshot = snapshotOf('A');
  const lastM15 = snapshot.bars.at(-1);
  const lastM5 = snapshot.contextFrames.find(frame => frame.timeframeSeconds === 300).bars.at(-1);
  assert.deepEqual([lastM15.open, lastM15.high, lastM15.low, lastM15.close], [3695.87, 3699.73, 3695.48, 3697.17]);
  assert.deepEqual([lastM5.open, lastM5.high, lastM5.low, lastM5.close], [3697.18, 3698.58, 3695.88, 3698.56]);
  assert.ok(lastM5.low <= 3696.14 && lastM5.high >= 3696.14, 'the 11:50 M5 bar touched the old 3696.14 edge after cancellation');

  const {entry, brief} = evaluate(snapshot);
  assert.equal(entry.phase, 'cancelled');
  assert.equal(entry.setup.direction, 'long');
  assert.equal(entry.setup.level.price, 3696.14);
  assert.equal(entry.setup.closedAt, epoch('2026-12-15T04:45:00Z'));
  assert.equal(entry.trigger, undefined);
  assert.equal(entry.plan, undefined);
  assert.equal(entry.outcome, undefined);
  assert.equal(entry.outcomeAt, epoch('2026-12-15T04:45:00Z'));
  assert.match(entry.reason, /TP1 3697\.34 ตอน M15 ยืนยัน/);
  assert.deepEqual(entry.levels, chartDeskWatchLevels(snapshot, entry.lastM15));
  assert.deepEqual(entry.levels.map(level => level.price), [3697.34, 3695.55]);

  assert.equal(brief.status, 'REJECT');
  assert.equal(brief.terminal, true);
  assert.equal(brief.expired, false);
  assert.match(brief.headline, /^ไม่มีแผน · แผนเดิมจบแล้ว/);
  assert.match(brief.nextStep, /ยังไม่มีแผนที่ผ่าน/);
  assert.equal(brief.reference.asOfText, '11:50:34');
  assert.equal(brief.reference.lastM15, epoch('2026-12-15T04:45:00Z'));
  assert.equal(brief.reference.lastM5, epoch('2026-12-15T04:50:00Z'));
  assert.equal(brief.reference.expiryLabel, 'อ้างอิงเวลาจำลอง · ไม่หมดอายุตามนาฬิกาจริง');

  assert.equal(brief.activePlan, undefined);
  assert.equal(brief.oldPlan.phase, 'cancelled');
  assert.equal(brief.oldPlan.direction, 'long');
  assert.equal(brief.oldPlan.edgeText, '3696.14');
  assert.equal(brief.oldPlan.edgeSourceRef, 'sb225.high');
  assert.equal(brief.oldPlan.targetText, '3697.34');
  assert.match(brief.oldPlan.endLabel, /ยกเลิกก่อน M5 ยืนยัน \(แตะ TP1\)/);
  assert.equal(brief.oldPlan.outcomeAt, epoch('2026-12-15T04:45:00Z'));
  assert.equal(brief.oldPlan.outcome, undefined, 'a TP1 touch is not a fill or a completed outcome');
  assert.equal(brief.oldPlan.history, undefined, 'cancelled before trigger has no Entry/SL/RR history');

  assert.deepEqual(brief.watchZones, [], 'the fresh 3697.34/3695.55 pair is squeezed inside the M15 average range');
  assert.match(brief.noZoneReason, /เบียดกัน/);
  assert.match(brief.noZoneReason, /3697\.34/);
  assert.match(brief.noZoneReason, /3695\.55/);
  assert.match(brief.noZoneReason, /1\.79/);
  assert.match(brief.noZoneReason, /6\.46/);
  assert.equal(brief.references.length, 2);
  assert.deepEqual(brief.references.map(item => [item.price, item.label, item.draw]), [
    [3697.34, 'แนวอ้างอิงฝั่งบน (เบียดกัน)', false],
    [3695.55, 'แนวอ้างอิงฝั่งล่าง (เบียดกัน)', false],
  ], 'the narrow pair moves to the details and is not drawn while the reference frame is the focus');
  assert.match(brief.references[0].detail, /แนวกั้นแรก 3700\.39.*ห่าง 3\.05/);
  assert.match(brief.references[1].detail, /แนวกั้นแรก 3694\.36.*ห่าง 1\.19/);
  assert.equal(brief.frame.bar.high, 3699.73);
  assert.equal(brief.frame.bar.low, 3695.48);
  assert.deepEqual([brief.frame.above.price, brief.frame.above.distance, brief.frame.below.price, brief.frame.below.distance],
    [3700.39, 0.66, 3694.36, 1.12]);
  assert.match(brief.frame.text, /กรอบอ้างอิง M15 ปิด 11:45 ICT: High 3699\.73 \/ Low 3695\.48/);

  assert.equal(brief.shortReason, 'ยกเลิกก่อน M5 ยืนยัน · แตะ TP1 3697.34 ตอน M15 ปิด');
  assert.equal(brief.focus.kind, 'frame');
  assert.equal(brief.focus.title, 'รอ M15 ปิดพ้นกรอบอ้างอิง 3695.48–3699.73');
  assert.match(brief.focus.note, /ไม่มีแผนให้เข้า/);
  assert.deepEqual(brief.focus.levels.map(level => [level.side, level.priceText, level.barrier?.priceText,
    level.barrier?.distanceText, level.barrier?.volatilityText]), [
    ['upper', '3699.73', '3700.39', '0.66', '0.10 × ช่วง M15 เฉลี่ย'],
    ['lower', '3695.48', '3694.36', '1.12', '0.17 × ช่วง M15 เฉลี่ย'],
  ]);
  assert.match(brief.nextStep, /รอ M15 ปิดพ้นกรอบอ้างอิง 3695\.48–3699\.73/);
  assert.match(brief.nextStep, /3700\.39 ห่าง 0\.66/);
  assert.match(brief.nextStep, /3694\.36 ห่าง 1\.12/);
  assert.match(brief.nextStep, /ยังไม่มีแผนที่ผ่าน/);

  assert.deepEqual(brief.chart.lines.map(line => [line.kind, line.low, line.label]), [
    ['frame', 3699.73, 'กรอบอ้างอิงบน 3699.73'],
    ['frame', 3695.48, 'กรอบอ้างอิงล่าง 3695.48'],
    ['barrier', 3700.39, 'แนวกั้นบน 3700.39'],
    ['barrier', 3694.36, 'แนวกั้นล่าง 3694.36'],
  ], 'the chart draws the same frame edges and first barriers shown in the panel header');
  assert.ok(!brief.chart.lines.some(line => line.low === 3697.34 || line.low === 3695.55), 'narrow pair is not drawn');
  for (const forbidden of ['watch', 'entry-zone', 'stop', 'target'])
    assert.equal(lineOf(brief, forbidden).length, 0, forbidden + ' must not draw for the finished old plan');
  assert.equal(brief.chart.title, 'REJECT · รอกรอบอ้างอิง 3695.48–3699.73');
  assert.equal(brief.chart.detail, 'กรอบอ้างอิง · เหนือ 3700.39 (ห่าง 0.66) / ใต้ 3694.36 (ห่าง 1.12) · ไม่มีแผนให้เข้า');
  assert.equal(brief.chart.reference, 'อ้างอิง 11:50:34 ICT · เวลาจำลอง');
  assert.equal(brief.chart.referenceAt, snapshot.asOf);
});

test('appending bars after the cutoff leaves real case A at 11:50:34 unchanged', () => {
  const snapshot = snapshotOf('A');
  const base = evaluate(snapshot);
  const future = structuredClone(snapshot);
  const {m15, m5} = fixture.cases.A.futureBars;
  assert.equal(m15.length, 1);
  assert.ok(m15[0].time + 900 > snapshot.asOf, 'future M15 bar closes after cutoff');
  assert.ok(m5.every(bar => bar.time + 300 > snapshot.asOf), 'future M5 bars close after cutoff');
  future.structureBars.push(...m15);
  future.bars.push(...m15);
  const m5Frame = future.contextFrames.find(frame => frame.timeframeSeconds === 300);
  m5Frame.bars.push(...m5);
  future.deskSessionRanges.push({session: 'london', count: 1, firstTime: m15[0].time, lastTime: m15[0].time,
    high: 9999, low: 1, open: 3697.18, close: 3702.52, highTime: m15[0].time, lowTime: m15[0].time});
  const after = evaluate(future);
  assert.equal(after.entry.phase, 'cancelled');
  assert.equal(after.entry.trigger, undefined);
  assert.equal(after.entry.plan, undefined);
  assert.deepEqual(after.entry.levels, base.entry.levels);
  assert.deepEqual(after.brief, base.brief);
  assert.match(after.brief.frame.text, /11:45 ICT: High 3699\.73 \/ Low 3695\.48/);
  assert.ok(!after.brief.sessionReferences.some(item => /9999|9000/.test(item.priceText + item.detail)));
});

test('real Eightcap case B 07:19:34: chart and panel use the active edge 3666.91, not the fresh 3672.14/3665.11 pair', () => {
  const snapshot = snapshotOf('B');
  const lastM15 = snapshot.bars.at(-1);
  assert.deepEqual([lastM15.open, lastM15.high, lastM15.low, lastM15.close], [3664.41, 3670.74, 3656.69, 3670.51]);
  const {entry, brief} = evaluate(snapshot);
  assert.equal(entry.phase, 'retest');
  assert.equal(entry.setup.direction, 'long');
  assert.equal(entry.setup.level.price, 3666.91);
  assert.equal(entry.setup.level.sourceRef, 'sb295.high');
  assert.equal(entry.setup.closedAt, epoch('2026-12-15T00:15:00Z'));
  assert.equal(entry.setup.evidence.target.price, 3672.14);
  assert.equal(entry.trigger, undefined);
  assert.deepEqual(entry.levels.map(level => level.price), [3672.14, 3665.11], 'entry.levels are the fresh next-bar levels, not the old setup range');

  assert.equal(brief.status, 'WAIT');
  assert.equal(brief.terminal, false);
  assert.equal(brief.headline, 'ยังไม่มีแผน · รอ M5 กลับทดสอบ 3666.91');
  assert.match(brief.reason, /M15 ปิดพ้น 3666\.91/);
  assert.equal(brief.reference.asOfText, '07:19:34');
  assert.equal(brief.reference.lastM15, epoch('2026-12-15T00:15:00Z'));
  assert.equal(brief.reference.lastM5, epoch('2026-12-15T00:15:00Z'));

  assert.equal(brief.activePlan.stage, 'retest');
  assert.equal(brief.activePlan.direction, 'long');
  assert.equal(brief.activePlan.edge, 3666.91);
  assert.equal(brief.activePlan.edgeSourceRef, 'sb295.high');
  assert.equal(brief.activePlan.barrier.price, 3672.14);
  assert.equal(brief.activePlan.barrier.distanceText, '5.23');
  assert.equal(brief.activePlan.candidate, undefined, 'Entry, SL and RR stay uncomputed before the M5 confirmation');
  assert.deepEqual(brief.activePlan.waitingFor, ['M5 กลับมาทดสอบขอบเดิมและปิดยืนยัน']);
  assert.equal(brief.shortReason, 'M15 ปิดพ้น 3666.91 แล้ว · ยังไม่มี M5 กลับมาทดสอบและปิดยืนยัน');
  assert.equal(brief.focus.kind, 'active');
  assert.equal(brief.focus.title, 'รอ M5 กลับทดสอบ 3666.91 และปิดเหนือขอบเดิม');
  assert.deepEqual([brief.focus.levels[0].priceText, brief.focus.levels[0].barrier?.priceText,
    brief.focus.levels[0].barrier?.distanceText], ['3666.91', '3672.14', '5.23']);
  assert.deepEqual(brief.missing, ['M5 กลับมาทดสอบขอบเดิมและปิดยืนยัน'], 'no squeezed/main-zone missing text is added while an active plan exists');

  assert.equal(brief.watchZones.length, 1);
  const zone = brief.watchZones[0];
  assert.deepEqual([zone.origin, zone.stage, zone.side, zone.price, zone.sourceRef, zone.barrier.price],
    ['active', 'retest', 'upper', 3666.91, 'sb295.high', 3672.14]);
  assert.ok(Math.abs(zone.volatilityMultiple - 5.23 / entry.volatility.m15RangeAvg) < 1e-9);
  assert.ok(!brief.watchZones.some(item => item.price === 3672.14 || item.price === 3665.11));
  assert.equal(brief.references.length, 1);
  assert.deepEqual([brief.references[0].price, brief.references[0].label, brief.references[0].draw],
    [3665.11, 'แนวอ้างอิงฝั่งตรงข้าม', false]);
  assert.deepEqual([brief.frame.above.price, brief.frame.above.distance], [3672.14, 1.4]);
  assert.deepEqual([brief.frame.below.price, brief.frame.below.distance], [3654.32, 2.37]);

  assert.deepEqual(brief.chart.lines.map(line => [line.kind, line.low, line.high, line.label]), [
    ['watch', 3666.91, 3666.91, 'รอ M5 3666.91'],
    ['barrier', 3672.14, 3672.14, 'TP1 3672.14'],
  ]);
  for (const forbidden of ['entry-zone', 'stop', 'target', 'reference'])
    assert.equal(lineOf(brief, forbidden).length, 0, forbidden + ' is not drawn in the retest stage');
  assert.equal(brief.chart.title, 'WAIT · รอ M5 ทดสอบ 3666.91');
  assert.equal(brief.chart.detail, 'แนวกั้นแรก/TP1 3672.14 · ห่าง 5.23');
  assert.equal(brief.chart.reference, 'อ้างอิง 07:19:34 ICT · เวลาจำลอง');
});

test('real Eightcap transition 07:19:34 to 07:20:00 cancels the plan at the next M5 close without a trigger', () => {
  const first = evaluate(snapshotOf('B'));
  const nextSnapshot = snapshotOf('B2');
  const withPrior = evaluate(nextSnapshot, undefined, first.entry);
  const fresh = evaluate(nextSnapshot);
  for (const {entry, brief} of [withPrior, fresh]) {
    assert.equal(entry.phase, 'cancelled');
    assert.equal(entry.setup.level.price, 3666.91);
    assert.equal(entry.setup.closedAt, epoch('2026-12-15T00:15:00Z'));
    assert.equal(entry.lastM5, epoch('2026-12-15T00:15:00Z') + 300, '07:20:00 ICT M5 close');
    assert.equal(entry.lastM15, epoch('2026-12-15T00:15:00Z'));
    assert.equal(entry.outcomeAt, epoch('2026-12-15T00:20:00Z'));
    assert.equal(entry.trigger, undefined, 'the 07:20 M5 high 3676.26 hit TP1 before touching the 3666.91 edge');
    assert.equal(entry.plan, undefined);
    assert.match(entry.reason, /TP1 3672\.14 ก่อน M5 ยืนยัน/);
    assert.equal(brief.reference.asOfText, '07:20:00');
    assert.equal(brief.status, 'REJECT');
    assert.equal(brief.activePlan, undefined);
    assert.equal(brief.oldPlan.edgeText, '3666.91');
    assert.equal(brief.oldPlan.targetText, '3672.14');
    assert.equal(brief.oldPlan.outcomeAt, epoch('2026-12-15T00:20:00Z'));
    assert.deepEqual(brief.watchZones.map(zone => [zone.origin, zone.side, zone.price, zone.barrier.price]), [
      ['fresh', 'upper', 3672.14, 3678.5],
      ['fresh', 'lower', 3665.11, 3660.32],
    ]);
    assert.deepEqual(brief.chart.lines.map(line => [line.kind, line.low]), [
      ['watch', 3672.14], ['watch', 3665.11],
    ]);
    assert.equal(brief.chart.title, 'REJECT · แผนเดิมจบ · ยังไม่มีแผน');
    assert.equal(brief.chart.detail, 'เฝ้า M15 ปิดพ้น 3672.14 / 3665.11 · แนวกั้น 3678.50 / 3660.32 · ห่าง 6.36 / 4.79');
    assert.equal(brief.shortReason, 'ยกเลิกก่อน M5 ยืนยัน · แตะ TP1 3672.14');
    assert.equal(brief.focus.kind, 'zones');
    assert.deepEqual(brief.focus.levels.map(level => [level.side, level.priceText, level.barrier?.priceText,
      level.barrier?.distanceText]), [
      ['upper', '3672.14', '3678.50', '6.36'],
      ['lower', '3665.11', '3660.32', '4.79'],
    ]);
  }
  assert.deepEqual(withPrior.brief, fresh.brief);
});

function sliceAt(source, asOf) {
  const snapshot = structuredClone(source);
  snapshot.asOf = asOf;
  const keep = (bars, seconds) => bars.filter(bar => bar.time + seconds <= asOf);
  snapshot.structureBars = keep(snapshot.structureBars, 900);
  snapshot.bars = keep(snapshot.bars, 900).slice(-24);
  snapshot.contextFrames = snapshot.contextFrames.map(frame => ({...frame, bars: keep(frame.bars, frame.timeframeSeconds)}))
    .filter(frame => frame.bars.length >= 4);
  snapshot.deskSessionRanges = snapshot.deskSessionRanges.filter(range => range.lastTime + 900 <= asOf);
  delete snapshot.history;
  return snapshot;
}

test('closed-bar timing: M15 11:45 enters at 11:45:00 close and M5 11:50 at 11:50:00; the later touch is not an entry', () => {
  const a = snapshotOf('A');
  const beforeM15Close = sliceAt(a, epoch('2026-12-15T04:44:59Z'));
  const {entry: early, brief: earlyBrief} = evaluate(beforeM15Close);
  assert.equal(early.lastM15, epoch('2026-12-15T04:30:00Z'), 'at 11:44:59 ICT the M15 bar closing 11:45 is not closed yet');
  assert.equal(early.lastM5, epoch('2026-12-15T04:40:00Z'));
  assert.notEqual(earlyBrief.oldPlan?.edgeText, '3696.14', 'the 11:45-ended Long plan does not exist before the 11:45 close');
  assert.notEqual(earlyBrief.oldPlan?.setupClosedAt, epoch('2026-12-15T04:45:00Z'));
  assert.ok(early.setup === undefined || early.setup.closedAt !== epoch('2026-12-15T04:45:00Z'));
  assert.ok(early.outcomeAt !== epoch('2026-12-15T04:45:00Z'));

  const atM15Close = sliceAt(a, epoch('2026-12-15T04:45:00Z'));
  const m15Close = evaluate(atM15Close);
  assert.equal(m15Close.entry.lastM15, epoch('2026-12-15T04:45:00Z'));
  assert.equal(m15Close.entry.lastM5, epoch('2026-12-15T04:45:00Z'));
  assert.equal(m15Close.entry.phase, 'cancelled');
  assert.match(m15Close.entry.reason, /TP1 3697\.34 ตอน M15 ยืนยัน/);
  assert.equal(m15Close.entry.outcomeAt, epoch('2026-12-15T04:45:00Z'));
  assert.equal(m15Close.entry.trigger, undefined);

  const beforeM5Close = sliceAt(a, epoch('2026-12-15T04:49:59Z'));
  const m5Early = evaluate(beforeM5Close);
  assert.equal(m5Early.entry.lastM5, epoch('2026-12-15T04:45:00Z'), 'at 11:49:59 the M5 bar closing 11:50 is still open');
  assert.equal(m5Early.entry.phase, 'cancelled');

  const atM5Close = sliceAt(a, epoch('2026-12-15T04:50:00Z'));
  const m5Close = evaluate(atM5Close);
  assert.equal(m5Close.entry.lastM5, epoch('2026-12-15T04:50:00Z'));
  assert.equal(m5Close.entry.phase, 'cancelled');
  assert.equal(m5Close.entry.trigger, undefined, 'the 11:50 M5 bar touched 3696.14 only after the plan ended');
  assert.equal(m5Close.entry.plan, undefined);
  assert.equal(m5Close.entry.outcomeAt, epoch('2026-12-15T04:45:00Z'));
  assert.equal(m5Close.brief.activePlan, undefined);
  assert.deepEqual(m5Close.brief.watchZones, []);
  assert.equal(m5Close.brief.status, 'REJECT');
  const at505034 = evaluate(sliceAt(a, epoch('2026-12-15T04:50:34Z')));
  assert.equal(at505034.entry.reason, m5Close.entry.reason);
  assert.equal(at505034.entry.outcomeAt, m5Close.entry.outcomeAt);
  assert.deepEqual(at505034.entry.levels, m5Close.entry.levels);
});

// Labeled synthetic fixture (not real market data) for before/after M5 and gate cases.
const labeledAsOf = Date.parse('2026-12-03T10:00:00Z') / 1000;
const bar = (time, open, high, low, close) => ({time, open, high, low, close});
const labeledBars = [
  bar(labeledAsOf - 4 * 900, 104, 108, 99, 105),
  bar(labeledAsOf - 3 * 900, 103, 106, 100, 102),
  bar(labeledAsOf - 2 * 900, 102, 103, 101, 102),
  bar(labeledAsOf - 900, 102, 104, 101, 102.5),
];
const labeledD1 = [
  bar(Date.UTC(2026, 10, 27) / 1000, 3600, 3640, 3580, 3620),
  bar(Date.UTC(2026, 10, 28) / 1000, 3620, 3650, 3590, 3630),
  bar(Date.UTC(2026, 10, 29) / 1000, 3630, 3660, 3600, 3640),
  bar(Date.UTC(2026, 10, 30) / 1000, 3640, 3670, 3610, 3650),
  bar(Date.UTC(2026, 11, 1) / 1000, 3650, 3680, 3620, 3635),
];
const labeledM5Base = Array.from({length: 6}, (_, i) => bar(labeledAsOf - (6 - i) * 300, 102, 104, 101, 102.5));
const labeledChart = captureChartAnalysis({mode: 'replay', symbol: 'XAUUSD', source: 'Eightcap MT5',
  calendar: 'utc', timeframeSeconds: 900, asOf: labeledAsOf}, labeledBars, [],
{drawings: [], tables: [], studies: [], current: true},
[{timeframeSeconds: 86400, bars: labeledD1}, {timeframeSeconds: 300, bars: labeledM5Base}]);
assert.ok(labeledChart);
const verifiedSources = [
  {key: 'dxy', state: 'verified', detail: 'fixture verified DXY', source: 'fixture'},
  {key: 'macro', state: 'verified', detail: 'fixture verified news calendar', source: 'fixture'},
  {key: 'spdr', state: 'verified', detail: 'fixture verified SPDR', source: 'fixture'},
];

function labeledSnapshot({side = 'long', m5Bars, laterM15 = [], mode = 'live', offset = 300,
  deskStatus = verifiedSources, setupBar, bidAsk} = {}) {
  const flip = (row) => side === 'long' ? row
    : {...row, low: 200 - row.high, high: 200 - row.low, open: 200 - row.open, close: 200 - row.close};
  const base = Array.from({length: 6}, (_, i) => bar(labeledAsOf - (7 - i) * 900, 100, 105, 95, 100));
  const active = [...base, setupBar ?? bar(labeledAsOf - 900, 100, 108, 99, 107), ...laterM15].map(flip);
  const hour = Array.from({length: 4}, (_, i) => flip(bar(labeledAsOf - (5 - i) * 3600, 100, 125, 75, 100)));
  const path = [...labeledM5Base, ...(m5Bars ?? [bar(labeledAsOf, 107, 108, 104, 106)])].map(flip);
  const time = labeledAsOf + offset;
  const bid = side === 'long' ? 105.5 : 94.5;
  return {...labeledChart, mode, asOf: time, bars: active, structureBars: active,
    contextFrames: [{timeframeSeconds: 3600, bars: hour}, {timeframeSeconds: 300, bars: path}],
    bidAsk: bidAsk ?? {bid, ask: bid + 0.2, time, status: 'live'},
    deskStatus,
    costs: {basis: 'broker', observedAt: time, spread: 0.2, commissionPerLot: 0,
      slippage: 0, contractSize: 100, source: 'Test fixture'},
  };
}

test('labeled fixture: retest shows only the edge and first barrier; confirmed shows full plan matching both overlays', () => {
  for (const side of ['long', 'short']) {
    const long = side === 'long';
    const edge = long ? 105 : 95, target = long ? 125 : 75;
    const waiting = evaluate(labeledSnapshot({side, offset: 60}));
    assert.equal(waiting.entry.phase, 'retest');
    assert.equal(waiting.brief.status, 'WAIT');
    assert.equal(waiting.brief.activePlan.stage, 'retest');
    assert.equal(waiting.brief.activePlan.candidate, undefined);
    assert.equal(waiting.brief.activePlan.edge, edge);
    assert.equal(waiting.brief.activePlan.barrier.price, target);
    assert.equal(waiting.brief.activePlan.barrier.distanceText, '20.00');
    assert.equal(waiting.brief.watchZones.length, 1);
    assert.deepEqual([waiting.brief.watchZones[0].origin, waiting.brief.watchZones[0].price, waiting.brief.watchZones[0].stage],
      ['active', edge, 'retest']);
    assert.deepEqual(waiting.brief.chart.lines.map(line => [line.kind, line.low, line.high]),
      [['watch', edge, edge], ['barrier', target, target]]);
    assert.equal(waiting.brief.chart.title, 'WAIT · รอ M5 ทดสอบ ' + edge.toFixed(2));
    assert.equal(waiting.brief.chart.detail, 'แนวกั้นแรก/TP1 ' + target.toFixed(2) + ' · ห่าง 20.00');

    const confirmed = evaluate(labeledSnapshot({side}));
    assert.equal(confirmed.entry.phase, 'confirmed');
    const {brief, entry} = confirmed;
    assert.equal(brief.status, 'PASS');
    assert.equal(brief.headline, 'พร้อมพิจารณาแผน');
    assert.match(brief.nextStep, /ทวนความเสี่ยงบัญชี/);
    assert.equal(brief.activePlan.stage, 'confirmed');
    assert.deepEqual(brief.activePlan.waitingFor, []);
    assert.equal(brief.focus.kind, 'confirmed');
    assert.equal(brief.focus.plan, brief.activePlan.candidate, 'the top focus renders the same plan matrix that drives the chart');
    assert.equal(brief.focus.title, 'พร้อมพิจารณาแผน ' + (long ? 'Long' : 'Short') + ' · Net RR ' + brief.activePlan.candidate.netRText);
    assert.deepEqual(brief.focus.levels, []);
    assert.match(brief.shortReason, /Net RR ผ่านเงื่อนไข/);
    const candidate = brief.activePlan.candidate;
    assert.deepEqual([candidate.entryLow, candidate.entryHigh, candidate.stop, candidate.target],
      long ? [105, 106, 104, 125] : [94, 95, 96, 75]);
    assert.equal(candidate.entryLowText, long ? '105.00' : '94.00');
    assert.equal(candidate.entryHighText, long ? '106.00' : '95.00');
    assert.equal(candidate.stopText, long ? '104.00' : '96.00');
    assert.equal(candidate.targetText, long ? '125.00' : '75.00');
    assert.equal(candidate.grossRText, '9.50');
    assert.equal(candidate.netRText, (18.8 / 2.2).toFixed(2));
    assert.equal(entry.plan.netR, candidate.netR);
    assert.deepEqual(brief.chart.lines.map(line => [line.kind, line.low, line.high]), [
      ['entry-zone', candidate.entryLow, candidate.entryHigh],
      ['stop', candidate.stop, candidate.stop],
      ['target', candidate.target, candidate.target],
    ]);
    assert.equal(brief.chart.title, 'PASS · แผน ' + (long ? 'Long' : 'Short') + ' · Net RR ' + candidate.netRText);
    assert.equal(brief.chart.detail, 'โซน ' + candidate.entryLowText + '–' + candidate.entryHighText +
      ' · SL ' + candidate.stopText + ' · TP1 ' + candidate.targetText);
    assert.match(brief.reference.expiryLabel, /^ใช้ได้ถึง \d{2}:10:00 ICT$/);
    assert.match(brief.chart.reference, /อ้างอิง .* ICT · ใช้ได้ถึง \d{2}:10:00$/);
    assert.equal(brief.oldPlan, undefined);
    assert.equal(brief.watchZones[0].stage, 'confirmed');
    assert.equal(brief.watchZones[0].barrier.price, candidate.target);
  }
});

test('labeled fixture: missing costs, unverified DXY/news and a too-close barrier never pass', () => {
  const noCostsSnapshot = {...labeledSnapshot(), costs: undefined};
  const noCosts = evaluate(noCostsSnapshot);
  assert.equal(noCosts.entry.phase, 'costs');
  assert.equal(noCosts.brief.status, 'WAIT');
  assert.equal(noCosts.brief.activePlan.stage, 'costs');
  assert.equal(noCosts.brief.activePlan.candidate.netRText, undefined);
  assert.equal(noCosts.brief.activePlan.candidate.grossRText, '9.50');
  assert.match(noCosts.brief.activePlan.waitingFor.join(' '), /ต้นทุน Eightcap/);
  assert.equal(noCosts.brief.chart.title, 'WAIT · ขาดต้นทุนยืนยัน');
  assert.equal(noCosts.brief.chart.status, 'WAIT');
  assert.ok(noCosts.brief.missing.some(item => /ต้นทุน/.test(item)));
  assert.equal(noCosts.brief.focus.kind, 'active');
  assert.equal(noCosts.brief.focus.plan?.entryLow, 105);
  assert.match(noCosts.brief.focus.note, /ยังไม่ผ่านเงื่อนไข/);
  assert.match(noCosts.brief.shortReason, /ต้นทุน Eightcap/);

  const noContext = evaluate(labeledSnapshot({deskStatus: []}));
  assert.equal(noContext.entry.phase, 'context');
  assert.equal(noContext.brief.status, 'WAIT');
  assert.equal(noContext.brief.activePlan.stage, 'context');
  assert.ok(noContext.brief.activePlan.candidate.netR >= 1.1, 'price and RR alone are not enough to pass');
  assert.match(noContext.brief.activePlan.waitingFor.join(' '), /DXY/);
  assert.match(noContext.brief.activePlan.waitingFor.join(' '), /ข่าว\/ปฏิทิน/);
  assert.equal(noContext.brief.chart.title, 'WAIT · รอ DXY/ข่าวยืนยัน');
  assert.notEqual(noContext.brief.status, 'PASS');
  assert.match(noContext.brief.shortReason, /DXY.*ข่าว\/ปฏิทิน/);

  const rejectedSnapshot = {...labeledSnapshot(), costs: {...labeledSnapshot().costs, slippage: 4}};
  const rejected = evaluate(rejectedSnapshot);
  assert.equal(rejected.entry.phase, 'rejected');
  assert.equal(rejected.brief.status, 'REJECT');
  assert.equal(rejected.brief.terminal, true);
  assert.match(rejected.brief.headline, /^ไม่มีแผน · แผนเดิมจบแล้ว/);
  assert.match(rejected.brief.oldPlan.endLabel, /Net RR/);
  assert.equal(rejected.brief.shortReason, 'แผนเดิมไม่ผ่าน Net RR ≥ 1.10 หลังต้นทุน');
  assert.deepEqual([rejected.brief.oldPlan.history.entryText, rejected.brief.oldPlan.history.slText,
    rejected.brief.oldPlan.history.tp1Text], ['105.00–106.00', '104.00', '125.00']);
  assert.ok(rejected.brief.oldPlan.history.netR !== undefined && Number(rejected.brief.oldPlan.history.netR) < 1.1);
  assert.equal(rejected.brief.activePlan, undefined, 'the rejected plan is history, not a current plan');
  for (const kind of ['entry-zone', 'stop', 'target', 'barrier'])
    assert.equal(lineOf(rejected.brief, kind).length, 0, 'old ' + kind + ' is hidden from the chart');
  assert.deepEqual(rejected.brief.watchZones.map(zone => [zone.origin, zone.side, zone.price]),
    [['fresh', 'upper', 108], ['fresh', 'lower', 95]]);
  assert.deepEqual(rejected.brief.watchZones.map(zone => zone.barrier.price), [125, 75]);
  assert.deepEqual(rejected.brief.chart.lines.map(line => [line.kind, line.low]),
    [['watch', 108], ['watch', 95]]);
  assert.match(rejected.brief.chart.title, /^REJECT · แผนเดิมจบ · ยังไม่มีแผน$/);
  assert.equal(rejected.brief.focus.kind, 'zones');
  assert.deepEqual(rejected.brief.focus.levels.map(level => [level.priceText, level.barrier?.priceText, level.barrier?.distanceText]), [
    ['108.00', '125.00', '17.00'], ['95.00', '75.00', '20.00'],
  ]);
  assert.equal(rejected.brief.focus.plan, undefined);
});

function customLabeledSnapshot({bars, hours, m5 = labeledM5Base, live = true, offset = 60, costs = true}) {
  const hour = hours ?? Array.from({length: 4}, (_, i) => labeledBar(labeledAsOf - (5 - i) * 3600, 100, 125, 75, 100));
  const chart = captureChartAnalysis({mode: 'replay', symbol: 'XAUUSD', source: 'Eightcap MT5',
    calendar: 'utc', timeframeSeconds: 900, asOf: labeledAsOf}, bars, [],
  {drawings: [], tables: [], studies: [], current: true},
  [{timeframeSeconds: 86400, bars: labeledD1}, {timeframeSeconds: 3600, bars: hour}, {timeframeSeconds: 300, bars: m5}]);
  assert.ok(chart);
  const time = labeledAsOf + offset;
  return {...chart, mode: live ? 'live' : 'replay', asOf: time, bars, structureBars: bars,
    contextFrames: [{timeframeSeconds: 3600, bars: hour}, {timeframeSeconds: 300, bars: m5}],
    bidAsk: {bid: 105.5, ask: 105.7, time, status: 'live'}, deskStatus: verifiedSources,
    ...(costs ? {costs: {basis: 'broker', observedAt: time, spread: 0.2, commissionPerLot: 0,
      slippage: 0, contractSize: 100, source: 'Test fixture'}} : {costs: undefined})};
}
const labeledBar = (time, open, high, low, close) => ({time, open, high, low, close});

test('labeled fixture: active retest with squeezed fresh levels keeps the active plan and adds no main-zone missing', () => {
  const T = (i) => labeledAsOf - (12 - i) * 900;
  const rows = [
    [106.9, 106.98, 106.9, 106.95], [106.95, 106.98, 106.91, 106.96], [106.96, 107.0, 106.93, 106.97],
    [106.97, 106.98, 106.92, 106.95], [106.95, 106.97, 106.92, 106.94], [106.94, 118.0, 106.92, 106.96],
    [106.96, 106.98, 106.93, 106.95], [106.95, 106.97, 106.9, 106.94], [106.94, 106.98, 106.94, 106.96],
    [106.96, 108.0, 106.95, 107.0], [107.0, 107.05, 106.95, 106.98], [106.98, 107.6, 106.95, 107.5],
  ];
  const snapshot = customLabeledSnapshot({bars: rows.map((row, i) => labeledBar(T(i), ...row)), m5: labeledM5Base});
  const {entry, brief} = evaluate(snapshot);
  assert.equal(entry.phase, 'retest');
  assert.equal(entry.setup.direction, 'long');
  assert.equal(entry.setup.level.price, 107);
  assert.deepEqual(entry.levels.map(level => [level.side, level.price]), [['upper', 108], ['lower', 106.9]]);
  const avg = entry.volatility.m15RangeAvg;
  assert.ok(108 - 106.9 <= avg, 'the fresh upper/lower pair is squeezed inside one average M15 range');
  assert.equal(brief.status, 'WAIT');
  assert.equal(brief.activePlan.stage, 'retest');
  assert.equal(brief.activePlan.candidate, undefined);
  assert.deepEqual(brief.watchZones.map(zone => [zone.origin, zone.side, zone.price, zone.barrier.price]),
    [['active', 'upper', 107, 118]]);
  assert.equal(brief.noZoneReason, undefined, 'squeezed wording is only for the branch without an active plan');
  assert.ok(!brief.missing.some(item => /เบียดกัน|โซนเฝ้าหลัก/.test(item)),
    'an active plan must not receive missing text saying there is no main watch zone');
  assert.deepEqual(brief.missing, ['M5 กลับมาทดสอบขอบเดิมและปิดยืนยัน']);
  assert.equal(brief.focus.kind, 'active');
  assert.equal(brief.focus.title, 'รอ M5 กลับทดสอบ 107.00 และปิดเหนือขอบเดิม');
  assert.deepEqual([brief.focus.levels[0].priceText, brief.focus.levels[0].barrier.priceText,
    brief.focus.levels[0].barrier.distanceText], ['107.00', '118.00', '11.00']);
  assert.deepEqual(brief.references.map(item => [item.price, item.label, item.draw]),
    [[106.9, 'แนวอ้างอิงฝั่งตรงข้าม', false]]);
  assert.deepEqual(brief.chart.lines.map(line => [line.kind, line.low]), [['watch', 107], ['barrier', 118]]);
});

test('labeled fixture: missing first barriers turn fresh levels into context only and never invite waiting for them', () => {
  const bothBars = [
    labeledBar(labeledAsOf - 4 * 900, 103, 106, 100, 104),
    labeledBar(labeledAsOf - 3 * 900, 102, 105, 101, 103),
    labeledBar(labeledAsOf - 2 * 900, 104, 107, 102, 105),
    labeledBar(labeledAsOf - 900, 105, 108, 99, 106.5),
  ];
  const boundedHours = Array.from({length: 4}, (_, i) => labeledBar(labeledAsOf - (5 - i) * 3600, 101, 108, 99, 103));
  const both = evaluate(customLabeledSnapshot({bars: bothBars, hours: boundedHours}));
  assert.equal(both.entry.phase, 'setup');
  assert.deepEqual(both.entry.levels.map(level => [level.side, level.price]), [['upper', 108], ['lower', 99]]);
  assert.deepEqual(both.brief.watchZones, [], 'barrier-less levels are not actionable watch zones');
  assert.equal(both.brief.noZoneReason.includes('ยังไม่มีโซนเฝ้าหลัก'), true);
  assert.deepEqual(both.brief.references.map(item => [item.price, item.label, item.draw]), [
    [108, 'แนวบริบท · ขาดแนวกั้นแรก', false],
    [99, 'แนวบริบท · ขาดแนวกั้นแรก', false],
  ]);
  assert.equal(both.brief.focus.kind, 'frame-context');
  assert.equal(both.brief.focus.title, 'ยังไม่มีแผน · กรอบอ้างอิง 99.00–108.00');
  assert.deepEqual(both.brief.focus.levels.map(level => [level.side, level.priceText, Boolean(level.missing), level.barrier]),
    [['upper', '108.00', true, undefined], ['lower', '99.00', true, undefined]]);
  assert.equal(both.brief.headline, 'ยังไม่มีแผน · ขาดแนวกั้นแรก');
  assert.match(both.brief.shortReason, /ขาดแนวกั้นแรก.*ไม่มีจุดให้รอเข้า/);
  assert.match(both.brief.nextStep, /^ยังไม่มีจุดให้รอเข้า/);
  assert.ok(!/รอ M15 ปิดพ้น/.test(both.brief.nextStep + both.brief.headline + both.brief.shortReason),
    'no wait-for-breakout invitation when the first barrier is missing');
  assert.ok(both.brief.missing.some(item => /ไม่พบแนวกั้นแรกจากแท่งปิด\/เซสชัน/.test(item)));
  assert.ok(both.brief.missing.some(item => /เหนือกรอบ/.test(item)));
  assert.ok(both.brief.missing.some(item => /ใต้กรอบ/.test(item)));
  assert.equal(both.brief.chart.title, 'WAIT · ขาดแนวกั้นแรก');
  assert.equal(both.brief.chart.detail, 'กรอบอ้างอิง 99.00–108.00 เป็นบริบท · ยังไม่มีแผนให้เข้า');
  assert.deepEqual(both.brief.chart.lines.map(line => [line.kind, line.low, line.label]), [
    ['frame', 108, 'กรอบอ้างอิงบน 108.00 (บริบท)'],
    ['frame', 99, 'กรอบอ้างอิงล่าง 99.00 (บริบท)'],
  ]);
  for (const kind of ['watch', 'barrier', 'entry-zone', 'stop', 'target'])
    assert.equal(lineOf(both.brief, kind).length, 0, kind + ' must not draw without a barrier');

  // One fresh side has a verified barrier, the other side does not: only the verified side is invited.
  const mixedBars = [
    labeledBar(labeledAsOf - 4 * 900, 103, 106, 99.5, 104),
    labeledBar(labeledAsOf - 3 * 900, 102, 105, 100, 103),
    labeledBar(labeledAsOf - 2 * 900, 104, 107, 101, 105),
    labeledBar(labeledAsOf - 900, 105, 108, 103, 106.5),
  ];
  const mixedHours = Array.from({length: 4}, (_, i) => labeledBar(labeledAsOf - (5 - i) * 3600, 101, 108, 99, 103));
  const mixed = evaluate(customLabeledSnapshot({bars: mixedBars, hours: mixedHours}));
  assert.equal(mixed.entry.phase, 'setup');
  assert.deepEqual(mixed.entry.levels.map(level => [level.side, level.price]), [['upper', 108], ['lower', 99.5]]);
  assert.deepEqual(mixed.brief.watchZones.map(zone => [zone.side, zone.price, zone.barrier.price]),
    [['lower', 99.5, 99]]);
  assert.equal(mixed.brief.focus.kind, 'zones');
  assert.deepEqual(mixed.brief.focus.levels.map(level => [level.side, level.priceText, level.barrier?.priceText,
    level.barrier?.distanceText]), [['lower', '99.50', '99.00', '0.50']]);
  assert.deepEqual(mixed.brief.references.map(item => [item.price, item.label, item.draw]),
    [[108, 'แนวบริบท · ขาดแนวกั้นแรก', false]]);
  assert.match(mixed.brief.nextStep, /รอ M15 ปิดพ้น 99\.50/);
  assert.ok(!/108\.00/.test(mixed.brief.headline + mixed.brief.nextStep + mixed.brief.chart.title + mixed.brief.chart.detail),
    'the barrier-less 108.00 level is not included in waiting-entry copy');
  assert.match(mixed.brief.shortReason, /ขาดแนวกั้นแรก/);
  assert.deepEqual(mixed.brief.chart.lines.map(line => [line.kind, line.low]), [['watch', 99.5]]);
  assert.ok(mixed.brief.missing.some(item => /ไม่พบแนวกั้นแรก/.test(item)));
});

test('labeled fixture: reference frame with one verified side invites only that side; missing side stays context', () => {
  const bars = [
    labeledBar(labeledAsOf - 4 * 900, 103, 106, 99.5, 104),
    labeledBar(labeledAsOf - 3 * 900, 102, 105, 100, 103),
    labeledBar(labeledAsOf - 2 * 900, 104, 107, 101, 105),
    labeledBar(labeledAsOf - 900, 105, 108, 103, 106.5),
  ];
  const hours = Array.from({length: 4}, (_, i) => labeledBar(labeledAsOf - (5 - i) * 3600, 101, 108, 99.5, 103));
  const {entry, brief} = evaluate(customLabeledSnapshot({bars, hours}));
  assert.equal(entry.phase, 'setup');
  assert.deepEqual(brief.watchZones, []);
  assert.equal(brief.focus.kind, 'frame');
  assert.equal(brief.focus.title, 'รอ M15 ปิดพ้นกรอบอ้างอิงด้านล่าง 103.00');
  assert.match(brief.focus.note, /ชี้เฉพาะฝั่งที่มีแนวกั้นแรก/);
  assert.deepEqual(brief.focus.levels.map(level => [level.side, level.priceText, level.barrier?.priceText,
    level.barrier?.distanceText, Boolean(level.missing)]), [
    ['upper', '108.00', undefined, undefined, true],
    ['lower', '103.00', '99.50', '3.50', false],
  ]);
  assert.equal(brief.headline, 'ยังไม่มีแผน · รอ M15 ปิดพ้นกรอบอ้างอิงด้านล่าง 103.00');
  assert.match(brief.nextStep, /ด้านล่าง 103\.00/);
  assert.match(brief.nextStep, /99\.50 ห่าง 3\.50/);
  assert.ok(!/ด้านบน|108\.00/.test(brief.headline + brief.nextStep));
  assert.ok(brief.missing.some(item => /ไม่พบแนวกั้นแรกเหนือกรอบ/.test(item)));
  assert.equal(brief.chart.title, 'WAIT · รอกรอบอ้างอิง ล่าง 103.00');
  assert.equal(brief.chart.detail, 'กรอบอ้างอิง · ใต้ 99.50 (ห่าง 3.50) · ไม่มีแผนให้เข้า');
  assert.deepEqual(brief.chart.lines.map(line => [line.kind, line.low]), [
    ['frame', 108], ['frame', 103], ['barrier', 99.5],
  ]);
  assert.ok(brief.references.every(item => !item.draw), 'narrow/context levels stay in details only');
});

test('labeled fixture: active setup without a verified TP1 barrier shows the edge as context, never as a wait-to-enter level', () => {
  const base = labeledSnapshot({offset: 60});
  const snapshot = {...base, contextFrames: base.contextFrames.map(frame => frame.timeframeSeconds === 3600
    ? {...frame, bars: frame.bars.map(bar => ({...bar, open: 100, high: 106, low: 98, close: 100}))} : frame)};
  const {entry, brief} = evaluate(snapshot);
  assert.equal(entry.phase, 'structure');
  assert.equal(entry.setup.evidence.target, undefined);
  assert.equal(brief.status, 'WAIT');
  assert.equal(brief.activePlan.stage, 'evidence');
  assert.equal(brief.focus.kind, 'missing-barrier');
  assert.equal(brief.headline, 'ยังไม่มีแผน · ขาดแนวกั้น TP1');
  assert.match(brief.shortReason, /ยังไม่มีแนวกั้น TP1 ที่ตรวจได้/);
  assert.match(brief.nextStep, /^ยังไม่มีจุดให้รอเข้า/);
  assert.ok(!/รอ M15|รอ M5/.test(brief.nextStep));
  assert.deepEqual(brief.focus.levels.map(level => [level.priceText, level.barrier, level.missing]),
    [[entry.setup.level.price.toFixed(2), undefined, 'ยังไม่มีแนวกั้น TP1 ที่ตรวจได้']]);
  assert.equal(brief.chart.title, 'WAIT · ขาดแนวกั้น TP1');
  assert.match(brief.chart.detail, /ยังไม่มีแผนให้เข้า/);
  assert.deepEqual(brief.chart.lines.map(line => [line.kind, line.low]), [['reference', entry.setup.level.price]]);
  for (const kind of ['watch', 'barrier', 'entry-zone', 'stop', 'target'])
    assert.equal(lineOf(brief, kind).length, 0, kind + ' must not draw before a barrier exists');
  assert.ok(brief.missing.some(item => /แนวกั้น TP1/.test(item)));
});

test('live expiry updates the same brief for chart and panel; unavailable price data stays distinct', () => {
  const snapshot = snapshotOf('A');
  const liveSnapshot = {...snapshot, mode: 'live', bidAsk: {bid: 3698.63, ask: 3698.79, time: snapshot.asOf,
    status: 'live', source: 'fixture quote'},
    costs: {basis: 'broker', observedAt: snapshot.asOf, spread: 0.16, commissionPerLot: 0, slippage: 0,
      contractSize: 100, source: 'Test fixture'}};
  const fresh = evaluate(liveSnapshot, {now: snapshot.asOf, quote: liveSnapshot.bidAsk});
  assert.equal(fresh.entry.phase, 'cancelled');
  assert.equal(fresh.brief.expired, false);
  assert.equal(fresh.brief.reference.expiresAt, epoch('2026-12-15T04:55:00Z'));
  assert.equal(fresh.brief.reference.expiryLabel, 'ใช้ได้ถึง 11:55:00 ICT');
  assert.equal(fresh.brief.chart.reference, 'อ้างอิง 11:50:34 ICT · ใช้ได้ถึง 11:55:00');
  assert.equal(fresh.brief.reference.quote.bid, 3698.63);

  const expiresAt = fresh.brief.reference.expiresAt;
  const stale = evaluate(liveSnapshot, {now: expiresAt, quote: {...liveSnapshot.bidAsk, time: expiresAt}});
  assert.equal(stale.entry.phase, 'unavailable');
  assert.match(stale.entry.reason, /เก่ากว่าหนึ่งช่วง: M5/);
  assert.equal(stale.brief.status, 'WAIT');
  assert.equal(stale.brief.expired, true);
  assert.equal(stale.brief.usable, false);
  assert.equal(stale.brief.headline, 'ไม่มีแผน · ข้อมูลหมดอายุ');
  assert.match(stale.brief.reason, /เก่ากว่าหนึ่งช่วง/);
  assert.equal(stale.brief.reference.asOfText, '11:50:34');
  assert.match(stale.brief.reference.expiryLabel, /หมดอายุแล้ว/);
  assert.equal(stale.brief.reference.expiryShort, 'หมดอายุ');
  assert.deepEqual(stale.brief.watchZones, []);
  assert.deepEqual(stale.brief.references, []);
  assert.equal(stale.brief.frame, undefined);
  assert.deepEqual(stale.brief.sessionReferences, []);
  assert.deepEqual(stale.brief.indicatorOverlays, []);
  assert.equal(stale.brief.activePlan, undefined);
  assert.deepEqual(stale.brief.chart.lines, []);
  assert.equal(stale.brief.chart.title, 'WAIT · ข้อมูลหมดอายุ');
  assert.equal(stale.brief.chart.detail, 'แท่งปิดเก่ากว่าหนึ่งช่วง · กดวิเคราะห์ใหม่');
  assert.equal(stale.brief.chart.reference, 'อ้างอิง 11:50:34 ICT · หมดอายุ');
  assert.equal(stale.brief.chart.expired, true);

  const noQuote = evaluate({...liveSnapshot, bidAsk: undefined}, {now: snapshot.asOf, quote: undefined});
  assert.equal(noQuote.entry.phase, 'unavailable');
  assert.equal(noQuote.brief.expired, false);
  assert.equal(noQuote.brief.usable, false);
  assert.equal(noQuote.brief.headline, 'ไม่มีแผน · ข้อมูลไม่พร้อม');
  assert.equal(noQuote.brief.reference.expiryLabel, 'ยังใช้ประเมินไม่ได้ · ข้อมูลไม่พร้อม');
  assert.equal(noQuote.brief.chart.title, 'WAIT · ข้อมูลไม่พร้อม');
  assert.match(noQuote.entry.reason, /Bid\/Ask/);
});

test('indicator overlays stay labelled separately and never become watch zones or entry lines', () => {
  const plain = evaluate(snapshotOf('B'));
  const snapshot = snapshotOf('B');
  snapshot.indicators = [{name: 'All Indy', drawings: [
    {kind: 'box', low: 3730.5, high: 3736.2, label: '15m+30m · S · B'},
    {kind: 'box', low: 3655.1, high: 3660.4, label: '15m+1H · D · B'},
    {kind: 'line', fromPrice: 3700, toPrice: 3705},
  ]}];
  const withIndicators = evaluate(snapshot);
  assert.deepEqual(withIndicators.brief.indicatorOverlays, [
    {name: 'All Indy', label: '15m+30m · S · B', kind: 'box', low: 3730.5, high: 3736.2, text: '3730.50–3736.20'},
    {name: 'All Indy', label: '15m+1H · D · B', kind: 'box', low: 3655.1, high: 3660.4, text: '3655.10–3660.40'},
    {name: 'All Indy', label: 'เส้น', kind: 'line', low: 3700, high: 3705, text: '3700.00–3705.00'},
  ]);
  assert.deepEqual(withIndicators.brief.watchZones, plain.brief.watchZones);
  assert.deepEqual(withIndicators.brief.references, plain.brief.references);
  assert.deepEqual(withIndicators.brief.chart, plain.brief.chart);
  for (const line of withIndicators.brief.chart.lines) {
    assert.ok(![3730.5, 3736.2, 3655.1, 3660.4, 3700, 3705].includes(line.low), 'indicator drawings are not chart zone lines');
  }
  assert.deepEqual(plain.brief.indicatorOverlays, []);
});

test('model bias output is supplementary: status and levels are identical across conflicting AI answers', () => {
  const candles = (seconds, values, center = 100) => values.map((close, index) => {
    const stamp = Math.floor(labeledAsOf / seconds) * seconds - (values.length - index) * seconds;
    return bar(stamp, close, center + 2 + (close - center), center - 2 + (close - center), close);
  });
  const active = candles(900, [100, 102, 104, 106, 108, 109]);
  const outlookSnapshot = {...labeledChart, bars: active, structureBars: active, contextFrames: [
    {timeframeSeconds: 86400, bars: candles(86400, [92, 95, 97, 100])},
    {timeframeSeconds: 3600, bars: candles(3600, [100, 102, 104, 107])},
  ]};
  const modelNeutral = chartDeskOutlook(outlookSnapshot, {strategicBias: 'wait', tacticalBias: 'wait'});
  const modelConflicting = chartDeskOutlook(outlookSnapshot, {strategicBias: 'short', tacticalBias: 'short'});
  assert.equal(modelNeutral.bias, 'long');
  assert.equal(modelConflicting.bias, 'wait');
  assert.equal(modelConflicting.conflict, true);
  const entryNeutral = deskEntryPlan(outlookSnapshot);
  const entryConflicting = deskEntryPlan(outlookSnapshot);
  const briefNeutral = deskWatchBrief(outlookSnapshot, entryNeutral);
  const briefConflicting = deskWatchBrief(outlookSnapshot, entryConflicting);
  assert.deepEqual(briefConflicting, briefNeutral, 'the brief never consumes model bias');
  assert.equal(briefConflicting.status, deskStatusOf(entryConflicting.phase));
  assert.deepEqual(briefConflicting.chart.lines, briefNeutral.chart.lines);

  const blockedSnapshot = labeledSnapshot();
  const confirmed = evaluate(blockedSnapshot);
  assert.equal(confirmed.brief.status, 'PASS');
  assert.equal(confirmed.brief.activePlan.stage, 'confirmed');
  const conflictingConfirmed = chartDeskOutlook(blockedSnapshot, {strategicBias: 'short', tacticalBias: 'short'});
  assert.ok(conflictingConfirmed.bias === 'wait' || conflictingConfirmed.conflict === true || conflictingConfirmed.strategic.bias === 'wait');
  const repeated = deskWatchBrief(blockedSnapshot, deskEntryPlan(blockedSnapshot));
  assert.deepEqual(repeated, confirmed.brief, 'a conflicting model bias cannot downgrade or upgrade the verified price brief');
});
const deskStatusOf = (phase) => phase === 'confirmed' ? 'PASS' : phase === 'completed' ? 'NO-TRADE'
  : phase === 'cancelled' || phase === 'rejected' ? 'REJECT' : 'WAIT';
