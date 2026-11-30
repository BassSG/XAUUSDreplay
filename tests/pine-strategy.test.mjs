import test from 'node:test';
import assert from 'node:assert/strict';
import {checkPineIndicator} from '../src/lib/live-pine.ts';

let callback;
let sequence = 0;
globalThis.self = {postMessage: value => {
  if (!value.progress && !value.partial && !value.historyRequest) callback?.(value);
}};
await import('../src/lib/pine.worker.ts');

const bars = Array.from({length: 80}, (_, i) => {
  const base = 2000 + i + Math.sin(i / 4) * 8;
  return {time: 1700000100 + i * 60, open: base, high: base + 3, low: base - 3, close: base + (i % 3 === 0 ? 2 : -1), volume: 10};
});
const run = source => new Promise(resolve => {
  callback = resolve;
  self.onmessage({data: {id: ++sequence, source, bars, baseBars: bars, seconds: 60, baseSeconds: 60, calendar: 'utc'}});
});

const strategySource = `//@version=6
strategy("Test strategy", overlay=true)
fast = ta.sma(close, 2)
slow = ta.sma(close, 4)
if ta.crossover(fast, slow)
    strategy.entry("L", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("L")
plot(fast, "fast")
`;

test('strategy() runs as a simulated PineTS strategy with a readable ledger', async () => {
  const result = await run(strategySource);
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  assert.equal(result.strategies.length, 1);
  const strategy = result.strategies[0];
  assert.equal(strategy.title, 'Test strategy');
  assert.ok(strategy.closedTrades > 0, 'expected at least one closed simulated trade');
  assert.ok(Number.isFinite(strategy.netprofit));
  assert.ok(Number.isFinite(strategy.equity));
  assert.ok(strategy.trades.length > 0);
  assert.equal(result.studies[0].kind, 'strategy');
  assert.ok(result.plots.some(plot => plot.name === 'fast'));
});

test('alertcondition() is exposed as a Pine alert event', async () => {
  const result = await run(`//@version=6
indicator("Alert test")
alertcondition(close > open, "up", "UP")
plot(close, "close")
`);
  assert.deepEqual(result.errors, [], result.errors.join(' | '));
  assert.ok(result.alerts.length > 0);
  assert.equal(result.alerts.at(-1).message, 'UP');
  assert.equal(result.alerts.at(-1).indicatorName, 'Pine');
});

test('v5 and v6 indicators calculate the same SMA series', async () => {
  const v5 = await run(`//@version=5
indicator("SMA v5")
plot(ta.sma(close, 3), "sma")
`);
  const v6 = await run(`//@version=6
indicator("SMA v6")
plot(ta.sma(close, 3), "sma")
`);
  assert.deepEqual(v5.errors, [], v5.errors.join(' | '));
  assert.deepEqual(v6.errors, [], v6.errors.join(' | '));
  const a = v5.plots.find(plot => plot.name === 'sma').data;
  const b = v6.plots.find(plot => plot.name === 'sma').data;
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) {
    assert.equal(a[i].time, b[i].time);
    assert.ok(Math.abs(a[i].value - b[i].value) < 1e-9, `bar ${i}: ${a[i].value} vs ${b[i].value}`);
  }
});

test('runtime errors are surfaced and do not return stale plots', async () => {
  const result = await run(`//@version=6
indicator("Loop")
var int x = 0
for i = 0 to 200000
    x += 1
plot(x, "x")
`);
  assert.ok(result.errors.length > 0);
  assert.match(result.errors.join(' '), /Loop exceeded maximum iterations/i);
  assert.equal(result.plots.length, 0);
  assert.equal(result.studies[0].error.length > 0, true);
});

test('source validation accepts strategy and still explains import/v4 limits', () => {
  assert.equal(checkPineIndicator(strategySource), 'Test strategy');
  assert.throws(() => checkPineIndicator(`//@version=6\nindicator("Import")\nimport Vendor/Library/1 as lib\nplot(close)`), /import/);
  assert.throws(() => checkPineIndicator(`//@version=4\nstudy("Old")\nplot(close)`), /version=5|version=6/);
});
