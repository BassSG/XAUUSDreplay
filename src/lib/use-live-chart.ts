import {useEffect, useMemo, useRef, useState} from 'react';
import type {Bar} from './engine';
import {historyCatalog, loadBefore} from './history';
import {livePlots, studyLabel, type LiveStudy, type LiveStudyBadge} from './live-indicators';
import {candleWindow, periods, type Period} from './live-market';
import type {useLiveMarket} from './use-live-market';
import {usePine} from './use-pine';
import type {ScriptJob} from './pine.worker';
import {focusBarCount} from './focused-indicators';
import {isCryptoSymbol, isMt5FeedSymbol} from './market-symbol.ts';
import {readLiveHistoryCache, writeLiveHistoryCache} from './pine-history-cache';
import {joinWarmBars, warmIsCurrent} from './warm-bars.ts';

const emptyBars: Bar[] = [];
const CACHE_WRITE_INTERVAL_MS = 60_000;
type Market = ReturnType<typeof useLiveMarket>;

export function useLiveBars(period: Period, market: Market, retry: number, anchored = false, enabled = true, historyTarget = focusBarCount) {
  const [backup, setBackup] = useState<{key: string; bars: Bar[]; failed?: boolean}>();
  const [warm, setWarm] = useState<{key: string; bars: Bar[]; settled?: boolean}>();
  const lastWrite = useRef<{key: string; bars: Bar[]; at: number} | undefined>(undefined);
  const cacheKey = `${market.symbol}:${period}`;

  useEffect(() => {
    if (!enabled || anchored) return;
    let active = true;
    void readLiveHistoryCache(market.symbol, period, false).then(entry => {
      if (!active) return;
      setWarm({key: cacheKey, bars: entry?.bars ?? emptyBars, settled: true});
    }).catch(() => {
      if (active) setWarm({key: cacheKey, bars: emptyBars, settled: true});
    });
    return () => { active = false; };
  }, [enabled, anchored, market.symbol, period, cacheKey]);

  useEffect(() => {
    const {closed} = market;
    if (!enabled || anchored || market.archive || market.historyStatus === 'loading' || !closed.length) return;
    const save = () => {
      const previous = lastWrite.current;
      if (previous?.key === cacheKey && previous.bars === closed) return;
      lastWrite.current = {key: cacheKey, bars: closed, at: Date.now()};
      void writeLiveHistoryCache(market.symbol, period, closed, market.historyStatus === 'end', false, {contiguous: true}).catch(() => {});
    };
    // The phone may discard the app any time after it leaves the screen.
    const onHidden = () => { if (document.hidden) save(); };
    document.addEventListener('visibilitychange', onHidden);
    const previous = lastWrite.current;
    if (previous?.key !== cacheKey || Date.now() - previous.at >= CACHE_WRITE_INTERVAL_MS) save();
    return () => document.removeEventListener('visibilitychange', onHidden);
  }, [enabled, anchored, market.archive, market.closed, market.historyStatus, market.symbol, period, cacheKey]);

  const warmBars = useMemo(() => !anchored && !market.archive && warm?.key === cacheKey ? warm.bars.slice(-historyTarget) : emptyBars,
    [anchored, market.archive, warm, cacheKey, historyTarget]);
  const warmSettled = anchored || warm?.key === cacheKey && warm.settled;
  const unavailable = !anchored && market.barError && market.bars.length === 0;
  // The bundled export can be weeks old. Use it only when the bridge itself is unreachable.
  const needsBackup = market.symbol === 'XAUUSD' && unavailable && market.quoteError && warmSettled && warmBars.length === 0;

  useEffect(() => {
    if (!enabled || !needsBackup) return;
    let active = true;
    async function loadBackup() {
      try {
        const datasets = await historyCatalog();
        const dataset = datasets.filter(d => d.timeframe === periods[period] && d.id.startsWith('eightcap-'))
          .sort((a, b) => b.end - a.end)[0];
        const bars = dataset ? await loadBefore(dataset.id, dataset.end + 1, historyTarget) : [];
        if (active) setBackup({key: cacheKey, bars, failed: !bars.length});
      } catch {
        if (active) setBackup({key: cacheKey, bars: [], failed: true});
      }
    }
    void loadBackup();
    return () => { active = false; };
  }, [period, needsBackup, retry, enabled, historyTarget, cacheKey]);

  const historical = unavailable && warmBars.length ? warmBars
    : needsBackup && backup?.key === cacheKey ? backup.bars : emptyBars;
  const joined = useMemo(() => market.closed.length < historyTarget ? joinWarmBars(market.bars, warmBars) : market.bars,
    [market.bars, market.closed.length, warmBars, historyTarget]);
  const warmReady = warmIsCurrent(warmBars, periods[period], market.quote?.time ?? Date.now() / 1000);
  const bars = joined.length ? joined : historical.length ? historical : warmReady ? warmBars : emptyBars;
  const backupFailed = needsBackup ? backup?.key === cacheKey && backup.failed
    : unavailable && warmSettled && warmBars.length === 0;
  return {bars, historical, needsBackup, backupFailed, updating: bars.length > 0 && bars === warmBars && !historical.length};
}

export function useLiveStudies(period: Period, market: Market, historical: Bar[],
  studies: LiveStudy[], lengths: Partial<Record<LiveStudy, number>>, jobs: ScriptJob[], paused = false) {
  const sourceBars = historical.length ? historical : market.studyBars;
  const builtInPlots = useMemo(() => livePlots(sourceBars, studies, lengths, market.symbol),
    [sourceBars, studies, lengths, market.symbol]);
  const minuteBased = market.studyBars.length > market.closed.length;
  const last = minuteBased ? market.minuteTime : market.closed.at(-1)?.time;
  const through = last === undefined ? undefined : candleWindow(last, minuteBased ? 60 : periods[period], market.calendar).close;
  const pineFrame = {asOf: through ?? (sourceBars.length ? candleWindow(sourceBars.at(-1)!.time, periods[period], market.calendar).close : 0),
    minutes: market.archive || historical.length ? emptyBars : market.minutes, nativeHistory: true, symbol: market.symbol};
  const pineSession = ['live', market.symbol, period, market.archive ? market.key : 'latest', Boolean(historical.length)].join(':');
  const pine = usePine(undefined, jobs.length > 0, sourceBars, periods[period], pineSession, jobs,
    sourceBars, periods[period], market.calendar, false, pineFrame, paused || market.findingWindow);
  const plots = useMemo(() => [...builtInPlots, ...pine.plots], [builtInPlots, pine.plots]);
  const completed = pine.completed.key === pine.requestedKey ? pine.completed.studies : [];
  const badges: LiveStudyBadge[] = studies.map(study => ({
    id: 'live-' + study, label: studyLabel(study, lengths, market.symbol), state: sourceBars.length ? 'ready' : 'loading',
  }));
  for (const job of jobs) {
    const result = completed.find(study => study.id === job.id);
    const state = result ? (result.error ? 'error' : 'ready') : pine.error && !pine.calculating ? 'error' : 'loading';
    badges.push({id: job.id, label: job.name, state});
  }
  return {pine, plots, through, minuteBased, badges};
}
