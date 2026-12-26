import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {afterEach, test} from 'node:test';
import {askGold, askZone, goldQuestion, HELPER_PORTS} from '../src/lib/codex-helper.ts';
import {buildMagicBasis, systemMagicReading, verifyMagicAnswer} from '../src/lib/magic-plan.ts';

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });
const opinion = {headline: 'รอก่อน', summary: 'ยังไม่ครบ', reasons: [], watch: ['H4 ปิดเหนือ 2000'], caution: 'อย่าไล่ราคา'};
const ready = {service: 'xauusd-tv-codex-helper', mode: 'codex', ready: true};
const reply = (body, status = 200) => new Response(JSON.stringify(body), {status});
/** Only the port in `at` has a helper; every request is written down. */
function fakeHelper({at = 47833, status = ready, answer = () => reply({opinion, model: 'gpt-6-luna', mock: false})} = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({url: String(url), method: init.method ?? 'GET', body: init.body});
    const {port, pathname} = new URL(url);
    if (Number(port) !== at) throw TypeError('refused');
    return pathname.endsWith('/status') ? reply(status) : answer();
  };
  return calls;
}
const plan = {state: 'wait', votes: 3, trigger: 2000, lastClosedAt: 1766700000, estimate: true};
const onlyHelper = calls => calls.every(call => HELPER_PORTS.some(port => call.url.startsWith(`http://127.0.0.1:${port}/api/codex/`)));

test('the button talks to the local helper only, and finds it on any of its ports', async () => {
  const calls = fakeHelper();
  const answer = await askGold(plan);
  assert.deepEqual([answer.value.headline, answer.model, answer.seconds >= 1], ['รอก่อน', 'gpt-6-luna', true]);
  assert.ok(onlyHelper(calls));
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});

test('the same question pressed twice is sent once', async () => {
  const calls = fakeHelper();
  const [first, second] = await Promise.all([askGold(plan), askGold(plan)]);
  assert.deepEqual(first, second);
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});

test('every failure says its real reason, with no other AI behind it', async () => {
  const cases = [
    [{at: 0}, 'not_running'],
    [{status: {...ready, mode: 'mock'}}, 'mock_mode'],
    [{status: {...ready, ready: false, code: 'sign_in_required', message: 'ยังไม่ล็อกอิน'}}, 'sign_in_required'],
    [{answer: () => reply({error: 'usage_limit'}, 429)}, 'usage_limit'],
    [{answer: () => reply({error: 'codex_timeout'}, 504)}, 'codex_timeout'],
    [{answer: () => reply({opinion, mock: true})}, 'mock_mode'],
    [{answer: () => reply({opinion: {headline: 'x'}, mock: false})}, 'unverified_answer'],
  ];
  for (const [helper, code] of cases) {
    const calls = fakeHelper(helper);
    await assert.rejects(askGold(plan), error => error.code === code && error.message.length > 5, code);
    assert.ok(onlyHelper(calls), code);
  }
});

test('zone plan: only an answer marked as AI is accepted', async () => {
  const step = 900, bars = Array.from({length: 200}, (_, i) => {
    const at = n => 2000 + Math.sin(n / 6) * 12, open = at(i), close = at(i + 1);
    return [1_700_000_100 + i * step, open, Math.max(open, close) + .8, Math.min(open, close) - .8, close];
  });
  const input = {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'live', timeframeSeconds: step, precision: 2, asOf: bars.at(-1)[0] + step, price: bars.at(-1)[4], bars, frames: [], marks: []};
  const basis = buildMagicBasis(input);
  const reading = verifyMagicAnswer({main: basis.setups[0].id, alt: null, stance: 'wait', headline: 'รอ', story: 'รอโซน', why: [], caution: ''}, basis, 'gpt-6-luna');
  const calls = fakeHelper({answer: () => reply({reading, model: 'gpt-6-luna', mock: false})});
  assert.equal((await askZone(input)).value.main, basis.setups[0].id);
  assert.ok(onlyHelper(calls));
  fakeHelper({answer: () => reply({reading: systemMagicReading(basis), mock: false})});
  await assert.rejects(askZone(input), {code: 'unverified_answer'});
});

test('gold question: nothing later than the chart, and the key changes with the plan or the Replay step', () => {
  const edge = {state: 'go', votes: 3, trendUp: true, trigger: 2000, lastClosedAt: 100, levels: {signalTime: 90, openedAt: 95, entry: 2000, stop: 1980, target: 2040}};
  const known = {h4: [{close: 1999}], forming: {close: 2001}};
  const {payload, key} = goldQuestion(edge, known);
  assert.equal(payload.price, 2001);
  assert.deepEqual(payload.levels, {entry: 2000, stop: 1980, target: 2040});
  assert.equal(goldQuestion({...edge, lastClosedAt: 200}, {h4: [{close: 2010}]}).key, key);
  for (const change of [{state: 'open'}, {trigger: 2001}, {result: 'target'}, {levels: {...edge.levels, signalTime: 91}}])
    assert.notEqual(goldQuestion({...edge, ...change}, known).key, key);
  assert.notEqual(goldQuestion(edge, known, 500).key, goldQuestion(edge, known, 560).key);
});

test('no code behind the button still calls the Worker or OpenRouter', () => {
  for (const file of ['lib/codex-helper.ts', 'lib/use-codex-opinion.ts', 'lib/use-magic-plan.ts', 'lib/use-magic-edge.ts', 'components/magic-layer.tsx', 'components/magic-edge-layer.tsx', 'components/magic-codex.tsx'])
    assert.doesNotMatch(readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'), /api\/magic|openrouter|workers\.dev/i, file);
});

test('a denied permission means blocked only for a page on the internet', async () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {permissions: {query: async () => ({state: 'denied'})}}});
  try {
    for (const [hostname, code] of [['basssg.github.io', 'blocked'], ['127.0.0.1', 'not_running']]) {
      globalThis.location = {hostname};
      fakeHelper({at: 0});
      await assert.rejects(askGold(plan), {code}, hostname);
    }
  } finally {
    delete globalThis.location;
    Object.defineProperty(globalThis, 'navigator', before);
  }
});

test('the magic cards offer no other AI; the older report opens from outside them and says so', () => {
  const read = file => readFileSync(new URL('../src/components/' + file, import.meta.url), 'utf8');
  for (const file of ['magic-layer.tsx', 'magic-edge-layer.tsx']) assert.doesNotMatch(read(file), /onReport|รายงาน<\/button>/, file);
  for (const file of ['chart-analysis-button.tsx', 'chart-analysis-history.tsx']) {
    assert.match(read(file), /data-old-report/, file);
    assert.match(read(file), /ใช้ AI ตัวอื่น ไม่ใช่ Codex/, file);
  }
});
