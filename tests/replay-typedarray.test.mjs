import assert from 'node:assert/strict';
import test from 'node:test';

// PineTS 0.13 keeps ta state in typed arrays (History buffers). The Replay
// snapshot clone used Object.create(Object.getPrototypeOf(v)), which produces a
// plain object that still reports Float64Array but has no internal slots; the
// next ta.stoch push then throws on `.length`. This is the short repro of the
// four heavy Fibo/Focus failures.
let callback, sequence = 0;
globalThis.self = {postMessage: value => {
  if (value.historyRequest) return;
  if (value.progress || value.partial) return;
  callback?.(value);
}};
await import('../src/lib/pine.worker.ts');

const base = Array.from({length: 320}, (_, i) => ({
  time: 1700000100 + i * 60, open: 2000 + Math.sin(i / 8) * 3,
  high: 2004 + Math.sin(i / 8) * 3, low: 1996 + Math.sin(i / 8) * 3,
  close: 2000.4 + Math.sin(i / 8) * 3, volume: 10 + (i % 7),
}));

function run(bars, id) {
  return new Promise(resolve => {
    callback = resolve;
    self.onmessage({data: {id: ++sequence, bars, baseBars: bars, seconds: 60, baseSeconds: 60,
      calendar: 'utc', scripts: [{id, name: 'Stoch', source: '//@version=6\nindicator("StochSnap")\nplot(ta.stoch(close, high, low, 14), "k")'}]}});
  });
}
const output = r => r.plots.map(p => ({name: p.name, data: p.data}));

test('an incremental Replay step restores ta.stoch state without the TypedArray error', async () => {
  const initial = await run(base.slice(0, 300), 'stoch');
  assert.deepEqual(initial.errors, [], initial.errors.join(' | '));

  // One more bar takes the snapshot/restore path that clones ctx.taState.
  const incremental = await run(base.slice(0, 301), 'stoch');
  assert.deepEqual(incremental.errors, [], incremental.errors.join(' | '));

  const cold = await run(base.slice(0, 301), 'stoch-cold');
  assert.deepEqual(cold.errors, [], cold.errors.join(' | '));
  assert.deepEqual(output(incremental), output(cold),
    'incremental result must equal a fresh calculation, bar by bar');
});

test('several growing steps keep matching cold output', async () => {
  let previous;
  for (const n of [305, 310, 320]) {
    const step = await run(base.slice(0, n), 'stoch');
    assert.deepEqual(step.errors, [], `step ${n}: ` + step.errors.join(' | '));
    const cold = await run(base.slice(0, n), `stoch-cold-${n}`);
    assert.deepEqual(output(step), output(cold), `step ${n} must match cold output`);
    previous = step;
  }
  assert.ok(previous.plots.length > 0);
});
