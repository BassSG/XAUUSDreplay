/**
 * Sign in with ChatGPT for a locally hosted open-source app, written from OpenAI's public docs:
 * https://developers.openai.com/siwc/token-sharing-open-source
 * Tokens stay in one file in the data folder. They are never logged or sent to the page.
 */
import {createHash, createPublicKey, randomBytes, randomUUID, verify} from 'node:crypto';
import {mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {HelperError} from './opinion.mjs';

export const openai = {
  issuer: 'https://auth.openai.com',
  authorize: 'https://auth.openai.com/api/accounts/authorize',
  token: 'https://auth.openai.com/api/accounts/oauth/token',
  revoke: 'https://auth.openai.com/api/accounts/oauth/revoke',
  jwks: 'https://auth.openai.com/.well-known/jwks.json',
  api: 'https://api.openai.com/v1',
};
const resource = 'https://api.openai.com/v1';
const planScope = 'chatgpt.tokens.use.direct';
const scopes = 'openid profile email offline_access resource.invoke ' + planScope;
const deadRefresh = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);
const attemptMs = 10 * 60_000, refreshEarlyMs = 5 * 60_000;
const random = () => randomBytes(32).toString('base64url');

export function saveJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2), {mode: 0o600});
  renameSync(temporary, file);
}
export function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
}

const usageErrors = {
  subscription_sharing_usage_limit_exceeded: [429, 'ใช้โควตา ChatGPT ถึงลิมิตแล้ว ดูได้ที่ Manage usage'],
  subscription_sharing_user_not_eligible: [403, 'บัญชีนี้ใช้แพ็กเกจ ChatGPT กับแอปนี้ไม่ได้'],
  subscription_sharing_invalid_user: [401, 'ต้องล็อกอิน ChatGPT ใหม่'],
  subscription_sharing_usage_unavailable: [503, 'OpenAI ยังเช็กโควตาไม่ได้ ลองใหม่ภายหลัง'],
  subscription_sharing_user_unavailable: [503, 'OpenAI ยังไม่พร้อม ลองใหม่ภายหลัง'],
};
function usageError(code, status) {
  const [known, message] = usageErrors[code] ?? [status === 429 ? 429 : 502, 'Codex ตอบไม่สำเร็จ ใช้แผนจากกฎต่อได้ตามปกติ'];
  return new HelperError(usageErrors[code] ? code : 'codex_failed', message, known);
}

export function createSiwc({dataDir, redirectUri, endpoints = openai, fetchImpl = fetch, now = Date.now}) {
  mkdirSync(dataDir, {recursive: true});
  const credentialFile = join(dataDir, 'credentials.json'), hostFile = join(dataDir, 'host.json');
  const hostId = readJson(hostFile)?.ext_agent_host_id ?? (() => {
    const id = 'urn:uuid:' + randomUUID();
    saveJson(hostFile, {ext_agent_host_id: id});
    return id;
  })();
  let account = readJson(credentialFile), attempt, refreshing;
  const store = next => { saveJson(credentialFile, next); account = next; };
  const clearTokens = () => {
    if (!account) return;
    const {access_token, refresh_token, id_token, expires_at, scopes: granted, ...identity} = account;
    store(identity);
  };
  async function call(url, options = {}, timeout = 20_000) {
    try { return await fetchImpl(url, {redirect: 'error', ...options, signal: AbortSignal.timeout(timeout)}); }
    catch { throw new HelperError('openai_unreachable', 'ติดต่อ OpenAI ไม่ได้ ลองใหม่อีกครั้ง', 503); }
  }
  const form = (url, fields) => call(url, {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams(fields)});
  const errorCode = body => typeof body?.error === 'string' ? body.error : body?.error?.code ?? body?.code;

  async function checkIdToken(token, clientId, nonce) {
    const fail = () => { throw new HelperError('invalid_id_token', 'ตรวจตัวตนจาก OpenAI ไม่ผ่าน ลองล็อกอินใหม่', 401); };
    let header, claims;
    const parts = String(token).split('.');
    try { [header, claims] = parts.slice(0, 2).map(part => JSON.parse(Buffer.from(part, 'base64url').toString())); } catch { fail(); }
    if (parts.length !== 3 || header.alg !== 'RS256') fail();
    const response = await call(endpoints.jwks);
    const key = response.ok && (await response.json()).keys?.find(item => item.kid === header.kid && item.kty === 'RSA');
    if (!key) fail();
    if (!verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), createPublicKey({key, format: 'jwk'}), Buffer.from(parts[2], 'base64url'))) fail();
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== endpoints.issuer || audience.length !== 1 || audience[0] !== clientId || claims.nonce !== nonce
      || !(claims.exp * 1000 > now() - 60_000) || typeof claims.sub !== 'string' || !claims.sub) fail();
    return claims;
  }
  const tokens = (body, previous = {}) => ({access_token: body.access_token, refresh_token: body.refresh_token ?? previous.refresh_token, id_token: body.id_token ?? previous.id_token,
    expires_at: now() + (Number(body.expires_in) || 3600) * 1000, scopes: typeof body.scope === 'string' ? body.scope.split(' ').filter(Boolean) : previous.scopes ?? []});

  /** Sends the browser to OpenAI. A known account reuses its issued client ID. */
  function start({consent = false} = {}) {
    const verifier = random();
    attempt = {state: random(), nonce: random(), verifier, clientId: account?.client_id, expires: now() + attemptMs};
    const query = new URLSearchParams({client_id: account?.client_id ?? 'dynamic_agent_client', ext_agent_host_id: hostId, response_type: 'code', redirect_uri: redirectUri,
      scope: scopes, resource, state: attempt.state, nonce: attempt.nonce, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url')});
    if (!account?.client_id) query.set('agent_name_hint', 'XAUUSD.TV');
    if (account?.id_token) query.set('id_token_hint', account.id_token);
    if (consent) query.set('prompt', 'consent');
    return endpoints.authorize + '?' + query;
  }

  async function finish(query) {
    const pending = attempt;
    if (!pending || query.get('state') !== pending.state || pending.expires <= now()) throw new HelperError('invalid_state', 'การล็อกอินหมดอายุ เริ่มใหม่อีกครั้ง', 400);
    attempt = undefined;
    if (query.has('iss') && query.get('iss') !== endpoints.issuer) throw new HelperError('invalid_issuer', 'ผู้ออกล็อกอินไม่ตรง', 400);
    if (query.get('error') === 'access_denied') throw new HelperError('access_denied', 'ยังไม่ได้อนุญาต', 403);
    const issued = query.get('client_id'), clientId = pending.clientId ?? issued, code = query.get('code');
    if (query.has('error') || !code || !clientId || clientId === 'dynamic_agent_client' || pending.clientId && issued && issued !== pending.clientId)
      throw new HelperError('incomplete_sign_in', 'ล็อกอินไม่สมบูรณ์ ลองใหม่อีกครั้ง', 400);
    const response = await form(endpoints.token, {grant_type: 'authorization_code', client_id: clientId, code, code_verifier: pending.verifier, redirect_uri: redirectUri, resource});
    const body = await response.json().catch(() => undefined);
    if (!response.ok || !body?.access_token || !body.id_token) throw new HelperError('token_exchange_failed', 'แลกสิทธิ์กับ OpenAI ไม่สำเร็จ ลองใหม่อีกครั้ง', 502);
    const claims = await checkIdToken(body.id_token, clientId, pending.nonce);
    if (account?.subject && account.subject !== claims.sub) throw new HelperError('different_account', 'เป็นคนละบัญชีกับที่ใช้อยู่', 403);
    store({issuer: claims.iss, subject: claims.sub, email: claims.email, client_id: clientId, model: account?.model, ...tokens(body)});
  }

  /** One refresh at a time: a refresh token works once. */
  function refresh() {
    refreshing ??= (async () => {
      const before = account;
      if (!before?.refresh_token) throw new HelperError('sign_in_required', 'ต้องล็อกอิน ChatGPT ก่อน', 401);
      const response = await form(endpoints.token, {grant_type: 'refresh_token', client_id: before.client_id, refresh_token: before.refresh_token, resource});
      const body = await response.json().catch(() => undefined);
      if (account !== before) throw new HelperError('sign_in_required', 'ต้องล็อกอิน ChatGPT ก่อน', 401);
      if (response.ok && body?.access_token) return store({...before, ...tokens(body, before)});
      if (deadRefresh.has(errorCode(body))) { clearTokens(); throw new HelperError('sign_in_required', 'ล็อกอินหมดอายุ ต้องล็อกอิน ChatGPT ใหม่', 401); }
      throw new HelperError('refresh_failed', 'ต่ออายุล็อกอินไม่สำเร็จ ลองใหม่อีกครั้ง', 503);
    })().finally(() => { refreshing = undefined; });
    return refreshing;
  }
  async function authorized(path, options = {}, timeout) {
    if (!account?.access_token) throw new HelperError('sign_in_required', 'ต้องล็อกอิน ChatGPT ก่อน', 401);
    if (account.expires_at - now() < refreshEarlyMs) await refresh();
    if (!account.scopes.includes(planScope)) throw new HelperError('plan_usage_disabled', 'ยังไม่ได้อนุญาตให้ใช้แพ็กเกจ ChatGPT', 403);
    const send = () => call(endpoints.api + path, {...options, headers: {...options.headers, Authorization: 'Bearer ' + account.access_token}}, timeout);
    const response = await send();
    if (response.status !== 401) return response;
    await response.body?.cancel();
    await refresh();
    return send();
  }

  async function models() {
    const response = await authorized('/models');
    const body = await response.json().catch(() => undefined);
    if (!response.ok) throw usageError(errorCode(body), response.status);
    return (body?.models ?? []).filter(item => item.visibility === 'list').map(({slug, display_name}) => ({slug, name: display_name ?? slug}));
  }
  async function chooseModel(slug) {
    if (!(await models()).some(item => item.slug === slug)) throw new HelperError('unknown_model', 'ไม่มีโมเดลนี้ในบัญชี');
    store({...account, model: slug});
  }

  async function ask(instructions, content) {
    const model = account?.model ?? (await models())[0]?.slug;
    if (!model) throw new HelperError('no_model', 'บัญชีนี้ยังไม่มีโมเดลให้ใช้', 403);
    const response = await authorized('/responses', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({model, instructions, input: [{role: 'user', content}], store: false, stream: true})}, 90_000);
    if (!response.ok) throw usageError(errorCode(await response.json().catch(() => undefined)), response.status);
    let text = '', buffer = '', completed = false;
    const decoder = new TextDecoder();
    const read = block => {
      const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (!data || data === '[DONE]') return;
      const event = JSON.parse(data);
      if (event.type === 'response.output_text.delta') text += event.delta;
      else if (event.type === 'response.completed') completed = true;
      else if (event.type === 'response.failed') throw usageError(event.response?.error?.code, 502);
      else if (event.type === 'error') throw usageError(event.code ?? event.error?.code, 502);
      else if (event.type === 'response.incomplete') throw usageError(undefined, 502);
    };
    try {
      for await (const chunk of response.body) {
        buffer = (buffer + decoder.decode(chunk, {stream: true})).replaceAll('\r\n', '\n');
        if (buffer.length + text.length > 200_000) throw usageError(undefined, 502);
        for (let end; (end = buffer.indexOf('\n\n')) >= 0; buffer = buffer.slice(end + 2)) read(buffer.slice(0, end));
      }
      if (buffer.trim()) read(buffer);
    } catch (error) { throw error instanceof HelperError ? error : usageError(undefined, 502); }
    if (!completed) throw usageError(undefined, 502);
    return {text, model};
  }

  async function signOut() {
    const token = account?.refresh_token;
    let revoked = !token;
    for (let i = 0; i < 3 && !revoked; i++) {
      if (i) await new Promise(done => setTimeout(done, 400 * i));
      revoked = await form(endpoints.revoke, {token, token_type_hint: 'refresh_token', client_id: account.client_id}).then(response => response.ok, () => false);
    }
    clearTokens();
    return revoked;
  }
  return {start, finish, models, chooseModel, ask, signOut, idle: () => refreshing?.catch(() => {}),
    status: () => ({signedIn: Boolean(account?.access_token), planUsage: Boolean(account?.access_token && account.scopes?.includes(planScope)), email: account?.access_token ? account.email : undefined, model: account?.model})};
}
export const removeStale = file => rmSync(file, {force: true});
