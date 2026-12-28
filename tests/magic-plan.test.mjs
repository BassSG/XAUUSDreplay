import test from 'node:test';
import assert from 'node:assert/strict';
import {buildMagicBasis, magicBarsAfter, magicGoodText, magicInputSchema, magicNoTrade, magicZoneWhen, magicReadingSchema, magicSetupNow, repeatMagicReading, scoreMagicSetup, systemMagicReading, trackMagicSetup,
  verifiedMagicText, verifyMagicAnswer} from '../src/lib/magic-plan.ts';
import {drawingsBesidePlan, magicDrawings, magicFramePeriods, magicInput, magicMarks} from '../src/lib/magic-source.ts';
import {OPENROUTER_MODEL, OPENROUTER_URL, answerMagic, magicMessages, readMagic} from '../server/magic-plan.ts';
import {handleChartAnalysis} from '../server/chart-analysis-worker.ts';

const step = 900, start = 1_700_000_100;
const wave = (count, seconds, drift = 0) => Array.from({length: count}, (_, i) => {
  const at = n => 2000 + Math.sin(n / 6) * 12 + n * drift;
  const open = at(i), close = at(i + 1);
  return [start + i * seconds, open, Math.max(open, close) + .8, Math.min(open, close) - .8, close];
});
const input = (part = {}) => {
  const bars = wave(200, step);
  return {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'live', timeframeSeconds: step, precision: 2,
    asOf: bars.at(-1)[0] + step + 60, price: bars.at(-1)[4], bars,
    frames: [{timeframeSeconds: 3600, bars: wave(60, 3600, .3)}], marks: [], ...part};
};
const basis = buildMagicBasis(input());
const good = (part = {}) => ({main: basis.setups[0].id, alt: null, stance: 'wait', headline: 'รอราคาเข้าโซนก่อน',
  story: 'ราคาแกว่งในกรอบ โซนนี้รับไว้หลายครั้ง', why: ['โซนมีหลักฐานซ้อน'], caution: 'แท่งปิดหลุดโซน', ...part});
const reply = (content, status = 200) => async () => new Response(JSON.stringify({choices: [{message: {content}}]}), {status});

test('every plan has its stop and targets on the right side and both directions are offered', () => {
  assert.ok(magicInputSchema.safeParse(input()).success);
  assert.ok(basis.setups.some(item => item.side === 'long') && basis.setups.some(item => item.side === 'short'));
  for (const item of basis.setups) {
    const sign = item.side === 'long' ? 1 : -1;
    assert.ok(sign * (item.entry - item.stop) > 0, item.id + ' stop');
    assert.ok(sign * (item.tp1 - item.entry) > 0, item.id + ' tp1');
    if (item.tp2 !== undefined) assert.ok(sign * (item.tp2 - item.tp1) > 0, item.id + ' tp2');
    assert.ok(Math.abs(item.rr1 - Math.abs(item.tp1 - item.entry) / Math.abs(item.entry - item.stop)) < 1e-9);
    assert.ok(item.entry >= item.entryLow && item.entry <= item.entryHigh);
  }
});

test('the same chart always gives the same plans', () => assert.deepEqual(buildMagicBasis(input()), basis));

test('a failed check never reads like a pass', () => {
  for (const item of basis.setups) {
    const [higher, own, , , , path] = item.checks;
    assert.equal(/ยังไม่/.test(higher.label), !higher.ok);
    assert.equal(/ยังไม่/.test(own.label), !own.ok);
    assert.equal(/^มีแนวขวาง/.test(path.label), !path.ok);
  }
});

test('a line drawn by the user becomes evidence for a zone', () => {
  const price = basis.price - basis.atr * 3;
  const marked = buildMagicBasis(input({marks: [{source: 'user', low: price, high: price}]}));
  assert.ok(marked.zones.some(zone => zone.sources.includes('เส้นที่คุณวาด') && zone.low <= price && zone.high >= price));
});

test('AI text with an unknown price or a probability is removed', () => {
  assert.equal(verifiedMagicText('เป้าอยู่ที่ 2,999.99', basis), '');
  assert.equal(verifiedMagicText('โอกาสชนะ 80%', basis), '');
  assert.equal(verifiedMagicText('โซนรับ 3 ครั้งบน M15', basis), 'โซนรับ 3 ครั้งบน M15');
  const stop = basis.setups[0].stop.toFixed(2);
  assert.equal(verifiedMagicText('เลิกที่ ' + stop, basis), 'เลิกที่ ' + stop);
});

test('the AI cannot pick an unknown plan, skip the wait or contradict the checklist', () => {
  assert.equal(verifyMagicAnswer(good({main: 'p99'}), basis), null);
  assert.equal(verifyMagicAnswer(good({story: 'ไปที่ 2,999.99'}), basis), null);
  const answer = verifyMagicAnswer(good({alt: basis.setups[0].id}), basis, 'm');
  assert.ok(magicReadingSchema.safeParse(answer).success);
  assert.notEqual(answer.alt, answer.main);
  const far = {...basis, setups: [{...basis.setups[0], score: 4, distanceAtr: 2, kind: 'pullback',
    checks: [...basis.setups[0].checks.slice(0, 5), {ok: false, label: 'มีแนวขวางก่อนถึงเป้าแรก'}]}]};
  const early = verifyMagicAnswer(good({main: far.setups[0].id, stance: 'ready', headline: 'ราคาเข้าโซนแล้ว',
    why: ['เป้าแรกไม่มีแนวขวาง', 'โซนมีหลักฐานซ้อน']}), far);
  assert.equal(early.stance, 'wait');
  assert.ok(early.headline.includes(magicSetupNow(far.setups[0])));
  assert.deepEqual(early.why, ['โซนมีหลักฐานซ้อน']);
});

const plan = {id: 'p1', side: 'long', kind: 'pullback', zoneId: 'z1', entryLow: 98, entryHigh: 100, entry: 100, stop: 96,
  tp1: 108, tp2: 112, tp1Source: '', rr1: 2, checks: [], score: 4, distanceAtr: 1};
const bar = (time, open, high, low, close, closed = true) => ({time, open, high, low, close, closed});
test('touch, confirmation and result are separate states', () => {
  const run = (...bars) => trackMagicSetup(plan, bars).state;
  assert.equal(run(), 'waiting');
  assert.equal(run(bar(1, 103, 104, 99, 99.5)), 'in-zone');
  assert.equal(run(bar(1, 103, 104, 99, 101, false)), 'in-zone');
  assert.equal(run(bar(1, 103, 104, 99, 101)), 'active');
  assert.equal(run(bar(1, 103, 104, 99, 101), bar(2, 101, 109, 100, 107)), 'tp1');
  assert.equal(run(bar(1, 103, 104, 99, 101), bar(2, 101, 113, 100, 111)), 'tp2');
  assert.equal(run(bar(1, 103, 104, 99, 101), bar(2, 101, 109, 95, 100)), 'stopped');
  assert.equal(run(bar(1, 103, 104, 95, 101)), 'cancelled');
  assert.equal(run(bar(1, 103, 109, 102, 108)), 'missed');
  const short = {...plan, side: 'short', entryLow: 100, entryHigh: 102, stop: 104, tp1: 92, tp2: 88};
  assert.equal(trackMagicSetup(short, [bar(1, 97, 101, 96, 99)]).state, 'active');
  assert.equal(trackMagicSetup({...plan, kind: 'breakout'}, [bar(1, 97, 102, 96, 101)]).state, 'broken');
});

test('no trade always names where to wait until the entry is confirmed', () => {
  const at = {precision: 2, timeframe: 'M15'};
  const buy = {side: 'long', kind: 'pullback', entryLow: 1990, entryHigh: 1995, entry: 1995};
  assert.equal(magicNoTrade(at, buy, 'waiting'), 'ไปรอ Buy ที่ 1,990.00–1,995.00');
  assert.equal(magicNoTrade(at, buy, 'in-zone'), 'รอ Buy · M15 ปิดเหนือ 1,995.00');
  const sell = {side: 'short', kind: 'breakout', entryLow: 1980, entryHigh: 1985, entry: 1980};
  assert.equal(magicNoTrade(at, sell, 'waiting'), 'รอหลุด 1,980.00 ก่อน ค่อยหา Sell');
  assert.equal(magicNoTrade(at, sell, 'broken'), 'ไปรอ Sell ที่ 1,980.00–1,985.00');
  for (const state of ['active', 'tp1']) assert.equal(magicNoTrade(at, buy, state), null);
  for (const state of ['tp2', 'stopped', 'cancelled', 'missed']) assert.match(magicNoTrade(at, buy, state), /จบแล้ว/);
});

test('the zone card says what still has to happen before the entry', () => {
  const at = {precision: 2, timeframe: 'M15'};
  const buy = {side: 'long', kind: 'pullback', entryLow: 1990, entryHigh: 1995, entry: 1995};
  assert.equal(magicZoneWhen(at, buy, 'waiting'), 'ราคาแตะโซน → M15 ปิดเหนือ 1,995.00 → Buy');
  assert.equal(magicZoneWhen(at, buy, 'in-zone'), 'แท่งไหนปิดเหนือแนวนี้ → Buy');
  assert.equal(magicZoneWhen(at, buy, 'in-zone', {closeAt: 'วันนี้ 14:45 น.'}), 'แท่งนี้ปิด วันนี้ 14:45 น. ถ้าปิดเหนือแนวนี้ → Buy');
  const sell = {side: 'short', kind: 'breakout', entryLow: 1980, entryHigh: 1985, entry: 1980};
  assert.equal(magicZoneWhen(at, sell, 'waiting'), 'M15 ปิดใต้ 1,980.00 → ย้อนมาแตะโซน → ปิดใต้อีกครั้ง → Sell');
  assert.equal(magicZoneWhen(at, sell, 'broken'), 'ราคาแตะโซน → M15 ปิดใต้ 1,980.00 → Sell');
  // Only the candle that has just confirmed is an entry; later ones are a chase.
  assert.equal(magicZoneWhen(at, buy, 'active', {fresh: true}), 'แท่งเพิ่งปิดยืนยัน จุด Buy คือตอนนี้');
  for (const [state, entry] of [['active'], ['active', {closeAt: 'วันนี้ 14:45 น.'}], ['tp1', {fresh: true}]])
    assert.equal(magicZoneWhen(at, buy, state, entry), 'จุดเข้าผ่านไปแล้ว ไม่ไล่ราคา');
  for (const state of ['tp2', 'stopped', 'cancelled', 'missed']) assert.equal(magicZoneWhen(at, buy, state), null);
});

test('a gold plan starts at 100 and loses the tested points for each gap', () => {
  const candles = Array.from({length: 199}, (_, i) => [start + i * step, 2000, 2005, 1995, 2000]);
  const plan = {side: 'long', zoneId: 'z1', entry: 2000, stop: 1990}, chart = {symbol: 'XAUUSD', bars: candles};
  const at = (zone, dir = 'up', atr = 10) => ({atr, trends: [{timeframe: 'M15', dir: 'up'}, {timeframe: 'D1', dir}],
    zones: [{id: 'z1', holds: 2, sources: ['a', 'b'], ...zone}]});
  assert.deepEqual(scoreMagicSetup(plan, at(), chart), {score: 100, cuts: []});
  assert.equal(scoreMagicSetup(plan, at({holds: 1}), chart).score, 78);
  assert.equal(scoreMagicSetup(plan, at({holds: 4}), chart).score, 83);
  assert.equal(scoreMagicSetup(plan, at({sources: ['a']}, 'side'), chart).score, 64);
  assert.deepEqual([1995, 1997, 1998].map(stop => scoreMagicSetup({...plan, stop}, at(), chart).score), [91, 78, 68]);
  assert.equal(scoreMagicSetup(plan, at({}, 'up', 8.9), chart).score, 93);
  assert.equal(scoreMagicSetup({...plan, stop: 1998}, at({holds: 0, sources: ['a']}, 'down', 5), chart).score, 3);
  // Weights and cost come from gold only.
  assert.equal(scoreMagicSetup(plan, at(), {...chart, symbol: 'EURUSD'}), null);
  assert.equal(magicGoodText(plan, at({}, 'down')), 'M15 หนุน Buy · โซนเอาอยู่มาแล้ว 2 ครั้ง');
});

test('pressing again on the same candles keeps the AI choice; new candles ask again', () => {
  const before = {input: input(), basis, reading: verifyMagicAnswer(good(), basis, 'm')};
  assert.ok(before.reading?.alt);
  const again = input({asOf: input().asOf + 5, price: input().price + .01}), next = buildMagicBasis(again);
  const kept = repeatMagicReading(before, again, next);
  const same = (id, other) => assert.equal(next.setups.find(item => item.id === id).entry, basis.setups.find(item => item.id === other).entry);
  same(kept.main, before.reading.main);
  same(kept.alt, before.reading.alt);
  assert.equal(repeatMagicReading(before, input({bars: input().bars.slice(1)}), basis), null);
  assert.equal(repeatMagicReading({...before, reading: systemMagicReading(basis)}, input(), basis), null);
  assert.equal(repeatMagicReading(undefined, input(), basis), null);
});

test('a wick from before the press cannot trigger the plan', () => {
  const forming = {time: 900, open: 103, high: 104, low: 95, close: 103};
  const [after] = magicBarsAfter([forming], {asOf: 1200, price: 102, timeframeSeconds: 900}, 1300);
  assert.deepEqual([after.low, after.high, after.closed], [102, 103, false]);
  assert.equal(magicBarsAfter([forming], {asOf: 1800, price: 102, timeframeSeconds: 900}, 1900).length, 0);
});

const chart = {symbol: 'XAUUSD', label: 'XAU/USD', mode: 'live', timeframeSeconds: step, pricePrecision: 2, asOf: start + 210 * step,
  lastClosedTime: start + 100 * step, bars: [], indicators: []};
test('source uses closed candles, visible marks and never its own pinned plan', () => {
  const bars = wave(200, step).map(([time, open, high, low, close]) => ({time, open, high, low, close}));
  assert.equal(magicInput(chart, bars, [], [], 2001).bars.at(-1)[0], chart.lastClosedTime);
  const line = {id: 'a', kind: 'hline', points: [{time: start, price: 1990}]};
  assert.deepEqual(magicMarks(chart, [line, {...line, hidden: true}, {...line, group: 'magic-x'}]), [{source: 'user', low: 1990, high: 1990}]);
  assert.deepEqual(magicFramePeriods(900), ['1h', '4h', '1d']);
  assert.deepEqual(magicFramePeriods(604800), []);
});

test('pinned plan is one undo group and Replay gets no future anchor', () => {
  let n = 0;
  const live = magicDrawings(basis, basis.setups[0], 5000, false, {}, () => 'id' + n++);
  assert.equal(new Set(live.map(item => item.group)).size, 1);
  assert.equal(live[1].kind, basis.setups[0].side);
  assert.deepEqual(live[1].points.map(point => point.price), [basis.setups[0].entry, basis.setups[0].tp1, basis.setups[0].stop]);
  const replay = magicDrawings(basis, basis.setups[0], 5000, true);
  assert.ok(replay.every(item => item.points.every(point => point.time <= 5000)));
});

test('OpenRouter gets the requested model and the key only in the header', async () => {
  let call;
  const reading = await readMagic(input(), 'test-key', async (url, init) => { call = {url, init}; return reply(JSON.stringify(good()))(); });
  assert.equal(reading.source, 'ai');
  assert.equal(call.url, OPENROUTER_URL);
  assert.equal(OPENROUTER_MODEL, 'deepseek/deepseek-v4.1-flash-1214');
  assert.equal(JSON.parse(call.init.body).model, OPENROUTER_MODEL);
  assert.equal(call.init.headers.Authorization, 'Bearer test-key');
  assert.ok(!call.init.body.includes('test-key'));
  assert.ok(magicMessages(input(), basis)[1].content.includes('"role"'));
});

test('a broken answer is retried once; a rejected key is not', async () => {
  let calls = 0;
  const reading = await readMagic(input(), 'k', async () => reply(++calls === 1 ? 'not json' : JSON.stringify(good()))());
  assert.equal(calls, 2);
  assert.equal(reading.source, 'ai');
  calls = 0;
  await assert.rejects(readMagic(input(), 'k', async () => { calls++; return reply('', 401)(); }), /คีย์ OpenRouter/);
  assert.equal(calls, 1);
  assert.equal((await answerMagic('{}', 'k'))[0], 400);
  assert.equal((await answerMagic(JSON.stringify(input()), undefined))[0], 503);
  assert.equal(systemMagicReading(basis).source, 'system');
});

test('the Worker serves the magic path and keeps origin and rate limits', async () => {
  const env = {OPENROUTER_API_KEY: 'k', ANALYSIS_LIMIT: {limit: async () => ({success: true})}};
  const ask = (origin, limited = env) => handleChartAnalysis(new Request('https://w.dev/api/magic', {method: 'POST',
    headers: {Origin: origin, 'Content-Type': 'application/json'}, body: JSON.stringify(input())}), limited, reply(JSON.stringify(good())));
  const ok = await ask('https://basssg.github.io');
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).source, 'ai');
  assert.equal((await ask('https://evil.example')).status, 403);
  assert.equal((await ask('https://basssg.github.io', {...env, ANALYSIS_LIMIT: {limit: async () => ({success: false})}})).status, 429);
});

test('earlier pinned plans step aside for a new plan while the trader\'s own objects stay', () => {
  const objects = [{id: 'mine'}, {id: 'grouped', group: 'set-1'}, {id: 'old', group: 'magic-old'}, {id: 'new', group: 'magic-new'}];
  assert.deepEqual(drawingsBesidePlan(objects, {}).map(d => d.id), ['mine', 'grouped']);
  assert.deepEqual(drawingsBesidePlan(objects, {main: 'magic-new'}).map(d => d.id), ['mine', 'grouped', 'new']);
});
