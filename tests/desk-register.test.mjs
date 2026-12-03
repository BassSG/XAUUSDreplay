import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  addDecision,
  addExecution,
  addOutcome,
  addTrigger,
  appendDeskRecord,
  clearDeskRegister,
  closeDeskRegister,
  compareAppendOnly,
  computeForecastHash,
  deskRecordSchema,
  evaluateDecision,
  exportDeskRegister,
  getDeskRecord,
  importDeskRegister,
  listDeskRecords,
  netRewardRisk,
  newDeskRecordFromAnalysis,
  registerAnalysisForecast,
  recordDeskDecision,
  reviseDeskForecast,
  saveDeskRecord,
  setupIdFor,
  validateDeskRecord,
} from '../src/lib/desk-register.ts';
import {chartEvidence, computeInputHash, computeSnapshotHash, sha256Hex} from '../src/lib/desk-chart-evidence.ts';

const lastClosedTime = Date.parse('2026-12-01T21:00:00+07:00') / 1000;
const lastClosedAt = lastClosedTime + 3600;
const asOf = lastClosedAt + 1200;
const bars = Array.from({length: 24}, (_, index) => {
  const time = lastClosedTime - (23 - index) * 3600;
  const open = 3600 + index;
  return {time, open, high: open + 2, low: open - 2, close: open + 1};
});
const chart = {
  mode: 'live', source: 'Eightcap MT5', symbol: 'XAUUSD', label: 'XAU/USD', market: 'metal',
  currency: 'USD', pricePrecision: 2, timeframeSeconds: 3600, asOf, calendar: 'eightcap',
  lastClosedTime, lastClosedAt,
  livePrice: {value: 3597.97, time: asOf, kind: 'bid', status: 'live'},
  bars,
  indicators: [
    {name: 'All Indy', drawings: [], rows: []},
    {name: 'EBW Fibo', drawings: [], rows: []},
  ],
};
const result = {
  provider: 'go', bias: 'long', direction: 'long', triggerSide: 'above', triggerTimeframe: 'H1',
  action: 'รอ H1 ปิดเหนือ 3,588.29', trigger: 'รอ H1 ปิดเหนือ 3,588.29',
  confirmation: 'รอ H1 ปิดเหนือ 3,588.29', watch: 'รอปิดที่ 3,570.77',
  invalidation: 'เลิกถ้า 3,570.77', onConfirm: 'ถ้าผ่าน รอย่อทดสอบ', onFail: 'เลิกถ้า 3,570.77',
  reason: 'รอแท่งปิดยืนยันก่อน', markerRefs: {},
};
const marks = [
  {kind: 'confirmation', time: lastClosedTime, low: 3588.29, high: 3588.29},
  {kind: 'invalidation', time: lastClosedTime, low: 3570.77, high: 3570.77},
];

async function fresh() {
  await clearDeskRegister();
}
async function record(extra = {}) {
  return newDeskRecordFromAnalysis({chart, result, marks, setupId: 'XAU-20261201-NY-F01', ...extra});
}
const replayAsOf = Date.parse('2026-09-30T03:46:00Z') / 1000;
const replayRecordedAt = Date.parse('2026-12-03T02:18:59Z') / 1000;
const replayChart = (() => {
  const {livePrice: _livePrice, ...base} = chart;
  const replayBars = Array.from({length: 24}, (_, index) => {
    const time = replayAsOf - (23 - index) * 60;
    const open = 3600 + index;
    return {time, open, high: open + 2, low: open - 2, close: open + 1};
  });
  return {...base, mode: 'replay', asOf: replayAsOf, lastClosedTime: replayAsOf - 60,
    lastClosedAt: replayAsOf, bars: replayBars};
})();
async function historicalReplayRecord() {
  return newDeskRecordFromAnalysis({chart: replayChart, result, marks,
    setupId: 'XAU-20260930-ASIA-F01', now: replayRecordedAt, cutoffAt: replayAsOf + 60});
}
function readyCosts(evidence) {
  return {...evidence, readiness: evidence.readiness.map(item => item.id === 'costs'
    ? {...item, status: 'ready', detail: 'explicit fixture costs'} : item)};
}

test('atomic creation allocates unique IDs and never overwrites the first plan', async () => {
  await fresh();
  const [first, second] = await Promise.all([
    registerAnalysisForecast({chart, result, marks}),
    registerAnalysisForecast({chart, result, marks}),
  ]);
  assert.deepEqual(new Set([first.setupId, second.setupId]).size, 2);
  assert.match(first.setupId, /^XAU-20261201-NY-F0[12]$/);
  assert.equal((await listDeskRecords()).length, 2);
  assert.notEqual(first.setupId, second.setupId);
});

test('save is add-only and append rejects a rewritten original', async () => {
  await fresh();
  const original = await record();
  await saveDeskRecord(original);
  await assert.rejects(() => saveDeskRecord({...original, updatedAt: original.updatedAt + 1}),
    /already exists/);

  const forged = structuredClone(original);
  forged.forecasts[0].plan.reason = 'rewritten original';
  const {forecastHash: _oldHash, ...payload} = forged.forecasts[0];
  forged.forecasts[0].forecastHash = await computeForecastHash(payload);
  forged.updatedAt = original.updatedAt + 100;
  assert.equal(compareAppendOnly(original, forged), 'conflict');
  await assert.rejects(() => appendDeskRecord(forged), /append-only|history|conflict/);
  assert.equal((await getDeskRecord(original.setupId)).forecasts[0].plan.reason, original.forecasts[0].plan.reason);
});

test('append accepts a new revision but rejects two competing revisions', async () => {
  await fresh();
  const base = await record();
  await saveDeskRecord(base);
  const revA = await reviseDeskForecast(base, {plan: {...base.forecasts[0].plan, reason: 'A'}}, {at: asOf + 60});
  const revB = await reviseDeskForecast(base, {plan: {...base.forecasts[0].plan, reason: 'B'}}, {at: asOf + 70});
  await appendDeskRecord(revA);
  await assert.rejects(() => appendDeskRecord(revB), /append-only|history|conflict/);
  const stored = await getDeskRecord(base.setupId);
  assert.equal(stored.forecasts.length, 2);
  assert.equal(stored.forecasts[1].revision, 1);
  assert.equal(stored.forecasts[1].plan.reason, 'A');
  assert.equal(stored.forecasts[0].forecastHash, base.forecasts[0].forecastHash);
});

test('timestamp-only append is rejected and import cannot rewrite revision 0', async () => {
  await fresh();
  const base = await record();
  await saveDeskRecord(base);
  const timestampOnly = {...structuredClone(base), updatedAt: base.updatedAt + 999};
  await assert.rejects(() => appendDeskRecord(timestampOnly), /no new events|stale/);
  const exported = JSON.parse(await exportDeskRegister());
  const forged = structuredClone(exported);
  forged.records[0].updatedAt += 100;
  forged.records[0].forecasts[0].plan.reason = 'newer timestamp but rewritten history';
  const {forecastHash: _oldHash, ...payload} = forged.records[0].forecasts[0];
  forged.records[0].forecasts[0].forecastHash = await computeForecastHash(payload);
  await assert.rejects(() => importDeskRegister(JSON.stringify(forged)), /conflict|history/);
  const stored = await getDeskRecord(base.setupId);
  assert.equal(stored.forecasts[0].plan.reason, base.forecasts[0].plan.reason);
});

test('conflicting import aborts before writing any new record', async () => {
  await fresh();
  const a = await record({setupId: 'XAU-20261201-NY-F01'});
  const b = await record({setupId: 'XAU-20261201-NY-F02'});
  const c = await record({setupId: 'XAU-20261201-NY-F03'});
  await saveDeskRecord(a);
  await saveDeskRecord(b);
  const exported = JSON.parse(await exportDeskRegister());
  const aConflict = structuredClone(a);
  aConflict.forecasts[0].plan.reason = 'tampered but valid hash';
  const {forecastHash: _oldHash, ...payload} = aConflict.forecasts[0];
  aConflict.forecasts[0].forecastHash = await computeForecastHash(payload);
  aConflict.updatedAt += 10;
  await assert.rejects(() => importDeskRegister(JSON.stringify({
    format: 'xau-desk-register', version: 1, exportedAt: exported.exportedAt,
    ruleVersion: 'TD-v2.0', records: [aConflict, c],
  })), /conflict|history/);
  assert.equal(await getDeskRecord('XAU-20261201-NY-F03'), undefined);
});

test('close and reopen IndexedDB, then read the NO_TRADE plan back', async () => {
  await fresh();
  const base = await record();
  await saveDeskRecord(base);
  const noTrade = addDecision(base, {at: asOf + 120, decision: 'NO_TRADE',
    reasons: ['NT03'], note: 'fixture no-trade'});
  await appendDeskRecord(noTrade);
  await closeDeskRegister();
  const reopened = await getDeskRecord(base.setupId);
  assert.equal(reopened.decisions.at(-1).decision, 'NO_TRADE');
  assert.equal(reopened.decisions.at(-1).note, 'fixture no-trade');
  assert.equal(reopened.forecasts[0].forecastHash, base.forecasts[0].forecastHash);
});

test('no-trigger, no-fill, and filled TP/SL outcomes obey the event chain', async () => {
  await fresh();
  let base = await record({setupId: 'XAU-20261201-NY-F01'});
  await saveDeskRecord(base);
  let noTrigger = addOutcome(base, {at: asOf + 60, kind: 'no-trigger', sequence: ['M15 pending']});
  await appendDeskRecord(noTrigger);
  assert.equal((await getDeskRecord(base.setupId)).outcomes[0].kind, 'no-trigger');

  base = await record({setupId: 'XAU-20261201-NY-F02'});
  await saveDeskRecord(base);
  assert.throws(() => addOutcome(base, {at: asOf + 60, kind: 'no-fill', sequence: []}), /trigger/);
  let withTrigger = addTrigger(base, {at: asOf + 70, timeframeSeconds: 300, close: 3590,
    kind: 'M5-close', source: 'Eightcap MT5', evidenceHash: base.forecasts[0].evidenceHash});
  await appendDeskRecord(withTrigger);
  withTrigger = addOutcome(withTrigger, {at: asOf + 80, kind: 'no-fill', sequence: ['M5 closed', 'no fill']});
  await appendDeskRecord(withTrigger);
  await closeDeskRegister();
  assert.equal((await getDeskRecord('XAU-20261201-NY-F01')).outcomes[0].kind, 'no-trigger');
  assert.equal((await getDeskRecord(base.setupId)).outcomes.at(-1).kind, 'no-fill');

  base = await record({setupId: 'XAU-20261201-NY-F03'});
  await saveDeskRecord(base);
  assert.throws(() => addOutcome(base, {at: asOf + 60, kind: 'tp', sequence: ['TP']}), /execution/);
  let filled = addTrigger(base, {at: asOf + 70, timeframeSeconds: 300, close: 3590,
    kind: 'M5-close', source: 'Eightcap MT5', evidenceHash: base.forecasts[0].evidenceHash});
  filled = addExecution(filled, {at: asOf + 75, status: 'filled', triggerId: filled.triggers[0].id,
    filledAt: asOf + 75, side: 'long', entry: 3590, sl: 3585, tp1: 3598, lots: 0.1,
    costs: {spread: 0.16, commission: 0, slippage: 0}, mode: 'simulated'});
  await appendDeskRecord(filled);
  filled = addOutcome(filled, {at: asOf + 90, kind: 'tp', executionId: filled.executions[0].id,
    exitPrice: 3598, realizedR: 1.6, sequence: ['M5 closed', 'fill', 'TP']});
  await appendDeskRecord(filled);
  const stored = await getDeskRecord(base.setupId);
  assert.equal(stored.outcomes.at(-1).kind, 'tp');
  assert.equal(stored.outcomes.at(-1).executionId, stored.executions[0].id);
  assert.throws(() => addOutcome(filled, {at: asOf + 91, kind: 'tp', executionId: 'missing-execution',
    realizedR: 1.6, sequence: ['fake']}), /not filled/);
});

test('a non-fill execution cannot own TP, SL, or realized R', async () => {
  await fresh();
  const base = await record();
  await saveDeskRecord(base);
  const notFilled = addExecution(base, {at: asOf + 20, status: 'not-filled', side: 'long',
    entry: 3590, sl: 3585, tp1: 3598, lots: 0.1,
    costs: {spread: 0.16, commission: 0, slippage: 0}, mode: 'simulated'});
  assert.throws(() => addOutcome(notFilled, {at: asOf + 30, kind: 'sl', realizedR: -1,
    executionId: notFilled.executions[0].id, sequence: ['not filled']}), /not filled/);
});

test('record, evidence, and execution modes must agree', async () => {
  await fresh();
  const simulated = await record({setupId: 'XAU-20261201-NY-F01'});
  await saveDeskRecord(simulated);
  assert.equal(simulated.mode, 'simulated');
  assert.equal(simulated.forecasts[0].evidence.mode, 'live');
  await assert.rejects(() => validateDeskRecord({...structuredClone(simulated), mode: 'replay'}),
    /evidence mode/);

  const replay = await record({chart: {...chart, mode: 'replay'}, setupId: 'XAU-20261201-NY-F02'});
  assert.equal(replay.mode, 'replay');
  assert.equal(replay.forecasts[0].evidence.mode, 'replay');
  await assert.rejects(() => validateDeskRecord({...structuredClone(replay), mode: 'simulated'}),
    /evidence mode/);

  const withTrigger = addTrigger(simulated, {at: asOf + 70, timeframeSeconds: 300, close: 3590,
    kind: 'M5-close', source: 'Eightcap MT5', evidenceHash: simulated.forecasts[0].evidenceHash});
  const draft = {at: asOf + 75, status: 'filled', triggerId: withTrigger.triggers[0].id,
    filledAt: asOf + 75, side: 'long', entry: 3590, sl: 3585, tp1: 3598, lots: 0.1,
    costs: {spread: 0.16, commission: 0, slippage: 0}, mode: 'actual'};
  await assert.rejects(() => validateDeskRecord({...withTrigger,
    executions: [{...draft, id: withTrigger.setupId + '-T99'}]}), /execution mode/);
  assert.throws(() => addExecution(withTrigger, draft), /execution mode/);
});

test('filled executions link to a preceding trigger and outcomes cannot be backdated', async () => {
  await fresh();
  const base = await record({setupId: 'XAU-20261201-NY-F01'});
  await saveDeskRecord(base);
  const withTrigger = addTrigger(base, {at: asOf + 70, timeframeSeconds: 300, close: 3590,
    kind: 'M5-close', source: 'Eightcap MT5', evidenceHash: base.forecasts[0].evidenceHash});
  const draft = {at: asOf + 75, status: 'filled', triggerId: withTrigger.triggers[0].id,
    filledAt: asOf + 75, side: 'long', entry: 3590, sl: 3585, tp1: 3598, lots: 0.1,
    costs: {spread: 0.16, commission: 0, slippage: 0}, mode: 'simulated'};

  assert.throws(() => addExecution(withTrigger, {...draft, triggerId: undefined}), /trigger reference/);
  assert.throws(() => addExecution(withTrigger, {...draft, triggerId: 'missing-trigger'}),
    /trigger reference not found/);
  assert.throws(() => addExecution(withTrigger, {...draft, filledAt: asOf + 60}), /before its trigger/);
  assert.throws(() => addExecution(withTrigger, {...draft, at: asOf + 70, filledAt: asOf + 75}),
    /before it happens/);
  assert.throws(() => addExecution(withTrigger, {...draft, at: asOf + 65}), /recorded before its trigger/);

  const filled = addExecution(withTrigger, draft);
  await appendDeskRecord(filled);
  const executionId = filled.executions[0].id;
  assert.throws(() => addOutcome(filled, {at: asOf + 74, kind: 'tp', executionId,
    exitPrice: 3598, realizedR: 1.6, sequence: ['backdated']}), /before its fill/);
  const forged = {id: base.setupId + '-O99', at: asOf + 74, kind: 'tp', executionId,
    exitPrice: 3598, realizedR: 1.6, sequence: ['backdated']};
  await assert.rejects(() => validateDeskRecord({...filled, outcomes: [forged]}), /before its fill/);

  const valid = addOutcome(filled, {at: asOf + 90, kind: 'tp', executionId,
    exitPrice: 3598, realizedR: 1.6, sequence: ['M5 closed', 'fill', 'TP']});
  await appendDeskRecord(valid);
  assert.equal((await getDeskRecord(base.setupId)).outcomes.at(-1).kind, 'tp');
});

test('trigger evidence is linked to this setup or explicitly manual-unverified', async () => {
  await fresh();
  const base = await record();
  await saveDeskRecord(base);
  const linked = addTrigger(base, {at: asOf + 50, timeframeSeconds: 300, close: 3590,
    kind: 'M5-close', source: 'Eightcap MT5', evidenceHash: base.forecasts[0].evidenceHash});
  await appendDeskRecord(linked);
  assert.equal((await getDeskRecord(base.setupId)).triggers[0].evidenceHash,
    base.forecasts[0].evidenceHash);

  assert.throws(() => addTrigger(base, {at: asOf + 51, timeframeSeconds: 300, close: 3590,
    kind: 'M5-close', source: 'Eightcap MT5', evidenceHash: '0'.repeat(64)}), /link to this setup/);
  assert.throws(() => addTrigger(base, {at: asOf + 52, timeframeSeconds: 300, close: 3590,
    kind: 'manual', source: 'manual'}), /link to this setup/);
  assert.throws(() => addTrigger(base, {at: asOf + 53, timeframeSeconds: 300, close: 3590,
    kind: 'manual', source: 'manual', evidenceStatus: 'manual-unverified'}), /needs a note/);

  const manual = addTrigger(linked, {at: asOf + 54, timeframeSeconds: 300, close: 3590,
    kind: 'manual', source: 'manual broker UI', evidenceStatus: 'manual-unverified',
    note: 'ticket read manually; not chart-verified'});
  await appendDeskRecord(manual);
  assert.equal((await getDeskRecord(base.setupId)).triggers.at(-1).evidenceStatus, 'manual-unverified');
});

test('readiness does not pass with missing source, stale quote, or missing costs', async () => {
  const noSource = await chartEvidence({...chart, source: undefined});
  assert.equal(noSource.readiness.find(item => item.id === 'source-time').status, 'missing');
  assert.equal(noSource.readinessSummary.core, 'missing');

  const staleQuote = await chartEvidence({...chart,
    livePrice: {value: 3597.97, time: asOf - 120, kind: 'bid', status: 'stale'}});
  assert.notEqual(staleQuote.readiness.find(item => item.id === 'source-time').status, 'ready');

  const evidence = await chartEvidence(chart);
  assert.equal(evidence.readiness.find(item => item.id === 'costs').status, 'missing');
  assert.equal(evaluateDecision({result, evidence, executionReady: true}).decision, 'WAIT');
  const withCosts = readyCosts(evidence);
  assert.equal(evaluateDecision({result, evidence: withCosts, executionReady: true}).decision, 'PASS');
});

test('RR requires explicit costs and uses the 1.10 boundary once', () => {
  const missing = netRewardRisk({side: 'long', entry: 100, sl: 99, tp1: 101.1});
  assert.equal(missing.pass, false);
  assert.equal(missing.reason, 'costs-missing');
  const exact = netRewardRisk({side: 'long', entry: 100, sl: 99, tp1: 101.1,
    costs: {spread: 0, commission: 0, slippage: 0}});
  assert.equal(exact.pass, true);
  assert.ok(Math.abs(exact.net - 1.1) < 1e-12);
  assert.equal(netRewardRisk({side: 'long', entry: 100, sl: 99, tp1: 101.09,
    costs: {spread: 0, commission: 0, slippage: 0}}).pass, false);
  const withCost = netRewardRisk({side: 'long', entry: 100, sl: 99, tp1: 101.1,
    costs: {spread: 0.05, commission: 0, slippage: 0}});
  assert.equal(withCost.pass, false);
});

test('input hash is the exact payload and snapshot hash is a separate selection', async () => {
  const evidence = await chartEvidence(chart);
  assert.equal(evidence.inputHash, await computeInputHash(chart));
  assert.equal(evidence.snapshotHash, await computeSnapshotHash(
    Object.fromEntries(Object.entries(evidence).filter(([key]) => key !== 'snapshotHash'))));
  assert.notEqual(evidence.inputHash, evidence.snapshotHash);
  assert.match(evidence.barHash, /^[a-f0-9]{64}$/);
});

test('tampered forecast hash is rejected before storage', async () => {
  const base = await record();
  await assert.rejects(() => validateDeskRecord({
    ...base,
    forecasts: [{...base.forecasts[0], plan: {...base.forecasts[0].plan, reason: 'tampered'}}],
  }), /hash mismatch/);
});

test('import round-trip preserves records and skips an older/newer equal snapshot', async () => {
  await fresh();
  const base = await record();
  await saveDeskRecord(base);
  const exported = await exportDeskRegister();
  await clearDeskRegister();
  assert.deepEqual(await importDeskRegister(exported), {imported: 1, skipped: 0});
  assert.deepEqual(await importDeskRegister(exported), {imported: 0, skipped: 1});
  const older = JSON.parse(exported);
  older.records[0].updatedAt = base.updatedAt + 999;
  assert.deepEqual(await importDeskRegister(JSON.stringify(older)), {imported: 0, skipped: 1});
  assert.equal((await getDeskRecord(base.setupId)).updatedAt, base.updatedAt);
});

test('forecast stores snapshot ID, cutoff, UTC/ICT session and model provenance', async () => {
  const base = await record({cutoffAt: asOf + 7200});
  assert.equal(base.session, 'NY');
  assert.equal(base.timezone, 'UTC');
  const forecast = base.forecasts[0];
  assert.equal(forecast.cutoffAt, asOf + 7200);
  assert.equal(forecast.snapshotId, 'SNAP-' + forecast.evidence.snapshotHash.slice(0, 16));
  assert.equal(forecast.model.modelId, 'deepseek-v4.1-flash');
  assert.match(forecast.model.promptHash, /^[a-f0-9]{64}$/);
  await assert.rejects(() => validateDeskRecord({...base, session: 'ASIA'}), /session/);
  await assert.rejects(() => newDeskRecordFromAnalysis({chart, result, marks,
    cutoffAt: chart.asOf - 1}), /cutoff/);
});

test('a decision or trigger after the forecast cutoff must use a new revision', async () => {
  await fresh();
  const base = await record({cutoffAt: asOf + 60});
  await saveDeskRecord(base);
  const lateDecision = addDecision(base, {at: asOf + 120, decision: 'PASS', reasons: []});
  await assert.rejects(() => appendDeskRecord(lateDecision), /cutoff/);
  const lateTrigger = addTrigger(base, {at: asOf + 120, timeframeSeconds: 300, close: 3590,
    kind: 'M5-close', source: 'Eightcap MT5', evidenceHash: base.forecasts[0].evidenceHash});
  await assert.rejects(() => appendDeskRecord(lateTrigger), /cutoff/);
});

test('a late user decision keeps the original forecast cutoff and evidence', async () => {
  await fresh();
  const base = await record({cutoffAt: asOf + 60});
  await saveDeskRecord(base);

  const {record: saved, afterCutoff} = await recordDeskDecision(base,
    {at: asOf + 120, recordedAt: asOf + 130, decision: 'NO_TRADE', reasons: ['NT03'], note: 'No close confirmation'});

  assert.equal(afterCutoff, true);
  assert.equal(saved.forecasts.length, 1);
  assert.equal(saved.forecasts[0].forecastHash, base.forecasts[0].forecastHash);
  assert.equal(saved.decisions.at(-1).decision, 'NO_TRADE');
  assert.equal(saved.decisions.at(-1).note, 'No close confirmation');
  assert.equal(saved.decisions.at(-1).forecastRevision, 0);
  assert.equal(saved.decisions.at(-1).at, asOf + 120);
  assert.equal(saved.decisions.at(-1).recordedAt, asOf + 130);
  assert.equal(saved.decisions.at(-1).afterCutoff, true);
  assert.equal(saved.forecasts[0].cutoffAt, asOf + 60);
  assert.deepEqual((await getDeskRecord(base.setupId)).forecasts.map(item => item.forecastHash),
    saved.forecasts.map(item => item.forecastHash));
});

test('Replay decision and same-second revision keep cursor time separate from real recording time', async () => {
  await fresh();
  const base = await historicalReplayRecord();
  await saveDeskRecord(base);
  const {record: decided, afterCutoff} = await recordDeskDecision(base,
    {at: replayAsOf, recordedAt: replayRecordedAt, decision: 'NO_TRADE', reasons: ['NT03'], note: 'cursor decision'});

  assert.equal(afterCutoff, false);
  assert.equal(decided.forecasts.length, 1);
  assert.equal(decided.forecasts[0].createdAt, replayAsOf);
  assert.equal(decided.forecasts[0].eventAt, replayAsOf);
  assert.equal(decided.forecasts[0].recordedAt, replayRecordedAt);
  assert.equal(decided.forecasts[0].cutoffAt, replayAsOf + 60);
  assert.equal(decided.decisions.at(-1).at, replayAsOf);
  assert.equal(decided.decisions.at(-1).recordedAt, replayRecordedAt);

  const revised = await reviseDeskForecast(decided,
    {plan: {...decided.forecasts.at(-1).plan, reason: 'same replay snapshot, revised note'}},
    {at: replayAsOf, recordedAt: replayRecordedAt, note: 'same-second revision'});
  const saved = await appendDeskRecord(revised);
  assert.deepEqual(saved.forecasts.map(item => item.createdAt), [replayAsOf, replayAsOf]);
  assert.deepEqual(saved.forecasts.map(item => item.eventAt), [replayAsOf, replayAsOf]);
  assert.deepEqual(saved.forecasts.map(item => item.recordedAt), [replayRecordedAt, replayRecordedAt]);
  assert.deepEqual(saved.forecasts.map(item => item.cutoffAt), [replayAsOf + 60, replayAsOf + 60]);
  assert.deepEqual(saved.forecasts.map(item => item.evidence.asOf), [replayAsOf, replayAsOf]);
  assert.deepEqual(saved.decisions.map(item => item.at), [replayAsOf, replayAsOf, replayAsOf]);
  assert.deepEqual(saved.decisions.map(item => item.recordedAt),
    [replayRecordedAt, replayRecordedAt, replayRecordedAt]);
  assert.deepEqual(saved.decisions.map(item => item.id), [
    'XAU-20260930-ASIA-F01-D01', 'XAU-20260930-ASIA-F01-D02', 'XAU-20260930-ASIA-F01-REV-01',
  ]);
  assert.equal(saved.decisions[1].decision, 'NO_TRADE');
  assert.equal(saved.decisions[2].decision, 'WAIT');
  assert.equal(saved.executions.length, 0);

  const exported = await exportDeskRegister();
  await clearDeskRegister();
  assert.deepEqual(await importDeskRegister(exported), {imported: 1, skipped: 0});
  const reopened = await getDeskRecord(base.setupId);
  assert.deepEqual(reopened.decisions.map(item => item.id), saved.decisions.map(item => item.id));
  assert.deepEqual(reopened.decisions.map(item => item.at), [replayAsOf, replayAsOf, replayAsOf]);
  assert.deepEqual(reopened.decisions.map(item => item.recordedAt),
    [replayRecordedAt, replayRecordedAt, replayRecordedAt]);
  assert.equal(reopened.forecasts.at(-1).cutoffAt, replayAsOf + 60);
  assert.equal(reopened.mode, 'replay');
});

test('a Live decision recorded after cutoff stays linked to its old evidence without extending cutoff', async () => {
  await fresh();
  const base = await record({cutoffAt: asOf + 60});
  await saveDeskRecord(base);
  const originalCutoff = base.forecasts[0].cutoffAt;
  const decisionAt = originalCutoff + 1;
  const recordedAt = decisionAt + 2;

  const {record: saved, afterCutoff} = await recordDeskDecision(base,
    {at: decisionAt, recordedAt, decision: 'NO_TRADE', reasons: ['NT13'], note: 'late live choice'});

  assert.equal(afterCutoff, true);
  assert.equal(saved.forecasts.length, 1);
  assert.equal(saved.forecasts[0].cutoffAt, originalCutoff);
  assert.equal(saved.forecasts[0].evidenceHash, base.forecasts[0].evidenceHash);
  assert.equal(saved.decisions.at(-1).at, decisionAt);
  assert.equal(saved.decisions.at(-1).recordedAt, recordedAt);
  assert.equal(saved.decisions.at(-1).afterCutoff, true);
  assert.equal(saved.executions.length, 0);

  const revised = await reviseDeskForecast(saved,
    {plan: {...saved.forecasts[0].plan, reason: 'post-cutoff user revision'}},
    {at: decisionAt, recordedAt: recordedAt + 5, note: 'late live revision'});
  const revisedSaved = await appendDeskRecord(revised);
  assert.equal(revisedSaved.forecasts[1].createdAt, base.forecasts[0].createdAt);
  assert.equal(revisedSaved.forecasts[1].eventAt, decisionAt);
  assert.equal(revisedSaved.forecasts[1].recordedAt, recordedAt + 5);
  assert.equal(revisedSaved.forecasts[1].cutoffAt, originalCutoff);
  assert.equal(revisedSaved.forecasts[1].evidence.asOf, base.forecasts[0].evidence.asOf);
  assert.equal(revisedSaved.decisions.at(-1).at, decisionAt);
  assert.equal(revisedSaved.decisions.at(-1).recordedAt, recordedAt + 5);
  assert.equal(revisedSaved.decisions.at(-1).afterCutoff, true);
  assert.deepEqual(revisedSaved.decisions.map(item => item.at), [asOf, decisionAt, decisionAt]);
  assert.equal(revisedSaved.executions.length, 0);
});

test('legacy Register timestamps without eventAt or decision audit fields remain importable', async () => {
  await fresh();
  const base = await record();
  const legacy = structuredClone(base);
  delete legacy.forecasts[0].eventAt;
  const {forecastHash: _oldForecastHash, ...legacyForecast} = legacy.forecasts[0];
  legacy.forecasts[0].forecastHash = await computeForecastHash(legacyForecast);
  delete legacy.decisions[0].recordedAt;
  delete legacy.decisions[0].afterCutoff;
  const exported = JSON.parse(await exportDeskRegister());
  exported.records = [legacy];
  const payload = JSON.stringify(exported);

  assert.deepEqual(await importDeskRegister(payload), {imported: 1, skipped: 0});
  const reopened = await getDeskRecord(base.setupId);
  assert.equal(reopened.forecasts[0].eventAt, undefined);
  assert.equal(reopened.forecasts[0].forecastHash, legacy.forecasts[0].forecastHash);
  assert.equal(reopened.decisions[0].at, base.decisions[0].at);
  assert.equal(reopened.decisions[0].recordedAt, undefined);
  assert.equal(reopened.decisions[0].afterCutoff, undefined);
});

test('confirming a plan records PASS without fabricating an execution or fill', async () => {
  await fresh();
  const base = await record({cutoffAt: asOf + 60});
  await saveDeskRecord(base);

  const {record: saved, afterCutoff} = await recordDeskDecision(base,
    {at: asOf + 1, decision: 'PASS', reasons: [], note: 'ยืนยันแผนจำลอง'});

  assert.equal(afterCutoff, false);
  assert.equal(saved.decisions.at(-1).decision, 'PASS');
  assert.deepEqual(saved.decisions.at(-1).reasons, []);
  assert.equal(saved.executions.length, 0);
  assert.equal(saved.outcomes.length, 0);
});

test('a filled execution cannot carry two terminal outcomes', async () => {
  await fresh();
  const base = await record({setupId: 'XAU-20261201-NY-F01'});
  const withTrigger = addTrigger(base, {at: asOf + 70, timeframeSeconds: 300, close: 3590,
    kind: 'M5-close', source: 'Eightcap MT5', evidenceHash: base.forecasts[0].evidenceHash});
  const filled = addExecution(withTrigger, {at: asOf + 75, status: 'filled',
    triggerId: withTrigger.triggers[0].id, filledAt: asOf + 75, side: 'long', entry: 3590,
    sl: 3585, tp1: 3598, lots: 0.1, costs: {spread: 0.16, commission: 0, slippage: 0}, mode: 'simulated'});
  const withTp = addOutcome(filled, {at: asOf + 90, kind: 'tp', executionId: filled.executions[0].id,
    exitPrice: 3598, realizedR: 1.6, sequence: ['TP']});
  assert.throws(() => addOutcome(withTp, {at: asOf + 91, kind: 'sl',
    executionId: filled.executions[0].id, exitPrice: 3585, realizedR: -1, sequence: ['SL']}),
  /only one terminal outcome/);
  await assert.rejects(() => validateDeskRecord({...withTp, outcomes: [
    ...withTp.outcomes, {id: base.setupId + '-O99', at: asOf + 91, kind: 'sl',
      executionId: filled.executions[0].id, exitPrice: 3585, realizedR: -1, sequence: ['SL']},
  ]}), /only one terminal outcome/);
});

test('a no-trigger outcome cannot coexist with a not-filled execution', async () => {
  await fresh();
  const base = await record();
  const notFilled = addExecution(base, {at: asOf + 20, status: 'not-filled', side: 'long',
    entry: 3590, sl: 3585, tp1: 3598, lots: 0.1,
    costs: {spread: 0.16, commission: 0, slippage: 0}, mode: 'simulated'});
  assert.throws(() => addOutcome(notFilled, {at: asOf + 30, kind: 'no-trigger', sequence: ['no trigger']}),
    /trigger or execution/);
  await assert.rejects(() => validateDeskRecord({...notFilled, outcomes: [
    {id: base.setupId + '-O99', at: asOf + 30, kind: 'no-trigger', sequence: ['no trigger']},
  ]}), /trigger or execution/);
});

test('readiness uses context frames, costs and supplied desk evidence', async () => {
  const contextChart = {...chart,
    contextFrames: [{timeframeSeconds: 86400, bars: bars.slice(-16)}],
    costs: {spread: 0.16, commissionPerLot: 0, slippage: 0, contractSize: 100,
      source: 'fixture measured spread', observedAt: asOf},
    deskEvidence: {
      dxy: {source: 'TradingView TVC:DXY', observedAt: asOf, summary: 'DXY 104.7', quality: 'verified'},
      spdr: {source: 'SPDR official', observedAt: asOf, summary: '1,031.58 t', quality: 'verified'},
      macro: {source: 'TradingView calendar', observedAt: asOf, summary: 'ISM 55.4', quality: 'verified'},
      dailySr: {source: 'Eightcap D1', observedAt: asOf, summary: 'Pivot 3620', quality: 'verified'},
    }};
  const evidence = await chartEvidence(contextChart);
  assert.equal(evidence.readiness.find(item => item.id === 'higher-timeframe').status, 'ready');
  assert.equal(evidence.readiness.find(item => item.id === 'costs').status, 'ready');
  assert.equal(evidence.readiness.find(item => item.id === 'dxy').status, 'ready');
  assert.equal(evidence.readiness.find(item => item.id === 'spdr').status, 'ready');
  assert.equal(evidence.readiness.find(item => item.id === 'news').status, 'ready');
  assert.equal(evidence.readiness.find(item => item.id === 'daily-sr').status, 'ready');
  assert.equal(evidence.readiness.find(item => item.id === 'amm').status, 'missing');
});

test('Setup IDs are session/date scoped and unique per sequence', async () => {
  assert.equal(setupIdFor(Date.parse('2026-12-01T22:15:00+07:00') / 1000), 'XAU-20261201-NY-F01');
  assert.equal(setupIdFor(Date.parse('2026-12-01T22:15:00+07:00') / 1000,
    ['XAU-20261201-NY-F01']), 'XAU-20261201-NY-F02');
  assert.equal(deskRecordSchema.safeParse({}).success, false);
  assert.equal(await sha256Hex({a: 1}), await sha256Hex({a: 1}));
});

test('long WAIT analysis saves to IndexedDB without losing the full forecast reason', async () => {
  await fresh();
  const prefix = 'ร'.repeat(498);
  for (const reason of ['ร'.repeat(500), prefix + '📈X', 'ท'.repeat(650)]) {
    const row = await registerAnalysisForecast({chart, result: {...result, reason}, marks});
    const saved = await getDeskRecord(row.setupId);
    assert.equal(saved.forecasts[0].plan.reason, reason);
    assert.equal(saved.decisions[0].decision, 'WAIT');
    assert.ok(saved.decisions[0].note.length <= 500);
    if (reason.length <= 500) assert.equal(saved.decisions[0].note, reason);
    else {
      assert.ok(saved.decisions[0].note.endsWith('…'));
      assert.doesNotMatch(saved.decisions[0].note, /[\uD800-\uDBFF]…/u);
    }
  }
  assert.equal((await listDeskRecords()).length, 3);
});
