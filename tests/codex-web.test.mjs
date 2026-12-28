import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {afterEach, test} from 'node:test';
import 'fake-indexeddb/auto';
import {
  askGold, askZone, clearPairedVps, getPairedVps, goldQuestion, isVpsPaired, loadPairedVps, pairVps,
  purgeLegacyVpsStorage, REQUIRED_AUTH_TYPE, REQUIRED_EFFORT, REQUIRED_MODEL_ID, unpairVps, validateVpsUrl,
} from '../src/lib/codex-helper.ts';
import {buildMagicBasis, systemMagicReading, verifyMagicAnswer} from '../src/lib/magic-plan.ts';

const realFetch = globalThis.fetch;
const realLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

function makeStorageMock() {
  const map = new Map();
  const storage = {
    getItem: k => map.has(k) ? map.get(k) : null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
    clear: () => map.clear(),
    get length() { return map.size; },
    key: i => [...map.keys()][i] ?? null,
  };
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: storage});
  return map;
}

afterEach(async () => {
  globalThis.fetch = realFetch;
  await clearPairedVps();
  if (realLocalStorage) Object.defineProperty(globalThis, 'localStorage', realLocalStorage);
  else delete globalThis.localStorage;
});

const VPS = 'https://vps-box.tailnet.ts.net:8444';
const opinion = {headline: 'เธฃเธญเธเนเธญเธ', summary: 'เธขเธฑเธเนเธกเนเธเธฃเธ', reasons: [], watch: ['H4 เธเธดเธ”เน€เธซเธเธทเธญ 2000'], caution: 'เธญเธขเนเธฒเนเธฅเนเธฃเธฒเธเธฒ'};
const ready = {
  service: 'xauusd-tv-codex-helper', version: '0.6.5', mode: 'codex', ready: true,
  goldStrategies: ['legacy', 'h4-dual', 'h4-dual-codes'],
  model: 'Sol 6.2 High', configuredModelId: REQUIRED_MODEL_ID, configuredEffort: REQUIRED_EFFORT,
  verificationScope: 'config_default', accountLocked: true, accountVerified: true, authType: REQUIRED_AUTH_TYPE, deviceId: 'dev_11223344',
};
const oldDualReady = {
  service: 'xauusd-tv-codex-helper', version: '0.6.4', mode: 'codex', ready: true,
  goldStrategies: ['legacy', 'h4-dual'],
  model: 'Sol 6.2 High', configuredModelId: REQUIRED_MODEL_ID, configuredEffort: REQUIRED_EFFORT,
  verificationScope: 'config_default', accountLocked: true, accountVerified: true, authType: REQUIRED_AUTH_TYPE, deviceId: 'dev_11223344',
};
const legacyReady = {
  service: 'xauusd-tv-codex-helper', version: '0.6.1', mode: 'codex', ready: true,
  model: 'Sol 6.2 High', configuredModelId: REQUIRED_MODEL_ID, configuredEffort: REQUIRED_EFFORT,
  verificationScope: 'config_default', accountLocked: true, accountVerified: true, authType: REQUIRED_AUTH_TYPE, deviceId: 'dev_11223344',
};
const goodAsk = {
  opinion, model: 'Sol 6.2 High', modelId: REQUIRED_MODEL_ID, effort: REQUIRED_EFFORT,
  modelVerified: true, verificationSource: 'codex_app_server',
  authType: REQUIRED_AUTH_TYPE, accountLocked: true, accountVerified: true, requestId: 'XAU-AABB1122', mock: false,
};
const reply = (body, status = 200) => new Response(JSON.stringify(body), {status});

function fakeVps({status = ready, statusCode = 200, answer = () => reply(goodAsk), pairResponse, unpairFail = false, failNetwork = false} = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body});
    if (failNetwork) throw TypeError('network down');
    const {pathname} = new URL(url);
    if (pathname.endsWith('/pair')) {
      return pairResponse ? pairResponse() : reply({
        ok: true, deviceId: 'dev_11223344', label: 'Mobile',
        version: '0.6.1', configuredModelId: REQUIRED_MODEL_ID, configuredEffort: REQUIRED_EFFORT,
      });
    }
    if (pathname.endsWith('/unpair')) {
      if (unpairFail) throw TypeError('network down');
      return reply({ok: true, revoked: true, deviceId: 'dev_11223344'});
    }
    if (pathname.endsWith('/status')) return reply(status, statusCode);
    return answer();
  };
  return calls;
}

const plan = {state: 'wait', votes: 3, trigger: 2000, lastClosedAt: 1766700000, estimate: true};
const onlyVps = calls => calls.every(call => call.url.startsWith(VPS + '/api/codex/'));

test('validateVpsUrl: accepts only private Tailscale HTTPS origin and rejects public HTTPS, IPs, localhost, paths, and reserved ports', () => {
  assert.equal(validateVpsUrl(VPS + '/'), VPS);
  assert.equal(validateVpsUrl(VPS, VPS), VPS);
  assert.throws(() => validateVpsUrl(VPS, 'https://other.tailnet.ts.net:8444'), {code: 'invalid_vps_url'});
  for (const bad of [
    'https://example.org/',
    'https://example.org:8444',
    'https://sub.vps-box.tailnet.ts.net:8444',
    'https://vps-box.tailnet.ts.net:8444/api',
    'https://vps-box.tailnet.ts.net:8443',
    'https://vps-box.tailnet.ts.net:10000',
    'https://vps-box.tailnet.ts.net:80',
    'https://100.64.0.1:8444',
    'http://vps-box.tailnet.ts.net:8444',
    'https://127.0.0.1:47831',
    'https://localhost:47831',
    'https://[::1]:47831',
    'https://192.168.1.10:8444',
    'https://10.0.0.5:8444',
    'https://home.local:8444',
    'https://user:pass@vps-box.tailnet.ts.net',
    'https://vps-box.tailnet.ts.net?token=abc',
    'not-a-url',
  ]) {
    assert.throws(() => validateVpsUrl(bad), {code: 'invalid_vps_url'}, bad);
  }
});

test('pairing uses non-extractable Web Crypto ECDSA key in IndexedDB, writes nothing to localStorage, and purges legacy key', async () => {
  const storageMap = makeStorageMock();
  storageMap.set('xau-codex-vps-v1', JSON.stringify({url: VPS, deviceId: 'dev_old', token: 'legacy_secret'}));
  purgeLegacyVpsStorage();
  assert.equal(storageMap.has('xau-codex-vps-v1'), false);

  const calls = fakeVps();
  assert.equal(await isVpsPaired(), false);
  await assert.rejects(askGold(plan), {code: 'not_paired'});
  assert.equal(calls.length, 0);

  const paired = await pairVps(VPS, 'ABCDE-12345', 'Mobile');
  assert.deepEqual(paired, {url: VPS, deviceId: 'dev_11223344', label: 'Mobile', persistence: 'indexeddb'});
  assert.equal('token' in paired, false);
  assert.equal(storageMap.size, 0, 'localStorage must stay completely empty');
  assert.deepEqual(getPairedVps(), paired);
  assert.deepEqual(await loadPairedVps(), paired);

  const answer = await askGold(plan);
  assert.deepEqual([answer.value.headline, answer.modelId, answer.effort, answer.requestId, answer.seconds >= 1],
    ['เธฃเธญเธเนเธญเธ', 'gpt-6.2-sol', 'high', 'XAU-AABB1122', true]);
  assert.ok(onlyVps(calls));
  const askCall = calls.find(c => c.url.endsWith('/ask'));
  assert.ok(askCall.headers['X-XAUUSD-Signature'] && askCall.headers['X-XAUUSD-Device-Id'] === 'dev_11223344');
  assert.equal('Authorization' in askCall.headers, false, 'no bearer token header');

  const unpairOk = await unpairVps();
  assert.deepEqual([unpairOk.localCleared, unpairOk.vpsRevoked], [true, true]);
  assert.equal(await isVpsPaired(), false);
});

test('unpair while offline clears local key but honestly reports VPS revocation is unconfirmed', async () => {
  fakeVps();
  await pairVps(VPS, 'ABCDE-12345');
  fakeVps({unpairFail: true});
  const res = await unpairVps();
  assert.deepEqual([res.localCleared, res.vpsRevoked], [true, false]);
  assert.match(res.message, /\u0e22\u0e31\u0e07\u0e44\u0e21\u0e48\u0e22\u0e37\u0e19\u0e22\u0e31\u0e19\u0e01\u0e32\u0e23\u0e40\u0e1e\u0e34\u0e01\u0e16\u0e2d\u0e19\u0e1d\u0e31\u0e48\u0e07 VPS/);
  assert.equal(await isVpsPaired(), false);
});

test('the same question pressed twice is sent once (no duplicate ask)', async () => {
  const calls = fakeVps();
  await pairVps(VPS, 'ABCDE-12345');
  const [first, second] = await Promise.all([askGold(plan), askGold(plan)]);
  assert.deepEqual(first, second);
  assert.equal(calls.filter(call => call.url.endsWith('/ask')).length, 1);
});

test('revoked device clears local pairing immediately and refuses access', async () => {
  fakeVps();
  await pairVps(VPS, 'ABCDE-12345');
  assert.equal(await isVpsPaired(), true);
  fakeVps({status: {error: 'device_revoked', message: 'เธ–เธนเธเน€เธเธดเธเธ–เธญเธ'}, statusCode: 401});
  await assert.rejects(askGold(plan), {code: 'device_revoked'});
  assert.equal(await isVpsPaired(), false);
});

test('every failure (unauthorized, network down, wrong account, missing/wrong model evidence) is refused with no fallback', async () => {
  const cases = [
    [{failNetwork: true}, 'vps_unreachable'],
    [{status: {error: 'device_unauthorized'}, statusCode: 401}, 'device_unauthorized'],
    [{status: {error: 'forbidden_user'}, statusCode: 403}, 'forbidden_user'],
    [{status: {...ready, mode: 'mock'}}, 'mock_mode'],
    [{status: {...ready, ready: false, code: 'wrong_account'}}, 'wrong_account'],
    [{status: {...ready, configuredModelId: 'gpt-6-luna'}}, 'wrong_model'],
    [{status: {...ready, configuredEffort: 'low'}}, 'wrong_model'],
    [{status: {...ready, accountLocked: false}}, 'wrong_account'],
    [{status: {...ready, accountVerified: false}}, 'wrong_account'],
    [{answer: () => reply({...goodAsk, modelVerified: false})}, 'unverified_model'],
    [{answer: () => reply({...goodAsk, verificationSource: 'config'})}, 'unverified_model'],
    [{answer: () => reply({...goodAsk, modelId: 'gpt-6-luna'})}, 'unverified_model'],
    [{answer: () => reply({...goodAsk, effort: 'medium'})}, 'unverified_model'],
    [{answer: () => reply({...goodAsk, requestId: undefined})}, 'unverified_model'],
    [{answer: () => reply({...goodAsk, mock: true})}, 'mock_mode'],
    [{answer: () => reply({error: 'unverified_model', requestId: 'XAU-DEAD1234'}, 502)}, 'unverified_model'],
    [{answer: () => reply({error: 'usage_limit', requestId: 'XAU-DEAD1234'}, 429)}, 'usage_limit'],
    [{answer: () => reply({error: 'codex_timeout'}, 504)}, 'codex_timeout'],
    [{answer: () => reply({...goodAsk, opinion: {headline: 'x'}})}, 'unverified_answer'],
  ];
  for (const [vpsOpts, code] of cases) {
    fakeVps();
    await pairVps(VPS, 'ABCDE-12345');
    const calls = fakeVps(vpsOpts);
    await assert.rejects(askGold(plan), error => error.code === code && error.message.length > 5, code);
    assert.ok(onlyVps(calls), code);
  }
});

test('an address that never answers is reported as no connection; only a slow answer from Codex is called slow', async () => {
  const silent = path => {
    fakeVps();
    const answered = globalThis.fetch;
    globalThis.fetch = (url, init) => String(url).endsWith(path) ? Promise.reject(new DOMException('signal timed out', 'TimeoutError')) : answered(url, init);
  };
  const offline = error => error.code === 'vps_unreachable' && error.message.includes('Tailscale');
  silent('/pair');
  await assert.rejects(pairVps(VPS, 'ABCDE-12345'), offline);
  assert.equal(await isVpsPaired(), false);
  fakeVps();
  await pairVps(VPS, 'ABCDE-12345');
  silent('/status');
  await assert.rejects(askGold(plan), offline);
  assert.equal(await isVpsPaired(), true, 'the pairing survives a lost connection');
  silent('/ask');
  await assert.rejects(askGold(plan), {code: 'codex_timeout'});
});

test('zone plan: only an AI answer with verified model/effort/account/requestId is accepted', async () => {
  const step = 900, bars = Array.from({length: 200}, (_, i) => {
    const at = n => 2000 + Math.sin(n / 6) * 12, open = at(i), close = at(i + 1);
    return [1_700_000_100 + i * step, open, Math.max(open, close) + .8, Math.min(open, close) - .8, close];
  });
  const input = {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'live', timeframeSeconds: step, precision: 2, asOf: bars.at(-1)[0] + step, price: bars.at(-1)[4], bars, frames: [], marks: []};
  const basis = buildMagicBasis(input);
  const reading = verifyMagicAnswer({main: basis.setups[0].id, alt: null, stance: 'wait', headline: 'เธฃเธญ', story: 'เธฃเธญเนเธเธ', why: [], caution: ''}, basis, 'Sol 6.2 High');
  fakeVps();
  await pairVps(VPS, 'ABCDE-12345');
  const calls = fakeVps({answer: () => reply({
    reading, model: 'Sol 6.2 High', modelId: REQUIRED_MODEL_ID, effort: REQUIRED_EFFORT,
    modelVerified: true, verificationSource: 'codex_app_server',
    authType: REQUIRED_AUTH_TYPE, accountLocked: true, accountVerified: true, requestId: 'XAU-1234ABCD', mock: false,
  })});
  const res = await askZone(input);
  assert.deepEqual([res.value.main, res.requestId], [basis.setups[0].id, 'XAU-1234ABCD']);
  assert.ok(onlyVps(calls));
  fakeVps({answer: () => reply({
    reading: systemMagicReading(basis), modelId: REQUIRED_MODEL_ID, effort: REQUIRED_EFFORT,
    modelVerified: true, verificationSource: 'codex_app_server',
    authType: REQUIRED_AUTH_TYPE, accountLocked: true, accountVerified: true, requestId: 'XAU-1234ABCD', mock: false,
  })});
  await assert.rejects(askZone(input), {code: 'unverified_answer'});
});

test('gold question: nothing later than the chart, and the key changes with the plan or the Replay step', () => {
  const edge = {state: 'go', votes: 3, trendUp: true, trigger: 2000, lastClosedAt: 100, levels: {signalTime: 90, openedAt: 95, entry: 2000, stop: 1980, target: 2040}};
  const known = {h4: [{close: 1999}], forming: {close: 2001}};
  const {payload, key} = goldQuestion(edge, known);
  assert.equal(payload.price, 2001);
  assert.deepEqual(payload.levels, {entry: 2000, stop: 1980, target: 2040});
  assert.equal(goldQuestion({...edge, lastClosedAt: 200}, {h4: [{close: 2010}]}).key, key);
  for (const change of [{state: 'open'}, {trigger: 2001}, {result: 'target'}, {levels: {...edge.levels, signalTime: 91}},
    {votes: edge.votes - 1}, {trendAbove: 2050}, {estimate: !edge.estimate}])
    assert.notEqual(goldQuestion({...edge, ...change}, known).key, key);
  assert.notEqual(goldQuestion(edge, known, 500).key, goldQuestion(edge, known, 560).key);
});

test('gold question (H4 Dual): includes rule-locked options, systemPositions, validates stance/choice, and gracefully rejects old VPS without showing old-rule text', async () => {
  const dualEdge = {
    state: 'wait', regime: 'bear-confirmed', trendUp: false, bearConfirmed: true,
    d1Close: 3639, d1Ema20: 3687, d1Ema50: 3815, h4Close: 3617, h4Ema20: 3626, h4Atr14: 26,
    high30: 3710, low30: 3568, trigger: 3568, lastClosedAt: 100, estimate: true,
    main: {
      id: 'breakout-short', role: 'main', slot: 'breakout', kind: 'breakout', label: 'Sell',
      side: 'short', status: 'wait', estimate: true, riskR: 0.25,
      entry: 3568, stop: 3620, initialStop: 3620, exit: {kind: 'tp', rr: 2, target: 3464},
      condition: 'รอ Sell', invalidation: 'D1 > EMA50', sellNote: 'ฝั่ง Sell 10 ปีราว -1.5R ยังไม่พิสูจน์ว่าทำกำไร',
    },
    alt: {
      id: 'reversal-long', role: 'alt', slot: 'breakout', kind: 'reversal', label: 'Buy',
      side: 'long', status: 'wait', estimate: true, riskR: 0.25,
      entry: 3710, stop: 3658, initialStop: 3658, exit: {kind: 'trail', trailAtr: 5},
      condition: 'รอ Buy', invalidation: 'H4 < L30',
    },
    options: [],
    systemPositions: [
      {id: 'pullback-pullback-short', slot: 'pullback', kind: 'pullback', label: 'เด้ง EMA20 Sell', side: 'short', riskR: 0.25, entry: 3722.72, stop: 3822.69, initialStop: 3822.69, exit: {kind: 'tp', rr: 2, target: 3522.78}, invalidation: 'SL', signalTime: 50, openedAt: 60},
    ],
  };
  dualEdge.options = [dualEdge.main, dualEdge.alt];
  const {payload} = goldQuestion(dualEdge, {h4: [{close: 3617}]});
  assert.equal(payload.strategy, 'h4-dual');
  assert.equal(payload.options.length, 2);
  assert.equal(payload.options[1].target, undefined);
  assert.equal(payload.options[1].trailAtr, 5);
  assert.equal(payload.systemPositions.length, 1);
  assert.equal(payload.systemPositions[0].entry, 3722.72);

  fakeVps();
  await pairVps(VPS, 'ABCDE-12345');
  const dualOpinion = {
    stance: 'wait',
    choice: 'breakout-short',
    reasons: ['d1_bear_confirmed', 'waiting_breakout_sell'],
    watch: ['wait_h4_close_sell', 'follow_card_levels'],
    caution: 'sell_10y_unproven',
  };
  fakeVps({answer: () => reply({...goodAsk, strategy: 'h4-dual', opinion: dualOpinion})});
  const ok = await askGold(payload);
  assert.deepEqual([ok.value.stance, ok.value.choice], ['wait', 'breakout-short']);

  // Rejects unknown choice, play on non-ready wait option, extra fields, free prose, or contradicting codes.
  fakeVps({answer: () => reply({...goodAsk, opinion: {...dualOpinion, choice: 'invented-plan'}})});
  await assert.rejects(askGold(payload), {code: 'unverified_answer'});
  fakeVps({answer: () => reply({...goodAsk, opinion: {...dualOpinion, stance: 'play'}})});
  await assert.rejects(askGold(payload), {code: 'unverified_answer'});
  fakeVps({answer: () => reply({...goodAsk, opinion: {...dualOpinion, headline: 'free prose', summary: 'เข้าที่ 3568.02 SL 3620.02'}})});
  await assert.rejects(askGold(payload), {code: 'unverified_answer'});
  fakeVps({answer: () => reply({...goodAsk, opinion: {...dualOpinion, reasons: ['d1_bull']}})});
  await assert.rejects(askGold(payload), {code: 'unverified_answer'});

  // Old VPS 0.6.1 and 0.6.4 (lacking h4-dual-codes) fail fast with vps_outdated before calling /ask.
  for (const oldStatus of [legacyReady, oldDualReady]) {
    const oldCalls = fakeVps({status: oldStatus});
    await assert.rejects(askGold(payload), error => error.code === 'vps_outdated' && /อัปเดตตัวช่วย|รุ่นเก่า/.test(error.message));
    assert.equal(oldCalls.some(c => c.url.endsWith('/ask')), false, 'old VPS must not be asked for h4-dual');
  }

  // Even if /ask is reached, old-format opinion (no stance/choice) or invalid_plan maps to vps_outdated.
  fakeVps({answer: () => reply(goodAsk)});
  await assert.rejects(askGold(payload), {code: 'vps_outdated'});
  fakeVps({answer: () => reply({error: 'invalid_plan', requestId: 'XAU-AABB1122'}, 400)});
  await assert.rejects(askGold(payload), {code: 'vps_outdated'});
});

test('no code behind the button calls localhost, home PC, Worker or OpenRouter', () => {
  for (const file of ['lib/codex-helper.ts', 'lib/use-codex-opinion.ts', 'lib/use-magic-plan.ts', 'lib/use-magic-edge.ts', 'components/magic-layer.tsx', 'components/magic-edge-layer.tsx', 'components/magic-codex.tsx']) {
    const text = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /api\/magic|openrouter|workers\.dev|http:\/\/127\.0\.0\.1|47831|bkk\.tactical/i, file);
  }
});

test('the magic cards offer no other AI; the older report opens from outside them and says so', () => {
  const read = file => readFileSync(new URL('../src/components/' + file, import.meta.url), 'utf8');
  for (const file of ['magic-layer.tsx', 'magic-edge-layer.tsx']) assert.doesNotMatch(read(file), /onReport|เธฃเธฒเธขเธเธฒเธ<\/button>/, file);
  for (const file of ['chart-analysis-button.tsx', 'chart-analysis-history.tsx']) {
    assert.match(read(file), /data-old-report/, file);
    assert.match(read(file), /\u0e43\u0e0a\u0e49 AI \u0e15\u0e31\u0e27\u0e2d\u0e37\u0e48\u0e19 \u0e44\u0e21\u0e48\u0e43\u0e0a\u0e48 Codex/, file);
  }
});
