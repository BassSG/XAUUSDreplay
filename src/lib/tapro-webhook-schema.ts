export const taproWebhookSchema = 'tapro.signal.v1' as const;

export type TaproEventKind = 'WAIT' | 'LIVE' | 'TP' | 'SL';

export type TaproWebhookOrder = {
  runId: string;
  username: string;
  symbol: string;
  tradeType: string;
  orderType: string;
  model: string;
  entry: number;
  sl: number;
  tp1: number;
  tpMost: number | null;
  plannedRR: number | null;
  realizedR: number | null;
  entryStatus: string;
  exitStatus: string;
  outcome: string;
  phase: string;
  createdAt: string;
  entryTriggeredAt: string | null;
  exitTriggeredAt: string | null;
  updatedAt: string | null;
};

export type TaproWebhookEvent = {
  schema: typeof taproWebhookSchema;
  eventId: string;
  kind: TaproEventKind;
  order: TaproWebhookOrder;
  at: string;
  source?: string;
};

/** TAPro's sheet timestamps are Bangkok wall-clock values without an offset. */
export function parseTaproTime(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(value.trim());
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6] ?? 0)) / 1000 - 7 * 3600;
}

export function parseTaproAt(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/(?:Z|[+-]\d{2}:?\d{2})$/.test(trimmed)) {
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed / 1000 : null;
  }
  return parseTaproTime(trimmed);
}

export function taproEventKindFromOrder(order: Pick<TaproWebhookOrder, 'entryStatus' | 'exitStatus' | 'outcome' | 'phase'>): TaproEventKind | null {
  const outcome = order.outcome.trim().toUpperCase();
  const exit = order.exitStatus.trim().toUpperCase();
  const entry = order.entryStatus.trim().toUpperCase();
  const phase = order.phase.trim().toUpperCase();
  if (outcome === 'WIN' || exit === 'TP1') return 'TP';
  if (outcome === 'LOSS' || exit === 'SL') return 'SL';
  if (['NO_TRADE', 'CANCELLED', 'NOT_FILLED_MISSED'].includes(outcome) || ['EXPIRED', 'CANCELLED'].includes(exit)) return null;
  if (entry === 'TRIGGERED') return 'LIVE';
  if (entry === 'ACTIVE' || phase === 'WAITING' || outcome === 'OPEN' || entry === '') return 'WAIT';
  return null;
}

const kinds = new Set<TaproEventKind>(['WAIT', 'LIVE', 'TP', 'SL']);
const timestampFields = ['createdAt', 'entryTriggeredAt', 'exitTriggeredAt', 'updatedAt'] as const;

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export type TaproEventValidation = { ok: true; event: TaproWebhookEvent } | { ok: false; error: string };

export function parseTaproWebhookEvent(value: unknown): TaproEventValidation {
  if (!value || typeof value !== 'object') return {ok: false, error: 'event ต้องเป็น object'};
  const input = value as Record<string, any>;
  if (input.schema !== taproWebhookSchema) return {ok: false, error: 'schema ต้องเป็น ' + taproWebhookSchema};
  const eventId = text(input.eventId);
  if (eventId.length < 8 || eventId.length > 200) return {ok: false, error: 'eventId ต้องยาว 8-200 ตัวอักษร'};
  const kind = text(input.kind).toUpperCase() as TaproEventKind;
  if (!kinds.has(kind)) return {ok: false, error: 'kind ต้องเป็น WAIT, LIVE, TP หรือ SL'};
  const at = text(input.at);
  if (parseTaproAt(at) === null) return {ok: false, error: 'at ต้องเป็นเวลา Bangkok หรือ ISO ที่มี timezone'};
  const raw = input.order;
  if (!raw || typeof raw !== 'object') return {ok: false, error: 'order ต้องเป็น object'};
  const order = raw as Record<string, any>;
  const runId = text(order.runId), username = text(order.username), symbol = text(order.symbol);
  if (!runId || !username) return {ok: false, error: 'order.runId และ order.username จำเป็น'};
  if (!symbol.toUpperCase().replaceAll(' ', '').includes('XAU')) return {ok: false, error: 'order.symbol ต้องเป็น XAU/USD'};
  const entry = numberOrNull(order.entry), sl = numberOrNull(order.sl), tp1 = numberOrNull(order.tp1);
  if (!entry || !sl || !tp1 || entry <= 0 || sl <= 0 || tp1 <= 0) return {ok: false, error: 'order.entry, order.sl และ order.tp1 ต้องเป็นราคาบวก'};
  const normalized: TaproWebhookOrder = {
    runId, username, symbol, tradeType: text(order.tradeType), orderType: text(order.orderType), model: text(order.model),
    entry, sl, tp1, tpMost: numberOrNull(order.tpMost), plannedRR: numberOrNull(order.plannedRR), realizedR: numberOrNull(order.realizedR),
    entryStatus: text(order.entryStatus), exitStatus: text(order.exitStatus), outcome: text(order.outcome), phase: text(order.phase),
    createdAt: text(order.createdAt), entryTriggeredAt: text(order.entryTriggeredAt) || null,
    exitTriggeredAt: text(order.exitTriggeredAt) || null, updatedAt: text(order.updatedAt) || null,
  };
  if (parseTaproTime(normalized.createdAt) === null) return {ok: false, error: 'order.createdAt ต้องเป็นเวลา Bangkok'};
  for (const field of timestampFields) {
    const rawValue = normalized[field];
    if (rawValue && parseTaproTime(rawValue) === null) return {ok: false, error: 'order.' + field + ' ต้องเป็นเวลา Bangkok'};
  }
  const derived = taproEventKindFromOrder(normalized);
  if (!derived || derived !== kind) return {ok: false, error: 'kind ไม่ตรงกับสถานะ order (คาด ' + (derived ?? 'ไม่มี event') + ')'};
  return {ok: true, event: {schema: taproWebhookSchema, eventId, kind, order: normalized, at, source: text(input.source) || undefined}};
}
