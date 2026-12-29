import {z} from 'zod';
import {analysisPeriodWindow} from './chart-analysis.ts';
import {aggregateDeskBars} from './desk-chart-levels.ts';
import type {CandleCalendar} from './engine.ts';
import type {ChartAnalysis} from './chart-analysis.ts';
import type {MagicEdge, MagicEdgePlanOption, MagicEdgeSystemPosition} from './magic-edge.ts';
import {goldLegSideTag, goldPracticeStatusLabel, isGoldPractice} from './magic-real-use.ts';
import type {DeskM1Check, DeskOutcome, DeskPhase, DeskPlanKind, DeskSuppressedPlan} from './desk-entry-plan.ts';
import type {
  DeskActivePlan, DeskBriefStatus, DeskChartLine, DeskChartOverlay, DeskFocus, DeskOldPlan,
  DeskPlanCandidate, DeskWatchBrief,
} from './desk-watch-brief.ts';

/** One browser owns its magic-button history. No account, cloud sync or API key is involved. */
export const DESK_HISTORY_LIMIT = 100;
export const DESK_HISTORY_VERSION = 1 as const;
/** Browser-local chart preference; hiding pins never deletes saved history records. */
export const DESK_HISTORY_PINS_STORAGE_KEY = 'xau-desk-history-pins';
type PinPreferenceStorage = {getItem?: (key: string) => string | null; setItem?: (key: string, value: string) => unknown};
function pinPreferenceStorage(): PinPreferenceStorage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}
/** New visitors see pins; only an explicit saved 'false' hides them. */
export function readDeskHistoryPinsVisible(
  storage: PinPreferenceStorage | null | undefined = pinPreferenceStorage(),
): boolean {
  try { return storage?.getItem?.(DESK_HISTORY_PINS_STORAGE_KEY) !== 'false'; } catch { return true; }
}
/** Persist the preference in this browser; failure leaves the in-memory toggle working. */
export function writeDeskHistoryPinsVisible(visible: boolean,
  storage: PinPreferenceStorage | null | undefined = pinPreferenceStorage()): boolean {
  try {
    if (!storage?.setItem) return false;
    storage.setItem(DESK_HISTORY_PINS_STORAGE_KEY, visible ? 'true' : 'false');
    return true;
  } catch { return false; }
}

export type DeskHistoryMode = 'live' | 'replay';
export type DeskHistoryContext = {
  mode: DeskHistoryMode;
  symbol: string;
  timeframeSeconds: number;
  datasetKey: string;
  datasetLabel?: string;
  calendar: CandleCalendar;
};

export type DeskHistoryParkedSummary = Pick<DeskSuppressedPlan,
  'kind' | 'direction' | 'edge' | 'target' | 'setupClosedAt' | 'barClosedAt' | 'suppression' | 'reason'>;

export type DeskHistoryGoldOption = {
  id: string;
  role: 'main' | 'alt';
  slot: 'breakout' | 'pullback';
  kind: 'breakout' | 'pullback' | 'reversal';
  label: string;
  side: 'long' | 'short';
  status: 'ready' | 'wait';
  estimate: boolean;
  riskR: number;
  entry: number;
  stop: number;
  exitKind: 'trail' | 'tp';
  target?: number;
  trailAtr?: number;
  trigger?: number;
  triggerDir?: 'above' | 'below';
  condition: string;
  invalidation: string;
  /** Start of the H4 candle that opens the trade (ready plans only; older rows never saved it). */
  openedAt?: number;
  sellNote?: string;
};

export type DeskHistoryGoldSystemPosition = {
  id: string;
  slot: 'breakout' | 'pullback';
  label: string;
  side: 'long' | 'short';
  riskR: number;
  entry: number;
  stop: number;
  exitKind: 'trail' | 'tp';
  target?: number;
  trailAtr?: number;
  openedAt: number;
};

export type DeskHistoryGoldPlan = {
  strategy: 'h4-dual';
  state: 'data' | 'wait' | 'go' | 'open';
  regime?: 'bull' | 'bear-confirmed' | 'bear-unconfirmed';
  reason?: string;
  nextPlanCondition?: string;
  main?: DeskHistoryGoldOption;
  alt?: DeskHistoryGoldOption;
  systemPositions: DeskHistoryGoldSystemPosition[];
};

export type DeskHistorySnapshot = {
  status: DeskBriefStatus;
  phase: DeskPhase;
  terminal: boolean;
  expired: boolean;
  usable: boolean;
  headline: string;
  shortReason: string;
  nextStep: string;
  reason: string;
  focus: DeskFocus;
  activePlan?: DeskActivePlan;
  oldPlan?: DeskOldPlan;
  parkedPlans: DeskHistoryParkedSummary[];
  m1?: Pick<DeskM1Check, 'status' | 'detail' | 'bars'>;
  reference: DeskWatchBrief['reference'];
  chart: DeskChartOverlay;
  /** Populated when the magic button showed the H4 Dual gold plan; omitted on legacy/zone history rows. */
  goldPlan?: DeskHistoryGoldPlan;
};

export type DeskHistoryStage = 'retest' | 'post-trigger' | 'observation' | 'terminal' | 'unavailable';
/** Minimal fields needed to replay the existing rules against freshly loaded closed bars. */
export type DeskHistoryBasis = {
  pricePrecision: number;
  stage: DeskHistoryStage;
  kind?: DeskPlanKind;
  direction?: 'long' | 'short';
  edge?: number;
  setupClosedAt?: number;
  triggerClosedAt?: number;
  target?: number;
  entryLow?: number;
  entryHigh?: number;
  stop?: number;
  reversalStop?: number;
  observationSide?: 'upper' | 'lower';
  barrier?: number;
  oldOutcome?: DeskOutcome | 'cancelled' | 'rejected';
};

export type DeskHistoryRecord = {
  version: typeof DESK_HISTORY_VERSION;
  id: string;
  ordinal: number;
  context: DeskHistoryContext;
  contextKey: string;
  anchorBarTime: number;
  anchorBarCloseAt?: number;
  asOf: number;
  clickedAt: number;
  savedAt: number;
  snapshot: DeskHistorySnapshot;
  basis: DeskHistoryBasis;
};

export type DeskHistorySaveInput = {
  id: string;
  context: DeskHistoryContext;
  anchorBarTime: number;
  anchorBarCloseAt?: number;
  asOf: number;
  clickedAt: number;
  snapshot: DeskHistorySnapshot;
  basis: DeskHistoryBasis;
};

const directionSchema = z.enum(['long', 'short']);
const phaseSchema = z.enum(['unavailable', 'setup', 'retest', 'cancelled', 'structure', 'costs',
  'rejected', 'price', 'context', 'confirmed', 'completed']);
const statusSchema = z.enum(['PASS', 'WAIT', 'REJECT', 'NO-TRADE']);
const outcomeSchema = z.enum(['target', 'stop', 'ambiguous', 'invalidated']);
const kindSchema = z.enum(['breakout-retest', 'reversal']);
const sideSchema = z.enum(['upper', 'lower']);
const finite = z.number().finite();

const candidateSchema = z.object({
  direction: directionSchema,
  entryLow: finite, entryHigh: finite, entryLowText: z.string(), entryHighText: z.string(),
  stop: finite, stopText: z.string(), target: finite, targetText: z.string(),
  grossR: finite, grossRText: z.string(), netR: finite.optional(), netRText: z.string().optional(),
  targetSource: z.string(), riskDistance: finite, rewardDistance: finite, m15RangeAvg: finite,
  riskDistanceText: z.string(), rewardDistanceText: z.string(), m15RangeAvgText: z.string(),
  volatilityText: z.string(),
});

const focusBarrierSchema = z.object({
  price: finite, priceText: z.string(), label: z.string(), distanceText: z.string(),
  volatilityText: z.string().optional(), sourceRef: z.string().optional(),
});
const focusLevelSchema = z.object({
  side: sideSchema, label: z.string(), priceText: z.string(), tone: z.enum(['long', 'short', 'neutral']),
  barrier: focusBarrierSchema.optional(), missing: z.string().optional(), detail: z.string().optional(),
});
const observationSchema = z.object({
  side: sideSchema, role: z.literal('nearest-observation'), edgeText: z.string(), barrierText: z.string(),
  zoneText: z.string(), nextEvent: z.string(), invalidation: z.string(), reviewText: z.string(), noSideText: z.string(),
});
const focusSchema = z.object({
  kind: z.enum(['unavailable', 'confirmed', 'active', 'zones', 'frame', 'frame-context', 'missing-barrier', 'none']),
  title: z.string(), note: z.string().optional(), levels: z.array(focusLevelSchema), plan: candidateSchema.optional(),
  m5Event: z.string().optional(), invalidation: z.string().optional(), reviewText: z.string().optional(),
  observation: observationSchema.optional(),
});

const activePlanSchema = z.object({
  stage: z.enum(['retest', 'evidence', 'price', 'costs', 'context', 'confirmed']),
  kind: kindSchema, kindLabel: z.string(), direction: directionSchema, edgeSide: sideSchema,
  edge: finite, edgeText: z.string(), edgeSourceRef: z.string(), edgeTimeframeSeconds: finite,
  edgeClosedAt: finite, setupClosedAt: finite, triggerClosedAt: finite.optional(),
  barrier: z.object({price: finite, priceText: z.string(), label: z.string(), distanceText: z.string(),
    volatilityText: z.string().optional()}).optional(),
  condition: z.string(), m5Event: z.string(), invalidation: z.string(),
  invalidationLevel: finite.optional(), invalidationLevelText: z.string().optional(),
  reviewAt: finite.optional(), reviewAtText: z.string(), waitingFor: z.array(z.string()),
  candidate: candidateSchema.optional(),
});

const oldPlanSchema = z.object({
  phase: phaseSchema, direction: directionSchema, edgeText: z.string(), edgeSourceRef: z.string().optional(),
  edgeTimeframeSeconds: finite.optional(), edgeClosedAt: finite.optional(), setupClosedAt: finite,
  targetText: z.string().optional(), targetSource: z.string().optional(), triggerClosedAt: finite.optional(),
  outcome: outcomeSchema.optional(), outcomeAt: finite.optional(), endLabel: z.string(), summary: z.string(),
  reason: z.string(),
  history: z.object({entryText: z.string(), slText: z.string(), tp1Text: z.string(), grossR: z.string(),
    netR: z.string().optional(), targetSource: z.string().optional(), note: z.string()}).optional(),
});

const parkedSchema = z.object({
  kind: kindSchema, direction: directionSchema, edge: finite, target: finite,
  setupClosedAt: finite, barClosedAt: finite, suppression: z.enum(['target-before-retest', 'ambiguous-same-bar']),
  reason: z.string(),
});
const m1Schema = z.object({status: z.enum(['clear', 'missing', 'gap', 'suppressed']), detail: z.string(), bars: finite});
const referenceSchema = z.object({
  mode: z.enum(['live', 'replay']), asOf: finite, asOfText: z.string(),
  lastM15: finite.optional(), lastM5: finite.optional(),
  quote: z.object({bid: finite, ask: finite, time: finite, status: z.enum(['live', 'stale', 'closed']).optional(),
    source: z.string().optional()}).optional(),
  expiresAt: finite.optional(), expiresAtText: z.string().optional(),
  expiryLabel: z.string(), expiryShort: z.string(),
});
const chartLineSchema = z.object({
  kind: z.enum(['watch', 'reference', 'entry-zone', 'stop', 'target', 'barrier', 'frame']),
  low: finite, high: finite, label: z.string(), tone: z.enum(['long', 'short', 'neutral']),
  side: sideSchema.optional(), sourceRef: z.string().optional(),
});
const chartSchema = z.object({
  status: statusSchema, title: z.string(), detail: z.string(), reference: z.string(),
  referenceAt: finite, expired: z.boolean(), lines: z.array(chartLineSchema),
});
const goldOptionSchema = z.object({
  id: z.string().min(1).max(64),
  role: z.enum(['main', 'alt']),
  slot: z.enum(['breakout', 'pullback']),
  kind: z.enum(['breakout', 'pullback', 'reversal']),
  label: z.string(),
  side: directionSchema,
  status: z.enum(['ready', 'wait']),
  estimate: z.boolean(),
  riskR: finite,
  entry: finite,
  stop: finite,
  exitKind: z.enum(['trail', 'tp']),
  target: finite.optional(),
  trailAtr: finite.optional(),
  trigger: finite.optional(),
  triggerDir: z.enum(['above', 'below']).optional(),
  condition: z.string(),
  invalidation: z.string(),
  openedAt: finite.optional(),
  sellNote: z.string().optional(),
});
const goldSystemPositionSchema = z.object({
  id: z.string().min(1).max(80),
  slot: z.enum(['breakout', 'pullback']),
  label: z.string(),
  side: directionSchema,
  riskR: finite,
  entry: finite,
  stop: finite,
  exitKind: z.enum(['trail', 'tp']),
  target: finite.optional(),
  trailAtr: finite.optional(),
  openedAt: finite,
});
const goldPlanSchema = z.object({
  strategy: z.literal('h4-dual'),
  state: z.enum(['data', 'wait', 'go', 'open']),
  regime: z.enum(['bull', 'bear-confirmed', 'bear-unconfirmed']).optional(),
  reason: z.string().optional(),
  nextPlanCondition: z.string().optional(),
  main: goldOptionSchema.optional(),
  alt: goldOptionSchema.optional(),
  systemPositions: z.array(goldSystemPositionSchema),
});
const snapshotSchema = z.object({
  status: statusSchema, phase: phaseSchema, terminal: z.boolean(), expired: z.boolean(), usable: z.boolean(),
  headline: z.string(), shortReason: z.string(), nextStep: z.string(), reason: z.string(),
  focus: focusSchema, activePlan: activePlanSchema.optional(), oldPlan: oldPlanSchema.optional(),
  parkedPlans: z.array(parkedSchema), m1: m1Schema.optional(), reference: referenceSchema, chart: chartSchema,
  goldPlan: goldPlanSchema.optional(),
});
const basisSchema = z.object({
  pricePrecision: z.number().int().min(0).max(8), stage: z.enum(['retest', 'post-trigger', 'observation', 'terminal', 'unavailable']),
  kind: kindSchema.optional(), direction: directionSchema.optional(), edge: finite.optional(),
  setupClosedAt: finite.optional(), triggerClosedAt: finite.optional(), target: finite.optional(),
  entryLow: finite.optional(), entryHigh: finite.optional(), stop: finite.optional(), reversalStop: finite.optional(),
  observationSide: sideSchema.optional(), barrier: finite.optional(),
  oldOutcome: z.enum(['target', 'stop', 'ambiguous', 'invalidated', 'cancelled', 'rejected']).optional(),
});
const contextSchema = z.object({
  mode: z.enum(['live', 'replay']), symbol: z.string().min(1).max(24),
  timeframeSeconds: z.number().int().positive().max(604800),
  datasetKey: z.string().min(1).max(240), datasetLabel: z.string().max(160).optional(),
  calendar: z.enum(['utc', 'eightcap']),
});
const recordSchema = z.object({
  version: z.literal(DESK_HISTORY_VERSION), id: z.string().min(1).max(120), ordinal: z.number().int().positive(),
  context: contextSchema, contextKey: z.string().min(1).max(400),
  anchorBarTime: z.number().int().positive(), anchorBarCloseAt: z.number().int().positive().optional(),
  asOf: z.number().int().positive(), clickedAt: z.number().positive(), savedAt: z.number().positive(),
  snapshot: snapshotSchema, basis: basisSchema,
});
export const deskHistoryRecordSchema = recordSchema;

export function deskHistoryContextKey(context: Pick<DeskHistoryContext,
  'mode' | 'symbol' | 'timeframeSeconds' | 'datasetKey' | 'calendar'>) {
  return [context.mode, context.symbol, String(context.timeframeSeconds), context.calendar, context.datasetKey]
    .map(encodeURIComponent).join('|');
}

export function buildDeskHistorySnapshot(brief: DeskWatchBrief): DeskHistorySnapshot {
  return {
    status: brief.status, phase: brief.phase, terminal: brief.terminal, expired: brief.expired, usable: brief.usable,
    headline: brief.headline, shortReason: brief.shortReason, nextStep: brief.nextStep, reason: brief.reason,
    focus: brief.focus,
    ...(brief.activePlan ? {activePlan: brief.activePlan} : {}),
    ...(brief.oldPlan ? {oldPlan: brief.oldPlan} : {}),
    parkedPlans: brief.parkedPlans.map(plan => ({
      kind: plan.kind, direction: plan.direction, edge: plan.edge, target: plan.target,
      setupClosedAt: plan.setupClosedAt, barClosedAt: plan.barClosedAt, suppression: plan.suppression,
      reason: plan.reason,
    })),
    ...(brief.m1 ? {m1: {status: brief.m1.status, detail: brief.m1.detail, bars: brief.m1.bars}} : {}),
    reference: brief.reference,
    chart: brief.chart,
  };
}

export function buildDeskHistoryBasis(brief: DeskWatchBrief, pricePrecision = 2): DeskHistoryBasis {
  const base: DeskHistoryBasis = {pricePrecision, stage: 'unavailable'};
  const ended = brief.terminal || brief.phase === 'cancelled' || brief.phase === 'rejected' || brief.phase === 'completed';
  if (ended) {
    const oldOutcome = brief.oldPlan?.outcome ?? (brief.phase === 'completed' ? 'cancelled'
      : brief.phase === 'rejected' ? 'rejected' : 'cancelled');
    return {...base, stage: 'terminal', oldOutcome};
  }
  const active = brief.activePlan;
  if (active) {
    const common: DeskHistoryBasis = {...base, kind: active.kind, direction: active.direction,
      edge: active.edge, setupClosedAt: active.setupClosedAt};
    if (active.triggerClosedAt !== undefined) {
      return {...common, stage: 'post-trigger', triggerClosedAt: active.triggerClosedAt,
        ...(active.candidate ? {entryLow: active.candidate.entryLow, entryHigh: active.candidate.entryHigh,
          stop: active.candidate.stop, target: active.candidate.target}
          : active.barrier ? {target: active.barrier.price} : {})};
    }
    return {...common, stage: 'retest', ...(active.barrier ? {target: active.barrier.price} : {}),
      ...(active.kind === 'reversal' && active.invalidationLevel !== undefined
        ? {reversalStop: active.invalidationLevel} : {})};
  }
  const observation = brief.focus.kind === 'frame' ? brief.focus.observation : undefined;
  if (observation) {
    const edge = Number(observation.edgeText);
    const barrier = Number(observation.barrierText);
    if (Number.isFinite(edge) && Number.isFinite(barrier))
      return {...base, stage: 'observation', observationSide: observation.side, edge, barrier};
  }
  return base;
}

const fmtGoldPrice = (value: number, precision = 2) =>
  value.toLocaleString('en-US', {minimumFractionDigits: precision, maximumFractionDigits: precision});

function toGoldHistoryOption(opt: MagicEdgePlanOption): DeskHistoryGoldOption {
  const status: 'ready' | 'wait' = opt.status === 'ready' ? 'ready' : 'wait';
  return {
    id: opt.id,
    role: opt.role,
    slot: opt.slot,
    kind: opt.kind,
    label: opt.label,
    side: opt.side,
    status,
    estimate: opt.estimate,
    riskR: opt.riskR,
    entry: opt.entry,
    stop: opt.stop,
    exitKind: opt.exit.kind,
    ...(opt.exit.kind === 'tp' ? {target: opt.exit.target} : {trailAtr: opt.exit.trailAtr}),
    ...(opt.trigger !== undefined ? {trigger: opt.trigger} : {}),
    ...(opt.triggerDir !== undefined ? {triggerDir: opt.triggerDir} : {}),
    condition: opt.condition,
    invalidation: opt.invalidation,
    ...(opt.status === 'ready' && !opt.estimate && opt.openedAt !== undefined ? {openedAt: opt.openedAt} : {}),
    ...(opt.sellNote ? {sellNote: opt.sellNote} : {}),
  };
}

function toGoldHistorySystemPosition(pos: MagicEdgeSystemPosition): DeskHistoryGoldSystemPosition {
  return {
    id: pos.id,
    slot: pos.slot,
    label: pos.label,
    side: pos.side,
    riskR: pos.riskR,
    entry: pos.entry,
    stop: pos.stop,
    exitKind: pos.exit.kind,
    ...(pos.exit.kind === 'tp' ? {target: pos.exit.target} : {trailAtr: pos.exit.trailAtr}),
    openedAt: pos.openedAt,
  };
}

function formatGoldOptionBrief(opt: DeskHistoryGoldOption, precision: number, mode: 'live' | 'replay' = 'live'): string {
  const side = goldLegSideTag(opt, mode);
  const status = goldPracticeStatusLabel(opt, opt.status, mode);
  const about = opt.estimate ? '≈' : '';
  const exit = opt.exitKind === 'tp' && opt.target !== undefined
    ? `ออกที่เป้า${about} ${fmtGoldPrice(opt.target, precision)}`
    : `ออก เลื่อน SL ตาม (${opt.trailAtr ?? 5} ATR · ไม่มีเป้า)`;
  return `${side} (${status}) เข้า${about} ${fmtGoldPrice(opt.entry, precision)} · SL${about} ${fmtGoldPrice(opt.stop, precision)} · ${exit}`;
}

/**
 * Builds a DeskHistory snapshot & basis directly from the H4 Dual gold plan displayed on the card.
 * Keeps main + alt (side, status, entry, SL, exit), system simulated positions, and feed-drop states intact
 * without ever fabricating a fixed TP target on a trailing Buy plan.
 */
export function buildGoldHistoryEntry(
  plan: MagicEdge | undefined,
  chart: Pick<ChartAnalysis, 'mode' | 'asOf' | 'pricePrecision' | 'bidAsk'>,
): {snapshot: DeskHistorySnapshot; basis: DeskHistoryBasis} {
  const precision = chart.pricePrecision ?? 2;
  const asOfText = ictTime(chart.asOf);
  const reference: DeskWatchBrief['reference'] = {
    mode: chart.mode,
    asOf: chart.asOf,
    asOfText,
    ...(chart.bidAsk ? {quote: chart.bidAsk} : {}),
    expiryLabel: 'แผนทอง H4 + D1 ณ ตอนกด',
    expiryShort: 'H4 + D1',
  };
  const basis: DeskHistoryBasis = {pricePrecision: precision, stage: 'unavailable'};

  if (!plan || plan.state === 'data') {
    const reason = plan?.reason ?? 'โหลดแท่ง H4/D1 ไม่ครบ · ยังไม่ตัดสิน';
    const headline = 'พัก · ' + reason;
    const goldPlan: DeskHistoryGoldPlan = {strategy: 'h4-dual', state: 'data', reason, systemPositions: []};
    return {
      basis,
      snapshot: {
        status: 'NO-TRADE',
        phase: 'unavailable',
        terminal: false,
        expired: false,
        usable: false,
        headline,
        shortReason: reason,
        nextStep: 'รอฟีดแท่ง H4/D1 ครบแล้วกดปุ่มวิเศษใหม่',
        reason,
        focus: {kind: 'unavailable', title: headline, note: reason, levels: []},
        parkedPlans: [],
        reference,
        chart: {status: 'NO-TRADE', title: headline, detail: reason, reference: asOfText, referenceAt: chart.asOf, expired: false, lines: []},
        goldPlan,
      },
    };
  }

  const main = plan.main ? toGoldHistoryOption(plan.main) : undefined;
  const alt = plan.alt ? toGoldHistoryOption(plan.alt) : undefined;
  const systemPositions = (plan.systemPositions ?? []).map(toGoldHistorySystemPosition);

  if (!main) {
    const condition = plan.nextPlanCondition ?? 'ทั้ง 2 ช่องมีไม้จำลองของระบบเปิดอยู่ · รอปิดอย่างน้อย 1 ช่องก่อนมีแผนใหม่';
    const headline = 'ยังไม่เปิดไม้ใหม่ · ไม้จำลองของระบบเปิดครบ 2 ช่อง';
    const goldPlan: DeskHistoryGoldPlan = {
      strategy: 'h4-dual',
      state: 'open',
      regime: plan.regime,
      nextPlanCondition: condition,
      systemPositions,
    };
    return {
      basis,
      snapshot: {
        status: 'NO-TRADE',
        phase: 'unavailable',
        terminal: false,
        expired: false,
        usable: true,
        headline,
        shortReason: condition,
        nextStep: 'รอไม้จำลองของระบบอย่างน้อย 1 ช่องปิดก่อน (ไม่ใช่ไม้ที่คุณถือ)',
        reason: condition,
        focus: {kind: 'none', title: headline, note: condition, levels: []},
        parkedPlans: [],
        reference,
        chart: {status: 'NO-TRADE', title: headline, detail: condition, reference: asOfText, referenceAt: chart.asOf, expired: false, lines: []},
        goldPlan,
      },
    };
  }

  const practiceMain = isGoldPractice(main, chart.mode);
  const plainSide = main.side === 'long' ? (main.kind === 'reversal' ? 'Buy กลับตัว' : 'Buy') : 'Sell';
  const about = main.estimate ? '≈' : '';
  const status: DeskBriefStatus = main.status === 'ready' ? 'PASS' : 'WAIT';
  const phase: DeskPhase = main.status === 'ready' ? 'confirmed' : 'setup';
  const dirWord = main.triggerDir === 'below' ? 'ใต้' : 'เหนือ';
  const headline = main.status === 'ready'
    ? (practiceMain
      ? `ซ้อม ${plainSide} ได้ · เข้า${about} ${fmtGoldPrice(main.entry, precision)}`
      : `เข้า ${plainSide} ได้ · เข้า${about} ${fmtGoldPrice(main.entry, precision)}`)
    : `${practiceMain ? 'ซ้อมรอ' : 'รอ'} ${plainSide} · แท่ง 4 ชม. ปิด${dirWord} ${fmtGoldPrice(main.trigger ?? main.entry, precision)}`;
  const mainBrief = 'หลัก: ' + formatGoldOptionBrief(main, precision, chart.mode);
  const altBrief = alt ? ' · สำรอง: ' + formatGoldOptionBrief(alt, precision, chart.mode) : '';
  const detailSummary = mainBrief + altBrief;
  const shortReason = `แผนทอง H4 สองแผนคู่ · หลัก ${main.label} (${main.riskR}R)` + (alt ? ` · สำรอง ${alt.label} (${alt.riskR}R)` : '');
  const tone: 'long' | 'short' = main.side;
  const lines: DeskChartLine[] = [
    {kind: 'entry-zone', low: main.entry, high: main.entry, label: `เข้า${about} ${fmtGoldPrice(main.entry, precision)}`, tone},
    {kind: 'stop', low: main.stop, high: main.stop, label: `SL${about} ${fmtGoldPrice(main.stop, precision)}`, tone},
    ...(main.exitKind === 'tp' && main.target !== undefined
      ? [{kind: 'target' as const, low: main.target, high: main.target, label: `ออกที่เป้า${about} ${fmtGoldPrice(main.target, precision)}`, tone}]
      : []),
  ];
  const goldPlan: DeskHistoryGoldPlan = {
    strategy: 'h4-dual',
    state: main.status === 'ready' ? 'go' : 'wait',
    regime: plan.regime,
    main,
    ...(alt ? {alt} : {}),
    systemPositions,
  };
  return {
    basis,
    snapshot: {
      status,
      phase,
      terminal: false,
      expired: false,
      usable: true,
      headline,
      shortReason,
      nextStep: main.condition,
      reason: main.invalidation,
      focus: {kind: main.status === 'ready' ? 'confirmed' : 'active', title: headline, note: detailSummary, levels: []},
      parkedPlans: [],
      reference,
      chart: {status, title: headline, detail: detailSummary, reference: asOfText, referenceAt: chart.asOf, expired: false, lines},
      goldPlan,
    },
  };
}

/** Validate stored rows one by one. Corrupted or older rows are skipped instead of crashing the button. */
export function parseDeskHistoryStore(value: unknown): {records: DeskHistoryRecord[]; skipped: number; valid: boolean} {
  if (value === undefined || value === null) return {records: [], skipped: 0, valid: true};
  if (!Array.isArray(value)) return {records: [], skipped: 1, valid: false};
  const byId = new Map<string, DeskHistoryRecord>();
  let skipped = 0;
  for (const raw of value) {
    const parsed = deskHistoryRecordSchema.safeParse(raw);
    if (!parsed.success) { skipped++; continue; }
    const record = parsed.data as unknown as DeskHistoryRecord;
    if (record.contextKey !== deskHistoryContextKey(record.context)) { skipped++; continue; }
    const existing = byId.get(record.id);
    if (!existing || record.savedAt >= existing.savedAt) byId.set(record.id, record);
  }
  return {records: sortDeskHistory([...byId.values()]), skipped, valid: true};
}

export function sortDeskHistory(records: readonly DeskHistoryRecord[]) {
  return [...records].sort((left, right) => right.ordinal - left.ordinal || right.savedAt - left.savedAt);
}

/** Add or replace one click record (same id), never replace an earlier click, and enforce the per-context cap. */
export function mergeDeskHistory(existing: readonly DeskHistoryRecord[], incoming: readonly DeskHistoryRecord[],
  limit = DESK_HISTORY_LIMIT) {
  const byId = new Map<string, DeskHistoryRecord>();
  for (const record of [...existing, ...incoming]) {
    const prior = byId.get(record.id);
    if (!prior || record.savedAt >= prior.savedAt) byId.set(record.id, record);
  }
  return sortDeskHistory([...byId.values()]).slice(0, limit);
}

/** Build one click record against the latest stored rows and merge it under the per-context cap. */
export function appendDeskHistoryRecord(existing: readonly DeskHistoryRecord[], inputRecord: DeskHistorySaveInput,
  savedAt: number, limit = DESK_HISTORY_LIMIT): {record: DeskHistoryRecord; records: DeskHistoryRecord[]} {
  const contextKey = deskHistoryContextKey(inputRecord.context);
  const current = existing.find(record => record.id === inputRecord.id);
  const ordinal = current?.ordinal ?? (existing.reduce((max, record) => Math.max(max, record.ordinal), 0) + 1);
  const record: DeskHistoryRecord = {
    version: DESK_HISTORY_VERSION, id: inputRecord.id, ordinal, context: inputRecord.context, contextKey,
    anchorBarTime: inputRecord.anchorBarTime,
    ...(inputRecord.anchorBarCloseAt !== undefined ? {anchorBarCloseAt: inputRecord.anchorBarCloseAt} : {}),
    asOf: inputRecord.asOf, clickedAt: inputRecord.clickedAt, savedAt,
    snapshot: inputRecord.snapshot, basis: inputRecord.basis,
  };
  return {record, records: mergeDeskHistory(existing, [record], limit)};
}

/** How a saved press is shown: a practice-only gold plan never wears a pass or wait colour. */
export type DeskHistoryDisplayStatus = DeskBriefStatus | 'PRACTICE';
export const deskHistoryStatusText = (status: DeskHistoryDisplayStatus) => status === 'PRACTICE' ? 'ซ้อม' : status;
export type DeskHistoryPinData = {
  id: string;
  ordinal: number;
  anchorTime: number;
  status: DeskHistoryDisplayStatus;
};
export type DeskHistoryOverlayData = {
  id: string;
  anchorTime: number;
  status: DeskHistoryDisplayStatus;
  title: string;
  lines: DeskChartLine[];
};

export type DeskHistoryFollowUpState = 'none' | 'unconfirmed' | 'touched' | 'confirmed' | 'target' | 'stop' |
  'ambiguous' | 'invalidated' | 'cancelled' | 'observed' | 'terminal' | 'unavailable';
export type DeskHistoryFollowUpEvent = {
  kind: 'touch' | 'confirm' | 'target' | 'stop' | 'ambiguous' | 'invalidate' | 'cancel' | 'barrier';
  at: number;
  barTime?: number;
  text: string;
};
export type DeskHistoryFollowUp = {
  state: DeskHistoryFollowUpState;
  summary: string;
  terminal: boolean;
  events: DeskHistoryFollowUpEvent[];
  cutoff: number;
  basis: 'closed-bars';
};
export type DeskHistoryPriceBar = {time: number; open: number; high: number; low: number; close: number};
export type DeskHistoryFollowUpInput = {
  bars: readonly DeskHistoryPriceBar[];
  timeframeSeconds: number;
  cutoff: number;
  calendar?: CandleCalendar;
  auxM5?: readonly DeskHistoryPriceBar[];
  auxM15?: readonly DeskHistoryPriceBar[];
};
type ClosedBar = DeskHistoryPriceBar & {closedAt: number};

const M5 = 300;
const M15 = 900;
const ictClock = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const ictTime = (value: number) => ictClock.format(value * 1000) + ' ICT';
const fixedTo = (value: number, precision: number) => Number(value.toFixed(precision));
const priceText = (value: number, precision: number) => value.toFixed(precision);

function closedBars(bars: readonly DeskHistoryPriceBar[], seconds: number, cutoff: number,
  calendar: CandleCalendar): ClosedBar[] {
  const byTime = new Map<number, ClosedBar>();
  for (const bar of bars) {
    let window: {open: number; close: number};
    try { window = analysisPeriodWindow(bar.time, seconds, calendar); } catch { continue; }
    if (window.open !== bar.time || window.close > cutoff + 0.001) continue;
    if (![bar.time, bar.open, bar.high, bar.low, bar.close].every(Number.isFinite)) continue;
    byTime.set(bar.time, {...bar, closedAt: window.close});
  }
  return [...byTime.values()].sort((left, right) => left.time - right.time);
}

function derivedBars(bars: readonly ClosedBar[], baseSeconds: number, seconds: number, cutoff: number,
  calendar: CandleCalendar): ClosedBar[] | undefined {
  if (seconds < baseSeconds || seconds % baseSeconds !== 0) return undefined;
  if (seconds === baseSeconds) return [...bars];
  return aggregateDeskBars(bars, baseSeconds, seconds, cutoff, calendar)
    .map(bar => ({...bar, closedAt: analysisPeriodWindow(bar.time, seconds, calendar).close}));
}

type Frames = {m5?: ClosedBar[]; m15?: ClosedBar[]};
function resolveFrames(record: DeskHistoryRecord, input: DeskHistoryFollowUpInput, closed: ClosedBar[],
  cutoff: number, calendar: CandleCalendar): Frames {
  const tf = input.timeframeSeconds;
  let m5: ClosedBar[] | undefined;
  let m15: ClosedBar[] | undefined;
  if (input.auxM5 !== undefined) m5 = closedBars(input.auxM5, M5, cutoff, calendar);
  else if (tf === M5) m5 = [...closed];
  else if (tf < M5 && M5 % tf === 0) m5 = derivedBars(closed, tf, M5, cutoff, calendar);
  if (input.auxM15 !== undefined) m15 = closedBars(input.auxM15, M15, cutoff, calendar);
  else if (tf === M15) m15 = [...closed];
  else if (tf < M15 && M15 % tf === 0) m15 = derivedBars(closed, tf, M15, cutoff, calendar);
  else if (m5 && M15 % M5 === 0) m15 = derivedBars(m5, M5, M15, cutoff, calendar);
  return {m5, m15};
}

const after = (bars: readonly ClosedBar[] | undefined, asOf: number) =>
  (bars ?? []).filter(bar => bar.closedAt > asOf + 0.001);
/** The whole OHLC window of this bar is at or after the snapshot clock. */
const provableAfter = (bar: ClosedBar, asOf: number) => bar.time >= asOf;
/** Opened before the snapshot clock and closed after it: high/low could be from before the snapshot. */
const spansSnapshot = (bar: ClosedBar, asOf: number) => bar.time < asOf && bar.closedAt > asOf + 0.001;
/** Bars that can prove post-snapshot high/low evidence; sub-bars win over a spanning aggregate. */
function postEvidenceBars(m5After: readonly ClosedBar[], m15After: readonly ClosedBar[],
  observed: readonly ClosedBar[], hasM5: boolean, hasM15: boolean): ClosedBar[] {
  if (hasM5 && m5After.length) return [...m5After];
  if (hasM15 && m15After.length) return [...m15After];
  if (hasM5 || hasM15) return [];
  return [...observed];
}

/** Summarise only evidence from closed bars after the saved click cutoff. It never creates a live plan or a fill. */
export function evaluateDeskHistoryFollowUp(record: DeskHistoryRecord,
  input: DeskHistoryFollowUpInput): DeskHistoryFollowUp {
  const basis = record.basis;
  const cutoff = input.cutoff;
  const follow = (state: DeskHistoryFollowUpState, summary: string,
    extra: {terminal?: boolean; events?: DeskHistoryFollowUpEvent[]} = {}): DeskHistoryFollowUp => ({
    state, summary, terminal: extra.terminal ?? false, events: extra.events ?? [], cutoff, basis: 'closed-bars',
  });
  if (record.snapshot.goldPlan) {
    return follow('unavailable', 'ผล ณ ตอนกดเป็นแผนทอง H4 สองแผนคู่ · ติดตามผลต่อใน Paper Trade หรือกดปุ่มวิเศษใหม่');
  }
  if (basis.stage === 'terminal') {
    return follow('terminal', 'ผล ณ ตอนกดเป็นแผนที่จบแล้ว · ' + record.snapshot.shortReason +
      ' · ประวัติคงผลเดิมและไม่ชุบแผนกลับมา', {terminal: true});
  }
  if (basis.stage === 'unavailable') {
    return follow('unavailable', 'ภาพ ณ ตอนกดไม่มีแผนหรือโซนที่ต้องติดตามต่อ');
  }
  if (!(cutoff > 0) || cutoff + 0.001 < record.asOf) {
    return follow('none', 'ยังไม่ถึงเวลาอ้างอิงของผลนี้ในข้อมูลปัจจุบัน');
  }
  const calendar = input.calendar ?? 'eightcap';
  const precision = basis.pricePrecision;
  const closed = closedBars(input.bars, input.timeframeSeconds, cutoff, calendar);
  const observed = closed.filter(bar => bar.closedAt > record.asOf + 0.001);
  const {m5, m15} = resolveFrames(record, input, closed, cutoff, calendar);
  const m5After = after(m5, record.asOf);
  const m15After = after(m15, record.asOf);
  if (!observed.length && !m5After.length && !m15After.length) {
    return follow('none', 'ยังไม่มีแท่งปิดหลังเวลากดในข้อมูลที่โหลด');
  }
  if (basis.stage === 'observation') return evaluateObservation(record, observed, m15After, m15 !== undefined,
    follow, precision);
  if (basis.stage === 'retest') return evaluateRetest(record, observed, m5, m15, m5After, m15After, follow, precision);
  return evaluatePostTrigger(record, observed, m5, m15, m5After, m15After, follow, precision);
}

type FollowFn = (state: DeskHistoryFollowUpState, summary: string,
  extra?: {terminal?: boolean; events?: DeskHistoryFollowUpEvent[]}) => DeskHistoryFollowUp;

function crossed(direction: 'long' | 'short', price: number, edge: number, precision: number) {
  return direction === 'long' ? fixedTo(price, precision) > fixedTo(edge, precision)
    : fixedTo(price, precision) < fixedTo(edge, precision);
}
function hitsTarget(bar: DeskHistoryPriceBar, direction: 'long' | 'short', target: number, precision: number) {
  return direction === 'long' ? fixedTo(bar.high, precision) >= fixedTo(target, precision)
    : fixedTo(bar.low, precision) <= fixedTo(target, precision);
}
function hitsStop(bar: DeskHistoryPriceBar, direction: 'long' | 'short', stop: number | undefined, precision: number) {
  if (stop === undefined) return false;
  return direction === 'long' ? fixedTo(bar.low, precision) <= fixedTo(stop, precision)
    : fixedTo(bar.high, precision) >= fixedTo(stop, precision);
}
function touches(bar: DeskHistoryPriceBar, price: number, precision: number) {
  return fixedTo(bar.low, precision) <= fixedTo(price, precision) &&
    fixedTo(bar.high, precision) >= fixedTo(price, precision);
}

function evaluateObservation(record: DeskHistoryRecord, observed: ClosedBar[], m15After: ClosedBar[],
  hasM15: boolean, follow: FollowFn, precision: number): DeskHistoryFollowUp {
  const basis = record.basis;
  const side = basis.observationSide;
  const edge = basis.edge;
  const barrier = basis.barrier;
  if (!side || edge === undefined || barrier === undefined) return follow('unavailable', 'ภาพ ณ ตอนกดไม่มีระดับสังเกตที่ตรวจได้');
  const edgeText = priceText(edge, precision), barrierText = priceText(barrier, precision);
  const upper = side === 'upper';
  const asOf = record.asOf;
  if (hasM15) {
    let tested = false;
    let spanning = false;
    const events: DeskHistoryFollowUpEvent[] = [];
    for (const bar of m15After) {
      const provable = provableAfter(bar, asOf);
      if (spansSnapshot(bar, asOf)) spanning = true;
      // High/low touch evidence is only provable when the whole candle opened at
      // or after the snapshot clock. Close-based events below happen at bar close.
      const touchedZone = provable && (upper ? fixedTo(bar.high, precision) >= fixedTo(edge, precision) &&
          fixedTo(bar.low, precision) <= fixedTo(barrier, precision)
        : fixedTo(bar.low, precision) <= fixedTo(edge, precision) &&
          fixedTo(bar.high, precision) >= fixedTo(barrier, precision));
      const crossedBarrier = upper ? fixedTo(bar.close, precision) > fixedTo(barrier, precision)
        : fixedTo(bar.close, precision) < fixedTo(barrier, precision);
      const closedBack = upper ? fixedTo(bar.close, precision) < fixedTo(edge, precision)
        : fixedTo(bar.close, precision) > fixedTo(edge, precision);
      if (touchedZone) tested = true;
      if (crossedBarrier) {
        events.push({kind: 'barrier', at: bar.closedAt, barTime: bar.time,
          text: 'M15 ปิด' + (upper ? 'เหนือ' : 'ใต้') + ' ' + barrierText + ' เมื่อ ' + ictTime(bar.closedAt) +
            ' · เข้าเงื่อนไขเฝ้าต่อ ไม่ใช่สัญญาณเข้า'});
      }
      if (tested && closedBack) {
        events.unshift({kind: 'invalidate', at: bar.closedAt, barTime: bar.time,
          text: 'M15 ปิดกลับ' + (upper ? 'ใต้' : 'เหนือ') + ' ' + edgeText + ' เมื่อ ' + ictTime(bar.closedAt) +
            ' · ยกเลิกการเฝ้าโซนนี้'});
        return follow('invalidated', events[0].text + ' · ไม่มีหลักฐาน fill', {terminal: true, events});
      }
    }
    if (events.length) {
      const event = events[events.length - 1];
      return follow('observed', event.text + ' · ยังไม่ใช่จุดเข้าและไม่มีการยืนยันแผน', {events});
    }
    if (tested) {
      return follow('touched', 'ราคาเข้าโซนสังเกต ' + priceText(upper ? edge : barrier, precision) + '–' +
        priceText(upper ? barrier : edge, precision) + ' หลังเวลากด · ยังไม่ปิดพ้นแนวกั้น ' + barrierText, {events});
    }
    if (spanning) {
      return follow('unconfirmed', 'มีแท่งปิดที่คร่อมเวลาอ้างอิง แต่ไม่มีแท่งปิดเริ่มหลังเวลาอ้างอิงที่พิสูจน์การแตะโซนหรือปิดพ้นแนวกั้น ' +
        barrierText + ' ได้ · ยังยืนยันไม่ได้', {events});
    }
  } else {
    const touch = observed.filter(bar => provableAfter(bar, asOf)).find(bar => touches(bar, edge, precision));
    if (touch) {
      return follow('touched', 'ราคาแตะแนว ' + edgeText + ' เมื่อ ' + ictTime(touch.closedAt) +
        ' · ยังยืนยันเงื่อนไข M15 ไม่ได้เพราะไม่มีแท่ง M15 ปิดในข้อมูลที่โหลด',
        {events: [{kind: 'touch', at: touch.closedAt, barTime: touch.time, text: 'แตะแนว ' + edgeText}]});
    }
    if (observed.some(bar => spansSnapshot(bar, asOf))) {
      return follow('unconfirmed', 'มีแท่งปิดที่คร่อมเวลาอ้างอิง แต่ไม่มีแท่งปิดเริ่มหลังเวลาอ้างอิงให้ยืนยันการแตะแนว ' +
        edgeText + ' หรือปิดพ้นแนวกั้น ' + barrierText + ' · ยังยืนยันไม่ได้');
    }
    return follow('unconfirmed', 'มีแท่งปิดหลังเวลากด แต่ไม่มีแท่ง M15 ให้ยืนยันเงื่อนไขจุดสังเกต · ยังยืนยันไม่ได้');
  }
  if (observed.length) {
    return follow('unconfirmed', 'มีแท่งปิดหลังเวลากด แต่ยังไม่มีแท่ง M15 ให้ยืนยันการแตะหรือปิดพ้นแนวกั้น ' +
      barrierText + ' · ยังยืนยันไม่ได้');
  }
  return follow('none', 'ยังไม่พบเหตุการณ์หลังเวลากดในแท่งปิดที่โหลด');
}

type RuleEvent = {at: number; terminal: boolean; state: DeskHistoryFollowUpState; summary: string;
  event: DeskHistoryFollowUpEvent};
function ruleEvent(at: number, kind: DeskHistoryFollowUpEvent['kind'], text: string, terminal: boolean,
  state: DeskHistoryFollowUpState, barTime?: number): RuleEvent {
  return {at, terminal, state, summary: text + ' · ' + ictTime(at), event: {kind, at, ...(barTime !== undefined ? {barTime} : {}), text}};
}

function terminalFromPost(barsM5: ClosedBar[] | undefined, barsM15: ClosedBar[] | undefined, observed: ClosedBar[],
  triggerClosedAt: number, asOf: number, direction: 'long' | 'short', edge: number, stop: number | undefined, target: number,
  precision: number): RuleEvent | undefined {
  const edgeText = priceText(edge, precision), targetText = priceText(target, precision);
  const stopText = stop !== undefined ? priceText(stop, precision) : '—';
  // Outcomes only continue after the snapshot clock; a bar closing at or before
  // it belongs to the picture already shown when the button was pressed.
  const afterTime = Math.max(triggerClosedAt, asOf);
  if (barsM5 && stop !== undefined) {
    let m5Event: RuleEvent | undefined;
    for (const bar of barsM5.filter(item => item.closedAt > afterTime + 0.001)) {
      const provable = provableAfter(bar, asOf);
      const hitTarget = provable && hitsTarget(bar, direction, target, precision);
      const hitStop = provable && hitsStop(bar, direction, stop, precision);
      if (hitTarget && hitStop) m5Event = ruleEvent(bar.closedAt, 'ambiguous',
        'หลัง M5 ยืนยันมีแท่งแตะทั้ง TP1 ' + targetText + ' และ SL ' + stopText +
        ' ในแท่งเดียวกัน · ลำดับราคาไม่ชัด จึงไม่สรุปผล (ไม่มีหลักฐาน fill)', true, 'ambiguous', bar.time);
      else if (hitTarget) m5Event = ruleEvent(bar.closedAt, 'target',
        'ถึง TP1 ' + targetText + ' หลัง M5 ยืนยันแล้ว · ไม่มีหลักฐาน fill หรือกำไร', true, 'target', bar.time);
      else if (hitStop) m5Event = ruleEvent(bar.closedAt, 'stop',
        'แตะ SL ' + stopText + ' หลัง M5 ยืนยันแล้ว · ไม่มีหลักฐาน fill หรือขาดทุน', true, 'stop', bar.time);
      else if (!crossed(direction, bar.close, edge, precision)) m5Event = ruleEvent(bar.closedAt, 'invalidate',
        'M5 ปิดกลับผ่านขอบ ' + edgeText + ' หลังยืนยันแล้ว · แผนเสียโครงสร้างและไม่มีหลักฐาน fill', true, 'invalidated', bar.time);
      if (m5Event) break;
    }
    const invalidM15 = barsM15?.find(bar => bar.closedAt > afterTime + 0.001 &&
      !crossed(direction, bar.close, edge, precision));
    const m15Event = invalidM15 ? ruleEvent(invalidM15.closedAt, 'invalidate',
      'M15 ปิดกลับผ่านขอบ ' + edgeText + ' หลัง M5 ยืนยันแล้ว · แผนเสียโครงสร้างและไม่มีหลักฐาน fill', true, 'invalidated', invalidM15.time) : undefined;
    if (m5Event && m15Event && (m15Event.at < m5Event.at ||
        (m15Event.at === m5Event.at && m5Event.state === 'invalidated'))) return m15Event;
    return m5Event ?? m15Event;
  }
  const basisBars = barsM5 ?? barsM15;
  if (basisBars) {
    for (const bar of basisBars.filter(item => item.closedAt > afterTime + 0.001)) {
      const provable = provableAfter(bar, asOf);
      const hitTarget = provable && hitsTarget(bar, direction, target, precision);
      const hitStop = provable && hitsStop(bar, direction, stop, precision);
      if (hitTarget && hitStop) return ruleEvent(bar.closedAt, 'ambiguous',
        'หลังยืนยันมีแท่งแตะทั้ง TP1 ' + targetText + ' และ SL ' + stopText +
        ' ในแท่งเดียวกัน · ลำดับราคาไม่ชัด จึงไม่สรุปผล (ไม่มีหลักฐาน fill)', true, 'ambiguous', bar.time);
      if (hitTarget) return ruleEvent(bar.closedAt, 'target',
        'ถึง TP1 ' + targetText + ' หลังยืนยันแล้ว · ไม่มีหลักฐาน fill หรือกำไร', true, 'target', bar.time);
      if (hitStop) return ruleEvent(bar.closedAt, 'stop',
        'แตะ SL ' + stopText + ' หลังยืนยันแล้ว · ไม่มีหลักฐาน fill หรือขาดทุน', true, 'stop', bar.time);
      if (!crossed(direction, bar.close, edge, precision)) return ruleEvent(bar.closedAt, 'invalidate',
        'M15 ปิดกลับผ่านขอบ ' + edgeText +
        ' หลังยืนยันแล้ว · แผนเสียโครงสร้างและไม่มีหลักฐาน fill', true, 'invalidated', bar.time);
    }
    return undefined;
  }
  // Higher-timeframe chart only: detect price touches, never claim an intra-bar order or close rule that needs M5/M15.
  for (const bar of observed) {
    if (!provableAfter(bar, asOf)) continue;
    const hitTarget = hitsTarget(bar, direction, target, precision);
    const hitStop = hitsStop(bar, direction, stop, precision);
    if (hitTarget && hitStop) return ruleEvent(bar.closedAt, 'ambiguous',
      'แท่งปิดหลังยืนยันแตะทั้ง TP1 ' + targetText + ' และ SL ' + stopText + ' · ลำดับราคาไม่ชัด (ไม่มีหลักฐาน fill)',
      true, 'ambiguous', bar.time);
    if (hitTarget) return ruleEvent(bar.closedAt, 'target',
      'แท่งปิดหลังยืนยันแตะ TP1 ' + targetText + ' · ไม่มีหลักฐาน fill หรือกำไร', true, 'target', bar.time);
    if (hitStop) return ruleEvent(bar.closedAt, 'stop',
      'แท่งปิดหลังยืนยันแตะ SL ' + stopText + ' · ไม่มีหลักฐาน fill หรือขาดทุน', true, 'stop', bar.time);
  }
  return undefined;
}

function evaluateRetest(record: DeskHistoryRecord, observed: ClosedBar[], m5: ClosedBar[] | undefined,
  m15: ClosedBar[] | undefined, m5After: ClosedBar[], m15After: ClosedBar[], follow: FollowFn,
  precision: number): DeskHistoryFollowUp {
  const basis = record.basis;
  const direction = basis.direction, edge = basis.edge, target = basis.target, kind = basis.kind;
  if (!direction || edge === undefined || target === undefined) {
    return follow('unconfirmed', 'ภาพ ณ ตอนกดไม่ครบพอจะติดตามเงื่อนไขแผนนี้ · ยังยืนยันไม่ได้');
  }
  const long = direction === 'long';
  const edgeText = priceText(edge, precision), targetText = priceText(target, precision);
  const reversalStop = basis.reversalStop;
  const touchedEdge = (bar: DeskHistoryPriceBar) => touches(bar, edge, precision);
  const asOf = record.asOf;
  // When M5 bars are present, replay the existing pre-trigger / trigger / post-trigger sequence.
  if (m5) {
    const triggerBar = m5After.filter(bar => provableAfter(bar, asOf)).find(touchedEdge);
    const preEvents: {at: number; priority: number; state: 'cancelled'; kind: DeskHistoryFollowUpEvent['kind'];
      text: string; barTime?: number}[] = [];
    for (const bar of m5After) {
      if (triggerBar && bar.closedAt >= triggerBar.closedAt) continue;
      const provable = provableAfter(bar, asOf);
      const hitTarget = provable && hitsTarget(bar, direction, target, precision);
      const hitRevStop = provable && hitsStop(bar, direction, reversalStop, precision);
      if (!crossed(direction, bar.close, edge, precision))
        preEvents.push({at: bar.closedAt, priority: 0, state: 'cancelled', kind: 'cancel',
          text: 'M5 ปิดกลับที่หรือผ่านขอบ ' + edgeText + ' ก่อนยืนยัน · แผนถูกยกเลิก (ไม่มีหลักฐาน fill)', barTime: bar.time});
      else if (hitTarget && hitRevStop)
        preEvents.push({at: bar.closedAt, priority: 2, state: 'cancelled', kind: 'cancel',
          text: 'M5 แตะทั้ง TP1 ' + targetText + ' และจุดผิดทาง ' + priceText(reversalStop!, precision) +
            ' ในแท่งเดียวก่อนยืนยัน · ลำดับราคาไม่ชัด จึงไม่ได้เข้าแผน', barTime: bar.time});
      else if (hitTarget)
        preEvents.push({at: bar.closedAt, priority: 2, state: 'cancelled', kind: 'cancel',
          text: 'ราคาไปถึง TP1 ' + targetText + ' ก่อน M5 ยืนยัน จึงไม่ได้เข้าแผน (ไม่มีหลักฐาน fill)', barTime: bar.time});
      else if (hitRevStop)
        preEvents.push({at: bar.closedAt, priority: 3, state: 'cancelled', kind: 'cancel',
          text: 'ราคาแตะจุดผิดทาง ' + priceText(reversalStop!, precision) + ' ก่อน M5 ยืนยัน จึงไม่ได้เข้าแผน', barTime: bar.time});
    }
    if (triggerBar) {
      if (!crossed(direction, triggerBar.close, edge, precision))
        preEvents.push({at: triggerBar.closedAt, priority: 0, state: 'cancelled', kind: 'cancel',
          text: 'M5 ปิดกลับที่หรือผ่านขอบ ' + edgeText + ' · แผนถูกยกเลิก', barTime: triggerBar.time});
      if (kind === 'reversal' && hitsStop(triggerBar, direction, reversalStop, precision))
        preEvents.push({at: triggerBar.closedAt, priority: 1, state: 'cancelled', kind: 'cancel',
          text: 'แท่ง M5 แตะจุดผิดทาง ' + priceText(reversalStop!, precision) +
            ' ก่อนปิดยืนยัน · โครงสร้างกลับตัวเสียก่อน จึงไม่ได้เข้าแผน', barTime: triggerBar.time});
    }
    for (const bar of m15After) {
      if (triggerBar && bar.closedAt > triggerBar.closedAt + 0.001) continue;
      if (!crossed(direction, bar.close, edge, precision))
        preEvents.push({at: bar.closedAt, priority: 1, state: 'cancelled', kind: 'cancel',
          text: 'M15 ปิดกลับผ่านขอบ ' + edgeText + ' ก่อนยืนยัน · แผนถูกยกเลิก (ไม่มีหลักฐาน fill)', barTime: bar.time});
    }
    preEvents.sort((left, right) => left.at - right.at || left.priority - right.priority);
    if (preEvents.length) {
      const first = preEvents[0];
      const event: DeskHistoryFollowUpEvent = {kind: first.kind, at: first.at, ...(first.barTime !== undefined ? {barTime: first.barTime} : {}), text: first.text};
      return follow(first.state, first.text + ' · ' + ictTime(first.at), {terminal: true, events: [event]});
    }
    if (!triggerBar) {
      const touchBar = observed.filter(bar => provableAfter(bar, asOf)).find(touchedEdge);
      if (touchBar) {
        return follow('touched', 'ราคาแตะแนว ' + edgeText + ' เมื่อ ' + ictTime(touchBar.closedAt) +
          ' · ยังไม่ยืนยันเงื่อนไข M5 ปิดหลังแตะขอบ',
          {events: [{kind: 'touch', at: touchBar.closedAt, barTime: touchBar.time, text: 'แตะแนว ' + edgeText}]});
      }
      const evidence = postEvidenceBars(m5After, m15After, observed, true, m15 !== undefined);
      if (evidence.some(bar => spansSnapshot(bar, asOf))) {
        return follow('unconfirmed', 'มีแท่งปิดที่คร่อมเวลาอ้างอิง แต่ไม่มีแท่งปิดเริ่มหลังเวลาอ้างอิงที่พิสูจน์การแตะแนว ' +
          edgeText + ' หรือเงื่อนไขยกเลิกหลังเวลากด · ยังยืนยันไม่ได้');
      }
      return follow('none', 'ยังไม่พบการแตะแนว ' + edgeText + ' หรือเงื่อนไขยกเลิกหลังเวลากด');
    }
    const settlement = fixedTo(triggerBar.close, precision);
    const entryLow = Math.min(fixedTo(edge, precision), settlement);
    const entryHigh = Math.max(fixedTo(edge, precision), settlement);
    const stop = kind === 'reversal' ? reversalStop : (long ? fixedTo(triggerBar.low, precision) : fixedTo(triggerBar.high, precision));
    if (stop === undefined || (long ? stop >= entryLow : stop <= entryHigh)) {
      return follow('unconfirmed', 'M5 ปิดยืนยันเงื่อนไขที่ ' + ictTime(triggerBar.closedAt) +
        ' แต่ยังไม่มี SL นอกโซน/TP1 ครบ จึงยังไม่สร้างแผน',
        {events: [{kind: 'confirm', at: triggerBar.closedAt, barTime: triggerBar.time, text: 'ยืนยันเงื่อนไข M5'}]});
    }
    if (hitsTarget(triggerBar, direction, target, precision)) {
      const text = 'แท่งยืนยัน M5 แตะ TP1 ' + targetText + ' ในแท่งเดียวกัน · ลำดับราคาไม่ชัด และไม่มีหลักฐาน fill';
      return follow('ambiguous', text + ' · ' + ictTime(triggerBar.closedAt), {terminal: true,
        events: [{kind: 'ambiguous', at: triggerBar.closedAt, barTime: triggerBar.time, text}]});
    }
    const terminal = terminalFromPost(m5, m15, observed, triggerBar.closedAt, asOf, direction, edge, stop, target, precision);
    if (terminal) return follow(terminal.state, terminal.summary, {terminal: true, events: [terminal.event]});
    const entryText = priceText(entryLow, precision) + '–' + priceText(entryHigh, precision);
    const confirmEvent: DeskHistoryFollowUpEvent = {kind: 'confirm', at: triggerBar.closedAt, barTime: triggerBar.time,
      text: 'M5 ปิดยืนยันที่ ' + ictTime(triggerBar.closedAt) + ' · Entry ' + entryText + ' · SL ' +
        priceText(stop, precision) + ' · TP1 ' + targetText};
    return follow('confirmed', 'ยืนยันเงื่อนไข M5 ที่ ' + ictTime(triggerBar.closedAt) + ' · โซน ' + entryText +
      ' · SL ' + priceText(stop, precision) + ' · TP1 ' + targetText +
      ' · ยังไม่พบการแตะ TP1 หรือ SL หลังยืนยัน (ไม่มีหลักฐาน fill)', {events: [confirmEvent]});
  }
  // No M5 in loaded data: use M15 closes for existing structure/evaluation rules, but never invent an M5 trigger.
  if (m15 !== undefined) {
    const invalidBar = m15After.find(bar => !crossed(direction, bar.close, edge, precision));
    const touchedBar = observed.filter(bar => provableAfter(bar, asOf)).find(touchedEdge);
    if (invalidBar) {
      const text = 'M15 ปิดกลับผ่านขอบ ' + edgeText + ' หลังเวลากด · แผนสิ้นสุดตามกฎเดิม (ไม่มีหลักฐาน fill)';
      return follow('cancelled', text + ' · ' + ictTime(invalidBar.closedAt), {terminal: true,
        events: [{kind: 'cancel', at: invalidBar.closedAt, barTime: invalidBar.time, text}]});
    }
    if (touchedBar) {
      const hitTarget = hitsTarget(touchedBar, direction, target, precision);
      return follow('touched', 'ราคาแตะแนว ' + edgeText + ' เมื่อ ' + ictTime(touchedBar.closedAt) +
        (hitTarget ? ' และแตะ TP1 ' + targetText : '') +
        ' · ยังยืนยันเงื่อนไข M5 ไม่ได้เพราะไม่มีแท่ง M5 ปิดในข้อมูลที่โหลด',
        {events: [{kind: 'touch', at: touchedBar.closedAt, barTime: touchedBar.time,
          text: 'แตะแนว ' + edgeText + (hitTarget ? ' และแตะ TP1 ' + targetText : '')}]});
    }
    if (m15After.some(bar => spansSnapshot(bar, asOf)) || observed.some(bar => spansSnapshot(bar, asOf))) {
      return follow('unconfirmed', 'มีแท่งปิดที่คร่อมเวลาอ้างอิง แต่ไม่มีแท่งย่อยที่พิสูจน์การแตะแนว ' + edgeText +
        ' หลังเวลาอ้างอิง · ยังยืนยันไม่ได้');
    }
    return follow('unconfirmed', 'มีแท่ง M15 ปิดหลังเวลากด แต่ไม่มีแท่ง M5 ให้ยืนยันเงื่อนไข · ยังยืนยันไม่ได้');
  }
  // Higher-timeframe chart only: report a touch without claiming confirmation or invalidation rules.
  const touchBar = observed.filter(bar => provableAfter(bar, asOf)).find(touchedEdge);
  if (touchBar) {
    const hitTarget = hitsTarget(touchBar, direction, target, precision);
    return follow('touched', 'ราคาแตะแนว ' + edgeText + ' เมื่อ ' + ictTime(touchBar.closedAt) +
      (hitTarget ? ' และแตะ TP1 ' + targetText : '') +
      ' · ยังยืนยันเงื่อนไข M5/M15 ไม่ได้จากแท่งระดับนี้',
      {events: [{kind: 'touch', at: touchBar.closedAt, barTime: touchBar.time,
        text: 'แตะแนว ' + edgeText + (hitTarget ? ' และแตะ TP1 ' + targetText : '')}]});
  }
  if (observed.some(bar => spansSnapshot(bar, asOf))) {
    return follow('unconfirmed', 'มีแท่งปิดที่คร่อมเวลาอ้างอิง แต่ไม่มีแท่งย่อยที่พิสูจน์การแตะแนว ' + edgeText +
      ' หลังเวลาอ้างอิง · ยังยืนยันไม่ได้');
  }
  return follow('unconfirmed', 'มีแท่งปิดหลังเวลากด แต่ไม่มีแท่ง M5/M15 ให้ยืนยันเงื่อนไข · ยังยืนยันไม่ได้');
}

function evaluatePostTrigger(record: DeskHistoryRecord, observed: ClosedBar[], m5: ClosedBar[] | undefined,
  m15: ClosedBar[] | undefined, m5After: ClosedBar[], m15After: ClosedBar[], follow: FollowFn,
  precision: number): DeskHistoryFollowUp {
  const basis = record.basis;
  const direction = basis.direction, edge = basis.edge, target = basis.target, stop = basis.stop;
  if (!direction || edge === undefined || target === undefined) {
    return follow('unconfirmed', 'ภาพ ณ ตอนกดไม่ครบพอจะติดตามระดับแผนนี้ · ยังยืนยันไม่ได้');
  }
  const triggerClosedAt = basis.triggerClosedAt ?? record.asOf;
  const asOf = record.asOf;
  if (stop === undefined) {
    const evidence = m5After.length ? m5After : m15After.length ? m15After : observed;
    const targetBar = evidence.find(bar => provableAfter(bar, asOf) && hitsTarget(bar, direction, target, precision));
    if (targetBar) {
      const text = 'แตะแนวกั้น/TP1 ' + priceText(target, precision) + ' หลังยืนยัน · ยังไม่มีแผน Entry/SL ครบ จึงไม่สรุปผลแผน';
      return follow('observed', text + ' · ' + ictTime(targetBar.closedAt), {events: [{kind: 'target', at: targetBar.closedAt, barTime: targetBar.time, text}]});
    }
    if (evidence.some(bar => spansSnapshot(bar, asOf))) {
      return follow('unconfirmed', 'มีแท่งปิดที่คร่อมเวลาอ้างอิง แต่ไม่มีแท่งปิดเริ่มหลังเวลาอ้างอิงที่พิสูจน์การแตะแนวกั้น/TP1 ' +
        priceText(target, precision) + ' หลังเวลาอ้างอิง · ยังยืนยันไม่ได้');
    }
    return follow('unconfirmed', 'ยังไม่มี SL/Entry ครบในภาพ ณ ตอนกด จึงติดตามได้เพียงการแตะแนวกั้น ไม่สรุปผลแผน');
  }
  const terminal = terminalFromPost(m5, m15, observed, triggerClosedAt, asOf, direction, edge, stop, target, precision);
  if (terminal) return follow(terminal.state, terminal.summary, {terminal: true, events: [terminal.event]});
  const evidence = postEvidenceBars(m5After, m15After, observed, m5 !== undefined, m15 !== undefined);
  if (evidence.some(bar => spansSnapshot(bar, asOf))) {
    return follow('unconfirmed', 'มีแท่งปิดที่คร่อมเวลาอ้างอิง แต่ไม่มีแท่งปิดเริ่มหลังเวลาอ้างอิงที่พิสูจน์การแตะ TP1 ' +
      priceText(target, precision) + ' หรือ SL ' + priceText(stop, precision) + ' หลังเวลาอ้างอิง · ยังยืนยันไม่ได้');
  }
  const hasFrame = m5 !== undefined || m15 !== undefined;
  if (!hasFrame) {
    return follow('unconfirmed', 'มีแท่งปิดหลังเวลากดแต่ไม่มีแท่ง M5/M15 ให้ตรวจเงื่อนไขปิดกลับ · ยังยืนยันผลไม่ได้');
  }
  return follow('none', 'ยังไม่พบการแตะ TP1 ' + priceText(target, precision) + ' หรือ SL ' +
    priceText(stop, precision) + ' หลังเวลากดในแท่งปิด M5/M15 ที่โหลด');
}
