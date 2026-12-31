import type {PineDrawing} from '../components/replay-chart';
import type {CandleCalendar} from './engine';
import {candleWindow} from './live-market.ts';
import {
  parseTaproAt,
  parseTaproTime,
  taproEventKindFromOrder,
  type TaproEventKind,
  type TaproWebhookEvent,
  type TaproWebhookOrder,
} from './tapro-webhook-schema.ts';

// The TAPro Android/PWA order logs, newest source first for duplicate ties.
const taproSheets = [
  {id: '1GcQT90K9jgmAlNfCEw_MOH-n7JtFQI1nJdkBLxp2RbA', gid: '1572858063'}, // TAPRO_4
  {id: '1NVf5g1HBmUIybdd9EBuiTbZOUzrbc4-BCS_T87yCFzA', gid: '1380388935'}, // TAPRO_3
] as const;
// Both logs expose this column order. Limit each sheet before downloading.
const taproQuery = 'select A,B,C,D,E,F,H,I,J,K,N,AI,AJ,AK,AL,AM,AN,AP,AZ,BA,BC,BD,R order by C desc limit 100';
export const taproEventsPath = '/api/tapro-events';
export const taproStreamPath = '/api/tapro-events/stream';
export const taproWebhookPath = '/api/tapro-webhook';

export type TaproOrder = {
  runId: string;
  username: string;
  model: string;
  symbol: string;
  tradeType: string;
  createdAt: number;
  entry: number | null;
  sl: number | null;
  tp: number | null;
  tpMost: number | null;
  entryStatus: string;
  exitStatus: string;
  outcome: string;
  phase: string;
  realizedR: number | null;
  entryTriggeredAt: number | null;
  exitTriggeredAt: number | null;
  pendingExpiresAt: number | null;
  updatedAt: number | null;
  orderType: string;
  plannedRR: number | null;
  netRR: number | null;
  side: 'BUY' | 'SELL' | '';
};
export type TaproTerminalTimeBasis = 'source-exit-triggered-at' | 'updated-at-estimate' | 'scheduled-expiry-estimate';
export type TaproActiveOrder = TaproOrder & {state: 'WAIT' | 'LIVE'; terminalTimeBasis?: TaproTerminalTimeBasis};
export type TaproClosedOrder = TaproOrder & {state: 'TP' | 'SL'; exitAt: number};

export {parseTaproTime, taproEventKindFromOrder};
export type {TaproEventKind, TaproWebhookEvent, TaproWebhookOrder};

/** Close time of the last base candle actually revealed to Replay/Live. */
export function replayTaproCutoff(time: number | undefined, seconds: number, calendar: CandleCalendar = 'eightcap'): number {
  if (time === undefined || !Number.isFinite(time) || time <= 0 || !Number.isFinite(seconds) || seconds <= 0) return 0;
  return candleWindow(time, seconds, calendar).close;
}

function csvRows(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], value = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (c === ',' && !quoted) { row.push(value); value = ''; }
    else if ((c === '\n' || c === '\r') && !quoted) {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(value);
      if (row.some(cell => cell.trim())) rows.push(row);
      row = []; value = '';
    } else value += c;
  }
  if (value || row.length) { row.push(value); if (row.some(cell => cell.trim())) rows.push(row); }
  return rows;
}

export function parseTaproCsv(text: string): TaproOrder[] {
  const rows = csvRows(text);
  const headers = (rows.shift() ?? []).map(value => value.replace(/^\uFEFF/, '').trim());
  if (!headers.includes('Run ID') || !headers.includes('CreatedAt')) throw Error('โครงสร้าง TAProSignalLog ไม่ตรง');
  return rows.map(row => {
    const value = (name: string) => row[headers.indexOf(name)]?.trim() ?? '';
    const numeric = (name: string) => {
      const raw = value(name).replaceAll(',', '');
      return raw === '' || !Number.isFinite(Number(raw)) ? null : Number(raw);
    };
    const entry = numeric('Entry'), sl = numeric('SL'), tp = numeric('TP1'), tpMost = numeric('TPMost');
    return {
      runId: value('Run ID'), username: value('Username'), model: value('Model'), symbol: value('Symbol'),
      tradeType: value('Trade Type'), createdAt: parseTaproTime(value('CreatedAt')) ?? 0,
      entry, sl, tp, tpMost,
      entryStatus: value('Entry Status'), exitStatus: value('Exit Status'), outcome: value('Outcome'),
      phase: value('Phase') || value('Plan State'),
      realizedR: numeric('Realized R'),
      entryTriggeredAt: parseTaproTime(value('Entry TriggeredAt')),
      exitTriggeredAt: parseTaproTime(value('Exit TriggeredAt')),
      pendingExpiresAt: parseTaproTime(value('Pending ExpiresAt') || value('Pending Expires At')),
      updatedAt: parseTaproTime(value('UpdatedAt')),
      orderType: value('Order Type'), plannedRR: numeric('Planned RR'), netRR: numeric('Net Planned RR'),
      side: entry !== null && tp !== null ? (tp > entry ? 'BUY' : tp < entry ? 'SELL' : '') : entry !== null && sl !== null ? (sl < entry ? 'BUY' : sl > entry ? 'SELL' : '') : '',
    };
  });
}

export type TaproSheetName = 'TAPRO_4' | 'TAPRO_3';

type TaproSheetState = {
  cache: Map<TaproSheetName, TaproOrder[]>;
  failed: Set<TaproSheetName>;
  latestSettled: Map<TaproSheetName, number>;
  latestSuccessful: Map<TaproSheetName, number>;
};

type TaproSheetRefresh = TaproSheetState & {
  onUpdate: (orders: TaproOrder[], warnings: TaproSheetName[]) => void;
};

const sheetNames: readonly TaproSheetName[] = ['TAPRO_4', 'TAPRO_3'];
let nextSheetRefresh = 0;

export function getTaproSheetSnapshot({cache, failed}: TaproSheetState) {
  const orders = new Map<string, TaproOrder>();
  for (const name of sheetNames) {
    for (const order of cache.get(name) ?? []) {
      if (!order.runId) continue;
      const key = orderKey(order);
      const current = orders.get(key);
      // Iteration starts with TAPRO_4, so equal timestamps keep that row.
      if (!current || (order.updatedAt ?? 0) > (current.updatedAt ?? 0)) orders.set(key, order);
    }
  }
  return {
    orders: [...orders.values()].sort((a, b) => b.createdAt - a.createdAt),
    warnings: sheetNames.filter(name => failed.has(name)),
  };
}

export async function loadTaproSheetOrders(
  cacheBucket: number,
  request: typeof fetch = fetch,
  refresh?: TaproSheetRefresh,
): Promise<TaproOrder[]> {
  const state: TaproSheetState = refresh ?? {cache: new Map(), failed: new Set(), latestSettled: new Map(), latestSuccessful: new Map()};
  const {cache, failed, latestSettled, latestSuccessful} = state;
  const generation = ++nextSheetRefresh;
  const results = await Promise.allSettled(taproSheets.map(async ({id, gid}, index) => {
    const name = sheetNames[index];
    let rows: TaproOrder[] | undefined;
    try {
      const query = new URLSearchParams({tqx: 'out:csv', gid, headers: '1', tq: taproQuery, _: String(cacheBucket)});
      const response = await request(`https://docs.google.com/spreadsheets/d/${id}/gviz/tq?${query}`, {
        cache: 'no-store', signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw Error('TAPro ' + response.status);
      rows = parseTaproCsv(await response.text());
    } finally {
      const newest = generation > (latestSettled.get(name) ?? 0);
      if (newest) {
        latestSettled.set(name, generation);
        if (rows) failed.delete(name);
        else failed.add(name);
      }

      // Successful snapshots and warning status advance independently.
      const completedRows = rows;
      const acceptRows = completedRows !== undefined && generation > (latestSuccessful.get(name) ?? 0);
      if (acceptRows) {
        cache.set(name, completedRows);
        latestSuccessful.set(name, generation);
      }
      if (refresh && (newest || acceptRows)) {
        const {orders, warnings} = getTaproSheetSnapshot(state);
        refresh.onUpdate(orders, warnings);
      }
    }
  }));
  const first = results[0];
  if (!refresh && cache.size === 0 && first.status === 'rejected') throw first.reason;
  return getTaproSheetSnapshot(state).orders;
}

export function taproPendingTerminalTime(order: TaproOrder): {at: number; basis: TaproTerminalTimeBasis} | null {
  if (order.exitTriggeredAt !== null) return {at: order.exitTriggeredAt, basis: 'source-exit-triggered-at'};
  // UpdatedAt is only a proxy when TAPro provides no event-time. Pending Expires At
  // is a scheduled deadline, not proof that a later cancellation happened then.
  if (order.updatedAt !== null) return {at: order.updatedAt, basis: 'updated-at-estimate'};
  if (order.pendingExpiresAt !== null) return {at: order.pendingExpiresAt, basis: 'scheduled-expiry-estimate'};
  return null;
}

function stateAt(order: TaproOrder, asOf: number): {state: 'WAIT' | 'LIVE'; terminalTimeBasis?: TaproTerminalTimeBasis} | null {
  if (!order.createdAt || order.createdAt > asOf) return null;
  const outcome = order.outcome.trim().toUpperCase();
  const exit = order.exitStatus.trim().toUpperCase();
  const pendingTerminal = ['NO_TRADE', 'CANCELLED', 'NOT_FILLED_MISSED'].includes(outcome) ||
    ['MISSED', 'EXPIRED', 'CANCELLED'].includes(exit);
  if (pendingTerminal) {
    const terminal = taproPendingTerminalTime(order);
    if (!terminal || terminal.at <= asOf) return null;
    // MISSED/NO_TRADE is a pending signal that never filled; never project it as LIVE.
    return {state: 'WAIT', terminalTimeBasis: terminal.basis};
  }
  const kind = taproEventKindFromOrder(order);
  if (kind === null) return null;
  if (kind === 'TP' || kind === 'SL') {
    // A closed row can arrive without Exit TriggeredAt. UpdatedAt is the only
    // remaining source time; without either, never project the closed row as
    // an open WAIT box for the rest of the chart.
    const terminalAt = order.exitTriggeredAt ?? order.updatedAt;
    if (terminalAt === null || terminalAt <= asOf) return null;
    return {
      state: order.entryTriggeredAt !== null && order.entryTriggeredAt <= asOf ? 'LIVE' : 'WAIT',
      terminalTimeBasis: order.exitTriggeredAt === null ? 'updated-at-estimate' : undefined,
    };
  }
  if (kind === 'LIVE') return {state: order.entryTriggeredAt === null || order.entryTriggeredAt <= asOf ? 'LIVE' : 'WAIT'};
  if (kind === 'WAIT') return {state: 'WAIT'};
  return null;
}

export function activeTaproOrders(orders: TaproOrder[], asOf: number, max = 8): TaproActiveOrder[] {
  return orders
    .map(order => ({order, projection: stateAt(order, asOf)}))
    .filter((row): row is {order: TaproOrder; projection: {state: 'WAIT' | 'LIVE'; terminalTimeBasis?: TaproTerminalTimeBasis}} => Boolean(row.projection))
    .filter(row => row.order.symbol.replaceAll(' ', '').toUpperCase().includes('XAU'))
    .sort((a, b) => b.order.createdAt - a.order.createdAt)
    .slice(0, max)
    .map(row => ({...row.order, state: row.projection.state, terminalTimeBasis: row.projection.terminalTimeBasis}));
}

export function closedTaproOrders(orders: TaproOrder[], asOf: number, max = 6): TaproClosedOrder[] {
  return orders
    .map(order => ({order, kind: taproEventKindFromOrder(order)}))
    .filter((row): row is {order: TaproOrder; kind: 'TP' | 'SL'} => row.kind === 'TP' || row.kind === 'SL')
    .filter(row => row.order.exitTriggeredAt !== null && row.order.exitTriggeredAt <= asOf && row.order.exitTriggeredAt >= asOf - 3 * 86400)
    .filter(row => row.order.symbol.replaceAll(' ', '').toUpperCase().includes('XAU'))
    .sort((a, b) => (b.order.exitTriggeredAt ?? 0) - (a.order.exitTriggeredAt ?? 0))
    .slice(0, max)
    .map(row => ({...row.order, state: row.kind, exitAt: row.order.exitTriggeredAt!}));
}

function price(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : value.toFixed(2);
}
function modelName(order: TaproOrder): string {
  const raw = (order.model || order.username || 'TAPro').split('/').at(-1) ?? 'TAPro';
  return raw.length > 24 ? raw.slice(0, 23) + '…' : raw;
}
function eventOrder(event: TaproWebhookEvent): TaproOrder {
  const order = event.order;
  return {
    runId: order.runId, username: order.username, model: order.model, symbol: order.symbol, tradeType: order.tradeType,
    createdAt: parseTaproTime(order.createdAt) ?? 0, entry: order.entry, sl: order.sl, tp: order.tp1, tpMost: order.tpMost,
    entryStatus: order.entryStatus, exitStatus: order.exitStatus, outcome: order.outcome, phase: order.phase,
    realizedR: order.realizedR, entryTriggeredAt: order.entryTriggeredAt ? parseTaproTime(order.entryTriggeredAt) : null,
    exitTriggeredAt: order.exitTriggeredAt ? parseTaproTime(order.exitTriggeredAt) : null,
    pendingExpiresAt: null, updatedAt: order.updatedAt ? parseTaproTime(order.updatedAt) : null,
    orderType: order.orderType, plannedRR: order.plannedRR, netRR: null,
    side: order.tp1 > order.entry ? 'BUY' : order.tp1 < order.entry ? 'SELL' : '',
  };
}

export function orderKey(order: Pick<TaproOrder, 'runId' | 'username'>): string {
  return JSON.stringify([order.runId, order.username]);
}

export function taproOrderDesignation(order: Pick<TaproOrder, 'side' | 'orderType'>): string {
  const side = order.side;
  const type = order.orderType.trim().toUpperCase();
  if (!side) return type || 'SIGNAL';
  return type.split(/\s+/).includes(side) ? type : [side, type].filter(Boolean).join(' ') || 'SIGNAL';
}

/** Snapshot first, then apply only events newer than the snapshot's UpdatedAt. */
export function mergeTaproOrders(snapshot: TaproOrder[], events: TaproWebhookEvent[], asOf = Number.POSITIVE_INFINITY): TaproOrder[] {
  const map = new Map(snapshot.map(order => [orderKey(order), order]));
  const sorted = events
    .filter(event => {
      if (!Number.isFinite(asOf)) return true;
      const at = parseTaproAt(event.at);
      return at !== null && at <= asOf;
    })
    .sort((a, b) => (parseTaproAt(a.at) ?? 0) - (parseTaproAt(b.at) ?? 0));
  for (const event of sorted) {
    const next = eventOrder(event);
    const at = parseTaproAt(event.at) ?? next.updatedAt ?? 0;
    const current = map.get(orderKey(next));
    if (!current || at >= (current.updatedAt ?? 0)) map.set(orderKey(next), next);
  }
  return [...map.values()];
}

const taproEntryColor = '#60a5fa';
const taproSlColor = '#ef4444';
const taproTpColor = '#22c55e';

/** The trade zones run this many bars past the newest revealed candle. */
export const taproZoneRightBars = 5;

/**
 * Draw a TAPro order as a trade ticket: a red risk zone, a green reward zone,
 * a blue entry line and colour-coded price tags. The zones and the entry line
 * stop five bars after the newest candle so the ticket stays readable next to
 * the price instead of ending on top of it. The strip above the chart carries
 * the full text, so the chart can stay readable at any zoom level.
 */
export function taproDrawings(orders: TaproOrder[], asOf: number, seconds: number, max = 8): PineDrawing[] {
  if (!asOf || !seconds) return [];
  const drawings: PineDrawing[] = [];
  for (const order of activeTaproOrders(orders, asOf, max)) {
    if (order.entry === null || order.sl === null || order.tp === null) continue;
    if (![order.entry, order.sl, order.tp].every(Number.isFinite)) continue;
    const top = Math.max(order.entry, order.sl, order.tp);
    const bottom = Math.min(order.entry, order.sl, order.tp);
    if (top <= bottom) continue;
    const wait = order.state === 'WAIT';
    const left = (order.state === 'LIVE' ? order.entryTriggeredAt ?? order.createdAt : order.createdAt) * 1000;
    const right = (Math.max(asOf, order.createdAt + seconds) + seconds * taproZoneRightBars) * 1000;
    const drawingKey = encodeURIComponent(orderKey(order));
    const common = {indicatorId: 'webhook-tapro', indicatorName: 'TAPro Signal', builtinId: 'webhook', overlay: true, xloc: 'bar_time'};
    const addZone = (suffix: string, first: number, second: number, color: string) => {
      const zoneTop = Math.max(first, second), zoneBottom = Math.min(first, second);
      if (zoneTop <= zoneBottom) return;
      drawings.push({
        ...common, id: 'webhook-' + drawingKey + '-' + suffix, kind: 'box', left, right, top: zoneTop, bottom: zoneBottom,
        bgcolor: color + (wait ? '24' : '2E'), border_color: color + (wait ? 'E6' : 'FF'),
        border_width: wait ? 1.5 : 2, border_style: wait ? 'style_dotted' : 'style_solid',
      });
    };
    addZone('sl-box', order.entry, order.sl, taproSlColor);
    addZone('tp-box', order.entry, order.tp, taproTpColor);
    drawings.push({
      ...common, id: 'webhook-' + drawingKey + '-entry', kind: 'line', x1: left, x2: right,
      y1: order.entry, y2: order.entry, color: taproEntryColor, width: wait ? 2.5 : 3,
      style: wait ? 'style_dashed' : 'style_solid',
    });
    const addLevel = (suffix: string, y: number, color: string, text: string) => {
      drawings.push({
        ...common, id: 'webhook-' + drawingKey + '-' + suffix, kind: 'label', x: right, y,
        style: 'style_label_left', color, textcolor: '#ffffff', size: 'small', text,
      });
    };
    addLevel('tp-label', order.tp, taproTpColor, 'TP ' + price(order.tp));
    addLevel('sl-label', order.sl, taproSlColor, 'SL ' + price(order.sl));
    addLevel('entry-label', order.entry, taproEntryColor, 'ENTRY ' + price(order.entry));
  }
  for (const order of closedTaproOrders(orders, asOf)) {
    const tp = order.state === 'TP';
    const y = tp ? order.tp : order.sl;
    if (y === null || !Number.isFinite(y)) continue;
    const drawingKey = encodeURIComponent(orderKey(order));
    drawings.push({
      id: 'webhook-' + drawingKey + '-closed', kind: 'label', indicatorId: 'webhook-tapro', indicatorName: 'TAPro Signal', builtinId: 'webhook',
      overlay: true, x: order.exitAt * 1000, xloc: 'bar_time', y, style: tp ? 'style_label_up' : 'style_label_down',
      color: tp ? taproTpColor : taproSlColor, textcolor: '#ffffff', size: 'small',
      text: `${order.state} · ${order.side || 'SIGNAL'}`,
    });
  }
  return drawings;
}
