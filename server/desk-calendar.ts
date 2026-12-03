import type {Connect, Plugin} from 'vite';

export const DESK_CALENDAR_SOURCES = [
  {name: 'Bureau of Labor Statistics', url: 'https://www.bls.gov/schedule/news_release/bls.ics', page: 'https://www.bls.gov/schedule/'},
  {name: 'Bureau of Economic Analysis', url: 'https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics', page: 'https://www.bea.gov/news/schedule'},
] as const;

const maxWindow = 7 * 86400;
type CalendarFeedStatus = {source: string; status: number | null; eventCount: number; error?: string};
type CalendarFeedResult = {events: CalendarScheduleEvent[]; feeds: CalendarFeedStatus[]};
const cache = new Map<string, {at: number; result: CalendarFeedResult}>();
const localRates = new Map<string, number[]>();

export type CalendarScheduleEvent = {
  title: string;
  country: 'US';
  date: string;
  scheduledAt: string;
  scheduleKnownAt?: string;
  actual?: never;
  previous?: never;
  forecast?: never;
  revised?: never;
  source: string;
  source_url: string;
  importance: 0;
};

function unfoldIcs(text: string) {
  return text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
}

function parseIcsTime(raw: string, params: string) {
  if (/^\d{8}$/.test(raw)) {
    const date = new Date(Date.UTC(+raw.slice(0, 4), +raw.slice(4, 6) - 1, +raw.slice(6, 8)));
    return date.getTime() / 1000;
  }
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(raw);
  if (!match) return undefined;
  const [, y, mo, d, h, mi, ss = '00', z] = match;
  const utc = Date.UTC(+y, +mo - 1, +d, +h, +mi, +ss) / 1000;
  if (z) return utc;
  const zone = /TZID=([^;:]+)/i.exec(params)?.[1];
  if (!zone) return undefined;
  const timeZone = zone === 'US-Eastern' || zone === 'Eastern' ? 'America/New_York' : zone;
  try {
    // Convert wall time in the declared timezone to an epoch without depending
    // on the Worker host timezone (which is UTC).
    const parts = new Intl.DateTimeFormat('en-US', {timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'}).formatToParts(new Date(utc * 1000));
    const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
    const represented = Date.UTC(+fields.year, +fields.month - 1, +fields.day, +fields.hour, +fields.minute, +fields.second) / 1000;
    return utc - (represented - utc);
  } catch {
    return undefined;
  }
}

function properties(lines: string[]) {
  const values = new Map<string, {params: string; value: string}>();
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const [head, ...params] = line.slice(0, colon).split(';');
    values.set(head.toUpperCase(), {params: params.join(';'), value: line.slice(colon + 1)});
  }
  return values;
}

function unescapeIcs(value: string) {
  return value.replace(/\\n/gi, ' ').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\').trim();
}

export function parseCalendarIcs(text: string, source: typeof DESK_CALENDAR_SOURCES[number], from: number, to: number) {
  const events: CalendarScheduleEvent[] = [];
  let block: string[] | undefined;
  for (const line of unfoldIcs(text)) {
    if (line === 'BEGIN:VEVENT') { block = []; continue; }
    if (line === 'END:VEVENT' && block) {
      const fields = properties(block);
      const start = fields.get('DTSTART');
      const title = fields.get('SUMMARY')?.value;
      const epoch = start && parseIcsTime(start.value, start.params);
      if (title && epoch !== undefined && epoch >= from && epoch <= to) {
        const stamp = fields.get('DTSTAMP')?.value;
        const known = stamp ? parseIcsTime(stamp, '') : undefined;
        const candidateUrl = fields.get('URL')?.value;
        let evidenceUrl: string = source.page;
        try {
          const parsed = new URL(candidateUrl ?? '');
          if (parsed.protocol === 'https:' && parsed.hostname === new URL(source.page).hostname) evidenceUrl = parsed.toString();
        } catch { /* fall back to the official schedule source */ }
        events.push({title: unescapeIcs(title).slice(0, 120), country: 'US',
          date: new Date(epoch * 1000).toISOString(), scheduledAt: new Date(epoch * 1000).toISOString(),
          ...(known !== undefined ? {scheduleKnownAt: new Date(known * 1000).toISOString()} : {}),
          source: source.name, source_url: evidenceUrl, importance: 0});
      }
      block = undefined;
      continue;
    }
    if (block) block.push(line);
  }
  return events;
}

async function loadEvents(from: number, to: number, send: typeof fetch) {
  const key = from + ':' + to;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.result;
  const feeds = await Promise.all(DESK_CALENDAR_SOURCES.map(async source => {
    try {
      const response = await send(source.url, {redirect: 'manual', cache: 'no-store',
        signal: AbortSignal.timeout(8000), headers: {Accept: 'text/calendar'}});
      if (!response.ok) {
        await response.body?.cancel();
        return {source: source.name, status: response.status, eventCount: 0, error: 'upstream HTTP ' + response.status,
          events: [] as CalendarScheduleEvent[]};
      }
      const events = parseCalendarIcs(await response.text(), source, from, to);
      return {source: source.name, status: response.status, eventCount: events.length, events};
    } catch (error) {
      return {source: source.name, status: null, eventCount: 0,
        error: error instanceof Error && error.name === 'TimeoutError' ? 'upstream timeout' : 'upstream fetch failed',
        events: [] as CalendarScheduleEvent[]};
    }
  }));
  const available = feeds.filter(feed => feed.status !== null && feed.status >= 200 && feed.status < 300);
  const result = {events: available.flatMap(feed => feed.events)
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt)).slice(0, 160),
    feeds: feeds.map(({events: _events, ...status}) => status)};
  cache.set(key, {at: Date.now(), result});
  return result;
}

function json(status: number, body: object | null, origin: string) {
  const headers = {'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Cache-Control': 'no-store', Vary: 'Origin'};
  return body === null ? new Response(null, {status, headers}) : Response.json(body, {status, headers});
}

function parseWindow(request: Request) {
  const url = new URL(request.url);
  const from = Date.parse(url.searchParams.get('from') ?? '') / 1000;
  const to = Date.parse(url.searchParams.get('to') ?? '') / 1000;
  return Number.isFinite(from) && Number.isFinite(to) && to > from && to - from <= maxWindow
    ? {from: Math.floor(from), to: Math.floor(to)} : undefined;
}

export async function handleDeskCalendarRequest(request: Request, options: {
  origin: string;
  allowOrigin?: (request: Request) => boolean;
  rateLimit: (key: string) => Promise<boolean>;
  rateKey: string;
  send?: typeof fetch;
  now?: () => number;
}) {
  const incoming = request.headers.get('Origin');
  const allowed = options.allowOrigin ? options.allowOrigin(request) : incoming === options.origin;
  if (!allowed) return new Response(null, {status: 403});
  const origin = incoming ?? options.origin;
  if (request.method === 'OPTIONS') return json(204, null, origin);
  if (request.method !== 'GET') return json(405, {error: 'คำขอปฏิทินไม่ถูกต้อง'}, origin);
  const window = parseWindow(request);
  if (!window) return json(400, {error: 'ช่วงเวลาปฏิทินไม่ถูกต้อง'}, origin);
  if (!await options.rateLimit(options.rateKey)) return json(429, {error: 'ส่งคำขอถี่เกินไป กรุณารอสักครู่'}, origin);
  try {
    const result = await loadEvents(window.from, window.to, options.send ?? globalThis.fetch.bind(globalThis));
    const available = result.feeds.some(feed => feed.status !== null && feed.status >= 200 && feed.status < 300);
    if (!available) return json(502, {error: 'ปฏิทินทางการยังไม่พร้อมใช้งาน', sources: result.feeds}, origin);
    return json(200, {...result, fetchedAt: Math.floor((options.now?.() ?? Date.now()) / 1000)}, origin);
  } catch {
    return json(502, {error: 'ปฏิทินทางการยังไม่พร้อมใช้งาน'}, origin);
  }
}

function localRateLimit(key: string) {
  const now = Date.now();
  const recent = (localRates.get(key) ?? []).filter(at => now - at < 60_000);
  if (recent.length >= 8) { localRates.set(key, recent); return false; }
  recent.push(now); localRates.set(key, recent); return true;
}

// Vite and Cloudflare Worker use the same parser, source list, request checks,
// window validation, rate limit contract, and JSON response shape.
export function deskCalendarBridge(): Plugin {
  function middleware(base: string): Connect.NextHandleFunction {
    return async (req, res, next) => {
      if (req.url?.split('?')[0] !== base + 'api/desk-calendar') return next();
      const host = req.headers.host ?? '';
      const address = req.socket.remoteAddress ?? '';
      const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);
      if (!loopback || !/^(127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(host) || req.headers['sec-fetch-site'] !== 'same-origin') {
        res.statusCode = 403; res.end(); return;
      }
      const origin = 'http://' + host;
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(key, value);
      if (!headers.has('Origin')) headers.set('Origin', origin);
      const request = new Request(origin + req.url, {method: req.method, headers});
      const response = await handleDeskCalendarRequest(request, {origin,
        allowOrigin: candidate => candidate.headers.get('Origin') === origin,
        rateLimit: key => Promise.resolve(localRateLimit(key)), rateKey: address + ':desk-calendar'});
      res.statusCode = response.status;
      response.headers.forEach((value, key) => res.setHeader(key, value));
      res.end(response.body ? await response.text() : undefined);
    };
  }
  return {name: 'xau-desk-calendar',
    configureServer(server) { server.middlewares.use(middleware(server.config.base)); },
    configurePreviewServer(server) { server.middlewares.use(middleware(server.config.base)); }};
}
