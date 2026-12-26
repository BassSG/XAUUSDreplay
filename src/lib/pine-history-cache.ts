import type {Bar} from './engine.ts';
import {sameMarketBar, type Period} from './live-market.ts';
import type {MarketSymbol} from './market-symbol.ts';

/**
 * Persistent IndexedDB cache for LIVE Pine multi-TF history only.
 * Isolated from Replay (and from the Journal database `xau-replay-v1`).
 */
export const PINE_HISTORY_CACHE_DB = 'xau-pine-history-cache-v1';
const PINE_HISTORY_CACHE_VERSION = 1;
const STORE_NAME = 'series';

export const CACHE_MAX_ENTRIES = 18;
export const CACHE_MAX_BARS_PER_SERIES = 6000;
export const CACHE_MAX_TOTAL_BYTES = 16 * 1024 * 1024;
export const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const CACHE_STALE_AFTER_MS = 30 * 1000;

export type CachedHistoryEntry = {
  key: string;
  symbol: MarketSymbol;
  period: Period;
  bars: Bar[];
  ended: boolean;
  updatedAt: number;
  approxBytes: number;
};

export type HistoryCacheOptions = {
  maxEntries?: number;
  maxBarsPerSeries?: number;
  maxTotalBytes?: number;
  maxAgeMs?: number;
  now?: () => number;
  /** Drop saved bars that end before the incoming ones start, so the series never hides a gap. */
  contiguous?: boolean;
};

export function historyCacheKey(symbol: MarketSymbol, period: Period): string {
  return `live:${symbol}:${period}`;
}

export function estimateSeriesBytes(bars: readonly Bar[]): number {
  return bars.length * 120;
}

/**
 * Merge incoming bars into existing ascending bars by UTC timestamp.
 * Preserves older cached bars, updates changed overlapping bars, and appends newer bars.
 */
export function mergeHistoryBars(
  existing: readonly Bar[],
  incoming: readonly Bar[],
  maxBars = CACHE_MAX_BARS_PER_SERIES,
): {bars: Bar[]; changed: boolean} {
  if (!incoming.length) {
    const trimmed = existing.length > maxBars ? existing.slice(-maxBars) : existing.slice();
    return {bars: trimmed, changed: false};
  }
  if (!existing.length) {
    const sorted = [...incoming].sort((a, b) => a.time - b.time);
    const deduped: Bar[] = [];
    for (const bar of sorted) {
      const last = deduped.at(-1);
      if (last && last.time === bar.time) deduped[deduped.length - 1] = bar;
      else deduped.push(bar);
    }
    return {bars: deduped.length > maxBars ? deduped.slice(-maxBars) : deduped, changed: true};
  }

  const byTime = new Map<number, Bar>();
  for (const bar of existing) byTime.set(bar.time, bar);

  let changed = false;
  for (const bar of incoming) {
    const prev = byTime.get(bar.time);
    if (!prev || !sameMarketBar(prev, bar)) {
      byTime.set(bar.time, bar);
      changed = true;
    }
  }
  if (!changed && existing.length <= maxBars) {
    return {bars: existing as Bar[], changed: false};
  }
  const merged = [...byTime.values()].sort((a, b) => a.time - b.time);
  const capped = merged.length > maxBars ? merged.slice(-maxBars) : merged;
  if (!changed && capped.length === existing.length &&
      capped.every((bar, index) => sameMarketBar(bar, existing[index]))) {
    return {bars: existing as Bar[], changed: false};
  }
  return {bars: capped, changed: true};
}

/**
 * Pure eviction helper: drops expired entries first, then evicts oldest `updatedAt`
 * entries until both count and approximate byte caps are respected.
 */
export function selectEntriesToEvict(
  entries: readonly Pick<CachedHistoryEntry, 'key' | 'updatedAt' | 'approxBytes'>[],
  nowMs: number,
  options: Pick<HistoryCacheOptions, 'maxEntries' | 'maxTotalBytes' | 'maxAgeMs'> = {},
): string[] {
  const maxEntries = options.maxEntries ?? CACHE_MAX_ENTRIES;
  const maxTotalBytes = options.maxTotalBytes ?? CACHE_MAX_TOTAL_BYTES;
  const maxAgeMs = options.maxAgeMs ?? CACHE_MAX_AGE_MS;

  const toDelete: string[] = [];
  const alive: Pick<CachedHistoryEntry, 'key' | 'updatedAt' | 'approxBytes'>[] = [];
  for (const entry of entries) {
    if (nowMs - entry.updatedAt > maxAgeMs) toDelete.push(entry.key);
    else alive.push(entry);
  }
  alive.sort((a, b) => a.updatedAt - b.updatedAt);
  let totalBytes = alive.reduce((sum, entry) => sum + entry.approxBytes, 0);
  let count = alive.length;
  for (const entry of alive) {
    if (count <= maxEntries && totalBytes <= maxTotalBytes) break;
    toDelete.push(entry.key);
    count -= 1;
    totalBytes -= entry.approxBytes;
  }
  return toDelete;
}

const memoryCache = new Map<string, CachedHistoryEntry>();
let dbPromise: Promise<IDBDatabase> | undefined;

function openCacheDb(): Promise<IDBDatabase> | null {
  if (typeof indexedDB === 'undefined') return null;
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(PINE_HISTORY_CACHE_DB, PINE_HISTORY_CACHE_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, {keyPath: 'key'});
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = undefined;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = undefined;
        reject(req.error);
      };
    });
  }
  return dbPromise;
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function resetPineHistoryCacheForTests() {
  memoryCache.clear();
  const db = await dbPromise?.catch(() => undefined);
  db?.close();
  dbPromise = undefined;
}

/** Saved bars that reach the incoming ones; older ones would leave missing candles in between. */
function reachingBars(saved: readonly Bar[], incoming: readonly Bar[]): readonly Bar[] {
  return saved.length && incoming.length && saved.at(-1)!.time < incoming[0].time ? [] : saved;
}

export function clearMemoryHistoryCache() {
  memoryCache.clear();
}

export function peekLiveHistoryCache(
  symbol: MarketSymbol,
  period: Period,
  isReplay: boolean,
  options: HistoryCacheOptions = {},
): CachedHistoryEntry | null {
  if (isReplay) return null;
  const key = historyCacheKey(symbol, period);
  const entry = memoryCache.get(key);
  if (!entry) return null;
  const nowMs = (options.now ?? Date.now)();
  const maxAgeMs = options.maxAgeMs ?? CACHE_MAX_AGE_MS;
  if (nowMs - entry.updatedAt > maxAgeMs) {
    memoryCache.delete(key);
    return null;
  }
  return entry;
}

export async function readLiveHistoryCache(
  symbol: MarketSymbol,
  period: Period,
  isReplay: boolean,
  options: HistoryCacheOptions = {},
): Promise<CachedHistoryEntry | null> {
  // Strict isolation: Replay must NEVER read from the Live IndexedDB cache.
  if (isReplay) return null;
  const nowMs = (options.now ?? Date.now)();
  const maxAgeMs = options.maxAgeMs ?? CACHE_MAX_AGE_MS;
  const key = historyCacheKey(symbol, period);
  const mem = memoryCache.get(key);
  if (mem) {
    if (nowMs - mem.updatedAt <= maxAgeMs) return mem;
    memoryCache.delete(key);
  }
  const dbHandle = openCacheDb();
  if (!dbHandle) return null;
  try {
    const db = await dbHandle;
    const tx = db.transaction(STORE_NAME, 'readonly');
    const row = await idbRequest<CachedHistoryEntry | undefined>(tx.objectStore(STORE_NAME).get(key));
    if (!row || !Array.isArray(row.bars) || !row.bars.length) return null;
    if (nowMs - row.updatedAt > maxAgeMs) return null;
    memoryCache.set(key, row);
    return row;
  } catch {
    return null;
  }
}

export async function writeLiveHistoryCache(
  symbol: MarketSymbol,
  period: Period,
  bars: readonly Bar[],
  ended: boolean,
  isReplay: boolean,
  options: HistoryCacheOptions = {},
): Promise<CachedHistoryEntry | null> {
  // Strict isolation: Replay must NEVER write to the Live IndexedDB cache.
  if (isReplay) return null;
  const maxBars = options.maxBarsPerSeries ?? CACHE_MAX_BARS_PER_SERIES;
  const nowMs = (options.now ?? Date.now)();
  const key = historyCacheKey(symbol, period);
  const existing = memoryCache.get(key);
  const base = (saved: readonly Bar[], incoming: readonly Bar[]) => options.contiguous ? reachingBars(saved, incoming) : saved;
  const merged = mergeHistoryBars(base(existing?.bars ?? [], bars), bars, maxBars);
  const entry: CachedHistoryEntry = {
    key,
    symbol,
    period,
    bars: merged.bars,
    ended: ended || Boolean(existing?.ended && !merged.changed),
    updatedAt: nowMs,
    approxBytes: estimateSeriesBytes(merged.bars),
  };
  memoryCache.set(key, entry);

  // Evict in-memory cache immediately.
  const memEvict = selectEntriesToEvict([...memoryCache.values()], nowMs, options);
  for (const oldKey of memEvict) memoryCache.delete(oldKey);

  const dbHandle = openCacheDb();
  if (!dbHandle) return entry;
  try {
    const db = await dbHandle;
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const existingDb = await idbRequest<CachedHistoryEntry | undefined>(store.get(key));
    const finalMerged = existingDb?.bars?.length
      ? mergeHistoryBars(base(existingDb.bars, entry.bars), entry.bars, maxBars)
      : {bars: entry.bars, changed: true};
    const finalEntry: CachedHistoryEntry = {
      key,
      symbol,
      period,
      bars: finalMerged.bars,
      ended: entry.ended || Boolean(existingDb?.ended && !finalMerged.changed),
      updatedAt: nowMs,
      approxBytes: estimateSeriesBytes(finalMerged.bars),
    };
    memoryCache.set(key, finalEntry);
    await idbRequest(store.put(finalEntry));
    const all = await idbRequest<CachedHistoryEntry[]>(store.getAll());
    const toDelete = selectEntriesToEvict(all, nowMs, options);
    for (const oldKey of toDelete) {
      await idbRequest(store.delete(oldKey));
      memoryCache.delete(oldKey);
    }
    return finalEntry;
  } catch {
    return entry;
  }
}

export function sliceCachedBarsBefore(bars: readonly Bar[], before: number, limit: number): Bar[] {
  if (!bars.length || limit <= 0) return [];
  // Binary search for the first bar with time >= before.
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid].time < before) lo = mid + 1;
    else hi = mid;
  }
  if (lo <= 0) return [];
  const start = Math.max(0, lo - limit);
  return bars.slice(start, lo);
}
