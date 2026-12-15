import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {captureChartAnalysis, chartAnalysisContextPeriods, chartAnalysisSchema} from '../src/lib/chart-analysis.ts';
import {chartDeskOutlook} from '../src/lib/desk-chart-outlook.ts';
import {chartDeskWatchLevels} from '../src/lib/desk-chart-levels.ts';
import {deskEntryPlan, deskPlanSelectionRule} from '../src/lib/desk-entry-plan.ts';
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
  assert.match(brief.nextStep, /M15 ปิดใต้ 3694\.36/);
  assert.match(brief.nextStep, /ปิดกลับเหนือ 3695\.48/);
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
  assert.equal(brief.references.length, 3);
  assert.deepEqual(brief.references.map(item => [item.price, item.label, item.draw]), [
    [3697.34, 'แนวอ้างอิงฝั่งบน (เบียดกัน)', false],
    [3695.55, 'แนวอ้างอิงฝั่งล่าง (เบียดกัน)', false],
    [3700.39, 'แนวกั้นบน (บริบท)', false],
  ], 'the narrow pair and the other-side barrier stay in details and are not drawn while the nearest observation frame is the focus');
  assert.match(brief.references[0].detail, /แนวกั้นแรก 3700\.39.*ห่าง 3\.05/);
  assert.match(brief.references[1].detail, /แนวกั้นแรก 3694\.36.*ห่าง 1\.19/);
  assert.equal(brief.frame.bar.high, 3699.73);
  assert.equal(brief.frame.bar.low, 3695.48);
  assert.deepEqual([brief.frame.above.price, brief.frame.above.distance, brief.frame.below.price, brief.frame.below.distance],
    [3700.39, 0.66, 3694.36, 1.12]);
  assert.match(brief.frame.text, /กรอบอ้างอิง M15 ปิด 11:45 ICT: High 3699\.73 \/ Low 3695\.48/);

  assert.equal(brief.shortReason, 'ยกเลิกก่อน M5 ยืนยัน · แตะ TP1 3697.34 ตอน M15 ปิด');
  assert.equal(brief.focus.kind, 'frame');
  assert.equal(brief.focus.title, 'จุดสังเกต · เฝ้า 3694.36–3695.48 · ยังไม่เลือกฝั่ง');
  assert.match(brief.focus.note, /M15 ปิดใต้ 3694\.36/);
  assert.match(brief.focus.note, /ยังไม่เลือกฝั่ง/);
  assert.equal(brief.focus.observation.side, 'lower');
  assert.equal(brief.focus.observation.zoneText, '3694.36–3695.48');
  assert.equal(brief.focus.observation.edgeText, '3695.48');
  assert.equal(brief.focus.observation.barrierText, '3694.36');
  assert.match(brief.focus.observation.invalidation, /ปิดกลับเหนือ 3695\.48/);
  assert.deepEqual(brief.focus.levels.map(level => [level.side, level.label, level.priceText, level.tone,
    level.barrier?.priceText, level.barrier?.distanceText, level.barrier?.volatilityText]), [
    ['lower', 'จุดสังเกตฝั่งล่าง · ยังไม่เลือกฝั่ง', '3695.48', 'neutral', '3694.36', '1.12', '0.17 × ช่วง M15 เฉลี่ย'],
  ], 'only the nearest observation area is shown, with no Buy/Sell side');
  assert.deepEqual(brief.focus.levels[0].barrier, {
    price: 3694.36, priceText: '3694.36', label: 'แนวกั้นแรก', distanceText: '1.12',
    volatilityText: '0.17 × ช่วง M15 เฉลี่ย', sourceRef: 'M15:sb242.low',
  });
  assert.match(brief.nextStep, /M15 ปิดใต้ 3694\.36/);
  assert.match(brief.nextStep, /3694\.36/);
  assert.match(brief.nextStep, /3695\.48/);
  assert.match(brief.nextStep, /ยังไม่มีแผนที่ผ่าน/);

  assert.deepEqual(brief.chart.lines.map(line => [line.kind, line.low, line.label, line.tone]), [
    ['frame', 3699.73, 'กรอบอ้างอิงบน 3699.73', 'neutral'],
    ['frame', 3695.48, 'กรอบอ้างอิงล่าง 3695.48', 'neutral'],
    ['barrier', 3694.36, 'แนวกั้นล่าง 3694.36', 'neutral'],
  ], 'the chart draws both frame edges as context and only the chosen neutral observation barrier');
  assert.ok(!brief.chart.lines.some(line => line.low === 3697.34 || line.low === 3695.55), 'narrow pair is not drawn');
  for (const forbidden of ['watch', 'entry-zone', 'stop', 'target'])
    assert.equal(lineOf(brief, forbidden).length, 0, forbidden + ' must not draw for the finished old plan');
  assert.equal(brief.chart.title, 'REJECT · จุดสังเกต 3694.36–3695.48 · ใต้ 3694.36');
  assert.match(brief.chart.detail, /เฝ้า 3694\.36–3695\.48 · เวลาจำลอง · M15 ปิดใต้ 3694\.36/);
  assert.match(brief.chart.detail, /กลับเหนือ 3695\.48 → เลิกเฝ้า · ไม่เลือกฝั่ง$/);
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
  const m1Frame = future.contextFrames.find(frame => frame.timeframeSeconds === 60);
  assert.ok(m1Frame, 'A snapshot also carries M1');
  m1Frame.bars.push(...fixture.cases.A.futureBars.m1);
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
  assert.equal(brief.headline, 'พักแผน · ทะลุแล้วย่อ Long 3666.91');
  assert.match(brief.reason, /M1 ปิด 07:16 แตะ TP1 3672\.14 ก่อนกลับทดสอบ/);
  assert.equal(brief.reference.asOfText, '07:19:34');
  assert.equal(brief.reference.lastM15, epoch('2026-12-15T00:15:00Z'));
  assert.equal(brief.reference.lastM5, epoch('2026-12-15T00:15:00Z'));

  assert.equal(brief.m1.status, 'suppressed');
  assert.equal(brief.m1.bars, 1);
  assert.equal(brief.suppressed.kind, 'breakout-retest');
  assert.equal(brief.parkedPlans.length, 1);
  assert.equal(brief.parkedPlans[0].suppression, 'target-before-retest');
  assert.equal(brief.parkedPlans[0].barTime, epoch('2026-12-15T00:15:00Z'));
  assert.equal(brief.parkedPlans[0].barClosedAt, epoch('2026-12-15T00:16:00Z'));
  assert.deepEqual([brief.parkedPlans[0].barHigh, brief.parkedPlans[0].barLow], [3674.63, 3670.47]);
  assert.equal(brief.parkedPlans[0].edge, 3666.91);
  assert.equal(brief.parkedPlans[0].target, 3672.14);
  assert.equal(brief.activePlan, undefined, 'M1 suppresses the plan from the primary list; no entry/trigger is created');
  assert.equal(brief.oldPlan, undefined, 'a parked plan is not a terminal old plan before the M5 close');
  assert.equal(brief.shortReason, 'พักแผน Long 3666.91 · M1 ปิด 07:16 แตะ TP1 3672.14 ก่อนกลับทดสอบขอบ 3666.91 · ยังไม่มี trigger/fill');

  assert.equal(brief.focus.kind, 'frame');
  assert.equal(brief.focus.title, 'จุดสังเกต · เฝ้า 3670.74–3672.14 · ยังไม่เลือกฝั่ง');
  assert.equal(brief.focus.observation.side, 'upper');
  assert.equal(brief.focus.observation.zoneText, '3670.74–3672.14');
  assert.match(brief.focus.observation.nextEvent, /M15 ปิดเหนือ 3672\.14/);
  assert.match(brief.focus.observation.invalidation, /ปิดกลับใต้ 3670\.74/);
  assert.deepEqual(brief.focus.levels.map(level => [level.side, level.priceText, level.tone,
    level.barrier?.priceText, level.barrier?.distanceText]), [
    ['upper', '3670.74', 'neutral', '3672.14', '1.40'],
  ]);
  assert.deepEqual(brief.missing, [], 'M1 suppression is evidence, not a missing mandatory field');
  assert.deepEqual(brief.watchZones.map(zone => [zone.origin, zone.side, zone.price, zone.barrier.price]), [
    ['fresh', 'upper', 3672.14, 3678.5], ['fresh', 'lower', 3665.11, 3660.32],
  ], 'fresh zones remain details only; the old parked edge is not a primary watch zone');
  assert.deepEqual([brief.frame.above.price, brief.frame.above.distance], [3672.14, 1.4]);
  assert.deepEqual([brief.frame.below.price, brief.frame.below.distance], [3654.32, 2.37]);
  assert.deepEqual(brief.references.map(item => [item.price, item.label, item.draw]), [
    [3654.32, 'แนวกั้นล่าง (บริบท)', false],
  ]);

  assert.deepEqual(brief.chart.lines.map(line => [line.kind, line.low, line.high, line.label, line.tone]), [
    ['frame', 3670.74, 3670.74, 'กรอบอ้างอิงบน 3670.74', 'neutral'],
    ['frame', 3656.69, 3656.69, 'กรอบอ้างอิงล่าง 3656.69', 'neutral'],
    ['barrier', 3672.14, 3672.14, 'แนวกั้นบน 3672.14', 'neutral'],
  ]);
  for (const forbidden of ['watch', 'entry-zone', 'stop', 'target', 'reference'])
    assert.equal(lineOf(brief, forbidden).length, 0, forbidden + ' must not draw for a parked pre-confirmation plan');
  assert.ok(!brief.chart.lines.some(line => line.low === 3666.91), 'the old setup edge is not left on the chart');
  assert.equal(brief.chart.title, 'WAIT · พักแผน · จุดสังเกต 3670.74–3672.14 · เหนือ 3672.14');
  assert.match(brief.chart.detail, /เฝ้า 3670\.74–3672\.14 · เวลาจำลอง · M15 ปิดเหนือ 3672\.14/);
  assert.match(brief.chart.detail, /ไม่เลือกฝั่ง$/);
  assert.equal(brief.chart.reference, 'อ้างอิง 07:19:34 ICT · เวลาจำลอง');
  assert.equal(entry.candidates.length, 4);
  assert.equal(entry.candidates.filter(choice => choice.selected).length, 1);
  const chosen = entry.candidates.find(choice => choice.selected);
  assert.equal(chosen.status, 'parked');
  assert.equal(chosen.kind, 'breakout-retest');
  assert.equal(chosen.edge, 3666.91);
  assert.equal(entry.candidates.filter(choice => choice.status === 'terminal').length, 3);
});

test('real Eightcap B boundary 07:16:00: closed M1 07:15-07:16 parks at the exact close; 07:15:59 is not yet closed evidence', () => {
  const at1616 = sliceAt(snapshotOf('B'), epoch('2026-12-15T00:16:00Z'));
  const exact = evaluate(at1616);
  assert.equal(exact.entry.phase, 'retest');
  assert.equal(exact.entry.m1.status, 'suppressed');
  assert.equal(exact.entry.suppressed.barClosedAt, epoch('2026-12-15T00:16:00Z'));
  assert.deepEqual([exact.entry.suppressed.barHigh, exact.entry.suppressed.barLow], [3674.63, 3670.47]);
  assert.equal(exact.entry.trigger, undefined);
  assert.equal(exact.entry.plan, undefined);

  const beforeClose = sliceAt(snapshotOf('B'), epoch('2026-12-15T00:15:59Z'));
  const early = evaluate(beforeClose);
  assert.equal(early.entry.phase, 'retest');
  assert.equal(early.entry.m1.status, 'missing', 'the 07:15-07:16 M1 bar is still forming before 07:16:00');
  assert.equal(early.entry.suppressed, undefined);
  assert.equal(early.brief.activePlan.stage, 'retest');
  assert.ok(early.brief.missing.some(item => /ข้อจำกัด M1/.test(item)));
  assert.equal(early.brief.focus.observation, undefined);
  assert.deepEqual(early.brief.chart.lines.map(line => line.kind), ['watch', 'barrier']);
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
    assert.deepEqual(brief.chart.lines.map(line => [line.kind, line.low, line.tone]), [
      ['frame', 3670.74, 'neutral'], ['frame', 3656.69, 'neutral'], ['barrier', 3672.14, 'neutral'],
    ]);
    assert.equal(brief.chart.title, 'REJECT · จุดสังเกต 3670.74–3672.14 · เหนือ 3672.14');
    assert.match(brief.chart.detail, /M15 ปิดเหนือ 3672\.14 \(ห่าง 1\.40\) → ตรวจแนวกั้น\/M5 ปิดยืนยัน/);
    assert.match(brief.chart.detail, /กลับใต้ 3670\.74 → เลิกเฝ้า · ไม่เลือกฝั่ง$/);
    assert.equal(brief.shortReason, 'ยกเลิกก่อน M5 ยืนยัน · แตะ TP1 3672.14');
    assert.equal(brief.focus.kind, 'frame');
    assert.equal(brief.focus.title, 'จุดสังเกต · เฝ้า 3670.74–3672.14 · ยังไม่เลือกฝั่ง');
    assert.equal(brief.focus.observation.side, 'upper');
    assert.deepEqual(brief.focus.levels.map(level => [level.side, level.priceText, level.tone,
      level.barrier?.priceText, level.barrier?.distanceText]), [
      ['upper', '3670.74', 'neutral', '3672.14', '1.40'],
    ]);
    assert.ok(!brief.chart.lines.some(line => line.low === 3666.91), 'cancelled edge is not drawn');
    assert.equal(brief.m1, undefined, 'M5 cancellation is terminal before the M1 suppressor is needed');
  }
  assert.deepEqual(withPrior.brief, fresh.brief);
});

test('real Eightcap B2 at cutoff 07:21:00 still cancels the parked setup at the M5 close 07:20 (no trigger/fill)', () => {
  const snapshot = snapshotOf('B2');
  snapshot.asOf = epoch('2026-12-15T00:21:00Z');
  const {entry, brief} = evaluate(snapshot);
  assert.equal(entry.phase, 'cancelled');
  assert.equal(entry.outcomeAt, epoch('2026-12-15T00:20:00Z'));
  assert.equal(entry.trigger, undefined);
  assert.equal(entry.plan, undefined);
  assert.equal(entry.suppressed, undefined);
  assert.equal(brief.status, 'REJECT');
  assert.equal(brief.parkedPlans.length, 0);
  assert.match(brief.reason, /TP1 3672\.14 ก่อน M5 ยืนยัน/);
  assert.ok(!brief.chart.lines.some(line => line.low === 3666.91));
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
  const m1 = Array.from({length: 4}, (_, i) => flip(bar(labeledAsOf - (3 - i) * 60, 106.5, 106.8, 106.2, 106.5)));
  const time = labeledAsOf + offset;
  const bid = side === 'long' ? 105.5 : 94.5;
  return {...labeledChart, mode, asOf: time, bars: active, structureBars: active,
    contextFrames: [{timeframeSeconds: 3600, bars: hour}, {timeframeSeconds: 300, bars: path},
      {timeframeSeconds: 60, bars: m1}],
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
  for (const kind of ['entry-zone', 'stop', 'target', 'watch'])
    assert.equal(lineOf(rejected.brief, kind).length, 0, 'old ' + kind + ' is hidden from the chart');
  for (const line of lineOf(rejected.brief, 'barrier'))
    assert.equal(line.tone, 'neutral', 'a neutral observation barrier is not an old trade barrier or side call');
  assert.deepEqual(rejected.brief.watchZones.map(zone => [zone.origin, zone.side, zone.price]),
    [['fresh', 'upper', 108], ['fresh', 'lower', 95]]);
  assert.deepEqual(rejected.brief.watchZones.map(zone => zone.barrier.price), [125, 75]);
  assert.deepEqual(rejected.brief.chart.lines.map(line => [line.kind, line.low, line.tone]),
    [['frame', 108, 'neutral'], ['frame', 99, 'neutral'], ['barrier', 95, 'neutral']]);
  assert.equal(rejected.brief.chart.title, 'REJECT · จุดสังเกต 95.00–99.00 · ใต้ 95.00');
  assert.match(rejected.brief.chart.detail, /ไม่เลือกฝั่ง$/);
  assert.equal(rejected.brief.focus.kind, 'frame');
  assert.equal(rejected.brief.focus.observation.side, 'lower');
  assert.deepEqual(rejected.brief.focus.levels.map(level => [level.side, level.priceText, level.tone,
    level.barrier?.priceText, level.barrier?.distanceText]), [
    ['lower', '99.00', 'neutral', '95.00', '4.00'],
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
  const m1 = Array.from({length: 4}, (_, i) => labeledBar(labeledAsOf - (3 - i) * 60, 106.5, 106.8, 106.2, 106.5));
  return {...chart, mode: live ? 'live' : 'replay', asOf: time, bars, structureBars: bars,
    contextFrames: [{timeframeSeconds: 3600, bars: hour}, {timeframeSeconds: 300, bars: m5},
      {timeframeSeconds: 60, bars: m1}],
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
  assert.equal(brief.focus.title, 'แผนหลัก · ทะลุแล้วย่อ · รอ M5 กลับทดสอบ 107.00 และปิดเหนือขอบเดิม');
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
  assert.match(both.brief.nextStep, /^รอแท่ง M15 ปิดใหม่/);
  assert.match(both.brief.nextStep, /ยังไม่มีจุดให้รอเข้า/);
  assert.ok(!/รอ M15 ปิดพ้น|M15 ปิดพ้น/.test(both.brief.nextStep + both.brief.headline + both.brief.shortReason),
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
  assert.equal(mixed.brief.focus.kind, 'frame');
  assert.equal(mixed.brief.focus.observation.side, 'lower');
  assert.equal(mixed.brief.focus.observation.zoneText, '99.50–103.00');
  assert.deepEqual(mixed.brief.focus.levels.map(level => [level.side, level.priceText, level.tone,
    level.barrier?.priceText, level.barrier?.distanceText]), [['lower', '103.00', 'neutral', '99.50', '3.50']]);
  assert.deepEqual(mixed.brief.references.map(item => [item.price, item.label, item.draw]),
    [[108, 'แนวบริบท · ขาดแนวกั้นแรก', false]]);
  assert.match(mixed.brief.nextStep, /M15 ปิดใต้ 99\.50/);
  assert.match(mixed.brief.nextStep, /ปิดกลับเหนือ 103\.00/);
  assert.match(mixed.brief.shortReason, /ยังไม่เลือกฝั่ง/);
  assert.ok(!/108\.00/.test(mixed.brief.headline + mixed.brief.nextStep + mixed.brief.chart.title + mixed.brief.chart.detail),
    'the barrier-less 108.00 level is not included in waiting-entry copy');
  assert.deepEqual(mixed.brief.chart.lines.map(line => [line.kind, line.low, line.tone]),
    [['frame', 108, 'neutral'], ['frame', 103, 'neutral'], ['barrier', 99.5, 'neutral']]);
  assert.ok(mixed.brief.missing.some(item => /ไม่พบแนวกั้นแรก/.test(item)));
  assert.ok(mixed.brief.missing.some(item => /ไม่พบแนวกั้นแรกเหนือกรอบ/.test(item)));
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
  assert.equal(brief.focus.title, 'จุดสังเกต · เฝ้า 99.50–103.00 ถึง 17:05:00 · ยังไม่เลือกฝั่ง');
  assert.match(brief.focus.note, /M15 ปิดใต้ 99\.50/);
  assert.equal(brief.focus.observation.side, 'lower');
  assert.deepEqual(brief.focus.levels.map(level => [level.side, level.priceText, level.barrier?.priceText,
    level.barrier?.distanceText, Boolean(level.missing)]), [
    ['lower', '103.00', '99.50', '3.50', false],
  ]);
  assert.equal(brief.headline, 'ยังไม่มีแผน · จุดสังเกต · เฝ้า 99.50–103.00 ถึง 17:05:00 · ยังไม่เลือกฝั่ง');
  assert.match(brief.nextStep, /M15 ปิดใต้ 99\.50/);
  assert.match(brief.nextStep, /103\.00/);
  assert.ok(!/ด้านบน|108\.00/.test(brief.headline + brief.nextStep + brief.chart.title + brief.chart.detail));
  assert.ok(brief.missing.some(item => /ไม่พบแนวกั้นแรกเหนือกรอบ/.test(item)));
  assert.equal(brief.chart.title, 'WAIT · จุดสังเกต 99.50–103.00 · ใต้ 99.50');
  assert.match(brief.chart.detail, /เฝ้า 99\.50–103\.00 ถึง 17:05:00/);
  assert.match(brief.chart.detail, /ไม่เลือกฝั่ง$/);
  assert.deepEqual(brief.chart.lines.map(line => [line.kind, line.low, line.tone]), [
    ['frame', 108, 'neutral'], ['frame', 103, 'neutral'], ['barrier', 99.5, 'neutral'],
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

// ---- Selection / reversal / M1 suppressor coverage (labeled synthetic unless stated) ----
const planBaseBars = Array.from({length: 6}, (_, i) => bar(labeledAsOf - (7 - i) * 900, 100, 105, 95, 100));
const planBaseHours = Array.from({length: 4}, (_, i) => bar(labeledAsOf - (5 - i) * 3600, 100, 125, 75, 100));
const planBaseM5 = Array.from({length: 6}, (_, i) => bar(labeledAsOf - (6 - i) * 300, 102, 104, 101, 102.5));
const planBaseChart = captureChartAnalysis({mode: 'replay', symbol: 'XAUUSD', source: 'Eightcap MT5',
  calendar: 'utc', timeframeSeconds: 900, asOf: labeledAsOf}, planBaseBars, [],
{drawings: [], tables: [], studies: [], current: true},
[{timeframeSeconds: 3600, bars: planBaseHours}, {timeframeSeconds: 300, bars: planBaseM5}]);
assert.ok(planBaseChart);
const flipPrice = (row) => ({...row, low: 200 - row.high, high: 200 - row.low,
  open: 200 - row.open, close: 200 - row.close});

function planSnapshot({m15Bars, m5Bars, m1Bars, time = labeledAsOf + 300, costs = true,
  deskStatus = verifiedSources, bidAsk, mode = 'live'} = {}) {
  const contextFrames = [{timeframeSeconds: 3600, bars: planBaseHours}, {timeframeSeconds: 300, bars: m5Bars}];
  if (m1Bars !== undefined) contextFrames.push({timeframeSeconds: 60, bars: m1Bars});
  const costModel = costs === false ? undefined : costs && typeof costs === 'object' ? costs
    : {basis: 'broker', observedAt: time, spread: 0.2, commissionPerLot: 0,
      slippage: 0, contractSize: 100, source: 'Test fixture'};
  return {...planBaseChart, mode, asOf: time, bars: m15Bars.slice(-24), structureBars: m15Bars,
    contextFrames,
    bidAsk: bidAsk ?? {bid: 97.5, ask: 97.7, time, status: 'live'},
    deskStatus, ...(costModel ? {costs: costModel} : {costs: undefined})};
}
function m1ClearBars(side, count = 5) {
  return Array.from({length: count}, (_, i) => {
    const row = bar(labeledAsOf + i * 60, 97, 97.4, 96.8, 97.2);
    return side === 'long' ? row : flipPrice(row);
  });
}
function m1FrameFor(side, afterBars) {
  const before = [-3, -2, -1].map(offset => {
    const row = bar(labeledAsOf + offset * 60, 97, 97.4, 96.8, 97.2);
    return side === 'long' ? row : flipPrice(row);
  });
  return [...before, ...afterBars];
}
function reversalSetup(side = 'long') {
  const setup = bar(labeledAsOf - 900, 96, 99, 94, 98); // touches 95 wick, closes back above, bullish
  return side === 'long' ? setup : flipPrice(setup);
}
function reversalTrigger(side = 'long', touched = true) {
  const row = touched ? bar(labeledAsOf, 98, 99, 95, 98) : bar(labeledAsOf, 98, 99, 96.2, 98);
  return side === 'long' ? row : flipPrice(row);
}

test('reversal at edge: M15 rejection + closed M5 confirmation + structural wick SL + single TP1 + Net RR gate', () => {
  for (const side of ['long', 'short']) {
    const long = side === 'long';
    const edge = long ? 95 : 105;
    const target = long ? 105 : 95;
    const time = labeledAsOf + 300;
    const waitingSnapshot = planSnapshot({
      m15Bars: [...planBaseBars, reversalSetup(side)],
      m5Bars: [...planBaseM5, reversalTrigger(side, false)],
      m1Bars: m1FrameFor(side, m1ClearBars(side)),
      bidAsk: {bid: long ? 97.5 : 102.5, ask: long ? 97.7 : 102.7, time, status: 'live'},
    });
    const waiting = evaluate(waitingSnapshot);
    assert.equal(waiting.entry.phase, 'retest');
    assert.equal(waiting.entry.setup.kind, 'reversal');
    assert.equal(waiting.entry.setup.direction, side);
    assert.equal(waiting.entry.setup.level.price, edge);
    assert.equal(waiting.entry.trigger, undefined);
    assert.equal(waiting.entry.plan, undefined, 'no entry/SL/RR before M5 closes');
    assert.equal(waiting.brief.status, 'WAIT');
    assert.equal(waiting.brief.activePlan.kind, 'reversal');
    assert.equal(waiting.brief.activePlan.kindLabel, 'กลับตัวที่ขอบ');
    assert.equal(waiting.brief.activePlan.edgeSide, long ? 'lower' : 'upper');
    assert.equal(waiting.brief.activePlan.invalidationLevelText, long ? '94.00' : '106.00');
    assert.match(waiting.brief.activePlan.m5Event, /โดยไม่หลุด (94\.00|106\.00)/);
    assert.match(waiting.brief.focus.title, /^แผนหลัก · กลับตัวที่ขอบ · รอ M5 กลับทดสอบ/);
    assert.equal(waiting.brief.m1.status, 'clear');
    assert.ok(!waiting.brief.missing.some(item => /ข้อจำกัด M1/.test(item)));
    assert.deepEqual(waiting.brief.chart.lines.map(line => [line.kind, line.low]), [
      ['watch', edge], ['barrier', target],
    ]);
    for (const kind of ['entry-zone', 'stop', 'target'])
      assert.equal(lineOf(waiting.brief, kind).length, 0, 'reversal must not draw entry/SL/TP1 before M5');

    const snapshot = planSnapshot({
      m15Bars: [...planBaseBars, reversalSetup(side)],
      m5Bars: [...planBaseM5, reversalTrigger(side)],
      m1Bars: m1FrameFor(side, m1ClearBars(side)),
      bidAsk: {bid: long ? 97.5 : 102.5, ask: long ? 97.7 : 102.7, time, status: 'live'},
    });
    const {entry, brief} = evaluate(snapshot);
    assert.equal(entry.phase, 'confirmed');
    assert.equal(entry.setup.kind, 'reversal');
    assert.equal(entry.trigger.closedAt, time);
    assert.deepEqual([entry.plan.entryLow, entry.plan.entryHigh, entry.plan.stop, entry.plan.target,
      entry.plan.riskDistance, entry.plan.rewardDistance], long ? [95, 98, 94, 105, 4, 7] : [102, 105, 106, 95, 4, 7]);
    assert.equal(entry.plan.grossR, 1.75);
    assert.ok(Math.abs(entry.plan.netR - (7 - 0.2) / (4 + 0.2)) < 1e-9, 'worst entry, structural SL and single TP1 are used after costs');
    assert.equal(entry.plan.target, target);
    assert.equal(brief.status, 'PASS');
    assert.equal(brief.activePlan.stage, 'confirmed');
    assert.equal(brief.activePlan.kindLabel, 'กลับตัวที่ขอบ');
    assert.equal(brief.focus.kind, 'confirmed');
    assert.equal(brief.focus.plan.netRText, '1.62');
    assert.deepEqual(brief.chart.lines.map(line => [line.kind, line.low, line.high]), [
      ['entry-zone', long ? 95 : 102, long ? 98 : 105],
      ['stop', long ? 94 : 106, long ? 94 : 106],
      ['target', target, target],
    ]);
    assert.equal(brief.oldPlan, undefined);
  }
});

test('reversal keeps existing hard gates: costs unknown, DXY/news missing, Net RR below 1.10 and signal-bar target', () => {
  const time = labeledAsOf + 300;
  const baseArgs = {
    m15Bars: [...planBaseBars, reversalSetup('long')],
    m5Bars: [...planBaseM5, reversalTrigger('long')],
    m1Bars: m1FrameFor('long', m1ClearBars('long')),
    bidAsk: {bid: 97.5, ask: 97.7, time, status: 'live'},
  };
  const noCosts = evaluate(planSnapshot({...baseArgs, costs: false}));
  assert.equal(noCosts.entry.phase, 'costs');
  assert.equal(noCosts.entry.plan.netR, undefined);
  assert.equal(noCosts.brief.status, 'WAIT');
  assert.equal(noCosts.brief.activePlan.stage, 'costs');
  assert.match(noCosts.brief.shortReason, /ต้นทุน Eightcap/);
  assert.notEqual(noCosts.brief.status, 'PASS');

  const noContext = evaluate(planSnapshot({...baseArgs, deskStatus: []}));
  assert.equal(noContext.entry.phase, 'context');
  assert.ok(noContext.entry.plan.netR >= 1.1);
  assert.equal(noContext.brief.status, 'WAIT');
  assert.match(noContext.brief.shortReason, /DXY.*ข่าว\/ปฏิทิน/);

  const tooTight = evaluate(planSnapshot({...baseArgs,
    costs: {basis: 'broker', observedAt: time, spread: 0.2, commissionPerLot: 0, slippage: 4,
      contractSize: 100, source: 'Test fixture'}}));
  assert.equal(tooTight.entry.phase, 'rejected');
  assert.equal(tooTight.brief.status, 'REJECT');
  assert.ok(Number(tooTight.brief.oldPlan.history.netR) < 1.1);
  assert.equal(tooTight.brief.activePlan, undefined);
  for (const kind of ['entry-zone', 'stop', 'target'])
    assert.equal(lineOf(tooTight.brief, kind).length, 0);

  const targetOnSignal = evaluate(planSnapshot({...baseArgs,
    m15Bars: [...planBaseBars, bar(labeledAsOf - 900, 96, 106, 94, 98)]}));
  assert.equal(targetOnSignal.entry.phase, 'cancelled');
  assert.match(targetOnSignal.entry.reason, /TP1 105\.00 ตอน M15 ยืนยัน/);
  assert.equal(targetOnSignal.entry.trigger, undefined);
  assert.equal(targetOnSignal.entry.plan, undefined);
  assert.equal(targetOnSignal.brief.status, 'REJECT');
  assert.ok(!targetOnSignal.brief.chart.lines.some(line => line.low === 95 || line.low === 105));

  const targetBeforeRetest = evaluate(planSnapshot({...baseArgs,
    m5Bars: [...planBaseM5, bar(labeledAsOf, 98, 106, 97, 100)]}));
  assert.equal(targetBeforeRetest.entry.phase, 'cancelled');
  assert.match(targetBeforeRetest.entry.reason, /TP1 105\.00 ก่อน M5 ยืนยัน/);
  assert.equal(targetBeforeRetest.entry.trigger, undefined);
  assert.equal(targetBeforeRetest.entry.plan, undefined);
  assert.equal(targetBeforeRetest.brief.activePlan, undefined);
  for (const kind of ['entry-zone', 'stop', 'target'])
    assert.equal(lineOf(targetBeforeRetest.brief, kind).length, 0);
});

test('ranking: structural barrier room beats price proximity; Net RR after costs wins when both plans have real entry/SL/TP1', () => {
  const t2 = labeledAsOf;
  const t1 = t2 - 900;
  const base = Array.from({length: 6}, (_, i) => bar(t2 - (8 - i) * 900, 100, 105, 95, 100));
  const m15 = [...base,
    bar(t2 - 1800, 100, 108, 99, 107), // breakout retest long at 105, closes 107 at t1
    bar(t2 - 900, 108, 113, 107, 112)]; // breakout retest long at 108, closes 112 at t2
  const baseM5 = Array.from({length: 4}, (_, i) => bar(t1 - (4 - i) * 300, 102, 104, 101, 102.5));

  // Both still waiting for M5: older plan has more room to barrier 125 though current price 112 is nearer to edge 108.
  const waitingM5 = [...baseM5,
    bar(t1, 109, 112, 107, 110), bar(t1 + 300, 110, 112, 108.5, 111),
    bar(t1 + 600, 111, 112, 109, 111.5), bar(t2, 111, 113, 109.5, 112),
    bar(t2 + 300, 112, 113, 110, 112)];
  const waitingSnapshot = planSnapshot({m15Bars: m15, m5Bars: waitingM5, time: t2 + 600,
    mode: 'replay', bidAsk: undefined, m1Bars: undefined});
  const waiting = evaluate(waitingSnapshot);
  assert.equal(waiting.entry.phase, 'retest');
  assert.equal(waiting.entry.setup.level.price, 105, 'chosen for more structural room, not because 108 is closer to 112');
  const waitChoices = waiting.entry.candidates.filter(choice => choice.status === 'eligible');
  assert.equal(waitChoices.length, 2);
  assert.equal(waitChoices.find(choice => choice.selected).edge, 105);
  const losing = waitChoices.find(choice => !choice.selected);
  assert.equal(losing.edge, 108);
  assert.match(losing.rankReason, /ตกอันดับที่พื้นที่ถึงแนวกั้น/);
  assert.ok(waitChoices.find(choice => choice.selected).barrierRoomMultiple >
    losing.barrierRoomMultiple);
  assert.equal(waiting.brief.activePlan.edge, 105);
  assert.ok(waiting.entry.candidates.some(choice => choice.selected && /ไม่ใช้ความใกล้ราคา/.test(choice.rankReason)));
  assert.ok(deskPlanSelectionRule.includes('Net RR'));

  // Both confirmed: setup 2 has higher Net RR (15-0.2)/(3+0.2) even though setup 1 has more raw room.
  const confirmedM5 = [...baseM5,
    bar(t1, 105, 110, 104, 109), bar(t1 + 300, 109, 112, 107, 110),
    bar(t1 + 600, 110, 112, 108, 111), bar(t2, 111, 112, 107, 110),
    bar(t2 + 300, 110, 111, 108, 110)];
  const time = t2 + 600;
  const confirmedSnapshot = planSnapshot({m15Bars: m15, m5Bars: confirmedM5, time, mode: 'live',
    m1Bars: undefined, bidAsk: {bid: 109, ask: 109.2, time, status: 'live'}});
  const confirmed = evaluate(confirmedSnapshot);
  assert.equal(confirmed.entry.phase, 'confirmed');
  assert.equal(confirmed.entry.setup.level.price, 108);
  assert.deepEqual([confirmed.entry.plan.riskDistance, confirmed.entry.plan.rewardDistance], [3, 15]);
  assert.ok(Math.abs(confirmed.entry.plan.netR - (15 - 0.2) / (3 + 0.2)) < 1e-9);
  const passedChoices = confirmed.entry.candidates.filter(choice => choice.status === 'eligible');
  assert.equal(passedChoices.length, 2);
  const winner = passedChoices.find(choice => choice.selected);
  const runnerUp = passedChoices.find(choice => !choice.selected);
  assert.equal(winner.edge, 108);
  assert.equal(winner.netR > runnerUp.netR, true);
  assert.match(winner.rankReason, /Net RR 4\.62/);
  assert.match(runnerUp.rankReason, /ตกอันดับที่ Net RR \(3\.04 < 4\.62\)/);
  assert.ok(runnerUp.barrierRoomMultiple > winner.barrierRoomMultiple, 'the loser had more room but lower Net RR');
  assert.equal(confirmed.brief.status, 'PASS');
  assert.equal(confirmed.brief.activePlan.edge, 108);

  // Same snapshot gives the same result; future bars after cutoff cannot rewrite it.
  assert.deepEqual(deskEntryPlan(confirmedSnapshot), confirmed.entry);
  const future = structuredClone(confirmedSnapshot);
  future.structureBars.push(bar(t2 + 900, 110, 200, 1, 199));
  future.bars = future.structureBars.slice(-24);
  future.contextFrames.find(frame => frame.timeframeSeconds === 300).bars.push(
    bar(t2 + 600, 110, 200, 1, 199), bar(t2 + 900, 110, 200, 1, 199));
  future.contextFrames.push({timeframeSeconds: 60, bars: [bar(t2 + 600, 110, 200, 1, 199)]});
  assert.deepEqual(deskEntryPlan(future), confirmed.entry);
  assert.deepEqual(deskWatchBrief(future, deskEntryPlan(future)), confirmed.brief);
});

test('sequential Live clicks re-rank frozen prior with every current candidate and match a fresh load', () => {
  const t2 = labeledAsOf;
  const t1 = t2 - 900;
  const base = Array.from({length: 6}, (_, i) => bar(t2 - (8 - i) * 900, 100, 105, 95, 100));
  const m15 = [...base,
    bar(t2 - 1800, 100, 108, 99, 107), // Long edge 105 closes at t1
    bar(t2 - 900, 108, 113, 107, 112)]; // Long edge 108 closes at t2
  const baseM5 = Array.from({length: 4}, (_, i) => bar(t1 - (4 - i) * 300, 102, 104, 101, 102.5));
  const confirmedM5 = [...baseM5,
    bar(t1, 105, 110, 104, 109), bar(t1 + 300, 109, 112, 107, 110),
    bar(t1 + 600, 110, 112, 108, 111), bar(t2, 111, 112, 107, 110),
    bar(t2 + 300, 110, 111, 108, 110)];
  const m15At = cutoff => m15.filter(row => row.time + 900 <= cutoff);
  const m5At = cutoff => confirmedM5.filter(row => row.time + 300 <= cutoff);
  const earlierTime = t1 + 300;
  const earlierSnapshot = planSnapshot({m15Bars: m15At(earlierTime), m5Bars: m5At(earlierTime),
    m1Bars: undefined, time: earlierTime, mode: 'live',
    bidAsk: {bid: 109, ask: 109.2, time: earlierTime, status: 'live'}});
  const earlier = deskEntryPlan(earlierSnapshot);
  assert.equal(earlier.phase, 'confirmed');
  assert.equal(earlier.setup.level.price, 105);
  assert.deepEqual([earlier.plan.riskDistance, earlier.plan.rewardDistance], [5, 16]);
  assert.ok(Math.abs(earlier.plan.netR - (16 - 0.2) / (5 + 0.2)) < 1e-9, 'earlier click: edge 105 Net RR ~3.04');

  const currentTime = t2 + 600;
  const currentSnapshot = planSnapshot({m15Bars: m15At(currentTime), m5Bars: m5At(currentTime),
    m1Bars: undefined, time: currentTime, mode: 'live',
    bidAsk: {bid: 109, ask: 109.2, time: currentTime, status: 'live'}});
  const fresh = deskEntryPlan(currentSnapshot);
  assert.equal(fresh.phase, 'confirmed');
  assert.equal(fresh.setup.level.price, 108);
  assert.deepEqual([fresh.plan.riskDistance, fresh.plan.rewardDistance], [3, 15]);
  assert.ok(Math.abs(fresh.plan.netR - (15 - 0.2) / (3 + 0.2)) < 1e-9, 'fresh load: edge 108 Net RR ~4.62');
  assert.equal(fresh.candidates.filter(choice => choice.status === 'eligible').length, 2);

  const continued = deskEntryPlan(currentSnapshot, undefined, earlier);
  assert.equal(continued.phase, 'confirmed');
  assert.equal(continued.setup.level.price, 108, 'a new click must not stick to the prior edge 105');
  assert.deepEqual([continued.plan.riskDistance, continued.plan.rewardDistance], [3, 15]);
  assert.ok(Math.abs(continued.plan.netR - (15 - 0.2) / (3 + 0.2)) < 1e-9);
  const eligible = continued.candidates.filter(choice => choice.status === 'eligible');
  assert.equal(eligible.length, 2, 'prior stays in the current candidate audit');
  assert.equal(eligible.find(choice => choice.selected).edge, 108);
  const priorChoice = eligible.find(choice => !choice.selected);
  assert.equal(priorChoice.edge, 105);
  assert.ok(Math.abs(priorChoice.netR - (16 - 0.2) / (5 + 0.2)) < 1e-9);
  assert.match(priorChoice.rankReason, /ตกอันดับที่ Net RR \(3\.04 < 4\.62\)/);
  assert.deepEqual(continued, fresh, 'same snapshot and evidence give the same result whether prior is passed or not');
  assert.deepEqual(deskEntryPlan(currentSnapshot, undefined, continued), fresh, 'clicking again on the same snapshot is stable');
  assert.deepEqual(deskWatchBrief(currentSnapshot, continued).chart.lines,
    deskWatchBrief(currentSnapshot, fresh).chart.lines);
});

test('prior that just became terminal hands over to a usable current candidate and keeps its result as history', () => {
  const t2 = labeledAsOf;
  const t1 = t2 - 900;
  const base = Array.from({length: 6}, (_, i) => bar(t2 - (8 - i) * 900, 100, 105, 95, 100));
  const m15 = [...base,
    bar(t2 - 1800, 100, 108, 99, 107), // Long edge 105 closes at t1
    bar(t2 - 900, 108, 113, 107, 112)]; // Long edge 108 closes at t2
  const baseM5 = Array.from({length: 4}, (_, i) => bar(t1 - (4 - i) * 300, 102, 104, 101, 102.5));
  const sequenceM5 = [...baseM5,
    bar(t1, 109, 112, 107, 110), bar(t1 + 300, 110, 116, 109, 111),
    bar(t1 + 600, 111, 126, 110, 120), // M5 reaches TP1 125 before M5 confirms edge 105
    bar(t2, 111, 112, 109, 110), bar(t2 + 300, 110, 111, 109, 110)];
  const m15At = cutoff => m15.filter(row => row.time + 900 <= cutoff);
  const m5At = cutoff => sequenceM5.filter(row => row.time + 300 <= cutoff);
  const earlierTime = t1 + 300;
  const earlierSnapshot = planSnapshot({m15Bars: m15At(earlierTime), m5Bars: m5At(earlierTime),
    m1Bars: undefined, time: earlierTime, mode: 'live',
    bidAsk: {bid: 110, ask: 110.2, time: earlierTime, status: 'live'}});
  const earlier = deskEntryPlan(earlierSnapshot);
  assert.equal(earlier.phase, 'retest');
  assert.equal(earlier.setup.level.price, 105);

  const currentTime = t2 + 600;
  const currentSnapshot = planSnapshot({m15Bars: m15At(currentTime), m5Bars: m5At(currentTime),
    m1Bars: undefined, time: currentTime, mode: 'live',
    bidAsk: {bid: 110, ask: 110.2, time: currentTime, status: 'live'}});
  const fresh = deskEntryPlan(currentSnapshot);
  assert.equal(fresh.phase, 'retest');
  assert.equal(fresh.setup.level.price, 108);
  const freshOld = fresh.candidates.find(choice => choice.edge === 105);
  assert.equal(freshOld.status, 'terminal');
  assert.equal(freshOld.phase, 'cancelled');
  assert.equal(freshOld.outcomeAt, t2);

  const continued = deskEntryPlan(currentSnapshot, undefined, earlier);
  assert.equal(continued.phase, 'retest', 'a usable current plan is selected even though the prior just ended');
  assert.equal(continued.setup.kind, 'breakout-retest');
  assert.equal(continued.setup.direction, 'long');
  assert.equal(continued.setup.level.price, 108);
  assert.notEqual(continued.setup.closedAt, earlier.setup.closedAt);
  assert.match(continued.reason, /Setup ใหม่ \(คนละแผนกับ Setup เดิม Long 105\.00 ปิด/);
  assert.deepEqual(continued.previousPlan, {closedAt: earlier.setup.closedAt, direction: 'long',
    level: 105, phase: 'cancelled', outcomeAt: t2});
  const priorChoice = continued.candidates.find(choice => choice.edge === 105);
  assert.equal(priorChoice.status, 'terminal');
  assert.equal(priorChoice.phase, 'cancelled');
  assert.equal(priorChoice.outcomeAt, t2);
  assert.equal(priorChoice.selected, false);
  assert.match(priorChoice.excludedReason, /TP1 125\.00 ก่อน M5 ยืนยัน/);
  const selected = continued.candidates.find(choice => choice.selected);
  assert.equal(selected.edge, 108);
  assert.equal(selected.status, 'eligible');
  assert.equal(continued.candidates.filter(choice => choice.status === 'eligible').length, 1);

  const freshBrief = deskWatchBrief(currentSnapshot, fresh);
  const continuedBrief = deskWatchBrief(currentSnapshot, continued);
  assert.equal(continuedBrief.status, 'WAIT');
  assert.equal(continuedBrief.activePlan.edge, 108);
  assert.deepEqual(continuedBrief.chart.lines, freshBrief.chart.lines);
  assert.equal(continuedBrief.oldPlan.phase, 'cancelled');
  assert.equal(continuedBrief.oldPlan.edgeText, '105.00');
  assert.equal(continuedBrief.oldPlan.outcomeAt, t2);
});

test('frozen prior stays a candidate when the rolled window drops its setup bar; a later prior never leaks into a rewound snapshot', () => {
  const t2 = labeledAsOf;
  const t1 = t2 - 900;
  const base = Array.from({length: 6}, (_, i) => bar(t2 - (8 - i) * 900, 100, 105, 95, 100));
  const setupA = bar(t2 - 1800, 100, 108, 99, 107); // edge 105 closes at t1
  const setupB = bar(t2 - 900, 108, 113, 107, 112); // closes at t2
  const baseM5 = Array.from({length: 4}, (_, i) => bar(t1 - (4 - i) * 300, 102, 104, 101, 102.5));
  const confirmedM5 = [...baseM5,
    bar(t1, 105, 110, 104, 109), bar(t1 + 300, 109, 112, 107, 110),
    bar(t1 + 600, 110, 112, 108, 111), bar(t2, 111, 112, 107, 110),
    bar(t2 + 300, 110, 111, 108, 110)];
  const earlierTime = t1 + 300;
  const currentTime = t2 + 600;
  const earlierSnapshot = planSnapshot({m15Bars: [...base, setupA],
    m5Bars: confirmedM5.filter(row => row.time + 300 <= earlierTime), m1Bars: undefined, time: earlierTime, mode: 'live',
    bidAsk: {bid: 109, ask: 109.2, time: earlierTime, status: 'live'}});
  const earlier = deskEntryPlan(earlierSnapshot);
  assert.equal(earlier.phase, 'confirmed');
  assert.equal(earlier.setup.level.price, 105);
  const currentSnapshot = planSnapshot({m15Bars: [...base, setupA, setupB],
    m5Bars: confirmedM5.filter(row => row.time + 300 <= currentTime), m1Bars: undefined, time: currentTime, mode: 'live',
    bidAsk: {bid: 109, ask: 109.2, time: currentTime, status: 'live'}});
  const fresh = deskEntryPlan(currentSnapshot);

  // Rolled M15 window: the setup A bar is gone, so a fresh load cannot rediscover it.
  const rolledSnapshot = planSnapshot({m15Bars: [...base, setupB],
    m5Bars: confirmedM5.filter(row => row.time + 300 <= currentTime), m1Bars: undefined, time: currentTime, mode: 'live',
    bidAsk: {bid: 109, ask: 109.2, time: currentTime, status: 'live'}});
  const rolledFresh = deskEntryPlan(rolledSnapshot);
  assert.equal(rolledFresh.phase, 'retest');
  assert.equal(rolledFresh.setup.closedAt, t2, 'the rolled window only finds the newer setup from its own shorter history');
  assert.equal(rolledFresh.candidates.some(choice => choice.setupClosedAt === t1), false);
  const rolledContinued = deskEntryPlan(rolledSnapshot, undefined, earlier);
  assert.equal(rolledContinued.phase, 'confirmed');
  assert.equal(rolledContinued.setup.level.price, 105);
  assert.equal(rolledContinued.setup.closedAt, t1, 'the frozen prior setup and its evidence are kept');
  assert.equal(rolledContinued.setup.evidence.target.price, 125);
  assert.ok(Math.abs(rolledContinued.plan.netR - earlier.plan.netR) < 1e-9);
  const frozenChoice = rolledContinued.candidates.find(choice => choice.setupClosedAt === t1);
  assert.equal(frozenChoice.selected, true);
  assert.equal(frozenChoice.status, 'eligible');
  assert.ok(rolledContinued.candidates.some(choice => choice.setupClosedAt === t2 && !choice.selected),
    'the current setup is still evaluated and ranked instead of being bypassed');

  // A prior produced at a later cutoff cannot inject its later setup/evidence into an earlier snapshot.
  const rewound = deskEntryPlan(earlierSnapshot, undefined, fresh);
  assert.deepEqual(rewound, earlier, 'future prior evidence is ignored when the snapshot is rewound');
  assert.equal(rewound.candidates.some(choice => choice.edge === 108), false);
});

test('live quote target/stop outcome after M5 confirmation stays terminal on later clicks and never revives the old setup', () => {
  const t = labeledAsOf;
  const m15Bars = [...planBaseBars, bar(t - 900, 100, 108, 99, 107)];
  const m5Bars = [...planBaseM5, bar(t, 105, 110, 104, 109)];
  const snapshotAt = (time, bid) => planSnapshot({m15Bars, m5Bars, m1Bars: undefined, time, mode: 'live',
    bidAsk: {bid, ask: Number((bid + 0.2).toFixed(2)), time, status: 'live'}});
  for (const scenario of [{outcome: 'target', bid: 125}, {outcome: 'stop', bid: 103}]) {
    const s300 = snapshotAt(t + 300, 109);
    const first = evaluate(s300);
    assert.equal(first.entry.phase, 'confirmed');
    assert.equal(first.entry.setup.level.price, 105);
    assert.equal(first.brief.status, 'PASS');
    assert.deepEqual([first.entry.plan.entryLow, first.entry.plan.entryHigh, first.entry.plan.stop,
      first.entry.plan.target], [105, 109, 104, 125]);

    const s301 = snapshotAt(t + 301, scenario.bid);
    const second = evaluate(s301, undefined, first.entry);
    assert.equal(second.entry.phase, 'completed');
    assert.equal(second.entry.outcome, scenario.outcome);
    assert.equal(second.entry.outcomeAt, t + 301);
    assert.equal(second.entry.trigger.closedAt, t + 300);
    assert.equal(second.brief.status, 'NO-TRADE');
    assert.equal(second.brief.activePlan, undefined);
    assert.equal(second.brief.oldPlan.outcome, scenario.outcome);
    assert.equal(second.brief.oldPlan.outcomeAt, t + 301);
    assert.equal(second.entry.plan.target, 125, 'plan history keeps its entry/SL/TP1 evidence');
    assert.equal(second.entry.plan.stop, 104);
    const secondPlan = structuredClone(second.entry.plan);
    const secondSetup = structuredClone(second.entry.setup);

    // Same closed bars (lastM5 = t+300); only the live quote returns into the entry zone.
    const s302 = snapshotAt(t + 302, 109);
    const third = evaluate(s302, undefined, second.entry);
    assert.equal(third.entry.phase, 'completed', 'a returning quote cannot revive a terminal plan');
    assert.equal(third.entry.outcome, scenario.outcome);
    assert.equal(third.entry.outcomeAt, t + 301, 'the terminal outcome keeps its original event time');
    assert.equal(third.entry.reason, second.entry.reason);
    assert.equal(third.entry.trigger.closedAt, t + 300);
    assert.deepEqual(third.entry.plan, secondPlan);
    assert.deepEqual(third.entry.setup, secondSetup, 'the old setup keeps its frozen evidence');
    assert.equal(third.entry.quote.time, t + 302, 'the reference quote is the current snapshot quote');
    assert.equal(third.entry.quote.bid, 109);
    assert.equal(third.entry.lastM5, t + 300);
    assert.equal(third.brief.status, 'NO-TRADE');
    assert.equal(third.brief.activePlan, undefined);
    assert.equal(third.brief.oldPlan.phase, 'completed');
    assert.equal(third.brief.oldPlan.outcome, scenario.outcome);
    assert.equal(third.brief.oldPlan.outcomeAt, t + 301);
    assert.equal(third.brief.oldPlan.history.tp1Text, '125.00');
    assert.equal(third.brief.oldPlan.history.slText, '104.00');
    assert.match(third.brief.oldPlan.reason, /ไม่มีหลักฐาน fill/);
    for (const kind of ['entry-zone', 'stop', 'target'])
      assert.equal(lineOf(third.brief, kind).length, 0, kind + ' must not draw again after the plan ended');
    const priorChoice = third.entry.candidates.find(choice => choice.setupClosedAt === t);
    assert.equal(priorChoice.status, 'terminal');
    assert.equal(priorChoice.phase, 'completed');
    assert.equal(priorChoice.outcome, scenario.outcome);
    assert.equal(priorChoice.outcomeAt, t + 301);
    assert.match(priorChoice.excludedReason, /ไม่มีหลักฐาน fill/);

    const repeated = evaluate(s302, undefined, third.entry);
    assert.equal(repeated.entry.phase, 'completed');
    assert.equal(repeated.entry.outcome, scenario.outcome);
    assert.equal(repeated.entry.outcomeAt, t + 301);
    assert.deepEqual(repeated.entry.plan, secondPlan);
    assert.deepEqual(repeated.brief.chart.lines, third.brief.chart.lines);
    assert.equal(repeated.brief.oldPlan.outcome, scenario.outcome);

    // Fresh loads do not invent a prior quote history: t+301 itself records the outcome,
    // while t+302 without prior only sees its current quote inside the zone.
    const fresh301 = evaluate(s301);
    assert.equal(fresh301.entry.phase, 'completed');
    assert.equal(fresh301.entry.outcome, scenario.outcome);
    assert.equal(fresh301.entry.outcomeAt, t + 301);
    assert.deepEqual(second.entry, fresh301.entry, 'equal complete evidence at t+301 gives the same state with or without prior');
    assert.deepEqual(second.brief.chart.lines, fresh301.brief.chart.lines);
    const fresh302 = evaluate(s302);
    assert.equal(fresh302.entry.phase, 'confirmed');
    assert.equal(fresh302.entry.outcome, undefined);
  }
});

test('completed prior stays terminal history while a new live setup is ranked as the current primary plan', () => {
  const t2 = labeledAsOf;
  const t1 = t2 - 900;
  const base = Array.from({length: 6}, (_, i) => bar(t2 - (8 - i) * 900, 100, 105, 95, 100));
  const m15 = [...base,
    bar(t2 - 1800, 100, 108, 99, 107), // edge 105 closes at t1
    bar(t2 - 900, 108, 113, 107, 112)]; // edge 108 closes at t2
  const baseM5 = Array.from({length: 4}, (_, i) => bar(t1 - (4 - i) * 300, 102, 104, 101, 102.5));
  const fullM5 = [...baseM5,
    bar(t1, 105, 110, 104, 109), bar(t1 + 300, 109, 112, 107, 110),
    bar(t1 + 600, 110, 112, 108, 111), bar(t2, 111, 112, 107, 110),
    bar(t2 + 300, 110, 111, 108, 110)];
  const snapshotAt = (time, bid) => planSnapshot({
    m15Bars: m15.filter(row => row.time + 900 <= time),
    m5Bars: fullM5.filter(row => row.time + 300 <= time),
    m1Bars: undefined, time, mode: 'live',
    bidAsk: {bid, ask: Number((bid + 0.2).toFixed(2)), time, status: 'live'}});

  const click1 = evaluate(snapshotAt(t1 + 300, 109));
  assert.equal(click1.entry.phase, 'confirmed');
  assert.equal(click1.entry.setup.level.price, 105);
  const click2 = evaluate(snapshotAt(t1 + 301, 125), undefined, click1.entry);
  assert.equal(click2.entry.phase, 'completed');
  assert.equal(click2.entry.outcome, 'target');
  assert.equal(click2.entry.outcomeAt, t1 + 301);

  // A newer M15 setup closes at t2 and confirms on M5 while the old setup bar is still in the search window.
  const s3 = snapshotAt(t2 + 600, 109);
  const fresh = evaluate(s3);
  assert.equal(fresh.entry.phase, 'confirmed');
  assert.equal(fresh.entry.setup.level.price, 108);
  assert.equal(fresh.brief.status, 'PASS');
  assert.equal(fresh.entry.candidates.filter(choice => choice.status === 'eligible').length, 2,
    'without the old quote history both setups evaluate as eligible and current ranking picks edge 108');

  const continued = evaluate(s3, undefined, click2.entry);
  assert.equal(continued.entry.phase, 'confirmed');
  assert.equal(continued.entry.setup.level.price, 108);
  assert.equal(continued.entry.setup.closedAt, t2);
  assert.equal(continued.brief.status, 'PASS');
  assert.equal(continued.brief.activePlan.edge, 108);
  assert.deepEqual(continued.brief.chart.lines, fresh.brief.chart.lines);
  assert.deepEqual(continued.entry.previousPlan, {closedAt: t1, direction: 'long', level: 105,
    phase: 'completed', outcome: 'target', outcomeAt: t1 + 301});
  const oldChoice = continued.entry.candidates.find(choice => choice.edge === 105 && choice.setupClosedAt === t1);
  assert.equal(oldChoice.status, 'terminal');
  assert.equal(oldChoice.phase, 'completed');
  assert.equal(oldChoice.outcome, 'target');
  assert.equal(oldChoice.outcomeAt, t1 + 301);
  assert.equal(oldChoice.selected, false);
  assert.match(oldChoice.excludedReason, /ไม่มีหลักฐาน fill/);
  assert.equal(continued.entry.candidates.find(choice => choice.selected).edge, 108);
  const freshOld = fresh.entry.candidates.find(choice => choice.edge === 105 && choice.setupClosedAt === t1);
  assert.equal(freshOld.status, 'eligible', 'a fresh load without the old quote event only knows its current evidence');
  assert.equal(continued.brief.oldPlan.phase, 'completed');
  assert.equal(continued.brief.oldPlan.outcome, 'target');
  assert.equal(continued.brief.oldPlan.outcomeAt, t1 + 301);
  assert.equal(continued.brief.oldPlan.edgeText, '105.00');
  assert.equal(continued.brief.oldPlan.endLabel, 'ถึงเป้าแรก (ไม่มีหลักฐาน fill)');
  assert.match(continued.brief.oldPlan.reason, /ไม่มีหลักฐาน fill/);

  // The next click/enrichment evaluation passes the selected new plan as prior;
  // the older terminal plan must stay in the frozen history and cannot revive.
  const continuedAgain = evaluate(s3, undefined, continued.entry);
  assert.equal(continuedAgain.entry.phase, 'confirmed');
  assert.equal(continuedAgain.entry.setup.level.price, 108);
  assert.deepEqual(continuedAgain.entry.previousPlan, continued.entry.previousPlan);
  assert.deepEqual(continuedAgain.brief.chart.lines, fresh.brief.chart.lines);
  const oldChoiceAgain = continuedAgain.entry.candidates.find(choice => choice.edge === 105 && choice.setupClosedAt === t1);
  assert.equal(oldChoiceAgain.status, 'terminal');
  assert.equal(oldChoiceAgain.phase, 'completed');
  assert.equal(oldChoiceAgain.outcome, 'target');
  assert.equal(oldChoiceAgain.outcomeAt, t1 + 301);
  assert.equal(oldChoiceAgain.selected, false);
  assert.match(oldChoiceAgain.excludedReason, /ไม่มีหลักฐาน fill/);
  assert.equal(continuedAgain.entry.candidates.find(choice => choice.selected).edge, 108);
  assert.equal(continuedAgain.brief.oldPlan.phase, 'completed');
  assert.equal(continuedAgain.brief.oldPlan.outcome, 'target');
  assert.equal(continuedAgain.brief.oldPlan.outcomeAt, t1 + 301);
  assert.equal(continuedAgain.brief.oldPlan.edgeText, '105.00');
  assert.equal(continuedAgain.brief.oldPlan.endLabel, 'ถึงเป้าแรก (ไม่มีหลักฐาน fill)');
});

test('rewinding a live snapshot ignores terminal or active prior evidence from a later clock', () => {
  const t = labeledAsOf;
  const m15Bars = [...planBaseBars, bar(t - 900, 100, 108, 99, 107)];
  const m5Bars = [...planBaseM5, bar(t, 105, 110, 104, 109)];
  const snapshotAt = (time, bid) => planSnapshot({m15Bars, m5Bars, m1Bars: undefined, time, mode: 'live',
    bidAsk: {bid, ask: Number((bid + 0.2).toFixed(2)), time, status: 'live'}});
  const fresh300 = evaluate(snapshotAt(t + 300, 109));
  const fresh301 = evaluate(snapshotAt(t + 301, 125));
  const fresh302 = evaluate(snapshotAt(t + 302, 109));
  assert.equal(fresh300.entry.phase, 'confirmed');
  assert.equal(fresh301.entry.phase, 'completed');
  assert.equal(fresh301.entry.outcome, 'target');
  assert.equal(fresh301.entry.outcomeAt, t + 301);
  const click2 = evaluate(snapshotAt(t + 301, 125), undefined, fresh300.entry);
  const click3 = evaluate(snapshotAt(t + 302, 109), undefined, click2.entry);
  assert.equal(click3.entry.phase, 'completed');
  assert.equal(click3.entry.outcomeAt, t + 301);

  const rewindFromClick2 = evaluate(snapshotAt(t + 300, 109), undefined, click2.entry);
  assert.deepEqual(rewindFromClick2.entry, fresh300.entry, 'a later terminal outcome cannot leak into t+300');
  assert.equal(rewindFromClick2.entry.phase, 'confirmed');
  assert.equal(rewindFromClick2.entry.outcome, undefined);
  assert.equal(rewindFromClick2.brief.status, 'PASS');
  assert.deepEqual(rewindFromClick2.brief.chart.lines, fresh300.brief.chart.lines);

  const rewindFromClick3 = evaluate(snapshotAt(t + 300, 109), undefined, click3.entry);
  assert.deepEqual(rewindFromClick3.entry, fresh300.entry, 'a later quote clock cannot leak into an earlier snapshot');
  const rewindFromActive302 = evaluate(snapshotAt(t + 300, 109), undefined, fresh302.entry);
  assert.deepEqual(rewindFromActive302.entry, fresh300.entry, 'even an active later result is ignored on rewind');
  const rewind301From302 = evaluate(snapshotAt(t + 301, 125), undefined, click3.entry);
  assert.deepEqual(rewind301From302.entry, fresh301.entry);
});

test('M1 suppressor: missing or gapped M1 keeps M15/M5 evaluation and states the limitation', () => {
  const b = snapshotOf('B');
  const noM1 = structuredClone(b);
  noM1.contextFrames = noM1.contextFrames.filter(frame => frame.timeframeSeconds !== 60);
  const missing = evaluate(noM1);
  assert.equal(missing.entry.phase, 'retest');
  assert.equal(missing.entry.m1.status, 'missing');
  assert.equal(missing.entry.suppressed, undefined);
  assert.equal(missing.brief.activePlan.stage, 'retest');
  assert.equal(missing.brief.activePlan.edge, 3666.91);
  assert.ok(missing.brief.missing.some(item => /^ข้อจำกัด M1:/.test(item) && /ไม่พบแท่ง M1/.test(item)));
  assert.deepEqual(missing.brief.chart.lines.map(line => [line.kind, line.low]), [
    ['watch', 3666.91], ['barrier', 3672.14],
  ]);
  assert.equal(missing.brief.parkedPlans.length, 0);

  const setupOpen = epoch('2026-12-15T00:15:00Z');
  const gapped = structuredClone(b);
  const gappedFrame = gapped.contextFrames.find(frame => frame.timeframeSeconds === 60);
  gappedFrame.bars = [...gappedFrame.bars.filter(item => item.time < setupOpen),
    bar(setupOpen, 3670, 3671, 3669, 3670),
    bar(setupOpen + 120, 3670, 3673, 3671, 3672),
    bar(setupOpen + 180, 3670, 3673, 3671, 3672)];
  const gap = evaluate(gapped);
  assert.equal(gap.entry.phase, 'retest');
  assert.equal(gap.entry.m1.status, 'gap');
  assert.equal(gap.entry.m1.missingAt, epoch('2026-12-15T00:16:00Z'));
  assert.equal(gap.entry.suppressed, undefined);
  assert.equal(gap.brief.activePlan.edge, 3666.91);
  assert.ok(gap.brief.missing.some(item => /ข้อจำกัด M1/.test(item) && /07:16–07:17 ICT/.test(item)));
  assert.ok(!gap.entry.candidates.some(choice => choice.status === 'parked'));
  assert.equal(gap.brief.status, 'WAIT');
});

test('M1 suppressor: one M1 bar touching TP1 and the retest edge is parked as ambiguous; no trigger/fill is created', () => {
  const b = snapshotOf('B');
  const setupOpen = epoch('2026-12-15T00:15:00Z');
  const ambiguous = structuredClone(b);
  const frame = ambiguous.contextFrames.find(item => item.timeframeSeconds === 60);
  frame.bars = [...frame.bars.filter(item => item.time < setupOpen),
    bar(setupOpen, 3670, 3673, 3666.5, 3671)]; // touches TP1 3672.14 and edge 3666.91 in one M1 bar
  ambiguous.asOf = epoch('2026-12-15T00:16:00Z'); // exact close boundary
  const {entry, brief} = evaluate(ambiguous);
  assert.equal(entry.phase, 'retest');
  assert.equal(entry.m1.status, 'suppressed');
  assert.equal(entry.suppressed.suppression, 'ambiguous-same-bar');
  assert.equal(entry.suppressed.barClosedAt, epoch('2026-12-15T00:16:00Z'));
  assert.match(entry.reason, /แตะทั้ง TP1 3672\.14 และขอบ 3666\.91 ในแท่งเดียว · ลำดับไม่ชัด/);
  assert.equal(entry.trigger, undefined);
  assert.equal(entry.plan, undefined);
  assert.equal(entry.outcome, undefined, 'a touch is not a profit, loss or fill');
  assert.equal(brief.status, 'WAIT');
  assert.equal(brief.activePlan, undefined);
  assert.equal(brief.parkedPlans.length, 1);
  assert.equal(brief.parkedPlans[0].suppression, 'ambiguous-same-bar');
  assert.match(brief.headline, /^พักแผน · ทะลุแล้วย่อ Long 3666\.91/);
  assert.equal(brief.focus.observation.side, 'upper');
  for (const kind of ['watch', 'entry-zone', 'stop', 'target'])
    assert.equal(lineOf(brief, kind).length, 0, 'old plan lines must not remain after parking');
  assert.ok(!brief.chart.lines.some(line => line.low === 3666.91));
  assert.equal(brief.m1.status, 'suppressed');
});

test('M1 suppressor: future/forming bars are ignored; edge retest before TP1 clears M1 and returns to the M5 rule', () => {
  const setupOpen = epoch('2026-12-15T00:15:00Z');
  const b = snapshotOf('B');
  const earlyCutoff = epoch('2026-12-15T00:15:59Z');
  const beforeClose = sliceAt(b, earlyCutoff);
  // Appending a not-yet-closed M1 spike directly must still be filtered by closedCandleWindow.
  beforeClose.contextFrames.find(frame => frame.timeframeSeconds === 60).bars.push(
    bar(setupOpen, 3670, 9999, 1, 5000));
  const early = evaluate(beforeClose);
  assert.equal(early.entry.phase, 'retest');
  assert.equal(early.entry.m1.status, 'missing');
  assert.equal(early.entry.suppressed, undefined);
  assert.equal(early.brief.activePlan.edge, 3666.91);
  assert.equal(early.brief.status, 'WAIT');

  const edgeFirst = structuredClone(b);
  edgeFirst.asOf = epoch('2026-12-15T00:18:00Z');
  const frame = edgeFirst.contextFrames.find(item => item.timeframeSeconds === 60);
  frame.bars = [...frame.bars.filter(item => item.time < setupOpen),
    bar(setupOpen, 3670, 3671, 3668, 3670), // no target, no edge
    bar(setupOpen + 60, 3670, 3671, 3666.5, 3670.5), // touches edge first, still below TP1 3672.14
    bar(setupOpen + 120, 3671, 3673, 3670, 3672)]; // later TP1 touch is handled by M5, not M1 suppression
  const cleared = evaluate(edgeFirst);
  assert.equal(cleared.entry.phase, 'retest');
  assert.equal(cleared.entry.m1.status, 'clear');
  assert.match(cleared.entry.m1.detail, /แตะขอบ 3666\.91 ก่อนแตะ TP1 3672\.14/);
  assert.equal(cleared.entry.suppressed, undefined);
  assert.equal(cleared.brief.activePlan.edge, 3666.91);
  assert.equal(cleared.brief.parkedPlans.length, 0);
});

test('labeled fixture: near-barrier candidate fails Net RR while a far-barrier candidate passes; TP1 is never moved to force PASS', () => {
  const time = labeledAsOf + 300;
  const setupOpen = labeledAsOf - 900;
  const nearBase = Array.from({length: 8}, (_, i) => bar(setupOpen - (8 - i) * 900, 100, 104, 95, 100));
  nearBase[0] = {...nearBase[0], high: 109}; // range high 109 = nearer real TP1 barrier
  nearBase[4] = {...nearBase[4], high: 105}; // swing high 105 = nearer verified watch edge
  const near = evaluate(planSnapshot({
    m15Bars: [...nearBase, bar(labeledAsOf - 900, 100, 108, 99, 107)],
    m5Bars: [...planBaseM5, bar(labeledAsOf, 105, 108.5, 104, 108)],
    m1Bars: m1FrameFor('long', m1ClearBars('long')),
    bidAsk: {bid: 108, ask: 108.2, time, status: 'live'},
  }));
  assert.equal(near.entry.setup.direction, 'long');
  assert.equal(near.entry.setup.level.price, 105);
  assert.equal(near.entry.setup.evidence.target.price, 109, 'TP1 stays at the real near barrier');
  assert.equal(near.entry.plan.target, 109);
  assert.equal(near.entry.plan.grossR, 0.25);
  assert.ok(near.entry.plan.netR < 1.1);
  assert.equal(near.entry.phase, 'rejected');
  assert.equal(near.brief.status, 'REJECT');
  assert.equal(near.brief.activePlan, undefined);
  assert.equal(near.brief.oldPlan.history.tp1Text, '109.00');
  assert.ok(Number(near.brief.oldPlan.history.netR) < 1.1);
  for (const kind of ['entry-zone', 'stop', 'target'])
    assert.equal(lineOf(near.brief, kind).length, 0, 'a rejected near-barrier plan is history, not a PASS');

  const far = evaluate(planSnapshot({
    m15Bars: [...planBaseBars, bar(labeledAsOf - 900, 100, 108, 99, 107)],
    m5Bars: [...planBaseM5, bar(labeledAsOf, 105, 108, 104, 106)],
    m1Bars: m1FrameFor('long', m1ClearBars('long')),
    bidAsk: {bid: 105.5, ask: 105.7, time, status: 'live'},
  }));
  assert.equal(far.entry.setup.level.price, 105);
  assert.equal(far.entry.setup.evidence.target.price, 125);
  assert.equal(far.entry.plan.target, 125);
  assert.equal(far.entry.phase, 'confirmed');
  assert.equal(far.brief.status, 'PASS');
  assert.ok(far.entry.plan.netR >= 1.1);
  assert.deepEqual(far.brief.chart.lines.map(line => [line.kind, line.low, line.high]), [
    ['entry-zone', 105, 106], ['stop', 104, 104], ['target', 125, 125],
  ]);
});

test('Replay B payload contains closed M1 from the same feed; schema caps M1 context and rejects future/forming M1 bars', () => {
  const b = snapshotOf('B');
  assert.ok(chartAnalysisContextPeriods(b).includes('1m'));
  assert.equal(chartAnalysisContextPeriods(b).at(-1), '1m');
  const m1Frame = b.contextFrames.find(frame => frame.timeframeSeconds === 60);
  assert.ok(m1Frame, 'B fixture snapshot carries the M1 context frame');
  const m1 = m1Frame.bars.find(item => item.time === epoch('2026-12-15T00:15:00Z'));
  assert.deepEqual([m1.open, m1.high, m1.low, m1.close], [3670.48, 3674.63, 3670.47, 3673.68]);
  assert.equal(m1.time + 60, epoch('2026-12-15T00:16:00Z'));
  const m5 = b.contextFrames.find(frame => frame.timeframeSeconds === 300).bars.at(-1);
  assert.deepEqual([m5.open, m5.high, m5.low, m5.close], [3664.93, 3670.74, 3664.65, 3670.51]);
  const b2 = snapshotOf('B2');
  const m5b2 = b2.contextFrames.find(frame => frame.timeframeSeconds === 300).bars.at(-1);
  assert.deepEqual([m5b2.time, m5b2.open, m5b2.high, m5b2.low, m5b2.close],
    [epoch('2026-12-15T00:15:00Z'), 3670.48, 3676.26, 3670.47, 3671.94]);
  assert.equal(m5b2.time + 300, epoch('2026-12-15T00:20:00Z'));

  // Appending a valid future frame is ignored by the evaluator at the original cutoff.
  const parked = evaluate(snapshotOf('B'));
  const withFuture = structuredClone(snapshotOf('B'));
  const m1Bars = withFuture.contextFrames.find(frame => frame.timeframeSeconds === 60).bars;
  m1Bars.push(bar(epoch('2026-12-15T00:19:00Z'), 3670, 9999, 1, 5000));
  withFuture.contextFrames.find(frame => frame.timeframeSeconds === 300).bars.push(
    bar(epoch('2026-12-15T00:15:00Z'), 3670, 9999, 1, 5000));
  withFuture.structureBars.push(bar(epoch('2026-12-15T00:15:00Z'), 3670, 9999, 1, 5000));
  withFuture.bars = withFuture.structureBars.slice(-24);
  const unchanged = evaluate(withFuture);
  assert.deepEqual(unchanged.entry, parked.entry);
  assert.deepEqual(unchanged.brief, parked.brief);

  // Schema: 96 M1 bars allowed, 97 rejected; a context bar closing after asOf is rejected.
  const baseSchema = snapshotOf('A');
  const lastClosedOpen = Math.floor((baseSchema.asOf - 60) / 60) * 60;
  const makeM1 = (count) => Array.from({length: count}, (_, i) =>
    bar(lastClosedOpen - (count - 1 - i) * 60, 3697, 3698, 3696, 3697.5));
  const ok96 = structuredClone(baseSchema);
  ok96.contextFrames = ok96.contextFrames.filter(frame => frame.timeframeSeconds !== 60);
  ok96.contextFrames.push({timeframeSeconds: 60, bars: makeM1(96)});
  assert.equal(chartAnalysisSchema.safeParse(ok96).success, true);
  const tooMany = structuredClone(ok96);
  tooMany.contextFrames.find(frame => frame.timeframeSeconds === 60).bars = makeM1(97);
  assert.equal(chartAnalysisSchema.safeParse(tooMany).success, false);
  const forming = structuredClone(ok96);
  const currentMinute = Math.floor(forming.asOf / 60) * 60;
  forming.contextFrames.find(frame => frame.timeframeSeconds === 60).bars = [
    ...makeM1(95), bar(currentMinute, 3697, 3698, 3696, 3697.5)];
  assert.equal(chartAnalysisSchema.safeParse(forming).success, false, 'forming M1 bar closing after asOf is not payload evidence');
});
