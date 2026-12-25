import {z} from 'zod';
import type {AnalysisPathPoint, ChartAnalysis, ChartAnalysisMark, ChartAnalysisResult} from './chart-analysis.ts';
import {
  DESK_RULE_VERSION,
  canonicalJson,
  chartEvidence,
  computeBarHash,
  computeInputHash,
  computeSnapshotHash,
  sha256Hex,
  type DeskChartEvidence,
} from './desk-chart-evidence.ts';

export const DESK_REGISTER_VERSION = 1;
export const DESK_REGISTER_DATABASE = 'xau-desk-register-v1';
export const DESK_REGISTER_STORE = 'records';
export const DESK_PROMPT_VERSION = 'chart-analysis-v1';
export const DESK_SCHEMA_VERSION = 1;
export const DESK_TIMEZONE = 'UTC' as const;

export type DeskRecordMode = 'replay' | 'simulated' | 'actual';
export type DeskDecisionValue = 'PASS' | 'WAIT' | 'REJECT' | 'NO_TRADE';
export type DeskOutcomeKind = 'tp' | 'sl' | 'invalidated' | 'no-trigger' | 'no-fill' | 'expired';
export type DeskExecutionStatus = 'filled' | 'not-filled';

export type DeskForecast = {
  revision: number;
  createdAt: number;
  /** Event time of this forecast version; absent on legacy revisions. */
  eventAt?: number;
  recordedAt: number;
  /** Last moment this forecast is allowed to drive a new decision. */
  cutoffAt: number;
  /** Stable short ID derived from evidence.snapshotHash. */
  snapshotId: string;
  source: string;
  timeframeSeconds: number;
  bias: 'long' | 'short' | 'wait';
  direction?: 'long' | 'short';
  triggerSide?: 'above' | 'below';
  triggerTimeframe?: string;
  plan: {action?: string; trigger?: string; confirmation?: string; invalidation?: string; reason: string};
  levels: {confirmation?: number; invalidation?: number;
    retest?: {price?: number; low?: number; high?: number}};
  evidenceHash: string;
  evidence: DeskChartEvidence;
  model: {provider: 'go' | 'free' | 'openrouter'; modelId: string; promptVersion: string; promptHash: string;
    schemaVersion: number; ruleVersion: string};
  validation: {status: 'passed' | 'blocked' | 'insufficient'; blocked?: string;
    notes: string[]; markerCount: number; pathPoints: number};
  forecastHash: string;
};

export type DeskDecision = {
  id: string;
  at: number;
  /** Actual time this decision was persisted; absent only on legacy records. */
  recordedAt?: number;
  /** User decision came after the linked forecast expired; it is not a new signal. */
  afterCutoff?: boolean;
  decision: DeskDecisionValue;
  reasons: string[];
  note?: string;
  forecastRevision: number;
  evidenceHash: string;
};

export type DeskTrigger = {
  id: string;
  at: number;
  timeframeSeconds: number;
  close: number;
  kind: 'M15-close' | 'M5-close' | 'manual';
  source: string;
  /** Snapshot hash of this setup's forecast evidence; absent for manual reads. */
  evidenceHash?: string;
  /** Manual triggers are explicitly unverified instead of pretending to be chart-linked. */
  evidenceStatus?: 'linked' | 'manual-unverified';
  note?: string;
};

export type DeskExecution = {
  id: string;
  at: number;
  status: DeskExecutionStatus;
  /** Required for a filled execution; must point at a trigger in this setup. */
  triggerId?: string;
  filledAt?: number;
  side: 'long' | 'short';
  entry: number;
  sl: number;
  tp1: number;
  lots: number;
  costs: {spread: number; commission: number; slippage: number};
  mode: 'actual' | 'simulated';
  brokerRef?: string;
};

export type DeskOutcome = {
  id: string;
  at: number;
  kind: DeskOutcomeKind;
  executionId?: string;
  exitPrice?: number;
  realizedR?: number;
  mfe?: number;
  mae?: number;
  note?: string;
  sequence: string[];
};

export type DeskRecord = {
  setupId: string;
  symbol: string;
  mode: DeskRecordMode;
  /** ICT session encoded in the setup ID. Timestamps remain UTC epoch. */
  session: 'ASIA' | 'LONDON' | 'NY' | 'OFF';
  timezone: 'UTC';
  ruleVersion: string;
  schemaVersion: number;
  createdAt: number;
  updatedAt: number;
  forecasts: DeskForecast[];
  decisions: DeskDecision[];
  triggers: DeskTrigger[];
  executions: DeskExecution[];
  outcomes: DeskOutcome[];
};

export class DeskConflictError extends Error {
  code: 'duplicate' | 'conflict' | 'stale' | 'invalid';
  constructor(message: string, code: 'duplicate' | 'conflict' | 'stale' | 'invalid' = 'conflict') {
    super(message);
    this.name = 'DeskConflictError';
    this.code = code;
  }
}

const hexHash = z.string().regex(/^[a-f0-9]{64}$/);
const readinessStatus = z.enum(['ready', 'pending', 'missing']);
const readinessSchema = z.object({id: z.string().min(1).max(64), label: z.string().min(1).max(120),
  status: readinessStatus, detail: z.string().max(240)});
const evidenceSchema = z.object({
  version: z.number().int().positive(), mode: z.enum(['live', 'replay']),
  source: z.string().max(120), sourceAvailable: z.boolean(),
  symbol: z.string().min(1).max(32), timeframeSeconds: z.number().int().positive(),
  asOf: z.number().int().positive(), lastClosedTime: z.number().int().positive().optional(),
  lastClosedAt: z.number().int().positive().optional(), capturedAt: z.number().int().positive(),
  freshness: z.enum(['fresh', 'aging', 'stale', 'missing']),
  quoteStatus: z.enum(['live', 'stale', 'closed', 'missing']),
  barCount: z.number().int().nonnegative(), firstBarTime: z.number().int().positive().optional(),
  lastBarTime: z.number().int().positive().optional(), pricePrecision: z.number().int().min(0).max(8),
  indicatorNames: z.array(z.string().max(40)).max(8), readiness: z.array(readinessSchema).max(24),
  readinessSummary: z.object({ready: z.number().int().nonnegative(), pending: z.number().int().nonnegative(),
    missing: z.number().int().nonnegative(), core: readinessStatus}),
  inputPayload: z.unknown(), inputHash: hexHash, barHash: hexHash, snapshotHash: hexHash,
});
const forecastSchema = z.object({
  revision: z.number().int().nonnegative(), createdAt: z.number().int().positive(),
  eventAt: z.number().int().positive().optional(),
  recordedAt: z.number().int().positive(), cutoffAt: z.number().int().positive(),
  snapshotId: z.string().regex(/^SNAP-[a-f0-9]{16}$/), source: z.string().max(120),
  timeframeSeconds: z.number().int().positive(), bias: z.enum(['long', 'short', 'wait']),
  direction: z.enum(['long', 'short']).optional(), triggerSide: z.enum(['above', 'below']).optional(),
  triggerTimeframe: z.string().max(8).optional(),
  plan: z.object({action: z.string().max(220).optional(), trigger: z.string().max(220).optional(),
    confirmation: z.string().max(650).optional(), invalidation: z.string().max(650).optional(),
    reason: z.string().min(1).max(650)}),
  levels: z.object({confirmation: z.number().finite().positive().optional(),
    invalidation: z.number().finite().positive().optional(),
    retest: z.object({price: z.number().finite().positive().optional(),
      low: z.number().finite().positive().optional(), high: z.number().finite().positive().optional()}).optional()}),
  evidenceHash: hexHash, evidence: evidenceSchema,
  model: z.object({provider: z.enum(['go', 'free', 'openrouter']), modelId: z.string().min(1).max(80),
    promptVersion: z.string().max(40), promptHash: hexHash, schemaVersion: z.number().int().positive(),
    ruleVersion: z.string().max(16)}),
  validation: z.object({status: z.enum(['passed', 'blocked', 'insufficient']),
    blocked: z.string().max(160).optional(), notes: z.array(z.string().max(160)).max(8),
    markerCount: z.number().int().nonnegative(), pathPoints: z.number().int().nonnegative()}),
  forecastHash: hexHash,
});
const DECISION_NOTE_MAX_LENGTH = 500;
const decisionSchema = z.object({id: z.string().min(1).max(96), at: z.number().int().positive(),
  recordedAt: z.number().int().positive().optional(), afterCutoff: z.boolean().optional(),
  decision: z.enum(['PASS', 'WAIT', 'REJECT', 'NO_TRADE']), reasons: z.array(z.string().max(24)).max(12),
  note: z.string().max(DECISION_NOTE_MAX_LENGTH).optional(), forecastRevision: z.number().int().nonnegative(), evidenceHash: hexHash});
const triggerSchema = z.object({id: z.string().min(1).max(96), at: z.number().int().positive(),
  timeframeSeconds: z.number().int().positive(), close: z.number().finite().positive(),
  kind: z.enum(['M15-close', 'M5-close', 'manual']), source: z.string().max(120),
  evidenceHash: hexHash.optional(), evidenceStatus: z.enum(['linked', 'manual-unverified']).optional(),
  note: z.string().max(500).optional()});
const executionSchema = z.object({id: z.string().min(1).max(96), at: z.number().int().positive(),
  status: z.enum(['filled', 'not-filled']), triggerId: z.string().min(1).max(96).optional(),
  filledAt: z.number().int().positive().optional(),
  side: z.enum(['long', 'short']), entry: z.number().finite().positive(), sl: z.number().finite().positive(),
  tp1: z.number().finite().positive(), lots: z.number().finite().positive(),
  costs: z.object({spread: z.number().nonnegative(), commission: z.number().nonnegative(),
    slippage: z.number().nonnegative()}), mode: z.enum(['actual', 'simulated']),
  brokerRef: z.string().max(120).optional()});
const outcomeSchema = z.object({id: z.string().min(1).max(96), at: z.number().int().positive(),
  kind: z.enum(['tp', 'sl', 'invalidated', 'no-trigger', 'no-fill', 'expired']),
  executionId: z.string().min(1).max(96).optional(),
  exitPrice: z.number().finite().positive().optional(), realizedR: z.number().finite().optional(),
  mfe: z.number().finite().optional(), mae: z.number().finite().optional(),
  note: z.string().max(500).optional(), sequence: z.array(z.string().max(40)).max(20)});
export const deskRecordSchema = z.object({setupId: z.string().regex(/^XAU-\d{8}-(ASIA|LONDON|NY|OFF)-F\d{2,}$/),
  symbol: z.string().min(1).max(32), mode: z.enum(['replay', 'simulated', 'actual']),
  session: z.enum(['ASIA', 'LONDON', 'NY', 'OFF']), timezone: z.literal('UTC'),
  ruleVersion: z.string().max(16), schemaVersion: z.number().int().positive(),
  createdAt: z.number().int().positive(), updatedAt: z.number().int().positive(),
  forecasts: z.array(forecastSchema).min(1).max(200), decisions: z.array(decisionSchema).max(200),
  triggers: z.array(triggerSchema).max(200), executions: z.array(executionSchema).max(200),
  outcomes: z.array(outcomeSchema).max(200)});
const exportSchema = z.object({format: z.literal('xau-desk-register'), version: z.number().int().positive(),
  exportedAt: z.number().int().positive(), ruleVersion: z.string().max(16),
  records: z.array(deskRecordSchema).max(10000)});

export type DeskExport = z.infer<typeof exportSchema>;
export type RegisterAnalysisInput = {
  chart: ChartAnalysis;
  result: ChartAnalysisResult;
  marks?: readonly ChartAnalysisMark[];
  path?: readonly AnalysisPathPoint[];
  evidence?: DeskChartEvidence;
  now?: number;
  setupId?: string;
  cutoffAt?: number;
  executionReady?: boolean;
};

const positiveTime = (value: number) => Math.max(1, Math.floor(value));
const reasonSet = (values: string[]) => [...new Set(values)];

function normalizeRecord(value: unknown): DeskRecord {
  // JSON is the export format: remove undefined optional keys so a stored and
  // reloaded record compare byte-for-byte after canonicalization.
  return JSON.parse(JSON.stringify(deskRecordSchema.parse(value))) as DeskRecord;
}

function forecastHashPayload(forecast: Omit<DeskForecast, 'forecastHash'>) {
  return {revision: forecast.revision, createdAt: forecast.createdAt,
    ...(forecast.eventAt === undefined ? {} : {eventAt: forecast.eventAt}), recordedAt: forecast.recordedAt,
    cutoffAt: forecast.cutoffAt, snapshotId: forecast.snapshotId,
    source: forecast.source, timeframeSeconds: forecast.timeframeSeconds, bias: forecast.bias,
    direction: forecast.direction ?? null, triggerSide: forecast.triggerSide ?? null,
    triggerTimeframe: forecast.triggerTimeframe ?? null, plan: forecast.plan, levels: forecast.levels,
    evidenceHash: forecast.evidenceHash, model: forecast.model, validation: forecast.validation};
}

export async function computeForecastHash(forecast: Omit<DeskForecast, 'forecastHash'>): Promise<string> {
  return sha256Hex(forecastHashPayload(forecast));
}

function recordHashInput(record: DeskRecord) {
  return {setupId: record.setupId, symbol: record.symbol, mode: record.mode,
    session: record.session, timezone: record.timezone,
    ruleVersion: record.ruleVersion, schemaVersion: record.schemaVersion, createdAt: record.createdAt,
    forecasts: record.forecasts, decisions: record.decisions, triggers: record.triggers,
    executions: record.executions, outcomes: record.outcomes};
}

export async function computeRecordHash(record: DeskRecord): Promise<string> {
  return sha256Hex(recordHashInput(record));
}

/** Validate every content hash and the event semantics that cannot be expressed
 * in a static schema. This runs on save, append and import. */
export async function validateDeskRecord(record: DeskRecord): Promise<DeskRecord> {
  const parsed = normalizeRecord(record);
  const setupSession = /^XAU-\d{8}-(ASIA|LONDON|NY|OFF)-F\d{2,}$/.exec(parsed.setupId)?.[1];
  if (setupSession !== parsed.session)
    throw new DeskConflictError('Setup ID session does not match record session', 'invalid');
  if (parsed.session !== ictSession(parsed.createdAt))
    throw new DeskConflictError('Record session does not match its UTC creation time', 'invalid');
  const ids = new Set<string>();
  for (const item of [...parsed.decisions, ...parsed.triggers, ...parsed.executions, ...parsed.outcomes]) {
    if (ids.has(item.id)) throw new DeskConflictError('Duplicate event id: ' + item.id, 'invalid');
    ids.add(item.id);
  }
  for (let index = 0; index < parsed.forecasts.length; index += 1) {
    const forecast = parsed.forecasts[index];
    const expectedRevision = index;
    if (forecast.revision !== expectedRevision)
      throw new DeskConflictError('Forecast revisions must be contiguous from 0', 'invalid');
    const {forecastHash, ...payload} = forecast;
    const expectedHash = await computeForecastHash(payload);
    if (expectedHash !== forecastHash)
      throw new DeskConflictError('Forecast hash mismatch at revision ' + index, 'invalid');
    if (forecast.evidenceHash !== forecast.evidence.snapshotHash)
      throw new DeskConflictError('Forecast evidence reference mismatch at revision ' + index, 'invalid');
    const evidence = forecast.evidence;
    if (evidence.inputHash !== await computeInputHash(evidence.inputPayload as ChartAnalysis))
      throw new DeskConflictError('Evidence input hash mismatch at revision ' + index, 'invalid');
    if (evidence.barHash !== await computeBarHash(evidence.inputPayload as ChartAnalysis))
      throw new DeskConflictError('Evidence bar hash mismatch at revision ' + index, 'invalid');
    const {snapshotHash: _snapshotHash, ...evidenceBase} = evidence;
    if (evidence.snapshotHash !== await computeSnapshotHash(evidenceBase))
      throw new DeskConflictError('Evidence snapshot hash mismatch at revision ' + index, 'invalid');
    if (forecast.source !== evidence.source || forecast.timeframeSeconds !== evidence.timeframeSeconds)
      throw new DeskConflictError('Forecast source/timeframe does not match evidence', 'invalid');
    if (forecast.snapshotId !== 'SNAP-' + evidence.snapshotHash.slice(0, 16))
      throw new DeskConflictError('Forecast snapshot ID does not match evidence', 'invalid');
    if (forecast.cutoffAt < forecast.createdAt)
      throw new DeskConflictError('Forecast cutoff predates its creation', 'invalid');
    const expectedEvidenceMode = parsed.mode === 'replay' ? 'replay' : 'live';
    if (evidence.mode !== expectedEvidenceMode)
      throw new DeskConflictError('Record mode does not match evidence mode at revision ' + index, 'invalid');
  }
  const lastRevision = parsed.forecasts.at(-1)?.revision ?? 0;
  for (const decision of parsed.decisions) {
    if (decision.forecastRevision > lastRevision)
      throw new DeskConflictError('Decision refers to a missing forecast revision', 'invalid');
    const forecast = parsed.forecasts[decision.forecastRevision];
    if (decision.evidenceHash !== forecast?.evidenceHash)
      throw new DeskConflictError('Decision evidence reference mismatch', 'invalid');
    const afterCutoff = Boolean(forecast && decision.at > forecast.cutoffAt);
    if (afterCutoff && decision.afterCutoff !== true)
      throw new DeskConflictError('Decision is after the forecast cutoff', 'invalid');
    if (!afterCutoff && decision.afterCutoff === true)
      throw new DeskConflictError('Decision is incorrectly marked after the forecast cutoff', 'invalid');
  }
  const allowedExecutionMode = parsed.mode === 'actual' ? 'actual' : 'simulated';
  const forecastEvidence = new Set(parsed.forecasts.map(forecast => forecast.evidenceHash));
  for (const trigger of parsed.triggers) {
    if (trigger.evidenceStatus === 'manual-unverified') {
      if (!trigger.note?.trim())
        throw new DeskConflictError('A manual trigger needs a note', 'invalid');
      continue;
    }
    if (!trigger.evidenceHash || !forecastEvidence.has(trigger.evidenceHash))
      throw new DeskConflictError('Trigger evidence must link to this setup or be manual-unverified', 'invalid');
    const linkedForecast = parsed.forecasts.filter(forecast => forecast.evidenceHash === trigger.evidenceHash).at(-1);
    if (linkedForecast && trigger.at > linkedForecast.cutoffAt)
      throw new DeskConflictError('Trigger is after the forecast cutoff', 'invalid');
  }
  const triggerById = new Map(parsed.triggers.map(trigger => [trigger.id, trigger]));
  for (const execution of parsed.executions) {
    if (execution.mode !== allowedExecutionMode)
      throw new DeskConflictError('Record mode does not match execution mode', 'invalid');
    if (execution.status === 'filled' && !execution.filledAt)
      throw new DeskConflictError('A filled execution needs filledAt', 'invalid');
    if (execution.status === 'not-filled' && execution.filledAt !== undefined)
      throw new DeskConflictError('A non-fill execution cannot have filledAt', 'invalid');
    if (execution.status === 'filled' && !execution.triggerId)
      throw new DeskConflictError('A filled execution needs a trigger reference', 'invalid');
    if (execution.triggerId) {
      const trigger = triggerById.get(execution.triggerId);
      if (!trigger)
        throw new DeskConflictError('Execution trigger reference not found', 'invalid');
      if (trigger.at > execution.at)
        throw new DeskConflictError('Execution cannot be recorded before its trigger', 'invalid');
      if (execution.status === 'filled') {
        if (execution.filledAt! < trigger.at)
          throw new DeskConflictError('Fill cannot happen before its trigger', 'invalid');
        if (execution.filledAt! > execution.at)
          throw new DeskConflictError('Fill cannot be recorded before it happens', 'invalid');
      }
    }
  }
  const filled = parsed.executions.filter(execution => execution.status === 'filled');
  const terminalByExecution = new Set<string>();
  for (const outcome of parsed.outcomes) {
    const linked = outcome.executionId
      ? filled.find(execution => execution.id === outcome.executionId) : undefined;
    if (outcome.executionId && !linked)
      throw new DeskConflictError('Outcome execution reference is not filled', 'invalid');
    if ((outcome.kind === 'tp' || outcome.kind === 'sl' || outcome.realizedR !== undefined) && !linked)
      throw new DeskConflictError('TP/SL/realized R requires a filled execution reference', 'invalid');
    if (linked) {
      if (!linked.filledAt || outcome.at < linked.filledAt)
        throw new DeskConflictError('Outcome cannot happen before its fill', 'invalid');
      if (outcome.at < linked.at)
        throw new DeskConflictError('Outcome cannot be recorded before its execution', 'invalid');
      if (['tp', 'sl', 'invalidated'].includes(outcome.kind)) {
        if (terminalByExecution.has(linked.id))
          throw new DeskConflictError('A filled execution can have only one terminal outcome', 'invalid');
        terminalByExecution.add(linked.id);
      }
    }
    if (outcome.kind === 'no-trigger' && (parsed.triggers.length || parsed.executions.length))
      throw new DeskConflictError('No-trigger outcome conflicts with a recorded trigger or execution', 'invalid');
    if (outcome.kind === 'no-fill') {
      if (!parsed.triggers.length || filled.length)
        throw new DeskConflictError('No-fill outcome requires a trigger and no filled execution', 'invalid');
      const lastTrigger = Math.max(...parsed.triggers.map(trigger => trigger.at));
      if (outcome.at < lastTrigger)
        throw new DeskConflictError('No-fill outcome cannot predate its trigger', 'invalid');
    }
  }
  return parsed;
}

function compareArray<T>(previous: readonly T[], next: readonly T[]): 'equal' | 'older' | 'append' | 'conflict' {
  const limit = Math.min(previous.length, next.length);
  for (let index = 0; index < limit; index += 1) {
    if (canonicalJson(previous[index]) !== canonicalJson(next[index])) return 'conflict';
  }
  if (previous.length === next.length) return 'equal';
  if (next.length < previous.length) return 'older';
  return 'append';
}

/** Compare a complete record with the stored one. updatedAt alone never wins;
 * only appended history can replace the stored snapshot. */
export function compareAppendOnly(previous: DeskRecord, next: DeskRecord):
  'equal' | 'older' | 'append' | 'conflict' {
  for (const key of ['setupId', 'symbol', 'mode', 'session', 'timezone', 'ruleVersion', 'schemaVersion', 'createdAt'] as const) {
    if (previous[key] !== next[key]) return 'conflict';
  }
  const states = [
    compareArray(previous.forecasts, next.forecasts),
    compareArray(previous.decisions, next.decisions),
    compareArray(previous.triggers, next.triggers),
    compareArray(previous.executions, next.executions),
    compareArray(previous.outcomes, next.outcomes),
  ];
  if (states.includes('conflict')) return 'conflict';
  if (states.every(state => state === 'equal')) return 'equal';
  if (states.every(state => state === 'equal' || state === 'older')) return 'older';
  if (states.every(state => state === 'equal' || state === 'append')) {
    if (next.updatedAt < previous.updatedAt) return 'conflict';
    return 'append';
  }
  return 'conflict';
}

export function ictSession(at: number): 'ASIA' | 'LONDON' | 'NY' | 'OFF' {
  const hour = new Date((at + 7 * 3600) * 1000).getUTCHours();
  if (hour >= 7 && hour < 12) return 'ASIA';
  if (hour >= 12 && hour < 18) return 'LONDON';
  if (hour >= 18 && hour < 23) return 'NY';
  return 'OFF';
}

export function setupIdFor(at: number, existingIds: readonly string[] = []): string {
  const date = new Date((at + 7 * 3600) * 1000);
  const ymd = String(date.getUTCFullYear()) + String(date.getUTCMonth() + 1).padStart(2, '0') +
    String(date.getUTCDate()).padStart(2, '0');
  const prefix = 'XAU-' + ymd + '-' + ictSession(at) + '-F';
  const next = existingIds.flatMap(id => id.startsWith(prefix) ? [Number(id.slice(prefix.length))] : [])
    .filter(Number.isFinite).reduce((max, value) => Math.max(max, value), 0) + 1;
  return prefix + String(next).padStart(2, '0');
}

export type DecisionDraft = {decision: DeskDecisionValue; reasons: string[]; note?: string};

/** RR is not an execution PASS and missing costs are not zero-cost. */
export function evaluateDecision({result, evidence, executionReady = false, costsReady}: {
  result: Pick<ChartAnalysisResult, 'bias' | 'direction' | 'blocked' | 'insufficient' | 'reason'>;
  evidence: Pick<DeskChartEvidence, 'freshness' | 'readinessSummary' | 'readiness'>;
  executionReady?: boolean;
  costsReady?: boolean;
}): DecisionDraft {
  if (result.blocked) return {decision: 'REJECT', reasons: ['NT14'], note: result.blocked};
  const reasons: string[] = [];
  const costs = costsReady ?? evidence.readiness.find(item => item.id === 'costs')?.status === 'ready';
  if (result.insufficient) reasons.push('NT13');
  if (evidence.freshness === 'stale' || evidence.freshness === 'missing' ||
    evidence.readinessSummary.core !== 'ready') reasons.push('NT13');
  if (!executionReady) reasons.push('NT04');
  if (!costs) reasons.push('NT13');
  if (executionReady && (result.bias === 'wait' || !result.direction)) reasons.push('NT03');
  if (!reasons.length) return {decision: 'PASS', reasons: []};
  // Keep the reasoning intact in forecast.plan.reason. The decision note is a shorter preview.
  const note = result.reason.length <= DECISION_NOTE_MAX_LENGTH ? result.reason
    : result.reason.slice(0, DECISION_NOTE_MAX_LENGTH - 1).replace(/[\uD800-\uDBFF]$/u, '').trimEnd() + '…';
  return {decision: 'WAIT', reasons: reasonSet(reasons), note};
}

export function levelsFromPlan(marks: readonly ChartAnalysisMark[],
  path: readonly AnalysisPathPoint[] = []) {
  const mark = (kind: 'confirmation' | 'invalidation') => marks.find(item => item.kind === kind)?.low;
  const retest = path.find(point => point.kind === 'retest');
  return {confirmation: mark('confirmation'), invalidation: mark('invalidation'),
    retest: retest ? {price: retest.price, low: retest.low, high: retest.high} : undefined};
}

export async function newDeskRecordFromAnalysis(input: RegisterAnalysisInput): Promise<DeskRecord> {
  const {chart, result} = input;
  const evidence = input.evidence ?? await chartEvidence(chart);
  const now = positiveTime(input.now ?? Date.now() / 1000);
  const marks = input.marks ?? [];
  const path = input.path ?? [];
  const draft = evaluateDecision({result, evidence, executionReady: input.executionReady ?? false});
  const setupId = input.setupId ?? setupIdFor(chart.asOf);
  const promptHash = result.promptHash ?? await sha256Hex({promptVersion: DESK_PROMPT_VERSION,
    schemaVersion: DESK_SCHEMA_VERSION, ruleVersion: DESK_RULE_VERSION});
  const cutoffAt = positiveTime(input.cutoffAt ?? chart.asOf + chart.timeframeSeconds);
  const snapshotId = 'SNAP-' + evidence.snapshotHash.slice(0, 16);
  const modelId = result.modelId ?? (result.provider === 'go'
    ? 'deepseek-v4.1-flash' : 'deepseek-v4.1-flash-free');
  const base: Omit<DeskForecast, 'forecastHash'> = {
    revision: 0,
    createdAt: positiveTime(chart.asOf),
    eventAt: positiveTime(chart.asOf),
    recordedAt: now,
    cutoffAt,
    snapshotId,
    source: evidence.source,
    timeframeSeconds: chart.timeframeSeconds,
    bias: result.bias,
    direction: result.direction,
    triggerSide: result.triggerSide,
    triggerTimeframe: result.triggerTimeframe,
    plan: {action: result.action, trigger: result.trigger, confirmation: result.confirmation,
      invalidation: result.invalidation, reason: result.reason},
    levels: levelsFromPlan(marks, path),
    evidenceHash: evidence.snapshotHash,
    evidence,
    model: {provider: result.provider, modelId, promptVersion: DESK_PROMPT_VERSION, promptHash,
      schemaVersion: DESK_SCHEMA_VERSION, ruleVersion: DESK_RULE_VERSION},
    validation: {status: result.blocked ? 'blocked' : result.insufficient ? 'insufficient' : 'passed',
      blocked: result.blocked, notes: result.notes ?? [], markerCount: marks.length, pathPoints: path.length},
  };
  const forecast: DeskForecast = {...base, forecastHash: await computeForecastHash(base)};
  const record: DeskRecord = {
    setupId, symbol: evidence.symbol, mode: chart.mode === 'replay' ? 'replay' : 'simulated',
    session: ictSession(chart.asOf), timezone: DESK_TIMEZONE,
    ruleVersion: DESK_RULE_VERSION, schemaVersion: DESK_REGISTER_VERSION,
    createdAt: positiveTime(chart.asOf), updatedAt: now,
    forecasts: [forecast],
    decisions: [{id: setupId + '-D01', at: positiveTime(chart.asOf), recordedAt: now, afterCutoff: false,
      decision: draft.decision,
      reasons: draft.reasons, note: draft.note, forecastRevision: 0, evidenceHash: evidence.snapshotHash}],
    triggers: [], executions: [], outcomes: [],
  };
  return validateDeskRecord(record);
}

function retargetRecord(record: DeskRecord, setupId: string): DeskRecord {
  const prefix = record.setupId;
  const remap = (id: string) => id.startsWith(prefix) ? setupId + id.slice(prefix.length) : id;
  return {...structuredClone(record), setupId,
    decisions: record.decisions.map(item => ({...item, id: remap(item.id)})),
    triggers: record.triggers.map(item => ({...item, id: remap(item.id)})),
    executions: record.executions.map(item => ({...item, id: remap(item.id)})),
    outcomes: record.outcomes.map(item => ({...item, id: remap(item.id)}))};
}

export async function reviseDeskForecast(record: DeskRecord,
  changes: Partial<Pick<DeskForecast, 'bias' | 'direction' | 'triggerSide' | 'triggerTimeframe' | 'plan' | 'levels'>>,
  {at, recordedAt: recordedAtInput, note}: {at: number; recordedAt?: number; note?: string}): Promise<DeskRecord> {
  const previous = record.forecasts.at(-1);
  if (!previous) throw new DeskConflictError('Register has no original forecast', 'invalid');
  const timestamp = positiveTime(at);
  const recordedAt = positiveTime(recordedAtInput ?? Date.now() / 1000);
  const base: Omit<DeskForecast, 'forecastHash'> = {...structuredClone(previous),
    revision: previous.revision + 1, eventAt: timestamp, recordedAt,
    cutoffAt: previous.cutoffAt};
  Object.assign(base, changes);
  if (changes.plan) base.plan = {...previous.plan, ...changes.plan};
  if (changes.levels) base.levels = {...previous.levels, ...changes.levels};
  const forecast: DeskForecast = {...base, forecastHash: await computeForecastHash(base)};
  const afterCutoff = timestamp > base.cutoffAt;
  return validateDeskRecord({...record, updatedAt: Math.max(record.updatedAt, recordedAt),
    forecasts: [...record.forecasts, forecast],
    decisions: [...record.decisions, {id: record.setupId + '-REV-' + String(base.revision).padStart(2, '0'),
      at: timestamp, recordedAt, afterCutoff, decision: 'WAIT', reasons: ['NT03'],
      note: note ?? 'appended forecast revision', forecastRevision: base.revision,
      evidenceHash: base.evidenceHash}]});
}

export function addDecision(record: DeskRecord,
  draft: DecisionDraft & {at: number; recordedAt?: number; afterCutoff?: boolean}): DeskRecord {
  const last = record.forecasts.at(-1);
  if (!last) throw new DeskConflictError('Register has no forecast', 'invalid');
  return normalizeRecord({...record, updatedAt: Math.max(record.updatedAt, positiveTime(draft.recordedAt ?? draft.at)),
    decisions: [...record.decisions, {id: record.setupId + '-D' + String(record.decisions.length + 1).padStart(2, '0'),
      at: positiveTime(draft.at), recordedAt: draft.recordedAt, afterCutoff: draft.afterCutoff,
      decision: draft.decision, reasons: draft.reasons, note: draft.note,
      forecastRevision: last.revision, evidenceHash: last.evidenceHash}]});
}

export function addTrigger(record: DeskRecord, trigger: Omit<DeskTrigger, 'id'>): DeskRecord {
  if (trigger.evidenceStatus === 'manual-unverified') {
    if (!trigger.note?.trim())
      throw new DeskConflictError('A manual trigger needs a note', 'invalid');
  } else if (!trigger.evidenceHash ||
    !record.forecasts.some(forecast => forecast.evidenceHash === trigger.evidenceHash)) {
    throw new DeskConflictError('Trigger evidence must link to this setup or be manual-unverified', 'invalid');
  }
  return normalizeRecord({...record, updatedAt: Math.max(record.updatedAt, positiveTime(trigger.at)),
    triggers: [...record.triggers, {...trigger, id: record.setupId + '-TG' + String(record.triggers.length + 1).padStart(2, '0')}]});
}

export function addExecution(record: DeskRecord, execution: Omit<DeskExecution, 'id'>): DeskRecord {
  const allowedMode = record.mode === 'actual' ? 'actual' : 'simulated';
  if (execution.mode !== allowedMode)
    throw new DeskConflictError('Record mode does not match execution mode', 'invalid');
  if (execution.status === 'filled' && !execution.filledAt)
    throw new DeskConflictError('A filled execution needs filledAt', 'invalid');
  if (execution.status === 'not-filled' && execution.filledAt !== undefined)
    throw new DeskConflictError('A non-fill execution cannot have filledAt', 'invalid');
  if (execution.status === 'filled' && !execution.triggerId)
    throw new DeskConflictError('A filled execution needs a trigger reference', 'invalid');
  if (execution.triggerId) {
    const trigger = record.triggers.find(item => item.id === execution.triggerId);
    if (!trigger)
      throw new DeskConflictError('Execution trigger reference not found', 'invalid');
    if (trigger.at > execution.at)
      throw new DeskConflictError('Execution cannot be recorded before its trigger', 'invalid');
    if (execution.status === 'filled') {
      if (execution.filledAt! < trigger.at)
        throw new DeskConflictError('Fill cannot happen before its trigger', 'invalid');
      if (execution.filledAt! > execution.at)
        throw new DeskConflictError('Fill cannot be recorded before it happens', 'invalid');
    }
  }
  return normalizeRecord({...record, updatedAt: Math.max(record.updatedAt, positiveTime(execution.at)),
    executions: [...record.executions, {...execution, id: record.setupId + '-T' + String(record.executions.length + 1).padStart(2, '0')}]});
}

export function addOutcome(record: DeskRecord, outcome: Omit<DeskOutcome, 'id'>): DeskRecord {
  const filled = record.executions.filter(execution => execution.status === 'filled');
  const linked = outcome.executionId
    ? filled.find(execution => execution.id === outcome.executionId) : undefined;
  if (outcome.executionId && !linked)
    throw new DeskConflictError('Outcome execution reference is not filled', 'invalid');
  if ((outcome.kind === 'tp' || outcome.kind === 'sl' || outcome.realizedR !== undefined) && !linked)
    throw new DeskConflictError('TP/SL/realized R requires a filled execution reference', 'invalid');
  if (linked) {
    if (!linked.filledAt || outcome.at < linked.filledAt)
      throw new DeskConflictError('Outcome cannot happen before its fill', 'invalid');
    if (outcome.at < linked.at)
      throw new DeskConflictError('Outcome cannot be recorded before its execution', 'invalid');
    if (['tp', 'sl', 'invalidated'].includes(outcome.kind) &&
      record.outcomes.some(item => item.executionId === linked.id &&
        ['tp', 'sl', 'invalidated'].includes(item.kind)))
      throw new DeskConflictError('A filled execution can have only one terminal outcome', 'invalid');
  }
  if (outcome.kind === 'no-trigger' && (record.triggers.length || record.executions.length))
    throw new DeskConflictError('No-trigger outcome conflicts with a recorded trigger or execution', 'invalid');
  if (outcome.kind === 'no-fill') {
    if (!record.triggers.length || filled.length)
      throw new DeskConflictError('No-fill outcome requires a trigger and no filled execution', 'invalid');
    const lastTrigger = Math.max(...record.triggers.map(trigger => trigger.at));
    if (outcome.at < lastTrigger)
      throw new DeskConflictError('No-fill outcome cannot predate its trigger', 'invalid');
  }
  return normalizeRecord({...record, updatedAt: Math.max(record.updatedAt, positiveTime(outcome.at)),
    outcomes: [...record.outcomes, {...outcome, id: record.setupId + '-O' + String(record.outcomes.length + 1).padStart(2, '0')}]});
}

export type RrCosts = {spread: number; commission: number; slippage: number};
export type RrResult = {
  gross: number; net: number | null; cost: number | null; risk: number; reward: number;
  pass: boolean; reason?: 'costs-missing';
};
/** Net reward:risk = (reward - cost) / (risk + cost), cost counted once.
 * Missing cost data is not a zero-cost assumption and never passes. */
export function netRewardRisk({side, entry, sl, tp1, costs}: {
  side: 'long' | 'short'; entry: number; sl: number; tp1: number; costs?: RrCosts;
}): RrResult | null {
  const valid = [entry, sl, tp1].every(value => Number.isFinite(value) && value > 0) &&
    (side === 'long' ? sl < entry && entry < tp1 : tp1 < entry && entry < sl);
  if (!valid) return null;
  const risk = Math.abs(entry - sl);
  const reward = Math.abs(tp1 - entry);
  if (risk <= 0) return null;
  if (!costs || ![costs.spread, costs.commission, costs.slippage].every(value =>
    Number.isFinite(value) && value >= 0)) {
    return {gross: reward / risk, net: null, cost: null, risk, reward, pass: false, reason: 'costs-missing'};
  }
  const cost = costs.spread + costs.commission + costs.slippage;
  const net = (reward - cost) / (risk + cost);
  return {gross: reward / risk, net, cost, risk, reward, pass: net + 1e-12 >= 1.1};
}

function openDeskDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new DeskConflictError('IndexedDB is not available', 'invalid'));
      return;
    }
    const request = indexedDB.open(DESK_REGISTER_DATABASE, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DESK_REGISTER_STORE))
        db.createObjectStore(DESK_REGISTER_STORE, {keyPath: 'setupId'});
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new DeskConflictError('Cannot open Register', 'invalid'));
  });
}

/** Keep the event time separate from when the decision is persisted. A late
 * user decision stays linked to original evidence and does not extend cutoff. */
export async function recordDeskDecision(record: DeskRecord,
  draft: DecisionDraft & {at: number; recordedAt?: number}): Promise<{record: DeskRecord; afterCutoff: boolean}> {
  const timestamp = positiveTime(draft.at);
  const recordedAt = positiveTime(draft.recordedAt ?? Date.now() / 1000);
  const latest = record.forecasts.at(-1);
  if (!latest) throw new DeskConflictError('Register has no forecast', 'invalid');
  const afterCutoff = timestamp > latest.cutoffAt;
  const candidate = addDecision(record, {...draft, at: timestamp, recordedAt, afterCutoff});
  return {record: await appendDeskRecord(candidate), afterCutoff};
}

let deskDatabase: Promise<IDBDatabase> | undefined;
function deskDb() { return (deskDatabase ??= openDeskDatabase()); }
export async function closeDeskRegister() {
  const db = await deskDatabase?.catch(() => undefined);
  db?.close();
  deskDatabase = undefined;
}
export const resetDeskRegisterConnection = closeDeskRegister;

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new DeskConflictError('Register request failed', 'invalid'));
  });
}
function deskTransaction<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => Promise<T>): Promise<T> {
  return deskDb().then(db => new Promise<T>((resolve, reject) => {
    const tx = db.transaction(DESK_REGISTER_STORE, mode);
    const done = new Promise<void>((ok, fail) => {
      tx.oncomplete = () => ok();
      tx.onabort = () => fail(tx.error ?? new DeskConflictError('Register transaction aborted', 'invalid'));
      tx.onerror = () => {};
    });
    done.catch(() => {});
    work(tx.objectStore(DESK_REGISTER_STORE)).then(async value => {
      await done; resolve(value);
    }).catch(async error => {
      try { tx.abort(); } catch { /* already aborted */ }
      await done.catch(() => {});
      reject(error);
    });
  }));
}

/** IndexedDB transactions auto-commit when the task queue yields. Operations
 * that must read then write therefore queue both requests in the same task. */
function deskWrite<T>(work: (store: IDBObjectStore, finish: (value: T) => void,
  fail: (error: unknown) => void) => void): Promise<T> {
  return deskDb().then(db => new Promise<T>((resolve, reject) => {
    const tx = db.transaction(DESK_REGISTER_STORE, 'readwrite');
    const store = tx.objectStore(DESK_REGISTER_STORE);
    let result: T;
    let failed: unknown;
    tx.oncomplete = () => failed ? reject(failed) : resolve(result);
    tx.onabort = () => reject(failed ?? tx.error ?? new DeskConflictError('Register transaction aborted', 'invalid'));
    tx.onerror = () => {};
    const fail = (error: unknown) => {
      failed = error;
      try { tx.abort(); } catch { /* already aborted */ }
    };
    try {
      work(store, value => { result = value; }, fail);
    } catch (error) {
      fail(error);
    }
  }));
}
const constraintError = (error: unknown) => Boolean(error && typeof error === 'object' &&
  (error as {name?: string}).name === 'ConstraintError');

/** Add-only: an existing setup ID is a conflict, never an overwrite. */
export async function saveDeskRecord(record: DeskRecord): Promise<DeskRecord> {
  const parsed = await validateDeskRecord(record);
  return deskWrite<DeskRecord>((store, finish, fail) => {
    const request = store.add(parsed);
    request.onsuccess = () => finish(parsed);
    request.onerror = () => fail(request.error);
  }).catch(error => {
    if (constraintError(error)) throw new DeskConflictError('Setup ID already exists', 'duplicate');
    throw error;
  });
}

/** Append a validated event/revision to an existing record in one transaction.
 * The previous record is re-read inside the write transaction so two tabs
 * cannot both append from the same stale base. */
export async function appendDeskRecord(record: DeskRecord): Promise<DeskRecord> {
  const candidate = await validateDeskRecord(record);
  return deskWrite<DeskRecord>((store, finish, fail) => {
    const get = store.get(candidate.setupId);
    get.onsuccess = () => {
      try {
        if (get.result === undefined) {
          fail(new DeskConflictError('Register record does not exist', 'stale'));
          return;
        }
        const previous = normalizeRecord(get.result);
        const comparison = compareAppendOnly(previous, candidate);
        if (comparison === 'conflict') {
          fail(new DeskConflictError('Register history is not append-only', 'conflict'));
          return;
        }
        if (comparison !== 'append') {
          fail(new DeskConflictError('Register append has no new events', 'stale'));
          return;
        }
        const put = store.put(candidate);
        put.onsuccess = () => finish(candidate);
        put.onerror = () => fail(put.error);
      } catch (error) {
        fail(error);
      }
    };
    get.onerror = () => fail(get.error);
  });
}

export async function getDeskRecord(setupId: string): Promise<DeskRecord | undefined> {
  const row = await deskTransaction('readonly', store => idbRequest<unknown>(store.get(setupId)));
  return row === undefined ? undefined : normalizeRecord(row);
}
export async function listDeskRecords(): Promise<DeskRecord[]> {
  const rows = await deskTransaction('readonly', store => idbRequest<unknown[]>(store.getAll()));
  return rows.map(row => normalizeRecord(row)).sort((left, right) => right.createdAt - left.createdAt);
}
export async function deleteDeskRecord(setupId: string): Promise<void> {
  await deskTransaction('readwrite', async store => { await idbRequest(store.delete(setupId)); });
}
export async function clearDeskRegister(): Promise<void> {
  await deskTransaction('readwrite', async store => { await idbRequest(store.clear()); });
}

/** Allocation, hash validation and insert share one readwrite transaction;
 * a constraint collision (another writer) gets a fresh read/allocate/retry. */
export async function registerAnalysisForecast(input: RegisterAnalysisInput): Promise<DeskRecord> {
  const draft = await newDeskRecordFromAnalysis(input);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await deskWrite<DeskRecord>((store, finish, fail) => {
        const getAll = store.getAll();
        getAll.onsuccess = () => {
          try {
            const existing = (getAll.result as unknown[]).map(row => normalizeRecord(row));
            const setupId = input.setupId ?? setupIdFor(input.chart.asOf, existing.map(item => item.setupId));
            const candidate = normalizeRecord(retargetRecord(draft, setupId));
            const add = store.add(candidate);
            add.onsuccess = () => finish(candidate);
            add.onerror = () => fail(add.error);
          } catch (error) {
            fail(error);
          }
        };
        getAll.onerror = () => fail(getAll.error);
      });
    } catch (error) {
      if (constraintError(error) && !input.setupId) continue;
      if (constraintError(error)) throw new DeskConflictError('Setup ID already exists', 'duplicate');
      throw error;
    }
  }
  throw new DeskConflictError('Could not allocate a unique Setup ID', 'conflict');
}

export async function exportDeskRegister(): Promise<string> {
  const exported: DeskExport = {format: 'xau-desk-register', version: DESK_REGISTER_VERSION,
    exportedAt: positiveTime(Date.now() / 1000), ruleVersion: DESK_RULE_VERSION,
    records: await listDeskRecords()};
  return JSON.stringify(exported, null, 2);
}

/** Validate the whole file and compare every record before the first write.
 * Conflicts abort the transaction; equal/older records are skipped, never
 * substituted by a newer updatedAt. */
export async function importDeskRegister(text: string): Promise<{imported: number; skipped: number}> {
  const parsed = exportSchema.parse(JSON.parse(text));
  const seen = new Set<string>();
  const incoming: DeskRecord[] = [];
  for (const raw of parsed.records) {
    const record = await validateDeskRecord(raw as DeskRecord);
    if (seen.has(record.setupId)) throw new DeskConflictError('Duplicate setup ID in import', 'duplicate');
    seen.add(record.setupId);
    incoming.push(record);
  }
  return deskWrite<{imported: number; skipped: number}>((store, finish, fail) => {
    const getAll = store.getAll();
    getAll.onsuccess = () => {
      try {
        const existing = new Map((getAll.result as unknown[]).map(row => {
          const record = normalizeRecord(row);
          return [record.setupId, record] as const;
        }));
        const writes: DeskRecord[] = [];
        let skipped = 0;
        for (const record of incoming) {
          const previous = existing.get(record.setupId);
          if (!previous) { writes.push(record); continue; }
          const comparison = compareAppendOnly(previous, record);
          if (comparison === 'conflict') {
            fail(new DeskConflictError('Import conflicts with stored history', 'conflict'));
            return;
          }
          if (comparison === 'append') writes.push(record);
          else skipped += 1;
        }
        for (const record of writes) {
          const put = store.put(record);
          put.onerror = () => fail(put.error);
        }
        finish({imported: writes.length, skipped});
      } catch (error) {
        fail(error);
      }
    };
    getAll.onerror = () => fail(getAll.error);
  });
}

export function deskRecordJson(record: DeskRecord): string {
  return canonicalJson(record);
}
