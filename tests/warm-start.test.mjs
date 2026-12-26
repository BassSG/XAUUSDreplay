import assert from 'node:assert/strict';
import {test} from 'node:test';
import {joinWarmBars, warmIsCurrent} from '../src/lib/warm-bars.ts';
import {backGuardMs, guardBack} from '../src/lib/back-guard.ts';
import {BARS_REQUEST_TIMEOUT_MS, MARKET_REQUEST_TIMEOUT_MS} from '../src/lib/live-feed.ts';
import {resetPineHistoryCacheForTests, writeLiveHistoryCache} from '../src/lib/pine-history-cache.ts';

const bar = (time, close = 100) => ({time, open: close, high: close + 1, low: close - 1, close, volume: 1});
const series = (from, to, step = 60) => Array.from({length: (to - from) / step + 1}, (_, i) => bar(from + i * step));

test('saved candles are shown only when they end near the current price time', () => {
  const m15 = series(0, 9000, 900);
  assert.equal(warmIsCurrent(m15, 900, 9900 + 3600), true);
  assert.equal(warmIsCurrent(m15, 900, 9900 + 3601), false);
  assert.equal(warmIsCurrent(series(0, 600), 60, 660 + 1800), true);
  assert.equal(warmIsCurrent([], 60, 0), false);
});

test('saved history joins live candles at a shared candle and never across a gap', () => {
  const live = series(600, 1200).map(item => ({...item, close: 105}));
  const joined = joinWarmBars(live, series(0, 900));
  assert.deepEqual(joined.map(item => item.time), series(0, 1200).map(item => item.time));
  assert.equal(joined.find(item => item.time === 900).close, 105);
  assert.equal(joinWarmBars(live, series(0, 300)), live);
  assert.deepEqual(joinWarmBars([], series(0, 300)), []);
});

test('a chart write after a long pause drops saved candles that would hide a gap', async () => {
  await resetPineHistoryCacheForTests();
  await writeLiveHistoryCache('XAUUSD', '1m', series(0, 600), false, false);
  const kept = await writeLiveHistoryCache('XAUUSD', '1m', series(600, 900), false, false, {contiguous: true});
  assert.equal(kept.bars[0].time, 0);
  const cut = await writeLiveHistoryCache('XAUUSD', '1m', series(6000, 6600), false, false, {contiguous: true});
  assert.equal(cut.bars[0].time, 6000);
  await resetPineHistoryCacheForTests();
});

test('candle pages get longer than a quote before they time out', () => {
  assert.ok(BARS_REQUEST_TIMEOUT_MS >= 10_000 && BARS_REQUEST_TIMEOUT_MS > MARKET_REQUEST_TIMEOUT_MS);
});

test('the first back only warns, a second one leaves, and the guard returns after the notice', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const handlers = {}, stack = [{state: null, url: '/?mode=live'}], warnings = [];
  const top = () => stack.at(-1);
  const win = {
    location: {get href() { return top().url; }},
    history: {
      get state() { return top().state; },
      pushState(state, _, url) { stack.push({state, url}); },
      replaceState(state, _, url) { stack[stack.length - 1] = {state, url}; },
    },
    addEventListener(type, run) { handlers[type] = run; },
    removeEventListener(type) { delete handlers[type]; },
    setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: id => clearTimeout(id),
  };
  const stop = guardBack(win, visible => warnings.push(visible));
  assert.equal(stack.length, 1);
  handlers.pointerup(); handlers.click();
  assert.equal(stack.length, 2);
  win.history.replaceState(win.history.state, '', '/?mode=replay');
  handlers.click();
  stack.pop(); handlers.popstate();
  assert.deepEqual(warnings, [true]);
  assert.equal(win.location.href, '/?mode=replay');
  handlers.click();
  assert.equal(stack.length, 1, 'a second back within the notice must leave');
  t.mock.timers.tick(backGuardMs);
  assert.deepEqual(warnings, [true, false]);
  handlers.click();
  assert.equal(stack.length, 2);
  stop();
  assert.deepEqual(Object.keys(handlers), []);
});
