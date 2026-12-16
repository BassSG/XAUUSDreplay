import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test, after} from 'node:test';
import {captureChartAnalysis} from '../src/lib/chart-analysis.ts';
import {deskEntryPlan} from '../src/lib/desk-entry-plan.ts';
import {deskWatchBrief} from '../src/lib/desk-watch-brief.ts';
import {
  DESK_HISTORY_LIMIT, DESK_HISTORY_PINS_STORAGE_KEY, readDeskHistoryPinsVisible, writeDeskHistoryPinsVisible,
  buildDeskHistoryBasis, buildDeskHistorySnapshot, deskHistoryContextKey,
  evaluateDeskHistoryFollowUp, mergeDeskHistory, parseDeskHistoryStore,
} from '../src/lib/desk-history.ts';
import {DATABASE_NAME, loadDeskHistoryValue, resetStorageConnection, saveDeskHistoryRecord, saveDeskHistoryValue} from '../src/lib/storage.ts';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/eightcap-20261215-watch-brief.json', import.meta.url), 'utf8'));
const bar = (time, open, high, low, close) => ({time, open, high, low, close});
const epoch = iso => Date.parse(iso) / 1000;
const context = (extra = {}) => ({
  mode: 'replay', symbol: 'XAUUSD', timeframeSeconds: 300, datasetKey: 'fixture-labeled',
  datasetLabel: 'LABELED synthetic fixture (not real market data)', calendar: 'utc', ...extra,
});

function recordFrom(snapshot, brief, extra = {}) {
  const ctx = extra.context ?? context();
  const basis = buildDeskHistoryBasis(brief, snapshot.pricePrecision ?? 2);
  return {
    version: 1, id: extra.id ?? 'rec-1', ordinal: extra.ordinal ?? 1, context: ctx,
    contextKey: deskHistoryContextKey(ctx), anchorBarTime: snapshot.lastClosedTime ?? snapshot.bars.at(-1).time,
    anchorBarCloseAt: snapshot.lastClosedAt, asOf: snapshot.asOf, clickedAt: 1797410000000, savedAt: 1797410000000,
    snapshot: buildDeskHistorySnapshot(brief), basis: {...basis, ...(extra.basis ?? {})},
  };
}

// --- Labeled synthetic fixture (declared by the test; not market data) ---
const labeledAsOf = epoch('2026-12-03T10:00:00Z');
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
assert.ok(labeledChart, 'labeled synthetic chart');
const verifiedSources = [
  {key: 'dxy', state: 'verified', detail: 'fixture verified DXY', source: 'fixture'},
  {key: 'macro', state: 'verified', detail: 'fixture verified news calendar', source: 'fixture'},
  {key: 'spdr', state: 'verified', detail: 'fixture verified SPDR', source: 'fixture'},
];
function labeledSnapshot({side = 'long', m5Bars, laterM15 = [], mode = 'live', offset = 300,
  deskStatus = verifiedSources, setupBar, bidAsk} = {}) {
  const flip = row => side === 'long' ? row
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
    bidAsk: bidAsk ?? {bid, ask: bid + 0.2, time, status: 'live'}, deskStatus,
    costs: {basis: 'broker', observedAt: time, spread: 0.2, commissionPerLot: 0, slippage: 0,
      contractSize: 100, source: 'Test fixture'}};
}
function evaluate(snapshot) {
  const entry = deskEntryPlan(snapshot);
  return {entry, brief: deskWatchBrief(snapshot, entry)};
}
function follow(record, input) {
  return evaluateDeskHistoryFollowUp(record, {timeframeSeconds: 300, cutoff: input.cutoff, ...input});
}

const passedSnapshot = labeledSnapshot();
const passed = evaluate(passedSnapshot);
assert.equal(passed.brief.status, 'PASS');
const passedRecord = recordFrom(passedSnapshot, passed.brief, {id: 'pass', context: context({mode: 'live'})});

const waitingSnapshot = labeledSnapshot({offset: 60});
const waiting = evaluate(waitingSnapshot);
assert.equal(waiting.brief.status, 'WAIT');
assert.equal(waiting.brief.activePlan.stage, 'retest');
const waitingRecord = recordFrom(waitingSnapshot, waiting.brief, {id: 'wait'});

const caseA = structuredClone(fixture.cases.A.snapshot);
const caseAEntry = deskEntryPlan(caseA);
const caseABrief = deskWatchBrief(caseA, caseAEntry);
const caseARecord = recordFrom(caseA, caseABrief, {id: 'case-a'});
const caseB = structuredClone(fixture.cases.B.snapshot);
const caseBEntry = deskEntryPlan(caseB);
const caseBBrief = deskWatchBrief(caseB, caseBEntry);
const caseBRecord = recordFrom(caseB, caseBBrief, {id: 'case-b'});

test('context keys isolate mode, symbol, TF, calendar and dataset', () => {
  const base = context();
  const key = deskHistoryContextKey(base);
  const variants = [
    context({mode: 'live'}), context({symbol: 'BTCUSDT'}), context({timeframeSeconds: 900}),
    context({datasetKey: 'other-dataset'}), context({calendar: 'eightcap'}),
  ];
  for (const variant of variants) assert.notEqual(deskHistoryContextKey(variant), key);
  assert.equal(deskHistoryContextKey({...base}), key);
});

test('snapshot stores displayed status/reason/levels without bars or raw AI payload', () => {
  const record = passedRecord;
  assert.equal(record.snapshot.status, 'PASS');
  assert.equal(record.snapshot.headline, passed.brief.headline);
  assert.equal(record.snapshot.shortReason, passed.brief.shortReason);
  assert.deepEqual(record.snapshot.focus.plan, passed.brief.focus.plan);
  assert.deepEqual(record.snapshot.chart.lines, passed.brief.chart.lines);
  assert.equal(record.snapshot.reference.asOf, passedSnapshot.asOf);
  assert.equal(record.snapshot.reference.mode, 'live');
  assert.equal(record.anchorBarTime, passedSnapshot.lastClosedTime);
  assert.equal(record.basis.stage, 'post-trigger');
  assert.deepEqual([record.basis.entryLow, record.basis.entryHigh, record.basis.stop, record.basis.target],
    [105, 106, 104, 125]);
  const json = JSON.stringify(record);
  assert.doesNotMatch(json, /"bars"|"structureBars"|"contextFrames"|"promptHash"|"markerRefs"/,
    'record has no raw chart payload or AI internals');
  assert.ok(json.length < 12000, 'one local snapshot stays compact: ' + json.length);
});

test('default history policy keeps 100 newest records per context and preserves earlier clicks', () => {
  assert.equal(DESK_HISTORY_LIMIT, 100);
  const base = Array.from({length: 100}, (_, index) => ({
    ...passedRecord, id: 'rec-' + (index + 1), ordinal: index + 1, savedAt: 1000 + index,
  }));
  const added = mergeDeskHistory(base, [{...passedRecord, id: 'rec-101', ordinal: 101, savedAt: 2000}]);
  assert.equal(added.length, 100);
  assert.equal(added[0].ordinal, 101);
  assert.ok(!added.some(record => record.ordinal === 1), 'oldest record is trimmed by policy');
  assert.ok(added.some(record => record.ordinal === 2));
  const sameClick = mergeDeskHistory(base, [{...passedRecord, id: 'rec-50', ordinal: 50, savedAt: 3000,
    snapshot: {...passedRecord.snapshot, headline: 'updated same click'}}]);
  assert.equal(sameClick.length, 100);
  assert.equal(sameClick.find(record => record.id === 'rec-50').snapshot.headline, 'updated same click');
  assert.ok(sameClick.some(record => record.id === 'rec-100'));
});

test('stored rows validate individually: corrupted/old rows are skipped and valid rows survive', () => {
  const mixed = parseDeskHistoryStore([
    passedRecord, {...passedRecord, id: 'bad-missing-snapshot', snapshot: undefined},
    {...passedRecord, id: 'bad-context-key', contextKey: 'wrong'},
    {...waitingRecord, id: 'wait', ordinal: 2},
  ]);
  assert.equal(mixed.valid, true);
  assert.equal(mixed.records.length, 2);
  assert.equal(mixed.skipped, 2);
  assert.deepEqual(mixed.records.map(record => record.id), ['wait', 'pass']);
  assert.deepEqual(parseDeskHistoryStore(undefined), {records: [], skipped: 0, valid: true});
  assert.equal(parseDeskHistoryStore({broken: true}).valid, false);
  assert.equal(parseDeskHistoryStore([{version: 0}]).skipped, 1);
});

test('IndexedDB history store persists in the same browser and stays separate from sessions', async () => {
  const key = deskHistoryContextKey(context({datasetKey: 'idb-fixture'}));
  await saveDeskHistoryValue(key, [passedRecord]);
  await resetStorageConnection();
  assert.deepEqual(await loadDeskHistoryValue(key), [passedRecord]);
  assert.equal(await loadDeskHistoryValue(deskHistoryContextKey(context({datasetKey: 'other'}))), undefined);
  await assert.rejects(saveDeskHistoryValue('', []), /ไม่ถูกต้อง/);
  await resetStorageConnection();
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DATABASE_NAME);
    request.onsuccess = resolve; request.onerror = () => reject(request.error);
  });
});

test('terminal snapshot stays terminal and is never revived by later evidence', () => {
  assert.equal(caseABrief.status, 'REJECT');
  assert.equal(caseARecord.basis.stage, 'terminal');
  const later = [bar(caseA.asOf + 300, 1, 9999, 0.5, 2)];
  const result = evaluateDeskHistoryFollowUp(caseARecord, {bars: later, timeframeSeconds: 900,
    cutoff: caseA.asOf + 3600, calendar: 'eightcap'});
  assert.equal(result.state, 'terminal');
  assert.equal(result.terminal, true);
  assert.match(result.summary, /ไม่ชุบแผนกลับมา/);
  assert.equal(result.events.length, 0);
});

test('post-trigger snapshot keeps its saved status and reports later target/stop/invalidated separately', () => {
  const cutoff = passedRecord.asOf + 3600;
  const none = follow(passedRecord, {bars: [], cutoff});
  assert.equal(none.state, 'none');
  const newBar = (time, open, high, low, close) => ({time, open, high, low, close});

  const target = follow(passedRecord, {bars: [newBar(passedRecord.asOf, 106, 125, 105, 120)], cutoff});
  assert.equal(target.state, 'target');
  assert.equal(target.terminal, true);
  assert.match(target.summary, /TP1 125\.00/);
  assert.match(target.summary, /ไม่มีหลักฐาน fill/);
  assert.equal(target.events[0].at, passedRecord.asOf + 300);
  assert.equal(passedRecord.snapshot.status, 'PASS', 'snapshot status is not rewritten');

  const stop = follow(passedRecord, {bars: [newBar(passedRecord.asOf, 106, 106.5, 104, 104.5)], cutoff});
  assert.equal(stop.state, 'stop');
  assert.match(stop.summary, /SL 104\.00/);
  assert.match(stop.summary, /ไม่มีหลักฐาน fill/);

  const both = follow(passedRecord, {bars: [newBar(passedRecord.asOf, 106, 126, 103, 110)], cutoff});
  assert.equal(both.state, 'ambiguous');
  assert.match(both.summary, /ลำดับราคาไม่ชัด/);

  const invalid = follow(passedRecord, {bars: [newBar(passedRecord.asOf, 105, 106, 104.5, 104.9)], cutoff});
  assert.equal(invalid.state, 'invalidated');
  assert.match(invalid.summary, /M5 ปิดกลับผ่านขอบ 105\.00/);
  assert.equal(invalid.terminal, true);

  const earlier = follow(passedRecord, {bars: [newBar(passedRecord.asOf, 106, 125, 105, 120)],
    cutoff: passedRecord.asOf + 10});
  assert.equal(earlier.state, 'none', 'a bar closing after cutoff is never visible yet');
});

test('retest snapshot distinguishes touch, M5 confirmation, target/cancel and missing M5 evidence', () => {
  const cutoff = waitingRecord.asOf + 3600;
  const newBar = (time, open, high, low, close) => ({time, open, high, low, close});
  // Bars starting at/after the snapshot clock are provable post-click evidence.
  const triggerTime = labeledAsOf + 300;
  const nextTime = triggerTime + 300;
  const trigger = newBar(triggerTime, 105.2, 108, 104, 106);

  const confirmed = follow(waitingRecord, {bars: [trigger], cutoff});
  assert.equal(confirmed.state, 'confirmed');
  assert.equal(confirmed.terminal, false);
  assert.match(confirmed.summary, /ยืนยันเงื่อนไข M5/);
  assert.match(confirmed.summary, /โซน 105\.00–106\.00/);
  assert.match(confirmed.summary, /SL 104\.00/);
  assert.match(confirmed.summary, /TP1 125\.00/);

  const targetAfter = follow(waitingRecord, {bars: [trigger, newBar(nextTime, 106, 126, 105, 120)], cutoff});
  assert.equal(targetAfter.state, 'target');
  assert.match(targetAfter.summary, /TP1 125\.00/);
  assert.match(targetAfter.summary, /ไม่มีหลักฐาน fill/);

  const stopAfter = follow(waitingRecord, {bars: [trigger, newBar(nextTime, 106, 106, 103, 103.5)], cutoff});
  assert.equal(stopAfter.state, 'stop');
  assert.match(stopAfter.summary, /SL 104\.00/);

  const cancelled = follow(waitingRecord, {bars: [newBar(triggerTime, 104, 106, 103, 104)], cutoff});
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.terminal, true);
  assert.match(cancelled.summary, /M5 ปิดกลับที่หรือผ่านขอบ 105\.00/);

  const targetBefore = follow(waitingRecord, {bars: [newBar(triggerTime, 107, 126, 106, 110)], cutoff});
  assert.equal(targetBefore.state, 'cancelled');
  assert.match(targetBefore.summary, /TP1 125\.00 ก่อน M5 ยืนยัน/);

  const m15Cancel = follow(waitingRecord, {bars: [], auxM15: [newBar(labeledAsOf + 900, 106, 107, 105, 104.8)], cutoff});
  assert.equal(m15Cancel.state, 'cancelled');
  assert.match(m15Cancel.summary, /M15 ปิดกลับผ่านขอบ 105\.00/);

  const noM5Touch = follow(waitingRecord, {timeframeSeconds: 900, bars: [newBar(labeledAsOf + 900, 106, 107, 105, 106.5)], cutoff});
  assert.equal(noM5Touch.state, 'touched');
  assert.equal(noM5Touch.terminal, false);
  assert.match(noM5Touch.summary, /ยังยืนยันเงื่อนไข M5 ไม่ได้/);

  const noM5Invalid = follow(waitingRecord, {timeframeSeconds: 900, bars: [newBar(labeledAsOf + 900, 106, 107, 104, 104.5)], cutoff});
  assert.equal(noM5Invalid.state, 'cancelled');
  assert.match(noM5Invalid.summary, /M15 ปิดกลับผ่านขอบ 105\.00/);
});

test('post-trigger on an M15-only chart can still prove target/stop from closed M15 bars', () => {
  const cutoff = passedRecord.asOf + 3600;
  const m15Time = labeledAsOf + 900;
  const m15Target = {time: m15Time, open: 106, high: 126, low: 105, close: 120};
  const result = follow(passedRecord, {timeframeSeconds: 900, bars: [m15Target], cutoff});
  assert.equal(result.state, 'target');
  assert.match(result.summary, /TP1 125\.00/);
  const m15Invalid = follow(passedRecord, {timeframeSeconds: 900,
    bars: [{time: m15Time, open: 105, high: 106, low: 104.5, close: 104.9}], cutoff});
  assert.equal(m15Invalid.state, 'invalidated');
  assert.match(m15Invalid.summary, /M15 ปิดกลับผ่านขอบ 105\.00/);
});

test('observation snapshot reports touch, barrier condition and invalidation without becoming a live plan', () => {
  assert.equal(caseBRecord.basis.stage, 'observation');
  assert.deepEqual([caseBRecord.basis.observationSide, caseBRecord.basis.edge, caseBRecord.basis.barrier],
    ['upper', 3670.74, 3672.14]);
  const m15 = (close, high, low) => ({time: epoch('2026-12-15T00:30:00Z'),
    open: 3671, high, low, close});
  const cutoff = caseB.asOf + 6 * 3600;
  const touched = follow(caseBRecord, {timeframeSeconds: 900, bars: [m15(3671.2, 3671.5, 3670.8)], cutoff});
  assert.equal(touched.state, 'touched');
  assert.match(touched.summary, /โซนสังเกต 3670\.74–3672\.14/);
  const barrier = follow(caseBRecord, {timeframeSeconds: 900, bars: [m15(3672.5, 3673, 3671)], cutoff});
  assert.equal(barrier.state, 'observed');
  assert.match(barrier.summary, /M15 ปิดเหนือ 3672\.14/);
  assert.match(barrier.summary, /ไม่ใช่สัญญาณเข้า/);
  const invalidated = follow(caseBRecord, {timeframeSeconds: 900, bars: [m15(3670.2, 3671, 3669)], cutoff});
  assert.equal(invalidated.state, 'invalidated');
  assert.equal(invalidated.terminal, true);
  assert.match(invalidated.summary, /ยกเลิกการเฝ้าโซนนี้/);
  const noM15 = follow(caseBRecord, {timeframeSeconds: 3600,
    bars: [{time: epoch('2026-12-15T01:00:00Z'), open: 3671, high: 3671, low: 3670.5, close: 3670.8}], cutoff});
  assert.equal(noM15.state, 'touched');
  assert.match(noM15.summary, /ยังยืนยันเงื่อนไข M15 ไม่ได้/);
});

test('multi-click records on the same bar remain distinct and keep their own ids/anchor times', () => {
  const first = {...waitingRecord, id: 'same-bar-1', ordinal: 4};
  const second = {...waitingRecord, id: 'same-bar-2', ordinal: 5, basis: {...waitingRecord.basis, pricePrecision: 2},
    snapshot: {...waitingRecord.snapshot, headline: 'second click same bar'}};
  const merged = mergeDeskHistory([first], [second]);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged.map(record => record.id), ['same-bar-2', 'same-bar-1']);
  assert.deepEqual(merged.map(record => record.anchorBarTime), [waitingRecord.anchorBarTime, waitingRecord.anchorBarTime]);
  assert.notEqual(merged[0].ordinal, merged[1].ordinal);
});

test('concurrent saves through the single-transaction production path keep both tabs with distinct ordinals', async () => {
  const raceContext = context({mode: 'live', datasetKey: 'race-fixture',
    datasetLabel: 'LABELED synthetic concurrent-save fixture'});
  const key = deskHistoryContextKey(raceContext);
  const inputFor = (id, offset) => ({
    id, context: raceContext, anchorBarTime: passedRecord.anchorBarTime,
    ...(passedRecord.anchorBarCloseAt !== undefined ? {anchorBarCloseAt: passedRecord.anchorBarCloseAt} : {}),
    asOf: passedRecord.asOf, clickedAt: 1797410000000 + offset,
    snapshot: passedRecord.snapshot, basis: passedRecord.basis,
  });
  const saved = await Promise.all([
    saveDeskHistoryRecord(inputFor('tab-1', 100)),
    saveDeskHistoryRecord(inputFor('tab-2', 200)),
  ]);
  assert.deepEqual(saved.map(item => item.record.ordinal).sort((a, b) => a - b), [1, 2]);
  await resetStorageConnection();
  const stored = parseDeskHistoryStore(await loadDeskHistoryValue(key));
  assert.equal(stored.records.length, 2, 'both concurrent writers survive in IndexedDB');
  assert.deepEqual(stored.records.map(record => record.id).sort(), ['tab-1', 'tab-2']);
  assert.deepEqual(stored.records.map(record => record.ordinal).sort((a, b) => a - b), [1, 2]);
});

test('single-transaction save skips corrupt rows and keeps existing valid history', async () => {
  const ctx = context({mode: 'live', datasetKey: 'corrupt-save-fixture'});
  const key = deskHistoryContextKey(ctx);
  const kept = {...passedRecord, context: ctx, contextKey: key, id: 'kept', ordinal: 7};
  await saveDeskHistoryValue(key, [kept, {broken: true},
    {...passedRecord, id: 'wrong-context', context: ctx, contextKey: 'wrong'}]);
  const saved = await saveDeskHistoryRecord({
    id: 'new', context: ctx, anchorBarTime: kept.anchorBarTime, asOf: kept.asOf,
    clickedAt: kept.clickedAt + 10, snapshot: kept.snapshot, basis: kept.basis,
  });
  assert.equal(saved.record.ordinal, 8);
  await resetStorageConnection();
  const stored = parseDeskHistoryStore(await loadDeskHistoryValue(key));
  assert.deepEqual(stored.records.map(record => record.id).sort(), ['kept', 'new']);
  assert.deepEqual(stored.records.map(record => record.ordinal).sort((a, b) => a - b), [7, 8]);
});

test('single-transaction save keeps the 100-record cap', async () => {
  const ctx = context({mode: 'live', datasetKey: 'cap-save-fixture'});
  const key = deskHistoryContextKey(ctx);
  const existing = Array.from({length: 100}, (_, index) => ({...passedRecord, context: ctx, contextKey: key,
    id: 'cap-' + (index + 1), ordinal: index + 1, savedAt: 1000 + index}));
  await saveDeskHistoryValue(key, existing);
  const saved = await saveDeskHistoryRecord({
    id: 'cap-101', context: ctx, anchorBarTime: passedRecord.anchorBarTime,
    asOf: passedRecord.asOf, clickedAt: passedRecord.clickedAt + 100, snapshot: passedRecord.snapshot, basis: passedRecord.basis,
  });
  assert.equal(saved.record.ordinal, 101);
  await resetStorageConnection();
  const stored = parseDeskHistoryStore(await loadDeskHistoryValue(key));
  assert.equal(stored.records.length, 100);
  assert.equal(stored.records[0].ordinal, 101);
  assert.equal(stored.records.some(record => record.ordinal === 1), false);
});

const syntheticPostTrigger = asOfIso => ({
  ...passedRecord, id: 'synthetic-post-trigger-' + asOfIso, asOf: epoch(asOfIso),
  basis: {...passedRecord.basis, stage: 'post-trigger', direction: 'long', edge: 105, target: 125, stop: 100,
    triggerClosedAt: epoch('2026-12-07T10:00:00Z'), entryLow: 105, entryHigh: 106},
});
const syntheticM5 = (iso, open, high, low, close) => ({time: epoch(iso), open, high, low, close});

test('post-trigger outcome only counts evidence after the snapshot clock (synthetic M5 UTC cases)', () => {
  const caseA = follow(syntheticPostTrigger('2026-12-07T10:04:00Z'), {calendar: 'utc',
    cutoff: epoch('2026-12-07T10:10:00Z'), timeframeSeconds: 300,
    bars: [syntheticM5('2026-12-07T10:00:00Z', 108, 126, 104, 110)]});
  assert.equal(caseA.state, 'unconfirmed', 'a spanning bar closing after 10:04 cannot prove the 126 touch happened after 10:04');
  assert.equal(caseA.terminal, false);
  assert.equal(caseA.events.length, 0);
  assert.match(caseA.summary, /ยังยืนยันไม่ได้/);

  const caseB = follow(syntheticPostTrigger('2026-12-07T10:05:00Z'), {calendar: 'utc',
    cutoff: epoch('2026-12-07T10:15:00Z'), timeframeSeconds: 300,
    bars: [syntheticM5('2026-12-07T10:00:00Z', 108, 126, 104, 110),
      syntheticM5('2026-12-07T10:05:00Z', 110, 114, 103, 112)]});
  assert.equal(caseB.state, 'none', 'the 10:00 bar closed at the snapshot time and the later bar did not touch TP1/SL');
  assert.equal(caseB.terminal, false);
  assert.equal(caseB.events.length, 0);
  assert.match(caseB.summary, /ยังไม่พบการแตะ TP1 125\.00 หรือ SL 100\.00/);
});

test('bars starting at or after the snapshot still confirm post-trigger outcomes within the Replay cursor', () => {
  const record = syntheticPostTrigger('2026-12-07T10:05:00Z');
  const cutoff = epoch('2026-12-07T10:25:00Z');
  const atSnapshot = follow(record, {calendar: 'utc', cutoff: epoch('2026-12-07T10:15:00Z'), bars: [
    syntheticM5('2026-12-07T10:05:00Z', 110, 126, 105, 120),
  ]});
  assert.equal(atSnapshot.state, 'target', 'a bar opening exactly at the snapshot start is wholly after the snapshot');
  assert.equal(atSnapshot.events[0].barTime, epoch('2026-12-07T10:05:00Z'));
  assert.equal(atSnapshot.events[0].at, epoch('2026-12-07T10:10:00Z'));
  const target = follow(record, {calendar: 'utc', cutoff, bars: [syntheticM5('2026-12-07T10:10:00Z', 110, 126, 105, 120)]});
  assert.equal(target.state, 'target');
  assert.match(target.summary, /TP1 125\.00/);
  const stop = follow(record, {calendar: 'utc', cutoff, bars: [syntheticM5('2026-12-07T10:10:00Z', 110, 112, 99, 101)]});
  assert.equal(stop.state, 'stop');
  assert.match(stop.summary, /SL 100\.00/);
  const both = follow(record, {calendar: 'utc', cutoff, bars: [syntheticM5('2026-12-07T10:10:00Z', 110, 126, 99, 110)]});
  assert.equal(both.state, 'ambiguous');
  const invalid = follow(record, {calendar: 'utc', cutoff, bars: [syntheticM5('2026-12-07T10:10:00Z', 104, 105, 101, 103)]});
  assert.equal(invalid.state, 'invalidated');
  const afterCursor = follow(record, {calendar: 'utc', cutoff: epoch('2026-12-07T10:09:59Z'),
    bars: [syntheticM5('2026-12-07T10:05:00Z', 110, 126, 105, 120)]});
  assert.equal(afterCursor.state, 'none', 'a bar closing after the Replay cursor stays hidden');
});

test('spanning post-trigger bars keep real close events but never prove high/low touches', () => {
  const both = follow(syntheticPostTrigger('2026-12-07T10:04:00Z'), {calendar: 'utc',
    cutoff: epoch('2026-12-07T10:10:00Z'), bars: [syntheticM5('2026-12-07T10:00:00Z', 108, 126, 99, 110)]});
  assert.equal(both.state, 'unconfirmed', 'a spanning bar touching both TP1 and SL must not become ambiguous/target/stop');
  assert.equal(both.events.length, 0);
  const invalidClose = follow(syntheticPostTrigger('2026-12-07T10:04:00Z'), {calendar: 'utc',
    cutoff: epoch('2026-12-07T10:10:00Z'), bars: [syntheticM5('2026-12-07T10:00:00Z', 104, 106, 103, 103.5)]});
  assert.equal(invalidClose.state, 'invalidated', 'the close at 10:05 is known to be after the 10:04 snapshot');
  assert.equal(invalidClose.events[0].at, epoch('2026-12-07T10:05:00Z'));
});

test('retest follow-up cannot confirm or report touches from OHLC spanning the snapshot clock', () => {
  const cutoff = waitingRecord.asOf + 3600;
  const newBar = (time, open, high, low, close) => ({time, open, high, low, close});
  const spanningTrigger = follow(waitingRecord, {bars: [newBar(labeledAsOf, 105.2, 108, 104, 106)], cutoff});
  assert.equal(spanningTrigger.state, 'unconfirmed');
  assert.equal(spanningTrigger.terminal, false);
  assert.equal(spanningTrigger.events.length, 0);
  assert.match(spanningTrigger.summary, /คร่อมเวลาอ้างอิง/);
  const spanningTarget = follow(waitingRecord, {bars: [newBar(labeledAsOf, 107, 126, 106, 110)], cutoff});
  assert.equal(spanningTarget.state, 'unconfirmed', 'a spanning high hitting TP1 cannot cancel the plan before confirmation');
  const spanningCancel = follow(waitingRecord, {bars: [newBar(labeledAsOf, 104, 106, 103, 104)], cutoff});
  assert.equal(spanningCancel.state, 'cancelled', 'a spanning close back through the edge is a real close event');
  assert.equal(spanningCancel.terminal, true);
  const m15SpanningTouch = follow(waitingRecord, {timeframeSeconds: 900, bars: [newBar(labeledAsOf, 106, 107, 105, 106.5)], cutoff});
  assert.equal(m15SpanningTouch.state, 'unconfirmed');
  assert.equal(m15SpanningTouch.terminal, false);
});

test('observation follow-up treats spanning M15 OHLC as unproven touch but keeps its known close events', () => {
  const cutoff = caseB.asOf + 6 * 3600;
  const spanning = (close, high, low) => ({time: epoch('2026-12-15T00:15:00Z'), open: 3671, high, low, close});
  const touch = follow(caseBRecord, {timeframeSeconds: 900, bars: [spanning(3671.2, 3671.5, 3670.8)], cutoff});
  assert.equal(touch.state, 'unconfirmed');
  assert.equal(touch.terminal, false);
  assert.equal(touch.events.length, 0);
  const backInside = follow(caseBRecord, {timeframeSeconds: 900, bars: [spanning(3670.2, 3671, 3669)], cutoff});
  assert.equal(backInside.state, 'unconfirmed', 'closing back without a provable post-snapshot touch cannot invalidate');
  const closedAboveBarrier = follow(caseBRecord, {timeframeSeconds: 900, bars: [spanning(3672.5, 3673, 3671)], cutoff});
  assert.equal(closedAboveBarrier.state, 'observed', 'an M15 close above the barrier at 00:30 is a known post-snapshot close event');
  assert.match(closedAboveBarrier.summary, /M15 ปิดเหนือ 3672\.14/);
  const noM15Spanning = follow(caseBRecord, {timeframeSeconds: 3600,
    bars: [{time: epoch('2026-12-15T00:00:00Z'), open: 3671, high: 3671, low: 3670.5, close: 3670.8}], cutoff});
  assert.equal(noM15Spanning.state, 'unconfirmed');
  assert.equal(noM15Spanning.events.length, 0);
});

test('history pin visibility defaults to shown and tolerates missing or blocked storage', () => {
  const store = new Map();
  const storage = {getItem: key => store.get(key) ?? null, setItem: (key, value) => { store.set(key, value); }};
  assert.equal(readDeskHistoryPinsVisible(null), true, 'no storage defaults to showing pins');
  assert.equal(readDeskHistoryPinsVisible(storage), true, 'first visit shows pins');
  assert.equal(writeDeskHistoryPinsVisible(false, storage), true);
  assert.equal(store.get(DESK_HISTORY_PINS_STORAGE_KEY), 'false');
  assert.equal(readDeskHistoryPinsVisible(storage), false, 'saved hidden state is read back');
  assert.equal(writeDeskHistoryPinsVisible(true, storage), true);
  assert.equal(store.get(DESK_HISTORY_PINS_STORAGE_KEY), 'true');
  assert.equal(readDeskHistoryPinsVisible(storage), true);
  const broken = {getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); }};
  assert.equal(readDeskHistoryPinsVisible(broken), true, 'blocked read falls back to showing pins');
  assert.equal(writeDeskHistoryPinsVisible(false, broken), false, 'blocked write does not throw');
});

after(async () => {
  await resetStorageConnection();
  await new Promise(resolve => {
    const request = indexedDB.deleteDatabase(DATABASE_NAME);
    request.onsuccess = resolve; request.onerror = resolve;
  });
});
