import {barsQuery, olderBarsEnd, periods, readBars, readHistoryPages, readOlderBars, shortPageSize, type Period} from './live-market.ts';
import type {Bar} from './engine.ts';
import {maxPineSourceBars, type PineHistoryQuery} from './live-pine.ts';
import {historyCatalog, loadBefore} from './history.ts';
import {spotSnapshot} from './binance-spot.ts';
import {defaultMarketSymbol, isCryptoSymbol, isMt5FeedSymbol, type MarketSymbol} from './market-symbol.ts';
import {forexHistoryPage} from './forex-feed.ts';
import {
  CACHE_STALE_AFTER_MS,
  mergeHistoryBars,
  readLiveHistoryCache,
  sliceCachedBarsBefore,
  writeLiveHistoryCache,
} from './pine-history-cache.ts';

const pagesOrigin = 'https://basssg.github.io';
const pagesBridge = 'https://win-q8884bo9dqs.tail70c5e1.ts.net:8443';
export const MARKET_REQUEST_TIMEOUT_MS = 3000;
// Candle pages are up to 500 KB uncompressed; a phone connection can need several seconds for one.
export const BARS_REQUEST_TIMEOUT_MS = 12_000;
export const DEFAULT_PREFETCH_PERIODS: readonly Period[] = ['1m', '5m', '15m', '1h', '4h', '1d'];
const TAIL_SYNC_LIMIT = shortPageSize;

const inFlightMarketRequests = new Map<string, Promise<unknown>>();
const inFlightHistoryPages = new Map<string, Promise<Bar[]>>();
const inFlightTailSyncs = new Map<string, Promise<boolean>>();
const lastTailSyncAt = new Map<string, number>();

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, {once: true});
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      error => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

export function resetLiveFeedStateForTests() {
  inFlightMarketRequests.clear();
  inFlightHistoryPages.clear();
  inFlightTailSyncs.clear();
  lastTailSyncAt.clear();
}

export async function requestMarket(route: string, signal: AbortSignal, options: {end?: number; limit?: number} = {}) {
  const publicBridge = import.meta.env?.VITE_XAU_LIVE_PUBLIC_ORIGIN ||
    (typeof location !== 'undefined' && location.origin === pagesOrigin ? pagesBridge : undefined);
  const suffix = route.startsWith('bars/') ? '?' + barsQuery(options.end, options.limit).toString() : '';
  const url = publicBridge
    ? new URL('/api/' + route + suffix, publicBridge).href
    : '/api/xau-live/' + route + suffix;
  const dedupeKey = url;
  let shared = inFlightMarketRequests.get(dedupeKey);
  if (!shared) {
    shared = (async () => {
      const response = await fetch(url, {
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        headers: new Headers({Accept: 'application/json'}),
        signal: AbortSignal.timeout(route.startsWith('bars/') ? BARS_REQUEST_TIMEOUT_MS : MARKET_REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) throw Error('Bridge ไม่ตอบกลับ');
      return response.json() as Promise<unknown>;
    })().finally(() => {
      if (inFlightMarketRequests.get(dedupeKey) === shared) {
        inFlightMarketRequests.delete(dedupeKey);
      }
    });
    inFlightMarketRequests.set(dedupeKey, shared);
  }
  return raceAbort(shared, signal);
}

export function historyPage(period: Period, before: number, now: number, signal: AbortSignal, symbol: MarketSymbol = defaultMarketSymbol) {
  const pageKey = `${symbol}:${period}:${before}`;
  let shared = inFlightHistoryPages.get(pageKey);
  if (!shared) {
    const fetchPage = isMt5FeedSymbol(symbol)
      ? forexHistoryPage(symbol, period, before, AbortSignal.timeout(MARKET_REQUEST_TIMEOUT_MS + 2000)).then(result => result.bars)
      : isCryptoSymbol(symbol)
        ? spotSnapshot(symbol, period, AbortSignal.timeout(MARKET_REQUEST_TIMEOUT_MS + 2000), () => now, undefined, before).then(result => result.closed)
        : requestMarket('bars/' + period, AbortSignal.timeout(BARS_REQUEST_TIMEOUT_MS), {end: olderBarsEnd(before)})
            .then(payload => readOlderBars(payload, before, periods[period], now));
    shared = fetchPage.finally(() => {
      if (inFlightHistoryPages.get(pageKey) === shared) {
        inFlightHistoryPages.delete(pageKey);
      }
    });
    inFlightHistoryPages.set(pageKey, shared);
  }
  return raceAbort(shared, signal);
}

async function fetchRecentTail(
  symbol: MarketSymbol,
  period: Period,
  nowSec: number,
  limit: number,
): Promise<Bar[]> {
  if (isMt5FeedSymbol(symbol)) {
    return forexHistoryPage(symbol, period, nowSec + periods[period], AbortSignal.timeout(MARKET_REQUEST_TIMEOUT_MS + 2000)).then(r => r.bars);
  }
  if (isCryptoSymbol(symbol)) {
    return spotSnapshot(symbol, period, AbortSignal.timeout(MARKET_REQUEST_TIMEOUT_MS + 2000), () => nowSec, limit).then(r => r.closed);
  }
  const payload = await requestMarket('bars/' + period, AbortSignal.timeout(BARS_REQUEST_TIMEOUT_MS), {limit});
  return readBars(payload, periods[period], nowSec);
}

export type PineHistoryLoaderOptions = {
  onTailUpdated?: (period: Period) => void;
  tailStaleAfterMs?: number;
};

/**
 * Prefetch multiple TF histories in parallel and warm the LIVE IndexedDB cache.
 * Shares in-flight dedupe maps with `createPineHistoryLoader`.
 * Never called for Replay mode.
 */
export async function prefetchLiveHistory(
  symbol: MarketSymbol,
  targetPeriods: readonly Period[] = DEFAULT_PREFETCH_PERIODS,
  asOf: number,
  signal: AbortSignal,
  limit = 1500,
): Promise<void> {
  if (signal.aborted) return;
  const nowSec = Math.max(asOf, Math.floor(Date.now() / 1000));
  await Promise.allSettled(targetPeriods.map(async period => {
    if (signal.aborted || !Object.hasOwn(periods, period)) return;
    const cached = await readLiveHistoryCache(symbol, period, false);
    if (signal.aborted) return;
    const fetchLimit = cached && cached.bars.length >= 200 ? TAIL_SYNC_LIMIT : Math.min(limit, maxPineSourceBars);
    const tail = await fetchRecentTail(symbol, period, nowSec, fetchLimit).catch(() => []);
    if (!tail.length || signal.aborted) return;
    const valid = tail.filter(bar => bar.time < asOf);
    if (valid.length) {
      await writeLiveHistoryCache(symbol, period, valid, false, false);
    }
  }));
}

export function createPineHistoryLoader(symbol: MarketSymbol = defaultMarketSymbol, options: PineHistoryLoaderOptions = {}) {
  const liveWindows = new Map<string, {bars: Bar[]; ended: boolean}>();
  const replayWindows = new Map<string, {bars: Bar[]; ended: boolean}>();
  const broker = symbol === 'XAUUSD';
  const staleAfterMs = options.tailStaleAfterMs ?? CACHE_STALE_AFTER_MS;

  function setWindow(windows: Map<string, {bars: Bar[]; ended: boolean}>, key: string, value: {bars: Bar[]; ended: boolean}) {
    windows.set(key, value);
    if (windows.size > 24) windows.delete(windows.keys().next().value!);
  }

  function scheduleTailSync(period: Period, before: number, existing: Bar[], ended: boolean) {
    const syncKey = `${symbol}:${period}`;
    const lastAt = lastTailSyncAt.get(syncKey) ?? 0;
    if (Date.now() - lastAt < Math.min(staleAfterMs, 5000)) return;
    if (inFlightTailSyncs.has(syncKey)) return;
    lastTailSyncAt.set(syncKey, Date.now());
    const task: Promise<boolean> = (async () => {
      try {
        const nowSec = Math.floor(Date.now() / 1000);
        const recent = await fetchRecentTail(symbol, period, nowSec, TAIL_SYNC_LIMIT);
        if (!recent.length) return false;
        const merged = mergeHistoryBars(existing, recent);
        if (!merged.changed) return false;
        await writeLiveHistoryCache(symbol, period, merged.bars, ended, false);
        const windowKey = period + ':' + before;
        liveWindows.set(windowKey, {bars: merged.bars.filter(b => b.time < before), ended});
        options.onTailUpdated?.(period);
        return true;
      } catch {
        return false;
      }
    })();
    inFlightTailSyncs.set(syncKey, task);
    void task.finally(() => {
      if (inFlightTailSyncs.get(syncKey) === task) {
        inFlightTailSyncs.delete(syncKey);
      }
    });
  }

  return async ({period, before, limit}: PineHistoryQuery, asOf: number, signal: AbortSignal, preferArchive = false) => {
    // Only accept read requests for the six known market routes up to this frame.
    if (!Object.hasOwn(periods, period) || !Number.isSafeInteger(before) ||
        before <= 0 || before > asOf || !Number.isSafeInteger(limit) || limit < 1 || limit > maxPineSourceBars) return [];
    const isReplay = preferArchive;
    const windows = isReplay ? replayWindows : liveWindows;
    const key = period + ':' + before;
    const saved = windows.get(key);
    if (saved && (saved.ended || saved.bars.length >= limit)) {
      const sliced = saved.bars.filter(b => b.time < before).slice(-limit);
      if (!isReplay) scheduleTailSync(period, before, saved.bars, saved.ended);
      return sliced;
    }

    // Strict Live vs Replay isolation: Replay NEVER reads the Live IndexedDB cache.
    if (!isReplay) {
      const cached = await readLiveHistoryCache(symbol, period, false);
      if (signal.aborted) return [];
      if (cached && cached.bars.length) {
        const sliced = sliceCachedBarsBefore(cached.bars, before, limit);
        if (cached.ended || sliced.length >= limit) {
          setWindow(windows, key, {bars: sliced, ended: cached.ended});
          scheduleTailSync(period, before, cached.bars, cached.ended);
          return sliced;
        }
        // Serve stale-while-revalidate when cache has meaningful warmup depth
        // and kick off background tail sync so latest candles never stay stale.
        const lastCached = sliced.at(-1)?.time ?? 0;
        const freshEnough = sliced.length >= Math.min(limit, 100) && (before - lastCached <= periods[period] * TAIL_SYNC_LIMIT);
        if (freshEnough) {
          scheduleTailSync(period, before, cached.bars, cached.ended);
          return sliced;
        }
      }
    }

    if (broker && isReplay) {
      const archive=(await historyCatalog().catch(()=>[])).find(d=>d.calendar==='eightcap' && d.timeframe===periods[period]
        && d.start<before && d.end+periods[period]>=before);
      if (archive) {
        const bars=await loadBefore(archive.id,before,limit).catch(()=>[]);
        if (bars.length) {
          setWindow(windows, key, {bars, ended: bars.length < limit});
          return bars.filter(b => b.time < before);
        }
      }
    }

    const now = Date.now() / 1000;
    const result = await readHistoryPages(saved?.bars[0]?.time ?? before, limit - (saved?.bars.length ?? 0), signal,
      edge => historyPage(period, edge, now, signal, symbol));
    if (signal.aborted) return [];
    let bars = [...result.bars, ...(saved?.bars ?? [])].filter(b => b.time < before);
    let fromArchiveFallback = false;
    if (broker && !bars.length) {
      const dataset = (await historyCatalog().catch(() => [])).find(d =>
        d.calendar === 'eightcap' && d.timeframe === periods[period] && d.start < before &&
        d.end + periods[period] >= before);
      if (dataset) {
        bars = (await loadBefore(dataset.id, before, limit).catch(() => [])).filter(b => b.time < before);
        fromArchiveFallback = bars.length > 0;
      }
    }
    if (bars.length || result.ended) {
      setWindow(windows, key, {bars, ended: result.ended});
      if (!isReplay && !fromArchiveFallback && bars.length) {
        void writeLiveHistoryCache(symbol, period, bars, result.ended, false);
      }
    }
    return bars.slice(-limit);
  };
}
