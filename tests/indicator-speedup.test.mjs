import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {
  clearMemoryHistoryCache,
  mergeHistoryBars,
  readLiveHistoryCache,
  resetPineHistoryCacheForTests,
  selectEntriesToEvict,
  sliceCachedBarsBefore,
  writeLiveHistoryCache,
} from '../src/lib/pine-history-cache.ts';
import {
  createPineHistoryLoader,
  MARKET_REQUEST_TIMEOUT_MS,
  prefetchLiveHistory,
  requestMarket,
  resetLiveFeedStateForTests,
} from '../src/lib/live-feed.ts';
import {
  hasLegacyZoneBridgePair,
  isStaleWorkerEvent,
  MAX_PINE_WORKERS,
  mergeWorkerFrames,
  partitionScriptsForWorkers,
} from '../src/lib/pine-worker-pool.ts';

const baseTime = 1795600020; // divisible by 60 for strict readBars validation
const makeBar = (offsetMin, close = 4000 + offsetMin) => ({
  time: baseTime + offsetMin * 60,
  open: close - 1,
  high: close + 2,
  low: close - 2,
  close,
  volume: 100 + offsetMin,
});

const barPayload = (bars) => bars.map(b => ({
  time: b.time,
  open: b.open,
  high: b.high,
  low: b.low,
  close: b.close,
  tick_volume: b.volume,
}));

test('mergeHistoryBars detects unchanged tail, updates modified OHLC, appends new bars, and caps length', () => {
  const existing = [makeBar(0), makeBar(1), makeBar(2)];
  const same = mergeHistoryBars(existing, [makeBar(1), makeBar(2)]);
  assert.equal(same.changed, false);
  assert.equal(same.bars, existing);

  const updated = mergeHistoryBars(existing, [makeBar(2, 4099), makeBar(3, 4100)]);
  assert.equal(updated.changed, true);
  assert.deepEqual(updated.bars.map(b => b.time), [0, 1, 2, 3].map(m => baseTime + m * 60));
  assert.equal(updated.bars[2].close, 4099);
  assert.equal(updated.bars[3].close, 4100);

  const capped = mergeHistoryBars(existing, [makeBar(3), makeBar(4)], 3);
  assert.equal(capped.changed, true);
  assert.equal(capped.bars.length, 3);
  assert.deepEqual(capped.bars.map(b => b.time), [2, 3, 4].map(m => baseTime + m * 60));
});

test('selectEntriesToEvict removes expired entries first and enforces count/byte caps', () => {
  const now = 1_000_000;
  const expired = {key: 'old-expired', updatedAt: now - 10_000, approxBytes: 100};
  const oldest = {key: 'oldest', updatedAt: now - 5_000, approxBytes: 500};
  const middle = {key: 'middle', updatedAt: now - 2_000, approxBytes: 500};
  const newest = {key: 'newest', updatedAt: now - 500, approxBytes: 500};
  const evicted = selectEntriesToEvict([expired, oldest, middle, newest], now, {
    maxEntries: 2,
    maxTotalBytes: 1200,
    maxAgeMs: 8_000,
  });
  assert.deepEqual(evicted, ['old-expired', 'oldest']);

  const byteEvicted = selectEntriesToEvict([middle, newest], now, {
    maxEntries: 10,
    maxTotalBytes: 600,
    maxAgeMs: 8_000,
  });
  assert.deepEqual(byteEvicted, ['middle']);
});

test('IndexedDB live cache persists across memory clear and strictly isolates Replay', async () => {
  await resetPineHistoryCacheForTests();
  const bars = [makeBar(0), makeBar(1), makeBar(2), makeBar(3)];
  await writeLiveHistoryCache('XAUUSD', '1m', bars, false, false);

  // Replay MUST NOT read or write the Live cache.
  assert.equal(await readLiveHistoryCache('XAUUSD', '1m', true), null);
  assert.equal(await writeLiveHistoryCache('XAUUSD', '1m', [makeBar(99, 9999)], false, true), null);

  // Clear L1 memory to verify real IndexedDB persistence.
  clearMemoryHistoryCache();
  const restored = await readLiveHistoryCache('XAUUSD', '1m', false);
  assert.ok(restored);
  assert.deepEqual(restored.bars, bars);

  // Strict exclusive upper bound (`time < before`).
  assert.deepEqual(sliceCachedBarsBefore(restored.bars, baseTime + 2 * 60, 10).map(b => b.time), [
    baseTime,
    baseTime + 60,
  ]);
});

test('stale-while-revalidate serves cached live bars immediately and fires onTailUpdated only on change', async t => {
  await resetPineHistoryCacheForTests();
  resetLiveFeedStateForTests();
  const cached = Array.from({length: 120}, (_, i) => makeBar(i));
  await writeLiveHistoryCache('XAUUSD', '1m', cached, false, false);

  let tailUpdatedCount = 0;
  let fetchCount = 0;
  const latestBar = makeBar(120, 4500);
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCount += 1;
    return new Response(JSON.stringify(barPayload([...cached.slice(-10), latestBar])), {
      status: 200,
      headers: {'Content-Type': 'application/json'},
    });
  });

  const loader = createPineHistoryLoader('XAUUSD', {
    tailStaleAfterMs: 0,
    onTailUpdated: () => { tailUpdatedCount += 1; },
  });
  const before = baseTime + 125 * 60;
  const served = await loader({period: '1m', before, limit: 150}, before + 60, new AbortController().signal, false);
  assert.equal(served.length, 120);
  assert.equal(served.at(-1).time, baseTime + 119 * 60);

  // Wait briefly for the background tail sync to finish.
  await new Promise(r => setTimeout(r, 40));
  assert.equal(fetchCount, 1);
  assert.equal(tailUpdatedCount, 1);

  const afterSync = await readLiveHistoryCache('XAUUSD', '1m', false);
  assert.equal(afterSync.bars.at(-1).close, 4500);
});

test('dead ngrok fallback is removed and bridge timeout is tuned to 2.5–3.5s', () => {
  const root = resolve(import.meta.dirname, '..');
  const liveFeed = readFileSync(resolve(root, 'src/lib/live-feed.ts'), 'utf8');
  const alertsWorker = readFileSync(resolve(root, 'server/price-alerts/index.mjs'), 'utf8');
  assert.equal(liveFeed.includes('theft-volatile-relock.ngrok-free.dev'), false);
  assert.equal(liveFeed.includes('ngrok-skip-browser-warning'), false);
  assert.equal(alertsWorker.includes('theft-volatile-relock.ngrok-free.dev'), false);
  assert.equal(alertsWorker.includes('ngrok-skip-browser-warning'), false);
  assert.ok(MARKET_REQUEST_TIMEOUT_MS >= 2500 && MARKET_REQUEST_TIMEOUT_MS <= 3500);
});

test('concurrent quote requests coalesce into one fetch and one abort does not cancel the other', async t => {
  resetLiveFeedStateForTests();
  let calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    await gate;
    return new Response(JSON.stringify({ok: true, bid: 4000}), {
      status: 200,
      headers: {'Content-Type': 'application/json'},
    });
  });

  const ac1 = new AbortController();
  const ac2 = new AbortController();
  const p1 = requestMarket('quote', ac1.signal);
  const p2 = requestMarket('quote', ac2.signal);
  assert.equal(calls, 1);

  ac1.abort();
  await assert.rejects(p1);
  release();
  const res2 = await p2;
  assert.deepEqual(res2, {ok: true, bid: 4000});
  assert.equal(calls, 1);
});

test('prefetchLiveHistory dispatches multiple timeframes in parallel and writes Live cache', async t => {
  await resetPineHistoryCacheForTests();
  resetLiveFeedStateForTests();
  const requestedUrls = [];
  let releaseAll;
  const gate = new Promise(resolve => { releaseAll = resolve; });
  t.mock.method(globalThis, 'fetch', async (url) => {
    requestedUrls.push(String(url));
    await gate;
    return new Response(JSON.stringify(barPayload([makeBar(0), makeBar(1)])), {
      status: 200,
      headers: {'Content-Type': 'application/json'},
    });
  });

  const targetPeriods = ['1m', '5m', '15m', '1h'];
  const promise = prefetchLiveHistory('XAUUSD', targetPeriods, baseTime + 3600, new AbortController().signal, 200);
  // The gate holds every response, so all four can only arrive here when they run concurrently.
  for (let waited = 0; requestedUrls.length < 4 && waited < 2000; waited += 10) await new Promise(r => setTimeout(r, 10));
  assert.equal(requestedUrls.length, 4, 'all 4 TFs must be in flight concurrently before any resolves');
  releaseAll();
  await promise;

  for (const period of targetPeriods) {
    const cached = await readLiveHistoryCache('XAUUSD', period, false);
    assert.ok(cached?.bars.length);
  }
});

test('partitionScriptsForWorkers parallelizes Focus scripts and keeps legacy Zone Bridge paired', () => {
  assert.equal(MAX_PINE_WORKERS, 2);
  const focusAll = {id: 'all', name: 'All Indy', source: '//@version=5\nindicator("All")', builtinId: 'ebw-focus-all-indy'};
  const focusFibo = {id: 'fibo', name: 'EBW Fibo', source: '//@version=5\nindicator("Fibo")', builtinId: 'ebw-focus-fibo'};
  const tapro = {id: 'tapro', name: 'TAPro', source: '//@version=5\nindicator("TAPro")'};

  const lanes = partitionScriptsForWorkers([focusAll, focusFibo, tapro], 2);
  assert.equal(lanes.length, 2);
  assert.deepEqual(lanes[0].map(s => s.id), ['all']);
  assert.deepEqual(lanes[1].map(s => s.id), ['fibo', 'tapro']);
  assert.equal(hasLegacyZoneBridgePair([focusAll, focusFibo]), false);

  const legacyAll = {id: 'la', name: 'All Legacy', source: 'indicator("All Indy (EBW) V10.4.4 • Clean")'};
  const legacyFibo = {id: 'lf', name: 'Fibo Legacy', source: 'indicator("EBW-Fibo 1.9 • Strength Map")'};
  assert.equal(hasLegacyZoneBridgePair([legacyAll, legacyFibo]), true);
  const legacyLanes = partitionScriptsForWorkers([legacyAll, legacyFibo], 2);
  assert.equal(legacyLanes.length, 1);
  assert.equal(legacyLanes[0].length, 2);
});

test('isStaleWorkerEvent and mergeWorkerFrames guarantee deterministic state isolation', () => {
  assert.equal(isStaleWorkerEvent(2, 1, 10, 10), true);
  assert.equal(isStaleWorkerEvent(2, 2, 11, 10), true);
  assert.equal(isStaleWorkerEvent(2, 2, null, 10), true);
  assert.equal(isStaleWorkerEvent(2, 2, 10, 10), false);

  const frameA = {
    key: 'k1', plots: [], fills: [], shapes: [],
    drawings: [{indicatorId: 'all', kind: 'box', id: 1}],
    tables: [], studies: [{id: 'all', name: 'All', inputs: [], error: '', bridge: false, ms: 100}],
    strategies: [],
    alerts: [{indicatorId: 'all', indicatorName: 'All', type: 'a', id: '1', message: 'm', time: 10, barIndex: 1}],
    errors: ['err1'], warnings: ['w1'],
  };
  const frameB = {
    key: 'k1', plots: [], fills: [], shapes: [],
    drawings: [{indicatorId: 'fibo', kind: 'label', id: 2}],
    tables: [], studies: [{id: 'fibo', name: 'Fibo', inputs: [], error: '', bridge: false, ms: 80}],
    strategies: [],
    alerts: [{indicatorId: 'all', indicatorName: 'All', type: 'a', id: '1', message: 'm', time: 10, barIndex: 1}],
    errors: ['err1', 'err2'], warnings: ['w1', 'w2'],
  };
  const merged = mergeWorkerFrames([frameB, frameA], 'k1', ['all', 'fibo']);
  assert.deepEqual(merged.studies.map(s => s.id), ['all', 'fibo']);
  assert.deepEqual(merged.drawings.map(d => d.indicatorId), ['all', 'fibo']);
  assert.equal(merged.alerts.length, 1);
  assert.deepEqual(merged.errors, ['err1', 'err2']);
  assert.deepEqual(merged.warnings, ['w1', 'w2']);
});

test('mergeWorkerFrames replaces by indicatorId and never accumulates duplicate drawings across live ticks', () => {
  const makeLines = (indicatorId, start, count, yBase = 100) =>
    Array.from({length: count}, (_, i) => ({indicatorId, kind: 'line', id: start + i, y1: yBase + i, y2: yBase + i}));
  const allIndyBox = {indicatorId: 'all-indy', kind: 'box', id: 1, top: 200, bottom: 190};
  const prevFrame = {
    key: 'k-live', plots: [{indicatorId: 'ebw-fibo', name: 'old', data: [1]}], fills: [], shapes: [],
    drawings: [allIndyBox, ...makeLines('ebw-fibo', 0, 16, 100)],
    tables: [],
    studies: [
      {id: 'all-indy', name: 'All Indy', inputs: [], error: '', bridge: false, ms: 50},
      {id: 'ebw-fibo', name: 'EBW Fibo', inputs: [], error: '', bridge: false, ms: 80},
    ],
    strategies: [], alerts: [], errors: [], warnings: [],
  };

  // 1) New IDs (16..31) replace old IDs (0..15) while All Indy survives.
  const nextPartial = {
    key: 'k-live', plots: [{indicatorId: 'ebw-fibo', name: 'new', data: [2]}], fills: [], shapes: [],
    drawings: makeLines('ebw-fibo', 16, 16, 200),
    tables: [],
    studies: [{id: 'ebw-fibo', name: 'EBW Fibo', inputs: [], error: '', bridge: false, ms: 60}],
    strategies: [], alerts: [], errors: [], warnings: [],
  };
  const replaced = mergeWorkerFrames([prevFrame, nextPartial], 'k-live', ['all-indy', 'ebw-fibo']);
  assert.deepEqual(replaced.drawings.filter(d => d.indicatorId === 'all-indy'), [allIndyBox]);
  const fiboReplaced = replaced.drawings.filter(d => d.indicatorId === 'ebw-fibo');
  assert.equal(fiboReplaced.length, 16);
  assert.deepEqual(fiboReplaced.map(d => d.id), Array.from({length: 16}, (_, i) => 16 + i));
  assert.deepEqual(replaced.plots.map(p => p.name), ['new']);
  assert.equal(replaced.studies.length, 2);

  // 2) Overlapping IDs (0..15) produce zero duplicates and keep latest values.
  const overlapNext = {
    key: 'k-live', plots: [], fills: [], shapes: [],
    drawings: makeLines('ebw-fibo', 0, 16, 500),
    tables: [],
    studies: [{id: 'ebw-fibo', name: 'EBW Fibo', inputs: [], error: '', bridge: false, ms: 55}],
    strategies: [], alerts: [], errors: [], warnings: [],
  };
  const overlapped = mergeWorkerFrames([prevFrame, overlapNext], 'k-live', ['all-indy', 'ebw-fibo']);
  const keys = overlapped.drawings.map(d => `${d.indicatorId}|${d.kind}|${d.id}`);
  assert.equal(keys.length, new Set(keys).size, 'must have zero duplicate drawing keys');
  assert.equal(overlapped.drawings.filter(d => d.indicatorId === 'ebw-fibo')[0].y1, 500);

  // 3) Empty drawings with studies entry still removes old drawings for that indicator.
  const emptyNext = {
    key: 'k-live', plots: [], fills: [], shapes: [],
    drawings: [],
    tables: [],
    studies: [{id: 'ebw-fibo', name: 'EBW Fibo', inputs: [], error: '', bridge: false, ms: 40}],
    strategies: [], alerts: [], errors: [], warnings: [],
  };
  const cleared = mergeWorkerFrames([prevFrame, emptyNext], 'k-live', ['all-indy', 'ebw-fibo']);
  assert.equal(cleared.drawings.filter(d => d.indicatorId === 'ebw-fibo').length, 0);
  assert.deepEqual(cleared.drawings.filter(d => d.indicatorId === 'all-indy'), [allIndyBox]);

  // 4) 5 consecutive live-tick merges keep counts constant with zero duplicates.
  let acc = prevFrame;
  for (let tick = 1; tick <= 5; tick++) {
    const tickFrame = {
      key: 'k-live', plots: [{indicatorId: 'ebw-fibo', name: `tick-${tick}`, data: [tick]}], fills: [], shapes: [],
      drawings: makeLines('ebw-fibo', tick * 16, 16, 300 + tick),
      tables: [],
      studies: [{id: 'ebw-fibo', name: 'EBW Fibo', inputs: [], error: '', bridge: false, ms: 50}],
      strategies: [], alerts: [], errors: [], warnings: [],
    };
    acc = mergeWorkerFrames([acc, tickFrame], 'k-live', ['all-indy', 'ebw-fibo']);
    assert.equal(acc.drawings.length, 17, `tick ${tick}: drawings must stay at 17`);
    assert.equal(acc.plots.length, 1, `tick ${tick}: plots must stay at 1`);
    assert.equal(acc.studies.length, 2, `tick ${tick}: studies must stay at 2`);
    const tickKeys = acc.drawings.map(d => `${d.indicatorId}|${d.kind}|${d.id}`);
    assert.equal(tickKeys.length, new Set(tickKeys).size, `tick ${tick}: zero duplicate keys`);
  }
});
