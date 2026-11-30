import type {Trade} from './engine.ts';

/** A journal only counts positions that really finished with at least one exit. */
export type JournalTrade = Pick<Trade,
  'id' | 'side' | 'entry' | 'time' | 'lots' | 'remaining' | 'initialSL' | 'sl' | 'tp' | 'risk' | 'pnl' | 'exits'>;

export type JournalRange = 'latest-day' | 'latest-week' | '30d' | 'all';
export type JournalReview = 'daily' | 'weekly';

export type JournalSummary = {
  trades: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number;
  averageWin: number;
  averageLoss: number;
  profitFactor: number | null;
  expectancy: number;
  expectancyR: number;
  totalR: number;
  totalPnl: number;
  grossProfit: number;
  grossLoss: number;
  bestTrade: number;
  worstTrade: number;
  firstTime: number | null;
  lastTime: number | null;
};

export type JournalGroup = {
  key: string;
  label: string;
  summary: JournalSummary;
};

export type JournalCurvePoint = {
  time: number;
  pnl: number;
  r: number;
};

export type JournalReviewBucket = JournalGroup & {
  start: number;
  end: number;
};

export type JournalSnapshot = {
  version: 1;
  sessionId: string;
  computedAt: number;
  signature: string;
  summary: JournalSummary;
  bySetup: JournalGroup[];
  bySession: JournalGroup[];
  curve: JournalCurvePoint[];
};

export const journalRangeLabels: Record<JournalRange, string> = {
  'latest-day': 'วันล่าสุด',
  'latest-week': 'สัปดาห์ล่าสุด',
  '30d': '30 วัน',
  all: 'ทั้งหมด',
};

const sessionOrder = ['asia', 'london', 'newyork', 'late'] as const;
const sessionLabels: Record<typeof sessionOrder[number], string> = {
  asia: 'เอเชีย (07:00–15:00)',
  london: 'ลอนดอน (15:00–20:00)',
  newyork: 'นิวยอร์ก (20:00–04:00)',
  late: 'ดึก (04:00–07:00)',
};

const dayFormat = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', weekday: 'short', day: '2-digit', month: 'short',
});
const shortDayFormat = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', day: '2-digit', month: 'short',
});

export function emptyJournalSummary(): JournalSummary {
  return {
    trades: 0, wins: 0, losses: 0, breakeven: 0, winRate: 0,
    averageWin: 0, averageLoss: 0, profitFactor: null,
    expectancy: 0, expectancyR: 0, totalR: 0, totalPnl: 0,
    grossProfit: 0, grossLoss: 0, bestTrade: 0, worstTrade: 0,
    firstTime: null, lastTime: null,
  };
}

export function isClosedTrade(trade: Pick<JournalTrade, 'remaining' | 'exits'>): boolean {
  return trade.remaining <= 0 && trade.exits.length > 0;
}

export function closedTrades<T extends Pick<JournalTrade, 'remaining' | 'exits'>>(trades: T[]): T[] {
  return trades.filter(isClosedTrade);
}

/** The last exit is when the position became fully closed. */
export function closeTime(trade: Pick<JournalTrade, 'time' | 'exits'>): number {
  return trade.exits.reduce((last, exit) => Math.max(last, exit.time), trade.time);
}

export function tradeR(trade: Pick<JournalTrade, 'risk' | 'pnl'>): number {
  return Number.isFinite(trade.risk) && trade.risk > 0 && Number.isFinite(trade.pnl) ? trade.pnl / trade.risk : 0;
}

export function summarize(trades: JournalTrade[]): JournalSummary {
  const closed = closedTrades(trades);
  if (!closed.length) return emptyJournalSummary();
  let wins = 0, losses = 0, breakeven = 0, grossProfit = 0, grossLoss = 0, totalPnl = 0, totalR = 0;
  let bestTrade = -Infinity, worstTrade = Infinity, firstTime = Infinity, lastTime = -Infinity;
  for (const trade of closed) {
    const pnl = Number.isFinite(trade.pnl) ? trade.pnl : 0;
    const r = tradeR(trade);
    totalPnl += pnl;
    totalR += r;
    bestTrade = Math.max(bestTrade, pnl);
    worstTrade = Math.min(worstTrade, pnl);
    firstTime = Math.min(firstTime, closeTime(trade));
    lastTime = Math.max(lastTime, closeTime(trade));
    if (pnl > 0) { wins++; grossProfit += pnl; }
    else if (pnl < 0) { losses++; grossLoss += -pnl; }
    else breakeven++;
  }
  const count = closed.length;
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : null;
  return {
    trades: count,
    wins,
    losses,
    breakeven,
    winRate: wins / count * 100,
    averageWin: wins ? grossProfit / wins : 0,
    averageLoss: losses ? grossLoss / losses : 0,
    profitFactor,
    expectancy: totalPnl / count,
    expectancyR: totalR / count,
    totalR,
    totalPnl,
    grossProfit,
    grossLoss,
    bestTrade: Number.isFinite(bestTrade) ? bestTrade : 0,
    worstTrade: Number.isFinite(worstTrade) ? worstTrade : 0,
    firstTime: Number.isFinite(firstTime) ? firstTime : null,
    lastTime: Number.isFinite(lastTime) ? lastTime : null,
  };
}

/** Bangkok calendar day, e.g. 2026-11-30. */
export function bangkokDayKey(time: number): string {
  const date = new Date((time + 7 * 3600) * 1000);
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Monday of the Bangkok week, e.g. 2026-11-30. */
export function bangkokWeekKey(time: number): string {
  const date = new Date((time + 7 * 3600) * 1000);
  const day = (date.getUTCDay() + 6) % 7;
  const monday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - day));
  return monday.toISOString().slice(0, 10);
}

function dayStart(time: number): number {
  return Date.parse(bangkokDayKey(time) + 'T00:00:00+07:00') / 1000;
}

function weekStart(time: number): number {
  return Date.parse(bangkokWeekKey(time) + 'T00:00:00+07:00') / 1000;
}

export function filterClosedTrades(trades: JournalTrade[], range: JournalRange): JournalTrade[] {
  const closed = closedTrades(trades).slice().sort((a, b) => closeTime(a) - closeTime(b) || a.id.localeCompare(b.id));
  if (range === 'all' || !closed.length) return closed;
  const anchor = closeTime(closed.at(-1)!);
  if (range === 'latest-day') {
    const key = bangkokDayKey(anchor);
    return closed.filter(trade => bangkokDayKey(closeTime(trade)) === key);
  }
  if (range === 'latest-week') {
    const key = bangkokWeekKey(anchor);
    return closed.filter(trade => bangkokWeekKey(closeTime(trade)) === key);
  }
  const from = anchor - 30 * 86400;
  return closed.filter(trade => closeTime(trade) >= from);
}

export function groupBySetup(trades: JournalTrade[], setups: Record<string, string> = {}): JournalGroup[] {
  const groups = new Map<string, JournalTrade[]>();
  for (const trade of closedTrades(trades)) {
    const label = (setups[trade.id] || '').trim() || 'ไม่ระบุ';
    const list = groups.get(label) || [];
    list.push(trade);
    groups.set(label, list);
  }
  return [...groups].map(([label, list]) => ({
    key: label,
    label,
    summary: summarize(list),
  })).sort((a, b) => b.summary.trades - a.summary.trades || a.label.localeCompare(b.label, 'th'));
}

export function tradingSession(time: number): {key: typeof sessionOrder[number]; label: string} {
  const date = new Date((time + 7 * 3600) * 1000);
  const hour = date.getUTCHours();
  if (hour >= 7 && hour < 15) return {key: 'asia', label: sessionLabels.asia};
  if (hour >= 15 && hour < 20) return {key: 'london', label: sessionLabels.london};
  if (hour >= 20 || hour < 4) return {key: 'newyork', label: sessionLabels.newyork};
  return {key: 'late', label: sessionLabels.late};
}

export function groupBySession(trades: JournalTrade[]): JournalGroup[] {
  const groups = new Map<string, JournalTrade[]>();
  for (const trade of closedTrades(trades)) {
    const key = tradingSession(trade.time).key;
    const list = groups.get(key) || [];
    list.push(trade);
    groups.set(key, list);
  }
  return sessionOrder.filter(key => groups.has(key)).map(key => ({
    key,
    label: sessionLabels[key],
    summary: summarize(groups.get(key)!),
  }));
}

export function reviewBuckets(trades: JournalTrade[], review: JournalReview): JournalReviewBucket[] {
  const groups = new Map<string, JournalTrade[]>();
  for (const trade of closedTrades(trades)) {
    const key = review === 'daily' ? bangkokDayKey(closeTime(trade)) : bangkokWeekKey(closeTime(trade));
    const list = groups.get(key) || [];
    list.push(trade);
    groups.set(key, list);
  }
  return [...groups].map(([key, list]) => {
    const start = review === 'daily' ? dayStart(closeTime(list[0])) : weekStart(closeTime(list[0]));
    const end = start + (review === 'daily' ? 86400 : 7 * 86400) - 1;
    const label = review === 'daily'
      ? dayFormat.format(start * 1000)
      : `สัปดาห์ · ${shortDayFormat.format(start * 1000)}–${shortDayFormat.format(end * 1000)}`;
    return {key, label, start, end, summary: summarize(list)};
  }).sort((a, b) => b.start - a.start);
}

export function buildCurve(trades: JournalTrade[]): JournalCurvePoint[] {
  let pnl = 0;
  let r = 0;
  return closedTrades(trades).slice()
    .sort((a, b) => closeTime(a) - closeTime(b) || a.id.localeCompare(b.id))
    .map(trade => {
      pnl += Number.isFinite(trade.pnl) ? trade.pnl : 0;
      r += tradeR(trade);
      return {time: closeTime(trade), pnl, r};
    });
}

/** Short, stable fingerprint so IndexedDB can tell whether a cached snapshot is current. */
export function journalSignature(trades: JournalTrade[], setups: Record<string, string> = {}): string {
  const text = closedTrades(trades).slice()
    .sort((a, b) => closeTime(a) - closeTime(b) || a.id.localeCompare(b.id))
    .map(trade => [trade.id, trade.pnl, trade.risk, closeTime(trade), (setups[trade.id] || '').trim()].join(':'))
    .join('|');
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function buildJournalSnapshot(sessionId: string, trades: JournalTrade[], setups: Record<string, string> = {}, computedAt = Date.now()): JournalSnapshot {
  const closed = closedTrades(trades);
  return {
    version: 1,
    sessionId,
    computedAt,
    signature: journalSignature(closed, setups),
    summary: summarize(closed),
    bySetup: groupBySetup(closed, setups),
    bySession: groupBySession(closed),
    curve: buildCurve(closed),
  };
}
