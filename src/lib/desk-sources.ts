import {strFromU8, unzipSync} from 'fflate';
import {analysisPeriods, type BidAsk, type ChartAnalysis, type DeskPlan} from './chart-analysis.ts';
import {deskSourceLabels, summarizeDeskSessions, type DeskEvidence, type DeskSourceKey,
  type DeskSourceState, type DeskSourceStatus} from './chart-analysis-desk.ts';

const HOUR = 3600;
const sourceOrder: DeskSourceKey[] = ['sessions', 'dxy', 'spdr', 'macro', 'dailySr', 'amm', 'carryOver', 'risk', 'audit'];
type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type DeskSourceOptions = {
  fetch?: FetchLike;
  signal?: AbortSignal;
  storage?: Storage;
  calendarUrl?: string;
  cache?: Map<string, unknown>;
};

export type DeskExternal = {
  evidence: DeskEvidence;
  statuses: Partial<Record<DeskSourceKey, DeskSourceStatus>>;
};

export type DeskCollection = {
  evidence: DeskEvidence;
  statuses: DeskSourceStatus[];
};

type SessionRange = {session: 'asia' | 'london' | 'newyork'; count: number; firstTime: number; lastTime: number;
  open: number; close: number; high: number; low: number; highTime: number; lowTime: number};
export type DeskSessionSnapshot = {asOf: number; symbol?: string; ranges: SessionRange[]};

const dateText = new Intl.DateTimeFormat('th-TH', {timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: 'numeric'});
const clockText = new Intl.DateTimeFormat('th-TH', {timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
const priceText = (value: number, digits = 2) => new Intl.NumberFormat('en-US', {minimumFractionDigits: digits, maximumFractionDigits: digits}).format(value);

function sourceStatus(key: DeskSourceKey, state: DeskSourceState, detail: string,
  source?: string, observedAt?: number): DeskSourceStatus {
  return {key, state, detail, ...(source ? {source: source.slice(0, 100)} : {}),
    ...(observedAt !== undefined && observedAt > 0 ? {observedAt: Math.floor(observedAt)} : {})};
}

function timeoutSignal(signal: AbortSignal | undefined, ms: number) {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
}

async function getJson(fetcher: FetchLike, url: string, init: RequestInit, ms = 6500) {
  const response = await fetcher(url, {...init, signal: timeoutSignal(init.signal ?? undefined, ms),
    cache: 'no-store', credentials: 'omit', redirect: 'error'});
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

/* ------------------------------------------------------------------ DXY */

export const dxyColumns = ['close', 'change', 'change_abs', 'high', 'low', 'open', 'update_mode', 'description',
  'change|1W', 'change|1M', 'high|1M', 'low|1M'] as const;
const dxyRequest = {
  symbols: {tickers: ['TVC:DXY'], query: {types: []}},
  columns: dxyColumns,
};

export type DxyQuote = {value: number; changePct?: number; high?: number; low?: number; open?: number;
  mode?: string; description?: string; weekPct?: number; monthPct?: number; monthHigh?: number; monthLow?: number};

export function parseTradingViewDxy(payload: unknown): DxyQuote | undefined {
  const row = (payload as {data?: {s?: string; d?: unknown[]}[]})?.data?.find(item => item?.s === 'TVC:DXY');
  const values = row?.d;
  if (!Array.isArray(values) || typeof values[0] !== 'number' || !Number.isFinite(values[0]) || values[0] <= 0) return undefined;
  const at = (column: typeof dxyColumns[number]) => values[dxyColumns.indexOf(column)];
  const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  return {value: values[0], changePct: number(at('change')), high: number(at('high')), low: number(at('low')),
    open: number(at('open')), mode: typeof at('update_mode') === 'string' ? at('update_mode') as string : undefined,
    description: typeof at('description') === 'string' ? at('description') as string : undefined,
    weekPct: number(at('change|1W')), monthPct: number(at('change|1M')),
    monthHigh: number(at('high|1M')), monthLow: number(at('low|1M'))};
}

async function fetchDxy(fetcher: FetchLike, signal: AbortSignal | undefined): Promise<DxyQuote> {
  // text/plain is a CORS-safelisted content type, so the browser sends no
  // preflight; the scanner still parses the JSON body.
  const payload = await getJson(fetcher, 'https://scanner.tradingview.com/global/scan', {
    method: 'POST', headers: {'Content-Type': 'text/plain;charset=UTF-8'}, body: JSON.stringify(dxyRequest), signal,
  });
  const quote = parseTradingViewDxy(payload);
  if (!quote) throw new Error('DXY quote missing');
  return quote;
}

/* ---------------------------------------------------------------- SPDR */

const monthNumbers: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};
const fullMonths: Record<string, number> = {
  january: 0, february: 1, march: 2, april: 3, may: 4, june: 5, july: 6,
  august: 7, september: 8, october: 9, november: 10, december: 11,
};

export function parseSpdrCurrentDate(value: string): number | undefined {
  const match = /^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/.exec(value.trim());
  if (!match) return undefined;
  const month = fullMonths[match[1].toLowerCase()];
  if (month === undefined) return undefined;
  return Date.UTC(Number(match[3]), month, Number(match[2])) / 1000;
}

export function parseSpdrDate(value: string): number | undefined {
  const match = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(value.trim());
  if (!match) return undefined;
  const month = monthNumbers[match[2].toLowerCase()];
  if (month === undefined) return undefined;
  return Date.UTC(Number(match[3]), month, Number(match[1])) / 1000;
}

const numeric = (value: string | undefined) => {
  if (!value) return undefined;
  const parsed = Number(value.replaceAll(',', '').replace(/[^\d.+-]/g, ''));
  return Number.isFinite(parsed) ? parsed : undefined;
};

export type SpdrRow = {date: number; tonnes: number; ounces: number; price?: number};
export type SpdrCurrent = {date: number; tonnes: number; ounces: number; shares?: number;
  premiumDiscount?: number; price?: number; generatedAt?: number};

export function parseSpdrCurrent(payload: unknown): SpdrCurrent | undefined {
  const data = (payload as {data?: Record<string, {value?: string; date?: string}>})?.data;
  if (!data || typeof data !== 'object') return undefined;
  const tonnes = numeric(data.total_tonnes?.value);
  const date = data.total_tonnes?.date ? parseSpdrCurrentDate(data.total_tonnes.date) : undefined;
  const ounces = numeric(data.total_ounces?.value);
  if (tonnes === undefined || tonnes <= 0 || date === undefined || !Number.isFinite(date)) return undefined;
  const generated = (payload as {metadata?: {generatedDate?: string}})?.metadata?.generatedDate;
  const generatedAt = generated ? Date.parse(generated.replace(' ', 'T') + 'Z') / 1000 : undefined;
  return {date: Math.floor(date), tonnes, ounces: ounces ?? 0,
    shares: numeric(data.shares_outstanding?.value),
    premiumDiscount: numeric(data.premium_discount?.value),
    price: numeric(data.close_usd?.value),
    generatedAt: generatedAt && Number.isFinite(generatedAt) ? generatedAt : undefined};
}

function xmlText(value: string) {
  return value.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function sharedStrings(xml: string | undefined) {
  if (!xml) return [];
  return [...xml.matchAll(/<si[^>]*>([\s\S]*?)<\/si>/g)].map(match =>
    xmlText([...match[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(part => part[1]).join('')));
}

function workbookSheetPath(files: Record<string, Uint8Array>, name: RegExp) {
  const workbook = files['xl/workbook.xml'] ? strFromU8(files['xl/workbook.xml']) : '';
  const rels = files['xl/_rels/workbook.xml.rels'] ? strFromU8(files['xl/_rels/workbook.xml.rels']) : '';
  const sheet = [...workbook.matchAll(/<sheet\b[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)]
    .find(match => name.test(xmlText(match[1])));
  if (!sheet) return undefined;
  const relation = [...rels.matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)]
    .find(match => match[1] === sheet[2]);
  if (!relation) return undefined;
  const target = relation[2].replace(/^\/?xl\//, '').replace(/^\//, '');
  return 'xl/' + target;
}

function cellValue(attrs: string, inner: string, strings: string[]) {
  const inline = inner.match(/<t[^>]*>([\s\S]*?)<\/t>/);
  if (inline) return xmlText(inline[1]);
  const raw = inner.match(/<v[^>]*>([\s\S]*?)<\/v>/);
  if (!raw) return '';
  return attrs.includes('t="s"') ? strings[Number(raw[1])] ?? '' : raw[1];
}

/** Read the official SPDR historical archive XLSX without a spreadsheet dependency. */
export function parseSpdrArchive(bytes: Uint8Array): SpdrRow[] {
  const files = unzipSync(bytes);
  const sheetPath = workbookSheetPath(files, /historical|archive/i) ?? 'xl/worksheets/sheet2.xml';
  const sheet = files[sheetPath] ? strFromU8(files[sheetPath]) : '';
  if (!sheet) throw new Error('SPDR archive sheet missing');
  const strings = sharedStrings(files['xl/sharedStrings.xml'] ? strFromU8(files['xl/sharedStrings.xml']) : undefined);
  const rows: SpdrRow[] = [];
  for (const row of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells = new Map<string, string>();
    for (const cell of row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const ref = /r="([A-Z]+)\d+"/.exec(cell[1])?.[1];
      if (ref) cells.set(ref, cellValue(cell[1], cell[2], strings));
    }
    const date = parseSpdrDate(cells.get('A') ?? '');
    const tonnes = numeric(cells.get('J'));
    const ounces = numeric(cells.get('I'));
    if (date === undefined || tonnes === undefined || tonnes <= 0) continue;
    rows.push({date, tonnes, ounces: ounces ?? 0, price: numeric(cells.get('B'))});
  }
  return rows.sort((a, b) => a.date - b.date);
}

export function spdrFlow(rows: readonly SpdrRow[], asOf: number) {
  // The archive is dated by the New York trading day. It is not safe to use a
  // row in Replay until the next morning; 36 hours after the date is a
  // conservative publication point that avoids reading tomorrow's holdings.
  const published = rows.filter(row => row.date + 36 * HOUR <= asOf);
  const latest = published.at(-1);
  if (!latest) return undefined;
  const previous = published.filter(row => row.date < latest.date).at(-1);
  return {latest, previous, changeTonnes: previous ? latest.tonnes - previous.tonnes : undefined,
    changeOunces: previous ? latest.ounces - previous.ounces : undefined};
}

const SPDR_CURRENT = 'https://api.spdrgoldshares.com/api/v1/data?product=gld&exchange=NYSE&lang=en';
const SPDR_ARCHIVE = 'https://api.spdrgoldshares.com/api/v1/historical-archive?product=gld&exchange=NYSE&lang=en';

async function fetchSpdrArchive(fetcher: FetchLike, signal: AbortSignal | undefined, cache: Map<string, unknown>) {
  const cached = cache.get('spdr-archive');
  if (cached) return cached as SpdrRow[];
  const response = await fetcher(SPDR_ARCHIVE, {signal: timeoutSignal(signal, 12000), cache: 'no-store',
    credentials: 'omit', redirect: 'error'});
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const rows = parseSpdrArchive(new Uint8Array(await response.arrayBuffer()));
  if (!rows.length) throw new Error('SPDR archive empty');
  cache.set('spdr-archive', rows);
  return rows;
}

/* ------------------------------------------------------------- calendar */

const calendarLocal = ['127.0.0.1', 'localhost', '[::1]'];
function defaultCalendarUrl() {
  const host = typeof location === 'undefined' ? '' : location.hostname;
  return calendarLocal.includes(host) ? import.meta.env.BASE_URL + 'api/desk-calendar'
    : 'https://xauusd-replay-analysis.bass1135.workers.dev/api/desk-calendar';
}

export type CalendarEvent = {title: string; country?: string; date: number; actual?: number;
  previous?: number; forecast?: number; importance?: number; unit?: string; scale?: string;
  source?: string; sourceUrl?: string};

export function parseCalendarEvent(value: unknown): CalendarEvent | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row.title !== 'string' || typeof row.date !== 'string') return undefined;
  const date = Date.parse(row.date) / 1000;
  if (!Number.isFinite(date)) return undefined;
  const number = (input: unknown) => typeof input === 'number' && Number.isFinite(input) ? input : undefined;
  return {title: row.title.slice(0, 120), country: typeof row.country === 'string' ? row.country : undefined,
    date: Math.floor(date), actual: number(row.actual), previous: number(row.previous),
    forecast: number(row.forecast), importance: number(row.importance),
    unit: typeof row.unit === 'string' ? row.unit : undefined,
    scale: typeof row.scale === 'string' ? row.scale : undefined,
    source: typeof row.source === 'string' ? row.source.slice(0, 60) : undefined,
    sourceUrl: typeof row.source_url === 'string' ? row.source_url.slice(0, 160) : undefined};
}

export function selectCalendarEvents(payload: unknown, from: number, to: number) {
  const rows = Array.isArray(payload) ? payload
    : (payload as {events?: unknown[]; result?: unknown[]})?.events
      ?? (payload as {result?: unknown[]})?.result ?? [];
  return rows.map(parseCalendarEvent).filter((event): event is CalendarEvent => Boolean(event))
    .filter(event => event.date >= from && event.date <= to &&
      (!event.country || ['US', 'USD', 'USA'].includes(event.country)) &&
      (event.importance ?? 0) >= 0)
    .sort((a, b) => a.date - b.date);
}

function calendarNumber(event: CalendarEvent, value: number | undefined) {
  if (value === undefined) return undefined;
  const unit = event.unit ?? '';
  const scale = event.scale ?? '';
  return priceText(value, Math.abs(value) < 10 ? 2 : 1) + unit + (scale ? scale : '');
}

export function summarizeCalendar(events: readonly CalendarEvent[], asOf: number) {
  // High-impact USD events first. If a quiet window only has medium events,
  // fall back to those rather than showing a wall of mortgage-rate prints.
  const high = events.filter(event => (event.importance ?? 0) >= 1);
  const pool = high.length ? high : events;
  const released = pool.filter(event => event.date <= asOf && event.actual !== undefined)
    .sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0) || b.date - a.date);
  const pending = pool.filter(event => event.date > asOf)
    .sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0) || a.date - b.date);
  const audit = (event: CalendarEvent) => (event.source ? ' · ' + event.source : '') +
    ' · ' + clockText.format(event.date * 1000);
  const lines = [...released.slice(0, 4).map(event =>
    event.title + ' ' + calendarNumber(event, event.actual) +
    (event.forecast !== undefined ? ' (คาด ' + calendarNumber(event, event.forecast) + ')' : '') +
    (event.previous !== undefined ? ' (ก่อน ' + calendarNumber(event, event.previous) + ')' : '') + audit(event)),
  ...pending.slice(0, 3).map(event =>
    (event.forecast !== undefined ? 'รอ ' + event.title + ' คาด ' + calendarNumber(event, event.forecast)
      : 'รอ ' + event.title) +
    (event.previous !== undefined ? ' (ก่อน ' + calendarNumber(event, event.previous) + ')' : '') + audit(event))];
  return {released, pending, lines};
}

/* ------------------------------------------------------------ collection */

export async function collectDeskExternal(chart: ChartAnalysis, options: DeskSourceOptions = {}): Promise<DeskExternal> {
  const fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
  const cache = options.cache ?? new Map<string, unknown>();
  const asOf = chart.asOf;
  const signal = options.signal;
  const statuses: Partial<Record<DeskSourceKey, DeskSourceStatus>> = {};
  const evidence: DeskEvidence = {};
  if (chart.symbol?.toUpperCase() !== 'XAUUSD') return {evidence, statuses};

  const [dxy, spdr, calendar] = await Promise.allSettled([
    chart.mode === 'replay' ? Promise.reject(new Error('replay')) : fetchDxy(fetcher, signal),
    (async () => {
      const current = chart.mode === 'replay' ? undefined : await getJson(fetcher, SPDR_CURRENT, {signal}, 6500)
        .then(parseSpdrCurrent).catch(() => undefined);
      const archive = await fetchSpdrArchive(fetcher, signal, cache).catch(() => undefined);
      return {current, archive};
    })(),
    (async () => {
      const from = asOf - 48 * HOUR;
      const to = chart.mode === 'replay' ? asOf : asOf + 24 * HOUR;
      const url = (options.calendarUrl ?? defaultCalendarUrl()) + '?' + new URLSearchParams({
        from: new Date(from * 1000).toISOString(), to: new Date(to * 1000).toISOString(),
      });
      return getJson(fetcher, url, {signal}, 8000);
    })(),
  ]);

  if (chart.mode === 'replay') {
    statuses.dxy = sourceStatus('dxy', 'missing', 'Replay ต้องใช้ DXY ย้อนหลัง แต่ยังไม่มีแหล่งประวัติที่ตรวจเวลาได้ จึงไม่ใช้ราคาสดแทน');
  } else if (dxy.status === 'fulfilled') {
    const quote = dxy.value;
    const summary = 'DXY ' + priceText(quote.value, 3) +
      (quote.changePct !== undefined ? ' (' + priceText(quote.changePct, 2) + '%)' : '') +
      (quote.high !== undefined && quote.low !== undefined ? ' · ช่วงวัน ' + priceText(quote.low, 3) + '–' + priceText(quote.high, 3) : '') +
      (quote.weekPct !== undefined ? ' · 1W ' + (quote.weekPct >= 0 ? '+' : '') + priceText(quote.weekPct, 2) + '%' : '') +
      (quote.monthPct !== undefined ? ' · 1M ' + (quote.monthPct >= 0 ? '+' : '') + priceText(quote.monthPct, 2) + '%' : '') +
      (quote.monthHigh !== undefined && quote.monthLow !== undefined
        ? ' · กรอบ 1M ' + priceText(quote.monthLow, 3) + '–' + priceText(quote.monthHigh, 3) : '') +
      ' · TradingView scanner (TVC:DXY)';
    evidence.dxy = {source: 'TradingView scanner · TVC:DXY', observedAt: asOf, summary,
      quality: quote.mode === 'streaming' ? 'verified' : 'partial'};
    statuses.dxy = sourceStatus('dxy', quote.mode === 'streaming' ? 'verified' : 'stale',
      quote.mode === 'streaming' ? 'ราคา DXY จาก scanner ล่าสุด' : 'scanner ไม่ได้ส่งสถานะ streaming',
      'TradingView scanner · TVC:DXY', asOf);
  } else {
    statuses.dxy = sourceStatus('dxy', 'missing', 'ดึง DXY จาก TradingView scanner ไม่ได้ในรอบนี้');
  }

  if (spdr.status === 'fulfilled') {
    const {current, archive} = spdr.value;
    const maximum = archive ? spdrFlow(archive, asOf) : undefined;
    const useCurrent = current && (!maximum || current.date >= maximum.latest.date);
    const latest = useCurrent ? {date: current.date, tonnes: current.tonnes, ounces: current.ounces}
      : maximum?.latest;
    const previous = maximum && latest
      ? (latest.date > maximum.latest.date ? maximum.latest : maximum.previous)
      : undefined;
    const change = latest && previous ? latest.tonnes - previous.tonnes : undefined;
    if (latest) {
      const published = chart.mode === 'replay' ? latest.date + 36 * HOUR : asOf;
      const stale = asOf - latest.date > 5 * 86400;
      const quality = change === undefined || stale ? 'partial' : 'verified';
      const summary = 'ถือทอง ' + priceText(latest.tonnes, 2) + ' ตัน (' + dateText.format(latest.date * 1000) + ')' +
        (change !== undefined ? ' · ' + (change >= 0 ? '+' : '') + priceText(change, 2) + ' ตันจาก ' +
          priceText(previous!.tonnes, 2) + ' ตัน (' + dateText.format(previous!.date * 1000) + ')' : ' · ไม่มีข้อมูลวันก่อนหน้า') +
        ' · SPDR GLD official';
      evidence.spdr = {source: 'SPDR Gold Shares official archive', observedAt: chart.mode === 'replay' ? published : asOf,
        summary, quality};
      statuses.spdr = sourceStatus('spdr', stale ? 'stale' : quality, stale
        ? 'holdings เก่ากว่า 5 วัน ต้องตรวจรอบใหม่'
        : quality === 'verified'
          ? 'holdings ณ ' + dateText.format(latest.date * 1000) + ' · daily flow จาก SPDR GLD'
          : 'มี holdings แต่ไม่มีแถวก่อนหน้าสำหรับ flow',
      'SPDR Gold Shares official', chart.mode === 'replay' ? published : asOf);
    } else {
      statuses.spdr = sourceStatus('spdr', 'missing', 'SPDR ไม่มีแถวที่เผยแพร่ก่อนเวลา Replay นี้');
    }
  } else {
    statuses.spdr = sourceStatus('spdr', 'missing', 'ดึง SPDR GLD ไม่ได้ในรอบนี้');
  }

  if (calendar.status === 'fulfilled') {
    const from = asOf - 48 * HOUR;
    const to = chart.mode === 'replay' ? asOf : asOf + 24 * HOUR;
    const events = selectCalendarEvents(calendar.value, from, to);
    const significant = events.filter(event => (event.importance ?? 0) >= 1);
    const pool = significant.length ? significant : events;
    const {released, pending, lines} = summarizeCalendar(events, asOf);
    const missingActual = pool.some(event => event.date <= asOf && event.actual === undefined);
    const quality = missingActual ? 'partial' : 'verified';
    const summary = lines.length ? lines.join(' · ') : 'ไม่มีข่าว USD ระดับกลาง–สูงในช่วง 48 ชม. ก่อนเวลา';
    evidence.macro = {source: 'TradingView Economic Calendar · BLS/BEA/Fed/ISM', observedAt: asOf,
      summary: summary.slice(0, 600), quality};
    statuses.macro = sourceStatus('macro', quality, released.length + ' ข่าวที่เผยแพร่แล้ว · ' +
      pending.length + ' ข่าวรอ' + (missingActual ? ' · มีข่าวที่ยังไม่มี actual' : '') +
      ' · ไม่มี revision flag จากแหล่ง', 'TradingView Economic Calendar', asOf);
  } else {
    statuses.macro = sourceStatus('macro', 'missing', 'แหล่งปฏิทินเศรษฐกิจยังไม่พร้อม (ต้องมี calendar bridge ที่ตรวจเวลาได้)');
  }

  return {evidence, statuses};
}

function latestFrame(chart: ChartAnalysis, seconds: number) {
  if (chart.timeframeSeconds === seconds) return chart.bars;
  return chart.contextFrames?.find(frame => frame.timeframeSeconds === seconds)?.bars;
}

function sessionRows(chart: ChartAnalysis) {
  if (chart.deskSessionRanges?.length) return chart.deskSessionRanges;
  const bars = latestFrame(chart, analysisPeriods['15m']);
  return bars && bars.length ? summarizeDeskSessions(bars) : [];
}

const sessionName = {asia: 'Asia', london: 'London', newyork: 'NY'} as const;

export function collectDeskEvidence(chart: ChartAnalysis, external: DeskExternal,
  options: DeskSourceOptions = {}): DeskCollection {
  const asOf = chart.asOf;
  const evidence: DeskEvidence = {...external.evidence};
  const statuses = new Map<DeskSourceKey, DeskSourceStatus>();
  for (const [key, status] of Object.entries(external.statuses)) statuses.set(key as DeskSourceKey, status!);

  const ranges = sessionRows(chart);
  const sessionKey = chart.mode + ':' + (chart.symbol ?? '');
  const storedSessions = readDeskSessions(sessionKey, options.storage);
  if (ranges.length) {
    const recent = ranges.slice(-3);
    evidence.sessions = {source: 'แท่ง Eightcap ที่ปิดแล้ว', observedAt: asOf,
      summary: recent.map(row => sessionName[row.session] + ' ' + priceText(row.high, 2) + '/' +
        priceText(row.low, 2) + ' (' + priceText(row.open, 2) + '→' + priceText(row.close, 2) + ')').join(' · '),
      quality: 'verified'};
    statuses.set('sessions', sourceStatus('sessions', 'verified', recent.length + ' ช่วงเซสชันจากแท่งปิด',
      'แท่ง Eightcap', asOf));
  } else {
    statuses.set('sessions', sourceStatus('sessions', 'missing', 'ไม่มีแท่ง M15 พอสำหรับแบ่งเซสชัน'));
  }

  const d1 = latestFrame(chart, analysisPeriods['1d']);
  if (d1 && d1.length >= 3) {
    const last = d1.at(-1)!;
    const recent = d1.slice(-5);
    const swingHigh = Math.max(...recent.map(bar => bar.high));
    const swingLow = Math.min(...recent.map(bar => bar.low));
    const pivot = (last.high + last.low + last.close) / 3;
    evidence.dailySr = {source: 'แท่ง D1 Eightcap ที่ปิดแล้ว', observedAt: asOf,
      summary: 'D1 ' + dateText.format(last.time * 1000) + ': H ' + priceText(last.high) + ' L ' + priceText(last.low) +
        ' C ' + priceText(last.close) + ' · Pivot ' + priceText(pivot) + ' · R1 ' + priceText(2 * pivot - last.low) +
        ' · S1 ' + priceText(2 * pivot - last.high) + ' · Swing5 ' + priceText(swingLow) + '–' + priceText(swingHigh),
      quality: d1.length >= 5 ? 'verified' : 'partial'};
    statuses.set('dailySr', sourceStatus('dailySr', d1.length >= 5 ? 'verified' : 'partial',
      'SR คำนวณจากแท่ง D1 Eightcap · ไม่ใช่ AMM', 'แท่ง D1 Eightcap', asOf));
  } else {
    statuses.set('dailySr', sourceStatus('dailySr', 'missing', 'ไม่มีแท่ง D1 ที่ปิดแล้วพอสำหรับ Daily SR'));
  }

  const useStoredSessions = storedSessions && storedSessions.asOf < asOf;
  const carryRows = useStoredSessions ? storedSessions.ranges : ranges;
  if (carryRows.length >= (useStoredSessions ? 1 : 2)) {
    const previous = useStoredSessions ? carryRows.at(-1)! : carryRows.at(-2)!;
    const before = useStoredSessions ? carryRows.at(-2) : carryRows.at(-3);
    evidence.carryOver = {source: useStoredSessions ? 'snapshot เซสชันก่อนที่ปุ่มเก็บไว้' : 'ช่วงราคาเซสชันก่อนจากแท่งปิด',
      observedAt: asOf,
      summary: sessionName[previous.session] + ' H ' + priceText(previous.high) + ' L ' + priceText(previous.low) +
        ' C ' + priceText(previous.close) + (before ? ' · ' + sessionName[before.session] + ' H ' +
          priceText(before.high) + ' L ' + priceText(before.low) : '') + ' · ระดับ carry-over',
      quality: 'verified'};
    statuses.set('carryOver', sourceStatus('carryOver', 'verified',
      useStoredSessions ? 'ระดับจาก snapshot เซสชันของปุ่มก่อนหน้า' : 'ระดับจากเซสชันก่อนหน้า',
      useStoredSessions ? 'snapshot ของปุ่ม' : 'แท่ง Eightcap', asOf));
  } else if (carryRows.length === 1) {
    statuses.set('carryOver', sourceStatus('carryOver', 'partial', 'มีเพียงเซสชันเดียว ยังไม่มีเซสชันก่อนหน้าให้เทียบ'));
  } else {
    statuses.set('carryOver', sourceStatus('carryOver', 'missing', 'ไม่มีข้อมูลเซสชันก่อนหน้า'));
  }
  if (ranges.length) writeDeskSessions(sessionKey, {asOf, symbol: chart.symbol, ranges: ranges.slice(-9)}, options.storage);

  statuses.set('amm', sourceStatus('amm', 'missing',
    'ยังไม่มีสูตร AMM ต้นฉบับที่ยืนยันได้ (VERIFY) · ไม่นำ Pivot ทั่วไปมาเรียกว่า AMM'));

  if (chart.costs) {
    const last = chart.bars.at(-1);
    const spread = chart.costs.spread;
    const bidAsk: BidAsk | undefined = chart.bidAsk ?? (last ? {
      bid: last.close - spread / 2, ask: last.close + spread / 2, time: asOf,
      status: chart.mode === 'replay' ? 'closed' : 'live', source: 'ประมาณจาก spread',
    } : undefined);
    if (bidAsk) {
      const stale = asOf - chart.costs.observedAt > 2 * HOUR;
      const summary = 'Bid ' + priceText(bidAsk.bid) + ' / Ask ' + priceText(bidAsk.ask) +
        (bidAsk.source ? ' (' + bidAsk.source + ')' : '') + ' · spread ' + priceText(chart.costs.spread) +
        ' · commission ' + priceText(chart.costs.commissionPerLot) + '/lot · slippage ' +
        priceText(chart.costs.slippage) + ' · ' + chart.costs.source;
      evidence.risk = {source: chart.costs.source, observedAt: chart.costs.observedAt,
        summary: summary.slice(0, 600), quality: stale ? 'partial' : 'verified'};
      statuses.set('risk', sourceStatus('risk', stale ? 'stale' : 'verified', stale
        ? 'ต้นทุนเก่ากว่าสองชั่วโมง ต้องวัดใหม่ก่อนเข้า'
        : 'Bid/Ask และต้นทุนพร้อมใช้คำนวณ RR', chart.costs.source, chart.costs.observedAt));
    } else {
      statuses.set('risk', sourceStatus('risk', 'partial', 'มีต้นทุนแต่ไม่มี Bid/Ask สำหรับคำนวณ'));
    }
  } else {
    statuses.set('risk', sourceStatus('risk', 'missing', 'ไม่มี spread/commission ที่วัดได้ใน snapshot นี้'));
  }

  const audit = readDeskAudit(chart.mode + ':' + (chart.symbol ?? ''), options.storage);
  if (!audit) {
    statuses.set('audit', sourceStatus('audit', 'missing', 'ยังไม่มี snapshot ของปุ่มก่อนหน้าในเครื่องนี้'));
  } else if (audit.symbol !== chart.symbol || audit.asOf >= asOf) {
    statuses.set('audit', sourceStatus('audit', 'missing', 'snapshot ก่อนหน้าไม่ตรง symbol/เวลา จึงไม่นำมาใช้'));
  } else {
    const bars = new Map<number, {time: number; high: number; low: number; close: number}>();
    for (const bar of [...chart.bars, ...(chart.contextFrames ?? []).flatMap(frame => frame.bars)])
      if (bar.time > audit.asOf && bar.time <= asOf) bars.set(bar.time, bar);
    const result = evaluateDeskAudit(audit, [...bars.values()], asOf);
    evidence.audit = {source: 'snapshot ของปุ่มและแท่งถัดมา', observedAt: asOf,
      summary: result.summary, quality: result.quality};
    statuses.set('audit', sourceStatus('audit', result.quality, result.detail,
      'snapshot ของปุ่ม', asOf));
  }

  return {evidence, statuses: sourceOrder.map(key => statuses.get(key) ?? sourceStatus(key, 'missing',
    'ยังไม่ได้ตรวจแหล่งนี้ในรอบนี้'))};
}

/* --------------------------------------------------------------- audit */

export type DeskAuditSnapshot = {
  asOf: number;
  mode: 'live' | 'replay';
  symbol?: string;
  timeframeSeconds: number;
  bias: 'long' | 'short' | 'wait';
  direction?: 'long' | 'short';
  entry?: number;
  stop?: number;
  target?: number;
  confirmation?: number;
};

const sessionStorageKey = 'xau-magic-desk-sessions:';

export function readDeskSessions(key: string, storage?: Storage): DeskSessionSnapshot | undefined {
  try {
    const target = storage ?? globalThis.localStorage;
    const parsed = JSON.parse(target.getItem(sessionStorageKey + key) ?? 'null') as DeskSessionSnapshot | null;
    if (!parsed || !Number.isFinite(parsed.asOf) || !Array.isArray(parsed.ranges) ||
        !parsed.ranges.length || parsed.ranges.length > 9) return undefined;
    if (!parsed.ranges.every(range => Number.isFinite(range.firstTime) && Number.isFinite(range.lastTime) &&
        range.firstTime <= range.lastTime && ['asia', 'london', 'newyork'].includes(range.session))) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

export function writeDeskSessions(key: string, snapshot: DeskSessionSnapshot, storage?: Storage) {
  try {
    const target = storage ?? globalThis.localStorage;
    target.setItem(sessionStorageKey + key, JSON.stringify(snapshot));
    return true;
  } catch {
    return false;
  }
}

const auditStorageKey = 'xau-magic-desk-audit:';

export function readDeskAudit(key: string, storage?: Storage): DeskAuditSnapshot | undefined {
  try {
    const target = storage ?? globalThis.localStorage;
    const parsed = JSON.parse(target.getItem(auditStorageKey + key) ?? 'null') as DeskAuditSnapshot | null;
    if (!parsed || !Number.isFinite(parsed.asOf) || !Number.isFinite(parsed.timeframeSeconds) ||
        !['live', 'replay'].includes(parsed.mode) || !['long', 'short', 'wait'].includes(parsed.bias)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

export function writeDeskAudit(snapshot: DeskAuditSnapshot, storage?: Storage) {
  try {
    const target = storage ?? globalThis.localStorage;
    target.setItem(auditStorageKey + snapshot.mode + ':' + (snapshot.symbol ?? ''), JSON.stringify(snapshot));
    return true;
  } catch {
    return false;
  }
}

export type DeskAuditResult = {summary: string; detail: string; quality: 'verified' | 'partial';
  outcome: 'target' | 'stop' | 'pending' | 'ambiguous' | 'invalidated' | 'no-trigger'};

export function evaluateDeskAudit(previous: DeskAuditSnapshot,
  bars: readonly {time: number; high: number; low: number; close: number}[], asOf: number): DeskAuditResult {
  const direction = previous.direction ?? (previous.bias === 'long' || previous.bias === 'short' ? previous.bias : undefined);
  const entry = previous.entry ?? previous.confirmation;
  if (!direction || entry === undefined || previous.stop === undefined || previous.target === undefined)
    return {summary: 'snapshot ก่อนหน้ายังไม่มี Entry/SL/TP1 ครบ', detail: 'audit ได้เพียงบางส่วน',
      quality: 'partial', outcome: 'pending'};
  const confirmation = previous.confirmation ?? entry;
  const ordered = bars.filter(bar => bar.time > previous.asOf && bar.time <= asOf)
    .sort((a, b) => a.time - b.time);
  if (!ordered.length)
    return {summary: 'ยังไม่มีแท่งปิดหลัง snapshot ก่อนหน้า', detail: 'รอแท่งถัดไปเพื่อตรวจผล',
      quality: 'partial', outcome: 'pending'};
  let triggered = false;
  for (const bar of ordered) {
    const confirmHit = direction === 'long' ? bar.close >= confirmation : bar.close <= confirmation;
    if (confirmHit) triggered = true;
    const stopHit = direction === 'long' ? bar.low <= previous.stop : bar.high >= previous.stop;
    const targetHit = direction === 'long' ? bar.high >= previous.target : bar.low <= previous.target;
    if (stopHit && targetHit)
      return {summary: 'แท่งเดียวแตะทั้ง SL และ TP1 · ต้องตรวจลำดับจริง', detail: 'audit กำกวม · ตรวจจากแท่ง OHLC ไม่ใช่ fill จริง',
        quality: 'partial', outcome: 'ambiguous'};
    if (stopHit)
      return {summary: 'ราคาแตะ SL ก่อน TP1' + (triggered ? '' : ' (ยังไม่เกิด trigger)'),
        detail: 'แผนเสียก่อนเป้า · ตรวจจากแท่ง OHLC ไม่ใช่ fill จริง',
        quality: 'verified', outcome: triggered ? 'stop' : 'invalidated'};
    if (targetHit)
      return {summary: 'ราคาแตะ TP1 แล้ว' + (triggered ? '' : ' โดยยังไม่เกิด trigger'),
        detail: 'เป้าหมายถึงก่อน SL · ตรวจจากแท่ง OHLC ไม่ใช่ fill จริง',
        quality: 'verified', outcome: 'target'};
  }
  return {summary: triggered ? 'เกิด trigger แล้ว แต่ยังไม่ถึง TP1/SL' : 'ยังไม่เกิด trigger และยังไม่แตะ SL/TP1',
    detail: ordered.length + ' แท่งหลัง snapshot · ตรวจจากแท่ง OHLC ไม่ใช่ fill จริง',
    quality: 'verified', outcome: triggered ? 'pending' : 'no-trigger'};
}

/* ----------------------------------------------------------- checklist */

export type DeskCheck = {label: string; pass: boolean; detail: string};

export function deskChecklist(chart: ChartAnalysis, collection: Pick<DeskCollection, 'statuses'>,
  plan?: DeskPlan): DeskCheck[] {
  const state = (key: DeskSourceKey) => collection.statuses.find(item => item.key === key)?.state ?? 'missing';
  const detail = (key: DeskSourceKey) => collection.statuses.find(item => item.key === key)?.detail ?? 'ไม่มีข้อมูล';
  const frameFresh = (seconds: number, name: string) => {
    const bars = latestFrame(chart, seconds) ?? (chart.timeframeSeconds === seconds ? chart.bars : undefined);
    const last = bars?.at(-1);
    const close = last ? last.time + seconds : undefined;
    const fresh = close !== undefined && chart.asOf - close < seconds;
    return {label: name + ' ปิดแท่งล่าสุด', pass: fresh, detail: last
      ? (fresh ? 'พร้อมใช้เป็น setup/trigger' : 'แท่งล่าสุดเก่าเกินหนึ่งช่วง') : 'ไม่มีข้อมูล ' + name};
  };
  return [
    frameFresh(analysisPeriods['15m'], 'M15'),
    frameFresh(analysisPeriods['5m'], 'M5'),
    {label: 'DXY', pass: state('dxy') === 'verified', detail: detail('dxy')},
    {label: 'ข่าว/ปฏิทิน', pass: state('macro') === 'verified', detail: detail('macro')},
    {label: 'ต้นทุน + Bid/Ask', pass: state('risk') === 'verified',
      detail: chart.deskEvidence?.risk?.summary ?? detail('risk')},
    {label: 'TP1 + Net RR ≥ 1.10', pass: Boolean(plan?.pass), detail: plan
      ? 'Net RR ' + plan.netR.toFixed(2) + ' · ต้นทุน ' + plan.cost.toFixed(2)
      : 'ยังไม่มี Entry/SL/TP1 ที่ตรวจได้'},
    {label: 'Daily SR', pass: state('dailySr') === 'verified', detail: detail('dailySr')},
    {label: 'AMM', pass: false, detail: detail('amm')},
    {label: 'Audit snapshot', pass: state('audit') === 'verified', detail: detail('audit')},
  ];
}

export const deskSourceName = (key: DeskSourceKey) => deskSourceLabels[key];
