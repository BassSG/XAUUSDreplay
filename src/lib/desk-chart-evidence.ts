import type {ChartAnalysis} from './chart-analysis.ts';

/** TD-v2.0 keeps chart provenance separate from the model answer. */
export const DESK_RULE_VERSION = 'TD-v2.0';
export const DESK_EVIDENCE_VERSION = 2;

export type DeskReadinessStatus = 'ready' | 'pending' | 'missing';
export type DeskFreshness = 'fresh' | 'aging' | 'stale' | 'missing';

export type DeskReadinessItem = {
  id: string;
  label: string;
  status: DeskReadinessStatus;
  detail: string;
};

export type DeskChartEvidence = {
  version: number;
  mode: 'live' | 'replay';
  source: string;
  sourceAvailable: boolean;
  symbol: string;
  timeframeSeconds: number;
  asOf: number;
  lastClosedTime?: number;
  lastClosedAt?: number;
  capturedAt: number;
  freshness: DeskFreshness;
  quoteStatus: 'live' | 'stale' | 'closed' | 'missing';
  barCount: number;
  firstBarTime?: number;
  lastBarTime?: number;
  pricePrecision: number;
  indicatorNames: string[];
  readiness: DeskReadinessItem[];
  readinessSummary: {ready: number; pending: number; missing: number; core: DeskReadinessStatus};
  /** Exact payload sent to the model; inputHash is computed from this object. */
  inputPayload: ChartAnalysis;
  inputHash: string;
  barHash: string;
  snapshotHash: string;
};

export function canonicalJson(value: unknown): string {
  const canonical = (input: unknown): unknown => Array.isArray(input)
    ? input.map(canonical)
    : input && typeof input === 'object'
      ? Object.fromEntries(Object.entries(input as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, canonical(item)]))
      : input;
  return JSON.stringify(canonical(value));
}

export async function sha256Hex(value: unknown): Promise<string> {
  const text = typeof value === 'string' ? value : canonicalJson(value);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function chartFreshness(asOf: number, lastClosedAt: number | undefined,
  timeframeSeconds: number): DeskFreshness {
  if (lastClosedAt === undefined || !Number.isFinite(lastClosedAt)) return 'missing';
  const age = asOf - lastClosedAt;
  if (age <= timeframeSeconds) return 'fresh';
  if (age <= timeframeSeconds * 2) return 'aging';
  return 'stale';
}

const indicatorPresent = (chart: ChartAnalysis, name: 'All Indy' | 'EBW Fibo') =>
  chart.indicators.some(indicator => indicator.name === name);

/** Readiness is about the evidence actually sent, not the age of bars alone.
 * A live chart with no fresh quote, or no source at all, is not "ready". */
export function chartReadiness(chart: ChartAnalysis, freshness = chartFreshness(
  chart.asOf, chart.lastClosedAt, chart.timeframeSeconds)): DeskReadinessItem[] {
  const barCount = chart.bars.length;
  const names = chart.indicators.map(indicator => indicator.name);
  const allIndy = indicatorPresent(chart, 'All Indy');
  const fibo = indicatorPresent(chart, 'EBW Fibo');
  const source = chart.source?.trim() ?? '';
  const quote = chart.livePrice;
  const quoteFresh = Boolean(quote && quote.status === 'live' && chart.asOf - quote.time <= 30);
  const quoteStatus = !quote ? 'missing' : quote.status;
  const context = chart.contextFrames ?? [];
  const frame = (seconds: number) => chart.timeframeSeconds === seconds ? chart.bars
    : context.find(item => item.timeframeSeconds === seconds)?.bars;
  const frameLabel = (seconds: number) => seconds >= 604800 ? 'W1' : seconds >= 86400 ? 'D1'
    : seconds >= 14400 ? 'H4' : seconds >= 3600 ? 'H1' : seconds >= 900 ? 'M15' : 'M5';
  const higher = context.filter(item => item.timeframeSeconds > chart.timeframeSeconds)
    .map(item => frameLabel(item.timeframeSeconds));
  const evidenceState = (key: 'dxy' | 'spdr' | 'macro' | 'dailySr' | 'amm') => {
    const item = chart.deskEvidence?.[key];
    return !item ? 'missing' : item.quality === 'partial' ? 'pending' : 'ready';
  };
  const evidenceDetail = (key: 'dxy' | 'spdr' | 'macro' | 'dailySr' | 'amm',
    fallback: string) => (chart.deskEvidence?.[key]?.summary ?? fallback).slice(0, 240);
  let sourceTime: DeskReadinessStatus;
  let sourceDetail: string;
  if (!source) {
    sourceTime = 'missing';
    sourceDetail = 'ไม่ระบุ source ของกราฟ';
  } else if (chart.mode === 'live' && !quoteFresh) {
    sourceTime = quote ? 'pending' : 'missing';
    sourceDetail = quote ? 'quote ' + quoteStatus + ' · ' +
      Math.max(0, chart.asOf - quote.time) + 's' : 'ไม่มี live quote';
  } else if (freshness === 'stale' || freshness === 'missing') {
    sourceTime = 'missing';
    sourceDetail = 'แท่งปิดเก่าหรือไม่มีเวลา';
  } else {
    sourceTime = freshness === 'fresh' ? 'ready' : 'pending';
    sourceDetail = 'ปิดล่าสุด ' + (chart.lastClosedAt === undefined ? 'ไม่ระบุ'
      : new Date(chart.lastClosedAt * 1000).toISOString());
  }
  return [
    {id: 'price', label: 'แท่งปิด XAU', status: barCount ? 'ready' : 'missing',
      detail: barCount + ' แท่งปิด · TF ' + chart.timeframeSeconds + 's'},
    {id: 'bars-24', label: 'ประวัติ 24 แท่ง', status: barCount >= 24 ? 'ready' : 'pending',
      detail: Math.min(barCount, 24) + '/24 แท่ง'},
    {id: 'source-time', label: 'แหล่งข้อมูลและเวลา', status: sourceTime, detail: sourceDetail},
    {id: 'indicators', label: 'Indicator ที่ส่งจริง', status: allIndy && fibo ? 'ready'
      : allIndy || fibo ? 'pending' : 'missing',
      detail: names.length ? names.join(' · ') : 'ส่งเฉพาะแท่งราคา'},
    {id: 'higher-timeframe', label: 'Higher timeframe', status: higher.length ? 'ready' : 'missing',
      detail: higher.length ? 'มี ' + higher.join(' · ') + ' ใน snapshot' : 'ไม่มีการส่งกรอบใหญ่ใน snapshot นี้'},
    {id: 'execution-m5', label: 'M5 closed trigger', status: frame(300)?.length
      && chart.lastClosedAt !== undefined ? 'ready' : 'missing',
      detail: frame(300)?.length ? 'มีแท่ง M5 ปิด ' + frame(300)!.length + ' แท่ง'
        : 'ยังไม่ได้รับแท่ง M5 ปิดของ setup เดียวกัน'},
    {id: 'dxy', label: 'DXY filter', status: evidenceState('dxy'),
      detail: evidenceDetail('dxy', 'ยังไม่มีแหล่ง DXY')},
    {id: 'spdr', label: 'SPDR fund flow', status: evidenceState('spdr'),
      detail: evidenceDetail('spdr', 'ยังไม่มี snapshot SPDR')},
    {id: 'news', label: 'ข่าว/ปฏิทิน', status: evidenceState('macro'),
      detail: evidenceDetail('macro', 'ยังไม่มี risk gate ข่าว')},
    {id: 'daily-sr', label: 'Daily SR', status: evidenceState('dailySr'),
      detail: evidenceDetail('dailySr', 'ยังไม่มี layer/source Daily SR')},
    {id: 'amm', label: 'AMM', status: evidenceState('amm'),
      detail: evidenceDetail('amm', 'รอสูตรหรือ import ที่ยืนยันแล้ว')},
    {id: 'costs', label: 'ต้นทุน execution', status: chart.costs ? 'ready' : 'missing',
      detail: chart.costs ? 'spread ' + chart.costs.spread + ' · commission ' +
        chart.costs.commissionPerLot + '/lot · slippage ' + chart.costs.slippage + ' · ' + chart.costs.source
        : 'ยังไม่มี spread/commission/slippage ที่ผูกบัญชีจริง'},
  ];
}

export function readinessSummary(items: readonly DeskReadinessItem[]) {
  const ready = items.filter(item => item.status === 'ready').length;
  const pending = items.filter(item => item.status === 'pending').length;
  const missing = items.filter(item => item.status === 'missing').length;
  const coreItems = items.filter(item => ['price', 'bars-24', 'source-time', 'indicators'].includes(item.id));
  const core: DeskReadinessStatus = coreItems.some(item => item.status === 'missing') ? 'missing'
    : coreItems.some(item => item.status === 'pending') ? 'pending' : 'ready';
  return {ready, pending, missing, core};
}

export function inputPayload(chart: ChartAnalysis): ChartAnalysis {
  // JSON is the exact wire shape; remove undefined optional keys so the
  // canonical hash and the exported payload describe the same bytes.
  return JSON.parse(JSON.stringify(chart)) as ChartAnalysis;
}

export async function computeInputHash(chart: ChartAnalysis): Promise<string> {
  return sha256Hex(inputPayload(chart));
}

export async function computeBarHash(chart: ChartAnalysis): Promise<string> {
  const payload = inputPayload(chart);
  return sha256Hex({symbol: payload.symbol ?? 'XAUUSD', timeframeSeconds: payload.timeframeSeconds,
    lastClosedAt: payload.lastClosedAt ?? null, bars: payload.bars.map(bar =>
      ({time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close}))});
}

function evidenceSnapshotPayload(evidence: Omit<DeskChartEvidence, 'snapshotHash'>) {
  return {version: evidence.version, mode: evidence.mode, source: evidence.source,
    sourceAvailable: evidence.sourceAvailable, symbol: evidence.symbol,
    timeframeSeconds: evidence.timeframeSeconds, asOf: evidence.asOf,
    lastClosedTime: evidence.lastClosedTime ?? null, lastClosedAt: evidence.lastClosedAt ?? null,
    capturedAt: evidence.capturedAt, freshness: evidence.freshness, quoteStatus: evidence.quoteStatus,
    barCount: evidence.barCount, firstBarTime: evidence.firstBarTime ?? null,
    lastBarTime: evidence.lastBarTime ?? null, pricePrecision: evidence.pricePrecision,
    indicatorNames: evidence.indicatorNames, readiness: evidence.readiness,
    readinessSummary: evidence.readinessSummary, inputHash: evidence.inputHash, barHash: evidence.barHash};
}

export async function computeSnapshotHash(evidence: Omit<DeskChartEvidence, 'snapshotHash'>): Promise<string> {
  return sha256Hex(evidenceSnapshotPayload(evidence));
}

/** The exact chart payload and hashes are stored so a later audit can tell
 * whether two model answers used the same evidence. */
export async function chartEvidence(chart: ChartAnalysis, capturedAt = chart.asOf): Promise<DeskChartEvidence> {
  const clean = inputPayload(chart);
  const freshness = chartFreshness(clean.asOf, clean.lastClosedAt, clean.timeframeSeconds);
  const readiness = chartReadiness(clean, freshness);
  const source = clean.source?.trim() ?? '';
  const quote = clean.livePrice;
  const quoteFresh = Boolean(quote && quote.status === 'live' && clean.asOf - quote.time <= 30);
  const evidenceBase: Omit<DeskChartEvidence, 'snapshotHash'> = {
    version: DESK_EVIDENCE_VERSION,
    mode: clean.mode,
    source,
    sourceAvailable: Boolean(source),
    symbol: clean.symbol ?? 'XAUUSD',
    timeframeSeconds: clean.timeframeSeconds,
    asOf: clean.asOf,
    lastClosedTime: clean.lastClosedTime,
    lastClosedAt: clean.lastClosedAt,
    capturedAt,
    freshness,
    quoteStatus: !quote ? 'missing' : quoteFresh ? 'live' : quote.status === 'live' ? 'stale' : quote.status,
    barCount: clean.bars.length,
    firstBarTime: clean.bars[0]?.time,
    lastBarTime: clean.bars.at(-1)?.time,
    pricePrecision: clean.pricePrecision ?? 2,
    indicatorNames: clean.indicators.map(indicator => indicator.name),
    readiness,
    readinessSummary: readinessSummary(readiness),
    inputPayload: clean,
    inputHash: await computeInputHash(clean),
    barHash: await computeBarHash(clean),
  };
  return {...evidenceBase, snapshotHash: await computeSnapshotHash(evidenceBase)};
}
