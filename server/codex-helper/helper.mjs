/** Loopback-only service that lets XAUUSD.TV ask Codex about the gold plan. No npm packages. */
import {createHash, randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {CODEX_EFFORT, CODEX_MODEL, CODEX_NAME, createCodex} from './codex.mjs';
import {createNonceCache, exchangePairingCode, revokeDevice, verifyDeviceSignature} from './devices.mjs';
import {GOLD_STRATEGIES, HelperError, mockAnswer, planInstructions, planMessage, planSchema, readPlan, verifyOpinion} from './opinion.mjs';
import {createSiwc, readJson, removeStale} from './siwc.mjs';

export const SERVICE = 'xauusd-tv-codex-helper', VERSION = '0.6.3';
/** The only websites that may ask this helper. They can pair, read status, unpair and ask, nothing else. */
export const WEB_ORIGINS = ['https://basssg.github.io', 'http://127.0.0.1:5199', 'http://localhost:5199'];
/** Used by the price feed that the live site depends on. */
export const RESERVED_PORTS = [8443, 10000];
const ADDRESS = '127.0.0.1', bodyLimit = 16_384, askLimit = 64_000, hourlyLimit = 30, pairFailLimit = 5, pairWindowMs = 600_000;
const webRoutes = {'/api/codex/status': 'GET', '/api/codex/ask': 'POST', '/api/codex/pair': 'POST', '/api/codex/unpair': 'POST'};
const allowedCorsHeaders = new Set(['content-type', 'x-xauusd-helper', 'x-xauusd-device-id', 'x-xauusd-timestamp', 'x-xauusd-nonce', 'x-xauusd-signature']);
const newRequestId = () => 'XAU-' + randomBytes(4).toString('hex').toUpperCase();
const sha256Hex = text => createHash('sha256').update(text ?? '', 'utf8').digest('hex');
/** The source tree runs zone.ts; the installer carries it bundled as zone.mjs. */
const zoneModule = () => import(existsSync(new URL('./zone.mjs', import.meta.url)) ? './zone.mjs' : './zone.ts');
const page = readFileSync(new URL('./page.html', import.meta.url));

async function readRawBody(request, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    if ((size += chunk.length) > limit) throw new HelperError('too_large', 'ข้อมูลใหญ่เกินไป', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
function parseJsonBody(raw) {
  try { return JSON.parse(raw || '{}'); } catch { throw new HelperError('invalid_json', 'ข้อมูลไม่ถูกต้อง'); }
}

export function createHelper({port, mode = 'mock', dataDir, endpoints, now = Date.now, log = () => {},
  codex: codexOptions, tailscale, testOrigins = []}) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || RESERVED_PORTS.includes(port)) throw Error('port not allowed: ' + port);
  if (!['mock', 'codex', 'live'].includes(mode)) throw Error('unknown mode: ' + mode);
  const origin = `http://${ADDRESS}:${port}`, startedAt = now();
  const webOrigins = new Set([...WEB_ORIGINS, ...testOrigins.filter(value => /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(value))]);
  // Private access through Tailscale Serve stays closed until both the host name and the owner are written in config.json.
  const tail = {host: String(tailscale?.host ?? '').trim().toLowerCase(), owner: String(tailscale?.owner ?? '').trim().toLowerCase()};
  const codex = mode === 'codex' ? createCodex(codexOptions) : undefined;
  const siwc = mode === 'live' ? createSiwc({dataDir, redirectUri: origin + '/auth/callback', endpoints, now}) : undefined;
  const live = () => { if (!siwc) throw new HelperError('mock_mode', mode === 'mock' ? 'ตอนนี้เป็นโหมดจำลอง ยังไม่ต่อ ChatGPT' : 'โหมด Codex ใช้การล็อกอินของ Codex ในเครื่อง', 409); return siwc; };
  let busy = false, asked = [], pairFails = [];
  const nonces = createNonceCache();

  async function question(body) {
    if (body?.kind === 'zone') {
      const {readZone, zoneSchema} = await zoneModule();
      const zone = readZone(body.input);
      if (!zone) throw new HelperError('invalid_plan', 'ข้อมูลแผนไม่ครบหรือไม่ถูกต้อง');
      return {kind: 'zone', ...zone, schema: zoneSchema, mock: () => JSON.stringify({main: zone.first, alt: null, stance: 'wait', headline: 'ตัวอย่างจำลอง', story: 'ข้อความจำลองสำหรับทดสอบระบบ', why: [], caution: ''}),
        result(text, model) {
          const reading = zone.verify(text, model);
          if (!reading) throw new HelperError('unverified_answer', 'คำตอบของ Codex ไม่ผ่านตัวตรวจ ใช้แผนจากกฎต่อได้ตามปกติ', 502);
          return {reading};
        }};
    }
    if (body?.kind !== undefined && body.kind !== 'gold') throw new HelperError('invalid_plan', 'ข้อมูลแผนไม่ครบหรือไม่ถูกต้อง');
    const plan = readPlan(body?.plan);
    return {
      kind: 'gold',
      instructions: planInstructions(plan),
      message: planMessage(plan),
      schema: planSchema(plan),
      mock: () => mockAnswer(plan),
      result: text => ({opinion: verifyOpinion(text, plan), ...(plan.strategy ? {strategy: plan.strategy} : {})}),
    };
  }
  async function opinion(body, context = {}) {
    const requestId = context.requestId ?? newRequestId();
    const deviceId = context.deviceId ?? 'local';
    const asking = await question(body);
    if (busy) throw new HelperError('busy', 'กำลังตอบคำถามก่อนหน้า รอสักครู่แล้วลองใหม่', 429);
    asked = asked.filter(time => now() - time < 3_600_000);
    if (asked.length >= hourlyLimit) throw new HelperError('hourly_limit', 'ถามครบจำนวนต่อชั่วโมงแล้ว', 429);
    busy = true;
    asked.push(now());
    const started = now();
    try {
      const answer = codex ? await codex.ask(asking.instructions, asking.message, asking.schema)
        : siwc ? await siwc.ask(asking.instructions, asking.message) : {text: asking.mock(), model: 'mock'};
      const verified = asking.result(answer.text, answer.model);
      const ms = Math.max(0, now() - started);
      log(`ask req=${requestId} device=${deviceId} kind=${asking.kind} status=ok model=${answer.modelId ?? answer.model} effort=${answer.effort ?? 'none'} ms=${ms}`);
      return {
        ...verified,
        model: answer.model,
        modelId: answer.modelId,
        effort: answer.effort,
        modelVerified: Boolean(answer.modelVerified),
        verificationSource: answer.verificationSource,
        authType: answer.authType,
        accountLocked: Boolean(answer.accountLocked),
        accountVerified: Boolean(answer.accountVerified),
        requestId,
        mock: mode === 'mock',
        answeredAt: now(),
      };
    } catch (error) {
      const code = error instanceof HelperError ? error.code : 'internal';
      log(`ask req=${requestId} device=${deviceId} kind=${asking.kind} status=error code=${code}`);
      throw error;
    } finally { busy = false; }
  }
  const status = async () => ({service: SERVICE, version: VERSION, mode, goldStrategies: GOLD_STRATEGIES,
    ...(codex ? await codex.status() : siwc ? {...siwc.status(), ready: siwc.status().planUsage}
      : {signedIn: false, planUsage: false, ready: true, model: 'mock', configuredModelId: 'mock', configuredEffort: 'none', verificationScope: 'mock', accountLocked: false, accountVerified: false}), busy});
  /** What a website may know: configured defaults and readiness, never who is signed in. */
  const publicStatus = async (deviceId) => {
    const {service, version, mode, goldStrategies, ready, code, message, model, configuredModelId, configuredEffort, verificationScope, accountLocked, accountVerified, authType} = await status();
    return {
      service, version, mode, goldStrategies, ready: Boolean(ready), code, message,
      model: model ?? (mode === 'codex' ? CODEX_NAME : undefined),
      configuredModelId: configuredModelId ?? (mode === 'codex' ? CODEX_MODEL : undefined),
      configuredEffort: configuredEffort ?? (mode === 'codex' ? CODEX_EFFORT : undefined),
      verificationScope: verificationScope ?? 'config_default',
      accountLocked: Boolean(accountLocked),
      accountVerified: Boolean(accountVerified),
      authType,
      deviceId,
    };
  };
  const pair = body => {
    const at = now();
    pairFails = pairFails.filter(time => at - time < pairWindowMs);
    if (pairFails.length >= pairFailLimit) throw new HelperError('pair_rate_limited', 'ใส่รหัสจับคู่ผิดหลายครั้ง รอสักครู่แล้วลองใหม่', 429);
    const exchanged = exchangePairingCode(dataDir, {code: body?.code, deviceName: body?.deviceName, publicKey: body?.publicKey, now});
    if (!exchanged.ok) {
      pairFails.push(at);
      log('pair failed code=' + exchanged.error);
      throw new HelperError(exchanged.error, exchanged.error === 'invalid_public_key' ? 'คีย์อุปกรณ์ไม่ถูกต้อง' : 'รหัสจับคู่ไม่ถูกต้องหรือหมดอายุ', 401);
    }
    log(`pair ok device=${exchanged.deviceId}`);
    return {ok: true, deviceId: exchanged.deviceId, label: exchanged.label, version: VERSION, configuredModelId: CODEX_MODEL, configuredEffort: CODEX_EFFORT};
  };
  const unpair = (_body, context = {}) => {
    if (!context.deviceId) throw new HelperError('device_unauthorized', 'อุปกรณ์นี้ยังไม่ได้จับคู่กับตัวช่วย VPS', 401);
    const res = revokeDevice(dataDir, {deviceId: context.deviceId, now});
    log(`unpair device=${context.deviceId}`);
    return {ok: true, revoked: res.revoked > 0, deviceId: context.deviceId};
  };
  const routes = {
    'GET /health': async () => ({ok: true, service: SERVICE, version: VERSION, pid: process.pid, uptimeSeconds: Math.round((now() - startedAt) / 1000), ...await status(), email: undefined}),
    'GET /api/codex/status': (_body, context) => context?.public ? publicStatus(context.deviceId) : status(),
    'GET /api/codex/models': async () => ({models: await live().models()}),
    'POST /api/codex/model': async body => { await live().chooseModel(body?.model); return status(); },
    'POST /api/codex/signin': body => ({url: live().start({consent: body?.consent === true})}),
    'POST /api/codex/signout': async () => ({revoked: await live().signOut()}),
    'POST /api/codex/pair': pair,
    'POST /api/codex/unpair': unpair,
    'POST /api/codex/ask': opinion,
  };

  const server = createServer({requestTimeout: 15_000}, async (request, response) => {
    const send = (code, body, headers = {}) => {
      response.writeHead(code, {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', ...headers});
      response.end(body);
    };
    let cors = {};
    const json = (code, body) => send(code, JSON.stringify(body), {'Content-Type': 'application/json; charset=utf-8', ...cors});
    let path = '', requestId;
    try {
      // The exact Host stops DNS rebinding; the Origin and header checks stop other sites from posting here.
      const {host, origin: from} = request.headers;
      const proxied = Object.keys(request.headers).some(name => name.startsWith('tailscale-') || name.startsWith('x-forwarded-') || name === 'forwarded');
      const remote = Boolean(tail.host) && host?.toLowerCase() === tail.host;
      if (host !== `${ADDRESS}:${port}` && !remote) throw new HelperError('forbidden_host', 'ไม่อนุญาต', 403);
      const url = new URL(request.url, origin);
      path = url.pathname;
      const web = Boolean(from) && webOrigins.has(from);
      if (web && Object.hasOwn(webRoutes, path)) cors = {'Access-Control-Allow-Origin': from, Vary: 'Origin'};
      // Through a proxy only the owner named by Tailscale gets in. Funnel sends no such header, so it is refused.
      if ((remote || proxied) && !(tail.host && tail.owner && String(request.headers['tailscale-user-login'] ?? '').toLowerCase() === tail.owner))
        throw new HelperError('forbidden_user', 'ไม่อนุญาต', 403);
      if (from && from !== (remote ? 'https://' + tail.host : origin) && !cors['Access-Control-Allow-Origin']) throw new HelperError('forbidden_origin', 'ไม่อนุญาต', 403);
      // Signing in or out and changing the model belong to this machine's own page.
      if ((remote || proxied) && path !== '/' && path !== '/health' && !Object.hasOwn(webRoutes, path)) throw new HelperError('forbidden_request', 'ไม่อนุญาต', 403);
      if (request.method === 'OPTIONS') {
        const wanted = String(request.headers['access-control-request-headers'] ?? '').toLowerCase().split(',').map(name => name.trim()).filter(Boolean);
        if (!cors['Access-Control-Allow-Origin'] || request.headers['access-control-request-method'] !== webRoutes[path] ||
          !wanted.every(name => allowedCorsHeaders.has(name))) throw new HelperError('forbidden_request', 'ไม่อนุญาต', 403);
        return send(204, '', {...cors, 'Access-Control-Allow-Methods': webRoutes[path],
          'Access-Control-Allow-Headers': 'Content-Type, X-XAUUSD-Helper, X-XAUUSD-Device-Id, X-XAUUSD-Timestamp, X-XAUUSD-Nonce, X-XAUUSD-Signature',
          'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Max-Age': '600'});
      }
      if (web && request.headers['x-xauusd-helper'] !== '1') throw new HelperError('forbidden_request', 'ไม่อนุญาต', 403);
      if (request.method === 'GET' && path === '/') return send(200, page, {'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"});
      if (request.method === 'GET' && path === '/auth/callback') {
        let result = 'ok';
        try { await live().finish(url.searchParams); } catch (error) { result = error instanceof HelperError ? error.code : 'failed'; }
        log('sign-in ' + result);
        return send(302, '', {Location: '/?signin=' + result});
      }
      const route = Object.hasOwn(routes, `${request.method} ${path}`) && routes[`${request.method} ${path}`];
      if (!route) throw new HelperError('not_found', 'ไม่พบหน้านี้', 404);
      let rawBody = '', body;
      if (request.method === 'POST') {
        if (request.headers['x-xauusd-helper'] !== '1') throw new HelperError('forbidden_request', 'ไม่อนุญาต', 403);
        rawBody = await readRawBody(request, path === '/api/codex/ask' ? askLimit : bodyLimit);
      }
      let deviceId;
      // Remote or web calls require a paired, unrevoked ECDSA device signature (separate from ChatGPT OAuth).
      const needsDeviceAuth = (web || remote || proxied) && Object.hasOwn(webRoutes, path) && path !== '/api/codex/pair';
      if (needsDeviceAuth) {
        const auth = verifyDeviceSignature(dataDir, {
          deviceId: request.headers['x-xauusd-device-id'],
          timestamp: request.headers['x-xauusd-timestamp'],
          nonce: request.headers['x-xauusd-nonce'],
          signature: request.headers['x-xauusd-signature'],
          method: request.method,
          path,
          bodyHash: sha256Hex(rawBody),
          now,
          nonces,
        });
        if (!auth.ok) {
          log(`auth failed path=${path} code=${auth.error}${auth.deviceId ? ' device=' + auth.deviceId : ''}`);
          throw new HelperError(auth.error, auth.error === 'device_revoked'
            ? 'อุปกรณ์นี้ถูกเพิกถอนสิทธิ์แล้ว ต้องจับคู่ใหม่จากฝั่ง VPS'
            : 'อุปกรณ์นี้ยังไม่ได้จับคู่กับตัวช่วย VPS', 401);
        }
        deviceId = auth.deviceId;
      }
      if (request.method === 'POST') body = parseJsonBody(rawBody);
      if (request.method === 'POST' && path === '/api/codex/ask') requestId = newRequestId();
      json(200, await route(body, {public: web || remote || proxied, deviceId, requestId}));
    } catch (error) {
      const known = error instanceof HelperError;
      // Codes only: a message or URL could carry private data.
      log(`${request.method} ${path.slice(0, 60)} ${known ? error.code : 'internal ' + (error?.name ?? 'error')}${requestId ? ' req=' + requestId : ''}`);
      if (!response.headersSent) json(known ? error.status : 500, {
        error: known ? error.code : 'internal',
        message: known ? error.message : 'ตัวช่วยขัดข้อง',
        ...(requestId ? {requestId} : {}),
      });
    }
  });
  return {server, origin,
    listen: () => new Promise((done, fail) => server.once('error', fail).listen({host: ADDRESS, port, exclusive: true}, done)),
    async close() { server.close(); server.closeIdleConnections(); codex?.stop(); for (let i = 0; busy && i < 50; i++) await new Promise(done => setTimeout(done, 200)); await siwc?.idle(); server.closeAllConnections(); }};
}

export function applyRuntimeSettings(dataDir, env = process.env, log = () => {}) {
  const settingsPath = join(dataDir, 'runtime-settings.json');
  if (!existsSync(settingsPath)) return env;
  const settings = readJson(settingsPath);
  if (!settings || settings.schemaVersion !== 1) throw Error('Unsupported runtime-settings.json schema');
  if (settings.codexHome) env.CODEX_HOME = resolve(settings.codexHome);
  if (settings.codexSqliteHome) env.CODEX_SQLITE_HOME = resolve(settings.codexSqliteHome);
  if (settings.codexCliPath) env.CODEX_HELPER_CLI_PATH = resolve(settings.codexCliPath);
  if (settings.pathPrefix) env.PATH = resolve(settings.pathPrefix) + ';' + (env.PATH ?? '');
  if (settings.nodeImportPath) log(`node import configured: ${resolve(settings.nodeImportPath)}`);
  return env;
}

async function main() {
  const dataDir = resolve(process.argv[2] ?? '');
  if (!process.argv[2]) throw Error('usage: node helper.mjs <data folder>');
  mkdirSync(dataDir, {recursive: true});
  const logFile = join(dataDir, 'helper.log'), stopFile = join(dataDir, 'stop');
  const log = text => {
    try {
      if (existsSync(logFile) && statSync(logFile).size > 1_000_000) renameSync(logFile, logFile + '.old');
      appendFileSync(logFile, `${new Date().toISOString()} ${text}\n`);
    } catch { /* A full disk must not stop the service. */ }
  };
  try {
    applyRuntimeSettings(dataDir, process.env, log);
    const {port, mode, tailscale, testOrigins, account} = readJson(join(dataDir, 'config.json')) ?? {};
    removeStale(stopFile);
    const helper = createHelper({port, mode, dataDir, log, tailscale, testOrigins, codex: {account}});
    await helper.listen();
    log(`started ${VERSION} ${mode} on ${helper.origin} pid ${process.pid}`);
    const timer = setInterval(async () => {
      if (!existsSync(stopFile)) return;
      clearInterval(timer);
      await helper.close();
      removeStale(stopFile);
      log('stopped');
      process.exit(0);
    }, 500);
  } catch (error) { log('could not start: ' + (error.code ?? error.message)); process.exit(1); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
