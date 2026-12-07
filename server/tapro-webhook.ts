import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import type {IncomingMessage, ServerResponse} from 'node:http';
import type {Connect, Plugin} from 'vite';
import {parseTaproAt, parseTaproWebhookEvent, taproWebhookSchema, type TaproWebhookEvent} from '../src/lib/tapro-webhook-schema.ts';

const maxBody = 32 * 1024;
const maxEvents = 5000;
const defaultStore = '.tapro-webhook-events.json';

type Options = {token?: string; storePath?: string};
type Store = {events: TaproWebhookEvent[]; ids: Set<string>; stateKeys: Set<string>; lastKinds: Map<string, string>};

function eventKey(event: TaproWebhookEvent): string {
  return [event.order.runId, event.order.username, event.kind, event.at].join('|');
}
function orderKey(event: TaproWebhookEvent): string {
  return event.order.runId + '|' + event.order.username;
}
const kindRank: Record<string, number> = {WAIT: 1, LIVE: 2, TP: 3, SL: 3};

async function loadStore(path: string): Promise<Store> {
  const store: Store = {events: [], ids: new Set(), stateKeys: new Set(), lastKinds: new Map()};
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8'));
    if (!Array.isArray(parsed)) return store;
    for (const item of parsed.slice(-maxEvents)) {
      const valid = parseTaproWebhookEvent(item);
      if (!valid.ok) continue;
      store.events.push(valid.event);
      store.ids.add(valid.event.eventId);
      store.stateKeys.add(eventKey(valid.event));
      store.lastKinds.set(orderKey(valid.event), valid.event.kind);
    }
  } catch { /* First run, or unreadable store. */ }
  return store;
}

async function persist(path: string, store: Store): Promise<void> {
  if (!path) return;
  await mkdir(dirname(path), {recursive: true});
  const temp = path + '.tmp';
  await writeFile(temp, JSON.stringify(store.events.slice(-maxEvents)), 'utf8');
  await rename(temp, path);
}

function json(res: ServerResponse, status: number, value: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(value));
}

function cors(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type,x-tapro-token,authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function tokenOK(req: IncomingMessage, token: string): boolean {
  if (!token) return true;
  const supplied = String(req.headers['x-tapro-token'] ?? '') || String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  return supplied === token;
}

async function body(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBody) throw Error('Request body too large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export type TaproWebhookReceiver = {
  handle: Connect.NextHandleFunction;
  health: () => {ok: boolean; service: string; schema: string; events: number; auth: boolean};
  events: () => TaproWebhookEvent[];
};

export function createTaproWebhookReceiver(options: Options = {}): TaproWebhookReceiver {
  const token = String(options.token ?? '');
  const storePath = options.storePath === undefined ? resolve(process.cwd(), defaultStore) : options.storePath;
  let store: Store = {events: [], ids: new Set(), stateKeys: new Set(), lastKinds: new Map()};
  let loaded: Promise<void> | null = null;
  const clients = new Set<ServerResponse>();
  const ensure = () => loaded ??= loadStore(storePath).then(value => { store = value; });

  const broadcast = (event: TaproWebhookEvent) => {
    const payload = 'data: ' + JSON.stringify(event) + '\n\n';
    for (const client of clients) {
      try { client.write(payload); } catch { clients.delete(client); }
    }
  };

  const handle: Connect.NextHandleFunction = async (req, res, next) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/tapro-')) return next();
    cors(res);
    await ensure();
    if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }
    if (url.pathname === '/api/tapro-webhook' && req.method === 'GET') {
      json(res, 200, {ok: true, service: 'TAPro Signal webhook receiver', schema: taproWebhookSchema, events: store.events.length, auth: Boolean(token)});
      return;
    }
    if (url.pathname === '/api/tapro-webhook' && req.method === 'POST') {
      if (!token) { json(res, 503, {ok: false, error: 'receiver token is not configured'}); return; }
      if (!tokenOK(req, token)) { json(res, 401, {ok: false, error: 'invalid or missing token'}); return; }
      let text: string;
      try { text = await body(req); } catch (error) { json(res, 413, {ok: false, error: (error as Error).message}); return; }
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { json(res, 400, {ok: false, error: 'invalid JSON'}); return; }
      const valid = parseTaproWebhookEvent(parsed);
      if (!valid.ok) { json(res, 400, {ok: false, error: valid.error}); return; }
      const event = valid.event;
      const key = eventKey(event);
      const lastKind = store.lastKinds.get(orderKey(event));
      if (store.ids.has(event.eventId) || store.stateKeys.has(key) || (lastKind !== undefined && kindRank[event.kind] <= kindRank[lastKind])) {
        json(res, 200, {ok: true, accepted: true, duplicate: true, eventId: event.eventId, stored: store.events.length});
        return;
      }
      store.events.push(event);
      store.ids.add(event.eventId);
      store.stateKeys.add(key);
      store.lastKinds.set(orderKey(event), event.kind);
      if (store.events.length > maxEvents) {
        const removed = store.events.splice(0, store.events.length - maxEvents);
        for (const old of removed) {
          store.ids.delete(old.eventId);
          store.stateKeys.delete(eventKey(old));
        }
        store.lastKinds = new Map(store.events.map(event => [orderKey(event), event.kind]));
      }
      try { await persist(storePath, store); } catch { /* Keep serving in memory if disk fails. */ }
      broadcast(event);
      json(res, 200, {ok: true, accepted: true, duplicate: false, eventId: event.eventId, stored: store.events.length});
      return;
    }
    if (url.pathname === '/api/tapro-events' && req.method === 'GET') {
      const since = Number(url.searchParams.get('since') ?? 0);
      const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit') ?? 100)));
      const events = store.events
        .filter(event => (parseTaproAt(event.at) ?? 0) >= (Number.isFinite(since) ? since : 0))
        .sort((a, b) => (parseTaproAt(a.at) ?? 0) - (parseTaproAt(b.at) ?? 0))
        .slice(-limit);
      json(res, 200, {ok: true, schema: taproWebhookSchema, events});
      return;
    }
    if (url.pathname === '/api/tapro-events/stream' && req.method === 'GET') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Connection', 'keep-alive');
      res.write('retry: 5000\n\n');
      res.write('event: ready\ndata: ' + JSON.stringify({ok: true, schema: taproWebhookSchema}) + '\n\n');
      clients.add(res);
      const heartbeat = setInterval(() => { try { res.write(': keepalive\n\n'); } catch { clearInterval(heartbeat); } }, 20_000);
      req.on('close', () => { clearInterval(heartbeat); clients.delete(res); });
      return;
    }
    json(res, 404, {ok: false, error: 'unknown TAPro route'});
  };

  return {
    handle,
    health: () => ({ok: true, service: 'TAPro Signal webhook receiver', schema: taproWebhookSchema, events: store.events.length, auth: Boolean(token)}),
    events: () => [...store.events],
  };
}

export function taproWebhookBridge(options: Options = {}): Plugin {
  const receiver = createTaproWebhookReceiver(options);
  return {
    name: 'tapro-webhook-receiver',
    configureServer(server) { server.middlewares.use(receiver.handle); },
    configurePreviewServer(server) { server.middlewares.use(receiver.handle); },
  };
}
