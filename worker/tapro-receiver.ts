import {
  parseTaproAt,
  parseTaproWebhookEvent,
  taproWebhookSchema,
  type TaproWebhookEvent,
} from '../src/lib/tapro-webhook-schema.ts';

// Minimal KV surface so the handler can run in Workers and in Node tests.
export type TaproKv = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: {expirationTtl?: number}): Promise<void>;
  list(options?: {prefix?: string; limit?: number}): Promise<{keys: Array<{name: string}>}>;
};

export type TaproWorkerEnv = {
  TAPRO_EVENTS: TaproKv;
  TAPRO_WEBHOOK_TOKEN?: string;
  TAPRO_ALLOWED_ORIGIN?: string;
};

const maxBody = 32 * 1024;
const maxEvents = 500;
const eventTtl = 30 * 86400;
const kindRank: Record<string, number> = {WAIT: 1, LIVE: 2, TP: 3, SL: 3};
const jsonHeaders = {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'};

async function digest(value: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// Reverse the event time so KV's lexicographic list returns the newest first.
async function eventKey(event: TaproWebhookEvent): Promise<string> {
  const at = parseTaproAt(event.at) ?? 0;
  return 'event:' + String(9_999_999_999 - at).padStart(10, '0') + ':' + await digest(event.eventId);
}

async function stateKey(event: TaproWebhookEvent): Promise<string> {
  return 'state:' + await digest(event.order.runId + '\u0000' + event.order.username);
}

function allowedOrigin(request: Request, env: TaproWorkerEnv): string {
  const origin = request.headers.get('Origin') ?? '';
  const configured = String(env.TAPRO_ALLOWED_ORIGIN ?? '').trim();
  const allowed = (configured || 'https://basssg.github.io').split(',').map(item => item.trim()).filter(Boolean);
  return origin && allowed.includes(origin) ? origin : '';
}

function cors(origin: string): Record<string, string> {
  return origin ? {'access-control-allow-origin': origin, vary: 'Origin'} : {};
}

function json(status: number, body: unknown, origin = ''): Response {
  return new Response(JSON.stringify(body), {status, headers: {...jsonHeaders, ...cors(origin)}});
}

async function storedEvent(env: TaproWorkerEnv, key: string): Promise<TaproWebhookEvent | null> {
  const raw = await env.TAPRO_EVENTS.get(key);
  if (!raw) return null;
  try {
    const valid = parseTaproWebhookEvent(JSON.parse(raw));
    return valid.ok ? valid.event : null;
  } catch {
    return null;
  }
}

async function duplicate(env: TaproWorkerEnv, event: TaproWebhookEvent): Promise<boolean> {
  if (await env.TAPRO_EVENTS.get(await eventKey(event))) return true;
  const last = await env.TAPRO_EVENTS.get(await stateKey(event));
  if (!last) return false;
  try {
    const previous = JSON.parse(last) as {kind?: string};
    return kindRank[event.kind] <= kindRank[String(previous.kind ?? '')];
  } catch {
    return false;
  }
}

async function readEvents(env: TaproWorkerEnv, since: number, limit: number): Promise<TaproWebhookEvent[]> {
  const listed = await env.TAPRO_EVENTS.list({prefix: 'event:', limit: maxEvents});
  const events: TaproWebhookEvent[] = [];
  for (const key of listed.keys) {
    const event = await storedEvent(env, key.name);
    const at = event ? parseTaproAt(event.at) : null;
    if (event && at !== null && at >= since) events.push(event);
  }
  events.sort((left, right) => (parseTaproAt(left.at) ?? 0) - (parseTaproAt(right.at) ?? 0));
  return events.slice(-limit);
}

async function post(request: Request, env: TaproWorkerEnv, origin: string): Promise<Response> {
  const token = String(env.TAPRO_WEBHOOK_TOKEN ?? '').trim();
  // Fail closed: a Worker with no secret must never accept writes.
  if (!token) return json(503, {ok: false, error: 'receiver token is not configured'}, origin);
  const supplied = String(request.headers.get('x-tapro-token') ?? '')
    || String(request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (supplied !== token) return json(401, {ok: false, error: 'invalid or missing token'}, origin);
  const raw = await request.text();
  if (raw.length > maxBody) return json(413, {ok: false, error: 'request body too large'}, origin);
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return json(400, {ok: false, error: 'invalid JSON'}, origin); }
  const valid = parseTaproWebhookEvent(parsed);
  if (!valid.ok) return json(400, {ok: false, error: valid.error}, origin);
  const event = valid.event;
  if (await duplicate(env, event)) {
    return json(200, {ok: true, accepted: true, duplicate: true, eventId: event.eventId}, origin);
  }
  await env.TAPRO_EVENTS.put(await eventKey(event), JSON.stringify(event), {expirationTtl: eventTtl});
  await env.TAPRO_EVENTS.put(await stateKey(event), JSON.stringify({kind: event.kind, at: event.at, eventId: event.eventId}), {expirationTtl: eventTtl});
  return json(200, {ok: true, accepted: true, duplicate: false, eventId: event.eventId}, origin);
}

export default {
  async fetch(request: Request, env: TaproWorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const origin = allowedOrigin(request, env);
    if (request.method === 'OPTIONS') {
      if (!origin) return json(403, {ok: false, error: 'origin not allowed'});
      return new Response(null, {status: 204, headers: {
        ...cors(origin),
        'access-control-allow-methods': 'GET,POST,OPTIONS',
        'access-control-allow-headers': 'content-type,x-tapro-token,authorization',
        'access-control-max-age': '86400',
      }});
    }
    if (url.pathname === '/api/tapro-webhook' && request.method === 'GET') {
      const token = String(env.TAPRO_WEBHOOK_TOKEN ?? '').trim();
      return json(200, {ok: true, service: 'TAPro Signal webhook receiver', schema: taproWebhookSchema,
        storage: 'cloudflare-kv', auth: Boolean(token)}, origin);
    }
    if (url.pathname === '/api/tapro-webhook' && request.method === 'POST') {
      return post(request, env, origin);
    }
    if (url.pathname === '/api/tapro-events' && request.method === 'GET') {
      const sinceValue = Number(url.searchParams.get('since') ?? 0);
      const limitValue = Number(url.searchParams.get('limit') ?? 100);
      const since = Number.isFinite(sinceValue) ? Math.max(0, sinceValue) : 0;
      const limit = Number.isFinite(limitValue) ? Math.max(1, Math.min(500, limitValue)) : 100;
      const events = await readEvents(env, since, limit);
      return json(200, {ok: true, schema: taproWebhookSchema, events}, origin);
    }
    return json(404, {ok: false, error: 'unknown TAPro route'}, origin);
  },
};
