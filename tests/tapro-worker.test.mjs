import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker/tapro-receiver.ts';

class MemoryKv {
  map = new Map();
  async get(key) { return this.map.has(key) ? this.map.get(key) : null; }
  async put(key, value) { this.map.set(key, value); }
  async list({prefix = '', limit = 1000} = {}) {
    return {keys: [...this.map.keys()].filter(key => key.startsWith(prefix)).sort().slice(0, limit).map(name => ({name}))};
  }
}

const event = {
  schema: 'tapro.signal.v1',
  eventId: 'RUN-TEST|model-a|WAIT|2026-12-07T10:41:44+07:00',
  kind: 'WAIT',
  at: '2026-12-07T10:41:44+07:00',
  order: {
    runId: 'RUN-TEST', username: 'model-a', symbol: 'XAU/USD', tradeType: 'daytrade',
    model: 'openai/gpt-6.1-sol-pro', entry: 3761.3, sl: 3752.9, tp1: 3776.82, tpMost: null,
    plannedRR: 1.85, realizedR: null, entryStatus: 'Active', exitStatus: 'WAITING', outcome: 'OPEN',
    phase: '', createdAt: '2026-12-07 10:41:44', entryTriggeredAt: null, exitTriggeredAt: null,
    updatedAt: '2026-12-07 10:41:44',
  },
};

function call(env, path, {method = 'GET', body, token, origin} = {}) {
  const headers = {};
  if (body) headers['content-type'] = 'application/json';
  if (token) headers['x-tapro-token'] = token;
  if (origin) headers.origin = origin;
  return worker.fetch(new Request('https://receiver.test' + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  }), env);
}

test('Cloudflare Worker receiver fails closed without a configured token', async () => {
  const env = {TAPRO_EVENTS: new MemoryKv()};
  let response = await call(env, '/api/tapro-webhook', {method: 'POST', body: event, token: 'anything'});
  assert.equal(response.status, 503);
  response = await call(env, '/api/tapro-webhook');
  const health = await response.json();
  assert.equal(health.ok, true);
  assert.equal(health.auth, false);
  assert.equal(health.storage, 'cloudflare-kv');
});

test('Cloudflare Worker receiver authenticates, validates, retries and returns ordered events', async () => {
  const env = {TAPRO_EVENTS: new MemoryKv(), TAPRO_WEBHOOK_TOKEN: 'test-token'};
  let response = await call(env, '/api/tapro-webhook', {method: 'POST', body: event, token: 'wrong'});
  assert.equal(response.status, 401);

  response = await call(env, '/api/tapro-webhook', {method: 'POST', body: event, token: 'test-token'});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {ok: true, accepted: true, duplicate: false, eventId: event.eventId});

  response = await call(env, '/api/tapro-webhook', {method: 'POST', body: event, token: 'test-token'});
  assert.equal((await response.json()).duplicate, true, 'a retry with the same eventId is a duplicate');

  const sameStatus = {...event, eventId: 'RUN-TEST|model-a|WAIT|2026-12-07T10:42:00+07:00', at: '2026-12-07T10:42:00+07:00'};
  response = await call(env, '/api/tapro-webhook', {method: 'POST', body: sameStatus, token: 'test-token'});
  assert.equal((await response.json()).duplicate, true, 'a repeated status is not a new event');

  const live = {...event, eventId: 'RUN-TEST|model-a|LIVE|2026-12-07T10:45:00+07:00', kind: 'LIVE',
    at: '2026-12-07T10:45:00+07:00', order: {...event.order, entryStatus: 'Triggered',
      entryTriggeredAt: '2026-12-07 10:45:00', updatedAt: '2026-12-07 10:45:00'}};
  response = await call(env, '/api/tapro-webhook', {method: 'POST', body: live, token: 'test-token'});
  assert.equal((await response.json()).duplicate, false);

  const lateWait = {...event, eventId: 'RUN-TEST|model-a|WAIT|2026-12-07T10:50:00+07:00', at: '2026-12-07T10:50:00+07:00'};
  response = await call(env, '/api/tapro-webhook', {method: 'POST', body: lateWait, token: 'test-token'});
  assert.equal((await response.json()).duplicate, true, 'WAIT cannot follow LIVE');

  response = await call(env, '/api/tapro-webhook', {method: 'POST', body: {...event, kind: 'LIVE'}, token: 'test-token'});
  assert.equal(response.status, 400, 'kind must match the order state');

  response = await call(env, '/api/tapro-events?limit=10', {origin: 'https://basssg.github.io'});
  assert.equal(response.headers.get('access-control-allow-origin'), 'https://basssg.github.io');
  const body = await response.json();
  assert.deepEqual(body.events.map(item => item.kind), ['WAIT', 'LIVE']);
  assert.equal(body.events[0].order.runId, 'RUN-TEST');

  response = await call(env, '/api/tapro-events?limit=10', {origin: 'https://evil.example'});
  assert.equal(response.headers.get('access-control-allow-origin'), null);
});

test('Cloudflare Worker preflight allows only the configured origin', async () => {
  const env = {TAPRO_EVENTS: new MemoryKv(), TAPRO_WEBHOOK_TOKEN: 'test-token'};
  let response = await call(env, '/api/tapro-events', {method: 'OPTIONS', origin: 'https://basssg.github.io'});
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), 'https://basssg.github.io');
  response = await call(env, '/api/tapro-events', {method: 'OPTIONS', origin: 'https://evil.example'});
  assert.equal(response.status, 403);
});
