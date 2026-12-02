import type {Connect, Plugin} from 'vite';

const endpoint = 'https://economic-calendar.tradingview.com/events';
const cache = new Map<string, {at: number; events: unknown[]}>();

type CalendarRow = {date?: string; country?: string; importance?: number};

function calendarRows(payload: unknown): unknown[] {
  const result = (payload as {result?: unknown})?.result;
  if (!Array.isArray(result)) throw new Error('calendar response unreadable');
  return result.filter(row => row && typeof row === 'object' &&
    (row as CalendarRow).country === 'US' && ((row as CalendarRow).importance ?? 0) >= 0).slice(0, 160);
}

export async function fetchCalendar(from: number, to: number, send: typeof fetch = fetch) {
  const key = from + ':' + to;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.events;
  const url = new URL(endpoint);
  url.searchParams.set('from', new Date(from * 1000).toISOString());
  url.searchParams.set('to', new Date(to * 1000).toISOString());
  url.searchParams.set('countries', 'US');
  const response = await send(url, {
    redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36',
      Origin: 'https://www.tradingview.com',
      Referer: 'https://www.tradingview.com/',
      Accept: 'application/json',
    },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('calendar HTTP ' + response.status);
  }
  const events = calendarRows(await response.json());
  cache.set(key, {at: Date.now(), events});
  return events;
}

// The browser cannot read the public calendar directly because TradingView
// checks Origin/Referer. Keep that request server-side and expose only a
// narrow, validated time window. The site Worker mirrors this route.
export function deskCalendarBridge(): Plugin {
  function middleware(base: string): Connect.NextHandleFunction {
    return async (req, res, next) => {
      if (req.url?.split('?')[0] !== base + 'api/desk-calendar') return next();
      const reply = (status: number, body: object) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify(body));
      };
      const host = req.headers.host ?? '';
      const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
      // A same-origin GET normally has no Origin header; sec-fetch-site plus
      // the loopback host is the boundary here.
      const sameOrigin = req.headers.origin === undefined || req.headers.origin === 'http://' + host;
      if (!loopback || !/^(127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/.test(host)
        || !sameOrigin || req.headers['sec-fetch-site'] !== 'same-origin')
        return reply(403, {error: 'เปิดฟีเจอร์นี้ผ่านเว็บในเครื่อง'});
      if (req.method !== 'GET') return reply(405, {error: 'คำขอปฏิทินไม่ถูกต้อง'});
      const url = new URL(req.url, 'http://' + host);
      const from = Date.parse(url.searchParams.get('from') ?? '') / 1000;
      const to = Date.parse(url.searchParams.get('to') ?? '') / 1000;
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 7 * 86400)
        return reply(400, {error: 'ช่วงเวลาปฏิทินไม่ถูกต้อง'});
      try {
        const events = await fetchCalendar(Math.floor(from), Math.floor(to));
        reply(200, {events, fetchedAt: Math.floor(Date.now() / 1000)});
      } catch {
        reply(502, {error: 'ปฏิทินเศรษฐกิจไม่พร้อมใช้งาน'});
      }
    };
  }
  return {
    name: 'xau-desk-calendar',
    configureServer(server) { server.middlewares.use(middleware(server.config.base)); },
    configurePreviewServer(server) { server.middlewares.use(middleware(server.config.base)); },
  };
}
