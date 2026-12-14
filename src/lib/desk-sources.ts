import {strFromU8, unzipSync} from 'fflate';
import {analysisPeriodWindow, analysisPeriods, type BidAsk, type ChartAnalysis, type DeskPlan} from './chart-analysis.ts';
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

// The deployed Worker uses a strict deskEvidence item schema containing only
// source, observedAt and summary. Keep quality and links in the in-page
// evidence for rendering, but omit this newer UI metadata from its request.
export function deskEvidenceForWorker(evidence: DeskEvidence | undefined): DeskEvidence | undefined {
  if (!evidence) return undefined;
  return Object.fromEntries(Object.entries(evidence).map(([key, item]) => [key, item && ({
    source: item.source,
    observedAt: item.observedAt,
    summary: item.summary,
  })])) as DeskEvidence;
}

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

function calendarFeedStatus(payload: unknown) {
  if (!payload || typeof payload !== 'object') return '';
  const body = payload as {feeds?: unknown[]; sources?: unknown[]};
  const rows = Array.isArray(body.feeds) ? body.feeds : Array.isArray(body.sources) ? body.sources : [];
  return rows.slice(0, 4).map(item => {
    if (!item || typeof item !== 'object') return '';
    const feed = item as {source?: unknown; status?: unknown; eventCount?: unknown; error?: unknown};
    const name = typeof feed.source === 'string' ? feed.source.slice(0, 70) : 'official feed';
    const http = Number.isInteger(feed.status) ? ' HTTP ' + feed.status : ' network error';
    const count = Number.isInteger(feed.eventCount) ? ' (' + feed.eventCount + ' schedule events)' : '';
    const error = typeof feed.error === 'string' ? ': ' + feed.error.slice(0, 60) : '';
    return name + http + count + error;
  }).filter(Boolean).join(' / ').slice(0, 220);
}

async function getJson(fetcher: FetchLike, url: string, init: RequestInit, ms = 6500) {
  const response = await fetcher(url, {...init, signal: timeoutSignal(init.signal ?? undefined, ms),
    cache: 'no-store', credentials: 'omit', redirect: 'error'});
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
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

export type SpdrRow = {date: number; tonnes: number; ounces: number; price?: number; publishedAt?: number};
export type SpdrCurrent = {date: number; tonnes: number; ounces: number; shares?: number;
  premiumDiscount?: number; price?: number; generatedAt?: number};

export function parseSpdrCurrent(payload: unknown): SpdrCurrent | undefined {
  const data = (payload as {data?: Record<string, {value?: string; date?: string}>})?.data;
  if (!data || typeof data !== 'object') return undefined;
  const tonnes = numeric(data.total_tonnes?.value);
  const date = data.total_tonnes?.date ? parseSpdrCurrentDate(data.total_tonnes.date) : undefined;
  const ounces = numeric(data.total_ounces?.value);
  if (tonnes === undefined || tonnes <= 0 || date === undefined || !Number.isFinite(date)) return undefined;
  const generated = (payload as {metadata?: {generatedDate?: string}})?.metadata?.generatedDate?.trim();
  const generatedAt = generated && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(generated)
    ? Date.parse(generated) / 1000 : undefined;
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
  // The official archive has date-only rows. They cannot be assigned a
  // publication instant, so they are excluded from point-in-time analysis.
  const published = rows.filter(row => row.publishedAt !== undefined && row.publishedAt <= asOf);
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

export type CalendarEvent = {title: string; country?: string; date: number; scheduledAt?: number;
  scheduleKnownAt?: number; actual?: number; actualPublishedAt?: number; actualVintage?: 'original';
  revisedActual?: number; actualRevisionAt?: number; previous?: number;
  previousKnownAt?: number; previousRevisionAt?: number; forecast?: number; forecastKnownAt?: number;
  revisedPrevious?: number; revisionAt?: number; importance?: number; unit?: string; scale?: string;
  source?: string; sourceUrl?: string};

function timestamp(value: unknown) {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return undefined;
  const parsed = Date.parse(value) / 1000;
  return Number.isFinite(parsed) ? Math.floor(parsed) : undefined;
}

export function parseCalendarEvent(value: unknown): CalendarEvent | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row.title !== 'string' || typeof row.date !== 'string') return undefined;
  const date = Date.parse(row.date) / 1000;
  if (!Number.isFinite(date)) return undefined;
  const number = (input: unknown) => typeof input === 'number' && Number.isFinite(input) ? input : undefined;
  const actualPublishedAt = timestamp(row.actualPublishedAt);
  const actualRevisionAt = timestamp(row.actualRevisionAt);
  const previousKnownAt = timestamp(row.previousKnownAt);
  const previousRevisionAt = timestamp(row.previousRevisionAt);
  const forecastKnownAt = timestamp(row.forecastKnownAt);
  const revisionAt = timestamp(row.revisionAt);
  return {title: row.title.slice(0, 120), country: typeof row.country === 'string' ? row.country : undefined,
    date: Math.floor(date), scheduledAt: timestamp(row.scheduledAt) ?? Math.floor(date),
    scheduleKnownAt: timestamp(row.scheduleKnownAt),
    actual: actualPublishedAt !== undefined && row.actualVintage === 'original' ? number(row.actual) : undefined,
    actualVintage: row.actualVintage === 'original' ? 'original' : undefined,
    actualPublishedAt: row.actualVintage === 'original' ? actualPublishedAt : undefined,
    revisedActual: actualRevisionAt !== undefined ? number(row.revisedActual) : undefined, actualRevisionAt,
    previous: previousKnownAt !== undefined && (previousRevisionAt === undefined || previousRevisionAt <= previousKnownAt)
      ? number(row.previous) : undefined,
    previousKnownAt, previousRevisionAt,
    forecast: forecastKnownAt !== undefined ? number(row.forecast) : undefined, forecastKnownAt,
    revisedPrevious: revisionAt !== undefined ? number(row.revisedPrevious) : undefined, revisionAt,
    importance: number(row.importance),
    unit: typeof row.unit === 'string' ? row.unit : undefined,
    scale: typeof row.scale === 'string' ? row.scale : undefined,
    source: typeof row.source === 'string' ? row.source.slice(0, 60) : undefined,
     sourceUrl: typeof row.source_url === 'string' ? row.source_url.slice(0, 300) :
       typeof row.sourceUrl === 'string' ? row.sourceUrl.slice(0, 300) : undefined};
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
  const actualValue = (event: CalendarEvent) => event.revisedActual !== undefined &&
    event.actualRevisionAt !== undefined && event.actualRevisionAt <= asOf
    ? event.revisedActual : event.actual !== undefined && event.actualPublishedAt !== undefined && event.actualPublishedAt <= asOf
      ? event.actual : undefined;
  const released = pool.filter(event => actualValue(event) !== undefined)
    .sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0) ||
      (b.actualRevisionAt ?? b.actualPublishedAt ?? 0) - (a.actualRevisionAt ?? a.actualPublishedAt ?? 0));
  const pending = pool.filter(event => event.date > asOf)
    .sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0) || a.date - b.date);
  const audit = (event: CalendarEvent) => (event.source ? ' · ' + event.source : '') +
    ' · กำหนด ' + clockText.format((event.scheduledAt ?? event.date) * 1000) +
    (event.scheduleKnownAt !== undefined ? ' · รู้กำหนด ' + clockText.format(event.scheduleKnownAt * 1000) : '');
  const publishedAt = (event: CalendarEvent) => event.actualRevisionAt ?? event.actualPublishedAt;
  const lines = [...released.slice(0, 4).map(event =>
    event.title + ' ' + calendarNumber(event, actualValue(event)) +
    (publishedAt(event) !== undefined ? ' · เผยแพร่ ' + clockText.format(publishedAt(event)! * 1000) : '') +
    (event.revisedActual !== undefined && event.actualRevisionAt !== undefined && event.actualRevisionAt <= asOf ? ' (actual แก้ไข)' : '') +
    (event.forecast !== undefined && event.forecastKnownAt !== undefined && event.forecastKnownAt <= asOf
      ? ' (คาด ' + calendarNumber(event, event.forecast) + ' · รู้ค่า ' + clockText.format(event.forecastKnownAt * 1000) + ')' : '') +
    (event.revisedPrevious !== undefined && event.revisionAt !== undefined && event.revisionAt <= asOf
      ? ' (ก่อนแก้ ' + calendarNumber(event, event.revisedPrevious) + ' · แก้ ' + clockText.format(event.revisionAt * 1000) + ')' :
      event.previous !== undefined && event.previousKnownAt !== undefined && event.previousKnownAt <= asOf
        ? ' (ก่อน ' + calendarNumber(event, event.previous) + ' · รู้ค่า ' + clockText.format(event.previousKnownAt * 1000) + ')' : '') + audit(event)),
  ...pending.slice(0, 3).map(event =>
    (event.forecast !== undefined && event.forecastKnownAt !== undefined && event.forecastKnownAt <= asOf
      ? 'รอ ' + event.title + ' คาด ' + calendarNumber(event, event.forecast) +
        ' · รู้ค่า ' + clockText.format(event.forecastKnownAt * 1000)
      : 'รอ ' + event.title) +
    (event.previous !== undefined && event.previousKnownAt !== undefined && event.previousKnownAt <= asOf
      ? ' (ก่อน ' + calendarNumber(event, event.previous) + ' · รู้ค่า ' + clockText.format(event.previousKnownAt * 1000) + ')' : '') + audit(event))];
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

  const [spdr, calendar] = await Promise.allSettled([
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
      const upstream = await fetcher(url, {signal: timeoutSignal(signal, 8000), cache: 'no-store',
        credentials: 'omit', redirect: 'error'});
      let payload: unknown;
      try { payload = await upstream.json(); } catch { payload = undefined; }
      return {httpStatus: upstream.status, payload};
    })(),
  ]);

  statuses.dxy = sourceStatus('dxy', 'missing',
    'ยังไม่พบ feed DXY ฟรีที่มีสิทธิ์ใช้งานและแท่งปิดพร้อม timestamp; ICE ต้องใช้ feed มีสิทธิ์, TradingView ห้าม scrape, FRED DTWEXBGS เป็น broad USD ไม่ใช่ ICE DXY, Eightcap USDX ที่ตรวจคืน XAUUSD');

  if (spdr.status === 'fulfilled') {
    const {current, archive} = spdr.value;
    const maximum = archive ? spdrFlow(archive, asOf) : undefined;
    const usableCurrent = chart.mode === 'live' && current?.generatedAt !== undefined && current.generatedAt <= asOf
      ? current : undefined;
    const useCurrent = usableCurrent && (!maximum || usableCurrent.date >= maximum.latest.date);
    const latest = useCurrent ? {date: usableCurrent.date, tonnes: usableCurrent.tonnes, ounces: usableCurrent.ounces,
      publishedAt: usableCurrent.generatedAt}
      : maximum?.latest;
    const previous = maximum && latest
      ? (latest.date > maximum.latest.date ? maximum.latest : maximum.previous)
      : undefined;
    const change = latest && previous ? latest.tonnes - previous.tonnes : undefined;
    if (latest) {
      const publishedAt = latest.publishedAt;
      const stale = asOf - latest.date > 5 * 86400;
      const quality = change === undefined || stale || publishedAt === undefined ? 'partial' : 'verified';
      const summary = 'ถือทอง ' + priceText(latest.tonnes, 2) + ' ตัน (' + dateText.format(latest.date * 1000) + ')' +
        (change !== undefined ? ' · ' + (change >= 0 ? '+' : '') + priceText(change, 2) + ' ตันจาก ' +
          priceText(previous!.tonnes, 2) + ' ตัน (' + dateText.format(previous!.date * 1000) + ')' : ' · ไม่มีเวลาเผยแพร่แถวก่อนหน้า') +
        ' · SPDR GLD official · เผยแพร่ ' + (publishedAt ? clockText.format(publishedAt * 1000) : 'ไม่มี timestamp ที่ตรวจได้');
      evidence.spdr = {source: 'SPDR Gold Shares official', observedAt: publishedAt ?? asOf,
        summary, quality, links: [{label: 'SPDR Gold Shares', url: 'https://www.spdrgoldshares.com/usa/gld/'}]};
      statuses.spdr = sourceStatus('spdr', stale ? 'stale' : quality, stale
        ? 'holdings เก่ากว่า 5 วัน ต้องตรวจรอบใหม่'
        : quality === 'verified'
          ? 'holdings ณ ' + dateText.format(latest.date * 1000) + ' · daily flow จาก SPDR GLD'
          : 'มี holdings แต่ยังไม่มี timestamp เผยแพร่ที่ตรวจได้ของทุกแถวสำหรับ flow',
      'SPDR Gold Shares official', publishedAt ?? asOf);
    } else if (chart.mode === 'live' && current && current.date <= asOf) {
      const previous = archive?.filter(row => row.date < current.date).at(-1);
      const change = previous ? current.tonnes - previous.tonnes : undefined;
      const detail = 'ยอดถือทองที่แหล่งทางการแสดงตอนดึงข้อมูล ' + priceText(current.tonnes, 2) +
        ' ตัน (' + dateText.format(current.date * 1000) + ')' +
        (change === undefined ? '' : ' · ต่างจากยอด ' + dateText.format(previous!.date * 1000) + ' ' +
          (change >= 0 ? '+' : '') + priceText(change, 2) + ' ตัน') +
        ' · เวลาเผยแพร่ยังยืนยันไม่ได้ จึงใช้เป็นข้อมูลอ้างอิงและไม่ใช้กับ Replay';
      statuses.spdr = sourceStatus('spdr', asOf - current.date > 5 * 86400 ? 'stale' : 'partial',
        detail, 'SPDR Gold Shares official');
    } else {
      statuses.spdr = sourceStatus('spdr', 'missing', chart.mode === 'replay'
        ? 'Replay งดใช้ archive ที่มีเพียงวันที่และงด date+36h ซึ่งเป็นกรอบประมาณ ไม่ใช่เวลาประกาศจริง'
        : 'SPDR generatedDate ไม่มี timezone ที่ยืนยันได้ หรือ timestamp ใหม่กว่า asOf; archive ไม่มีเวลาประกาศจริง');
    }
  } else {
    statuses.spdr = sourceStatus('spdr', 'missing', 'ดึง SPDR GLD ไม่ได้ในรอบนี้');
  }

  if (calendar.status === 'fulfilled') {
    const from = asOf - 48 * HOUR;
    const to = chart.mode === 'replay' ? asOf : asOf + 24 * HOUR;
    const {httpStatus, payload} = calendar.value;
    const response = payload as {events?: unknown[]; fetchedAt?: number} | undefined;
    const feedStatus = calendarFeedStatus(payload);
    const sourceTime = response?.fetchedAt !== undefined && Number.isFinite(response.fetchedAt)
      ? Math.floor(response.fetchedAt) : asOf;
    const retrievalTime = chart.mode === 'live' && sourceTime > 0
      ? ' · retrieved ' + new Date(sourceTime * 1000).toISOString()
      : chart.mode === 'replay' ? ' · Replay fetch health only; not market evidence' : '';
    const requestStatus = 'Worker calendar HTTP ' + httpStatus + (feedStatus ? ' · ' + feedStatus : '') + retrievalTime;
    const statusObservedAt = sourceTime <= asOf ? sourceTime : undefined;
    const scheduled = httpStatus >= 200 && httpStatus < 300
      ? selectCalendarEvents(payload, from, to).filter(event => event.scheduleKnownAt !== undefined && event.scheduleKnownAt <= asOf)
      : [];
    const visible = scheduled.map(event => ({...event,
      actual: event.actualVintage === 'original' && event.actualPublishedAt !== undefined && event.actualPublishedAt <= asOf
        ? event.actual : undefined,
      revisedActual: event.actualRevisionAt !== undefined && event.actualRevisionAt <= asOf ? event.revisedActual : undefined,
      forecast: event.forecastKnownAt !== undefined && event.forecastKnownAt <= asOf ? event.forecast : undefined,
      previous: event.previousKnownAt !== undefined && event.previousKnownAt <= asOf &&
        (event.previousRevisionAt === undefined || event.previousRevisionAt <= asOf) ? event.previous : undefined,
      revisedPrevious: event.revisionAt !== undefined && event.revisionAt <= asOf ? event.revisedPrevious : undefined,
    }));
    const {released, pending, lines} = summarizeCalendar(visible, asOf);
    const hasUntimedValues = visible.some(event => event.actual !== undefined || event.previous !== undefined || event.forecast !== undefined);
    const summary = lines.length ? lines.join(' · ') : visible.length
      ? visible.length + ' กำหนดการที่มี timestamp รู้กำหนดแล้ว · ยังไม่มี actual/forecast ที่มีเวลาประกาศต้นฉบับ · ไม่ประเมินค่าที่ไม่มีเวลาเผยแพร่'
      : 'ไม่มีกำหนดการทางการที่ยืนยันเวลาได้ ณ asOf · ไม่ประเมินข่าวนอกปฏิทิน และไม่ได้แปลว่าไม่มีข่าว';
    const links = visible.filter(event => event.sourceUrl)
      .slice(0, 8).map(event => ({label: (event.title + ' · ' + (event.source ?? 'Official source')).slice(0, 60), url: event.sourceUrl!}));
    if (visible.length) evidence.macro = {source: 'Official BLS / BEA calendar schedules', observedAt: asOf,
      summary: summary.slice(0, 600), quality: 'partial', ...(links.length ? {links} : {})};
    statuses.macro = sourceStatus('macro', visible.length ? 'partial' : 'missing',
      visible.length + ' กำหนดการทางการที่ timestamp รองรับ · actual/previous/forecast/revision ต้องมีเวลาประกาศและลิงก์รุ่นข้อมูลรายเหตุการณ์; ' +
      (hasUntimedValues ? 'ตัดค่าที่ไม่ยืนยันเวลารุ่นข้อมูลออก; ' : 'แหล่งนี้ไม่มีค่าประกาศ/forecast รุ่นต้นฉบับ; ') +
      'ไม่ประเมินข่าวที่ไม่มีกำหนดการ และการขาดรายการไม่แปลว่าไม่มีข่าว',
      'BLS / BEA official schedule', statusObservedAt);
    const macroStatus = statuses.macro!;
    const conciseDetail = (requestStatus + ' · ' + macroStatus.detail).slice(0, 320);
    statuses.macro = sourceStatus('macro', httpStatus >= 200 && httpStatus < 300 ? macroStatus.state : 'missing',
      conciseDetail, macroStatus.source, statusObservedAt);
  } else {
    statuses.macro = sourceStatus('macro', 'missing', 'ดึงกำหนดการ BLS/BEA ทางการไม่ได้จาก bridge รอบนี้');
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

  const bidAsk: BidAsk | undefined = chart.bidAsk && chart.bidAsk.time <= asOf ? chart.bidAsk : undefined;
  const costs = chart.costs;
  const staleQuote = bidAsk ? asOf - bidAsk.time > 2 * HOUR : false;
  const staleCosts = costs ? asOf - costs.observedAt > 2 * HOUR : false;
  const verifiedCosts = Boolean(costs?.basis === 'broker' && bidAsk && !staleQuote && !staleCosts && bidAsk.status === 'live');
  if (bidAsk) {
    const spread = bidAsk.ask - bidAsk.bid;
    const summary = 'Bid ' + priceText(bidAsk.bid) + ' / Ask ' + priceText(bidAsk.ask) +
      ' · spread จาก quote จริง ' + priceText(spread) +
      (costs ? ' · ' + (costs.basis === 'broker' ? 'ต้นทุนที่ระบุ broker' : 'ต้นทุนจำลอง') +
        ' commission ' + priceText(costs.commissionPerLot) + '/lot · slippage ' + priceText(costs.slippage) :
        ' · commission/slippage ยังไม่มีข้อมูลที่ตรวจได้') +
      ' · ' + (bidAsk.source ?? 'feed quote');
    evidence.risk = {source: bidAsk.source ?? 'feed quote', observedAt: bidAsk.time,
      summary: summary.slice(0, 600), quality: verifiedCosts ? 'verified' : 'partial'};
    statuses.set('risk', sourceStatus('risk', staleQuote || staleCosts ? 'stale' : verifiedCosts ? 'verified' : 'partial',
      staleQuote || staleCosts ? 'Bid/Ask หรือต้นทุนเก่ากว่าสองชั่วโมง' : verifiedCosts
        ? 'Bid/Ask และต้นทุน broker มี timestamp สำหรับคำนวณ RR' : 'มี Bid/Ask จริง แต่ยังไม่มีต้นทุน broker ครบ; Net RR ยังไม่ยืนยัน',
      bidAsk.source ?? costs?.source ?? 'feed quote', bidAsk.time));
  } else if (costs) {
    evidence.risk = {source: costs.source, observedAt: costs.observedAt,
      summary: 'ต้นทุน ' + (costs.basis === 'broker' ? 'ที่ระบุ broker แต่ไม่มี Bid/Ask จริง' : 'จำลองจากกติกา') +
        ' · spread ' + priceText(costs.spread) + ' · commission ' + priceText(costs.commissionPerLot) +
        '/lot · slippage ' + priceText(costs.slippage) + ' · ไม่มี Bid/Ask ที่ timestamp ตรงกับ asOf', quality: 'partial'};
    statuses.set('risk', sourceStatus('risk', staleCosts ? 'stale' : 'partial',
      staleCosts ? 'ต้นทุนเก่ากว่าสองชั่วโมง' : 'ต้นทุนจำลอง/ไม่มี Bid-Ask จริง · Net RR ยังไม่ยืนยัน', costs.source, costs.observedAt));
  } else {
    statuses.set('risk', sourceStatus('risk', 'missing', 'ไม่มี Bid/Ask และ commission/slippage ที่ตรวจสอบได้ใน snapshot'));
  }

  const audit = readDeskAudit(chart.mode + ':' + (chart.symbol ?? ''), options.storage);
  if (!audit) {
    statuses.set('audit', sourceStatus('audit', 'missing', 'ยังไม่มี snapshot ของปุ่มก่อนหน้าในเครื่องนี้'));
  } else if (audit.symbol !== chart.symbol || audit.asOf >= asOf) {
    statuses.set('audit', sourceStatus('audit', 'missing', 'snapshot ก่อนหน้าไม่ตรง symbol/เวลา จึงไม่นำมาใช้'));
  } else {
    const triggerTimeframe = audit.triggerTimeframeSeconds ?? analysisPeriods['5m'];
    const bars = latestFrame(chart, triggerTimeframe) ?? [];
    const closed = bars.map(bar => ({...bar, timeframeSeconds: triggerTimeframe,
      closeTime: analysisPeriodWindow(bar.time, triggerTimeframe, chart.calendar ?? 'eightcap').close}));
    const result = evaluateDeskAudit(audit, closed, asOf);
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
  triggerTimeframeSeconds?: number;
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

export type DeskAuditResult = {summary: string; detail: string; quality: 'partial';
  outcome: 'target' | 'stop' | 'pending' | 'ambiguous' | 'invalidated' | 'no-trigger';
  triggeredAt?: number; touches: string[]; fillEvidence: 'none'};

export function evaluateDeskAudit(previous: DeskAuditSnapshot,
  bars: readonly {time: number; closeTime?: number; timeframeSeconds?: number; high: number; low: number; close: number}[], asOf: number): DeskAuditResult {
  const direction = previous.direction ?? (previous.bias === 'long' || previous.bias === 'short' ? previous.bias : undefined);
  const entry = previous.entry ?? previous.confirmation;
  const empty = (summary: string, detail: string, outcome: DeskAuditResult['outcome'] = 'pending',
    touches: string[] = [], triggeredAt?: number): DeskAuditResult => ({summary, detail, outcome, touches,
      ...(triggeredAt !== undefined ? {triggeredAt} : {}), quality: 'partial', fillEvidence: 'none'});
  if (!direction || entry === undefined || previous.stop === undefined || previous.target === undefined)
    return empty('snapshot ก่อนหน้ายังไม่มี Entry/SL/TP1 ครบ', 'audit ได้เพียงบางส่วน');
  const confirmation = previous.confirmation ?? entry;
  const timeframe = previous.triggerTimeframeSeconds ?? analysisPeriods['5m'];
  const ordered = bars.filter(bar => (bar.timeframeSeconds ?? timeframe) === timeframe && bar.time >= previous.asOf &&
    (bar.closeTime ?? bar.time + timeframe) <= asOf)
    .sort((a, b) => (a.closeTime ?? a.time + timeframe) - (b.closeTime ?? b.time + timeframe));
  if (!ordered.length)
    return empty('ยังไม่มีแท่ง M5 ปิดครบหลัง snapshot ก่อนหน้า', 'ตัดแท่งที่เปิดก่อน snapshot หรือปิดหลัง cursor ออก');
  let triggered = false;
  let triggeredAt: number | undefined;
  let targetBeforeTrigger = false;
  const touches: string[] = [];
  for (const bar of ordered) {
    const confirmHit = direction === 'long' ? bar.close >= confirmation : bar.close <= confirmation;
    const stopHit = direction === 'long' ? bar.low <= previous.stop : bar.high >= previous.stop;
    const targetHit = direction === 'long' ? bar.high >= previous.target : bar.low <= previous.target;
    const closeTime = bar.closeTime ?? bar.time + timeframe;
    if (!triggered) {
      if (!confirmHit) {
        if (stopHit) return empty('แตะ SL ก่อนแท่งยืนยัน M5 ปิด', 'แผน invalidated จาก OHLC ก่อน trigger; ไม่มี fill จริง', 'invalidated', ['SL ก่อน trigger']);
        if (targetHit) { targetBeforeTrigger = true; touches.push('TP1 ก่อน trigger'); }
        continue;
      }
      triggered = true;
      triggeredAt = closeTime;
      touches.push('M5 close trigger');
      if (stopHit || targetHit) {
        if (stopHit) touches.push('SL ในแท่ง trigger');
        if (targetHit) touches.push('TP1 ในแท่ง trigger');
        return empty('เกิด trigger แต่มีการแตะระดับในแท่งยืนยันเดียวกัน · ลำดับ OHLC กำกวม',
          'แยก trigger close ออกจากการแตะในแท่งเดียวกัน; ผลหลัง trigger ยังตัดสินไม่ได้ และไม่มี fill จริง',
          'ambiguous', touches, triggeredAt);
      }
      continue;
    }
    if (stopHit) touches.push('SL หลัง trigger');
    if (targetHit) touches.push('TP1 หลัง trigger');
    if (stopHit && targetHit)
      return empty('หลัง trigger มีแท่งแตะทั้ง SL และ TP1 · ลำดับ OHLC กำกวม',
        'ผลเป็น simulation จากแท่ง M5; ไม่มีข้อมูล fill จริง', 'ambiguous', touches, triggeredAt);
    if (stopHit) return empty('แตะ SL หลัง trigger (ผลจำลอง)', 'ยืนยันจากแท่ง M5 OHLC; ไม่มีข้อมูล fill จริง', 'stop', touches, triggeredAt);
    if (targetHit) return empty('แตะ TP1 หลัง trigger (ผลจำลอง)', 'ยืนยันจากแท่ง M5 OHLC; ไม่มีข้อมูล fill จริง', 'target', touches, triggeredAt);
  }
  return empty(triggered ? 'เกิด trigger ที่ M5 close แล้ว แต่ยังไม่ถึง TP1/SL' :
    targetBeforeTrigger ? 'TP1 ถูกแตะก่อน trigger · ยังไม่มีเงื่อนไขเข้า' : 'ยังไม่เกิด trigger และยังไม่แตะ SL/TP1',
  ordered.length + ' แท่ง M5 ปิดหลัง snapshot · ผลจำลองจาก OHLC; ไม่มีข้อมูล fill จริง',
  triggered ? 'pending' : 'no-trigger', touches, triggeredAt);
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
      ? plan.netR === undefined ? 'Gross RR ' + plan.grossR.toFixed(2) + ' · Net RR ไม่มีข้อมูลต้นทุนจริง'
        : 'Gross RR ' + plan.grossR.toFixed(2) + ' · Net RR ' + (plan.netQuality === 'simulated' ? 'จำลอง ' : '') +
          plan.netR.toFixed(2) + (plan.cost === undefined ? '' : ' · ต้นทุน ' + plan.cost.toFixed(2))
      : 'ยังไม่มี Entry/SL/TP1 ที่ตรวจได้'},
    {label: 'Daily SR', pass: state('dailySr') === 'verified', detail: detail('dailySr')},
    {label: 'AMM', pass: false, detail: detail('amm')},
    {label: 'Audit snapshot', pass: state('audit') === 'verified', detail: detail('audit')},
  ];
}

export const deskSourceName = (key: DeskSourceKey) => deskSourceLabels[key];
