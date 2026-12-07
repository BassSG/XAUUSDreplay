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

// TAPro Signal stores its order log in this public Google Sheet. The app reads
// the same TAProSignalLog gid as the TAPro Android/PWA app; Google's gviz CSV
// endpoint allows browser CORS. Live status changes arrive through the app's
// own /api/tapro-webhook receiver, not from this sheet poll.
export const taproSheetId = '1jG-yyEs6PrRH1TK8VjQ4setEscwXC0cwAUCVghh3DZk';
export const taproLogGid = '42397460';
export const taproEndpoint = `https://docs.google.com/spreadsheets/d/${taproSheetId}/gviz/tq?tqx=out:csv&gid=${taproLogGid}` +
  '&tq=select%20A,B,C,D,E,F,H,I,J,K,N,AI,AJ,AK,AL,AM,AN,AP,AZ,BA,BC,BD,R%20order%20by%20C%20desc%20limit%20100';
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
export type TaproActiveOrder = TaproOrder & {state: 'WAIT' | 'LIVE'};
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
  if (!headers.includes('Run ID') || !headers.includes('CreatedAt')) throw Error('เนเธเธฃเธเธชเธฃเนเธฒเธ TAProSignalLog เนเธกเนเธ•เธฃเธ');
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
      pendingExpiresAt: parseTaproTime(value('Pending Expires At')),
      updatedAt: parseTaproTime(value('UpdatedAt')),
      orderType: value('Order Type'), plannedRR: numeric('Planned RR'), netRR: numeric('Net Planned RR'),
      side: entry !== null && tp !== null ? (tp > entry ? 'BUY' : tp < entry ? 'SELL' : '') : entry !== null && sl !== null ? (sl < entry ? 'BUY' : sl > entry ? 'SELL' : '') : '',
    };
  });
}

function stateAt(order: TaproOrder, asOf: number): 'WAIT' | 'LIVE' | null {
  if (!order.createdAt || order.createdAt > asOf) return null;
  const kind = taproEventKindFromOrder(order);
  if (kind === null) {
    const outcome = order.outcome.trim().toUpperCase();
    const exit = order.exitStatus.trim().toUpperCase();
    const pendingTerminal = ['CANCELLED', 'NOT_FILLED_MISSED'].includes(outcome) || ['EXPIRED', 'CANCELLED'].includes(exit);
    if (!pendingTerminal) return null;
    const terminalAt = order.pendingExpiresAt ?? order.updatedAt;
    if (terminalAt === null || terminalAt <= asOf) return null;
    return order.entryTriggeredAt !== null && order.entryTriggeredAt <= asOf ? 'LIVE' : 'WAIT';
  }
  if (kind === 'TP' || kind === 'SL') {
    if (order.exitTriggeredAt !== null && order.exitTriggeredAt <= asOf) return null;
    return order.entryTriggeredAt !== null && order.entryTriggeredAt <= asOf ? 'LIVE' : 'WAIT';
  }
  if (kind === 'LIVE') return order.entryTriggeredAt === null || order.entryTriggeredAt <= asOf ? 'LIVE' : 'WAIT';
  if (kind === 'WAIT') return 'WAIT';
  return null;
}

export function activeTaproOrders(orders: TaproOrder[], asOf: number, max = 8): TaproActiveOrder[] {
  return orders
    .map(order => ({order, state: stateAt(order, asOf)}))
    .filter((row): row is {order: TaproOrder; state: 'WAIT' | 'LIVE'} => Boolean(row.state))
    .filter(row => row.order.symbol.replaceAll(' ', '').toUpperCase().includes('XAU'))
    .sort((a, b) => b.order.createdAt - a.order.createdAt)
    .slice(0, max)
    .map(row => ({...row.order, state: row.state}));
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
  return value === null || !Number.isFinite(value) ? 'โ€”' : value.toFixed(2);
}
function modelName(order: TaproOrder): string {
  const raw = (order.model || order.username || 'TAPro').split('/').at(-1) ?? 'TAPro';
  return raw.length > 24 ? raw.slice(0, 23) + 'โ€ฆ' : raw;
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

export function taproDrawings(orders: TaproOrder[], asOf: number, seconds: number, max = 8): PineDrawing[] {
  if (!asOf || !seconds) return [];
  const drawings: PineDrawing[] = [];
  for (const order of activeTaproOrders(orders, asOf, max)) {
    if (order.entry === null || order.sl === null || order.tp === null) continue;
    if (![order.entry, order.sl, order.tp].every(Number.isFinite)) continue;
    const top = Math.max(order.entry, order.sl, order.tp);
    const bottom = Math.min(order.entry, order.sl, order.tp);
    if (top <= bottom) continue;
    const color = order.state === 'WAIT' ? '#eab308' : order.side === 'BUY' ? '#22c55e' : '#ef4444';
    const type = order.orderType.trim().toUpperCase();
    const designation = [order.side, type].filter(Boolean).join(' ');
    const lines = [
      `${order.state} · ${designation || 'SIGNAL'}`,
      `Entry ${price(order.entry)} · SL ${price(order.sl)} · TP ${price(order.tp)}`,
    ];
    const left = (order.state === 'LIVE' ? order.entryTriggeredAt ?? order.createdAt : order.createdAt) * 1000;
    const right = Math.max(asOf, order.createdAt + seconds) * 1000;
    const drawingKey = encodeURIComponent(orderKey(order));
    drawings.push({
      id: 'webhook-' + drawingKey + '-box', kind: 'box', indicatorId: 'webhook-tapro', indicatorName: 'TAPro Signal', builtinId: 'webhook',
      overlay: true, xloc: 'bar_time', left, right, top, bottom, text: lines.join('\n'),
      bgcolor: color + '14', border_color: color + 'CC', border_width: 2,
      border_style: order.state === 'WAIT' ? 'style_dashed' : 'style_solid',
      text_color: '#f8fafc', text_size: 'normal', text_halign: 'right', text_valign: 'top',
    });
    drawings.push({
      id: 'webhook-' + drawingKey + '-entry', kind: 'line', indicatorId: 'webhook-tapro', indicatorName: 'TAPro Signal', builtinId: 'webhook',
      overlay: true, xloc: 'bar_time', x1: left, x2: right, y1: order.entry, y2: order.entry,
      color, width: 2, style: 'style_dashed',
    });
  }
  for (const order of closedTaproOrders(orders, asOf)) {
    const tp = order.state === 'TP';
    const y = tp ? order.tp : order.sl;
    if (y === null || !Number.isFinite(y)) continue;
    const drawingKey = encodeURIComponent(orderKey(order));
    drawings.push({
      id: 'webhook-' + drawingKey + '-closed', kind: 'label', indicatorId: 'webhook-tapro', indicatorName: 'TAPro Signal', builtinId: 'webhook',
      overlay: true, x: order.exitAt * 1000, y, style: tp ? 'style_label_up' : 'style_label_down',
      color: tp ? '#22c55e' : '#ef4444', textcolor: '#ffffff', text_size: 'small',
      text: `${order.state} · ${order.side || 'SIGNAL'}`,
    });
  }
  return drawings;
}
