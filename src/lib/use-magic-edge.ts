import {useEffect, useMemo, useRef, useState} from 'react';
import type {Bar, Drawing} from './engine.ts';
import type {ChartAnalysis} from './chart-analysis.ts';
import type {MagicBar} from './magic-plan.ts';
import type {MagicStart, PaperFeed} from './use-magic-plan.ts';
import {goldQuestion, isVpsPaired} from './codex-helper.ts';
import {useCodexOpinion} from './use-codex-opinion.ts';
import {isGoldPractice} from './magic-real-use.ts';
import {
  MAGIC_EDGE, MAGIC_EDGE_MISSING_FORMING_REASON, evaluateMagicEdge, magicEdgeBars, magicEdgeDrawings,
  magicEdgeFallbackNeed, magicEdgeGroup, magicEdgeOverdue, magicEdgeTooEarly, nextH4Slot,
  type MagicEdge, type MagicEdgeFallbackNeed, type MagicEdgeOpenFallback, type MagicEdgeSource,
} from './magic-edge.ts';

const keptScopes = 8, loadMs = 10000, settleMs = 10000, minute = 60000, fallbackNeedBars = 60;
const compact = '(max-width: 720px), (orientation: landscape) and (max-height: 500px) and (pointer: coarse)';
export type MagicEdgeView = {id: number; asOf: number; mode: ChartAnalysis['mode']; phase: 'loading' | 'ready';
  choice: 'main' | 'alt'; hidden: boolean; collapsed: boolean; livePrice?: number; source?: MagicEdgeSource};
export type MagicEdgeStartResult = {used: false} | {used: true; plan: MagicEdge | undefined; asOf: number; stale?: boolean};
type Load = {id: number; chart: ChartAnalysis; loadContext: NonNullable<MagicStart['loadContext']>};

async function loadSource({chart, loadContext}: Omit<Load, 'id'>, asOf: number): Promise<MagicEdgeSource> {
  const signal = AbortSignal.timeout(loadMs), at = {...chart, asOf};
  const late = new Promise<MagicBar[]>(resolve => signal.addEventListener('abort', () => resolve([]), {once: true}));
  const [h4, d1] = await Promise.all((['4h', '1d'] as const).map(period =>
    Promise.race([loadContext(period, at, signal, MAGIC_EDGE[period === '4h' ? 'h4' : 'd1']).catch(() => []), late])));
  // Enough warm-up for every round still open; more only slows each price update.
  return {h4: h4.slice(-MAGIC_EDGE.h4), d1: d1.slice(-MAGIC_EDGE.d1)};
}

/** Fetches closed 5m (then 15m only if 5m is absent or cannot cover the gap) for the missing first minute of the current H4 slot. */
async function loadFallbackBars(
  {chart, loadContext}: Omit<Load, 'id'>,
  asOf: number,
  need: MagicEdgeFallbackNeed,
): Promise<Pick<MagicEdgeSource, 'fallback5m' | 'fallback15m'>> {
  const signal = AbortSignal.timeout(loadMs), at = {...chart, asOf};
  const late = new Promise<MagicBar[]>(resolve => signal.addEventListener('abort', () => resolve([]), {once: true}));
  const read = (period: MagicEdgeOpenFallback) =>
    Promise.race([loadContext(period, at, signal, fallbackNeedBars, {fallbackOpen: need.slotOpen}).catch(() => []), late]);
  const matchClosed = (bars: readonly MagicBar[], sec: number) =>
    bars.find(bar => bar.time === need.slotOpen && bar.time + sec <= asOf);

  if (need.fetchNow.includes('5m')) {
    const bar5m = matchClosed(await read('5m'), 300);
    if (bar5m) return {fallback5m: [bar5m]};
  }
  if (need.fetchNow.includes('15m')) {
    const bar15m = matchClosed(await read('15m'), 900);
    if (bar15m) return {fallback15m: [bar15m]};
  }
  return {};
}

const merge = (before: readonly MagicBar[], next: readonly MagicBar[]) =>
  [...new Map([...before, ...next].map(bar => [bar.time, bar])).values()].sort((a, b) => a.time - b.time);

function pruneFallback(source: MagicEdgeSource, h4: readonly MagicBar[]): Pick<MagicEdgeSource, 'fallback5m' | 'fallback15m'> {
  const lastH4 = h4.at(-1)?.time;
  if (lastH4 === undefined) return {};
  const minOpen = nextH4Slot(lastH4).open;
  const fallback5m = source.fallback5m?.filter(bar => bar.time >= minOpen);
  const fallback15m = source.fallback15m?.filter(bar => bar.time >= minOpen);
  return {
    ...(fallback5m?.length ? {fallback5m} : {}),
    ...(fallback15m?.length ? {fallback15m} : {}),
  };
}

function buildSubChart(live: boolean, feed: PaperFeed | undefined, bars: readonly Bar[], fallbackSeconds = 0) {
  const minutes = live && feed?.minutes?.length ? feed.minutes : undefined;
  const replaySub = !live && feed?.subBars ? feed.subBars : undefined;
  const seconds = feed?.timeframeSeconds ?? fallbackSeconds;
  const usable = feed?.active !== false && feed?.calendar !== 'utc' && seconds > 0;
  const settled = !minutes ? feed?.settledThrough : feed?.marketClosed ? undefined : minutes.at(-1)!.time + 60;
  return minutes
    ? {bars: minutes, seconds: 60, settled, live: true}
    : replaySub
      ? {bars: replaySub.bars, seconds: replaySub.seconds, settled, live: false}
      : usable
        ? {bars, seconds, settled, live}
        : undefined;
}

const fallbackRetryKey = (viewId: number, need: MagicEdgeFallbackNeed) =>
  `${viewId}:${need.slotOpen}:${need.fetchNow.join(',')}`;

/**
 * The gold plan of the magic button: the same H4 + D1 answer on every timeframe, and it moves on with the chart.
 * `covered` is the view the trader has laid a zone plan over: it is kept, but asks Codex nothing meanwhile.
 */
export function useMagicEdge(scope: string, now: number, bars: readonly Bar[], feed?: PaperFeed, covered?: number) {
  const [views, setViews] = useState<Record<string, MagicEdgeView>>({});
  const run = useRef(0), skip = useRef(false), loads = useRef<Record<string, Load>>({});
  const retry = useRef({key: '', at: 0, tries: 0, busy: false});
  const fallbackRetry = useRef({key: '', at: 0, tries: 0, busy: false});
  const [again, setAgain] = useState(0);
  const stored = views[scope];
  // Rewinding Replay before the press must not show a plan from the future.
  const view = stored && now >= stored.asOf ? stored : undefined;
  const live = view?.mode === 'live', clock = live ? Math.floor(now / 5) * 5 : now;
  const seconds = feed?.timeframeSeconds ?? 0;
  const subChart = buildSubChart(live, feed, bars);
  const feedRef = useRef({feed, bars});
  feedRef.current = {feed, bars};
  // Both Live (1m minutes) and Replay (tape base subBars) use timeframe-independent sub-bars so 1m..D1 stay identical.
  const known = useMemo(() => view?.source && magicEdgeBars(view.source, clock, subChart),
    [view?.source, subChart?.bars, subChart?.seconds, subChart?.settled, subChart?.live, clock]);
  const plan = useMemo(() => known && evaluateMagicEdge(known, clock), [known, clock]);
  const fallbackNeed = useMemo(() => known && magicEdgeFallbackNeed(known, clock, subChart),
    [known, subChart?.bars, subChart?.seconds, subChart?.settled, subChart?.live, clock]);

  const remove = (target: string) => setViews(current => {
    const {[target]: _closed, ...rest} = current;
    return rest;
  });
  const change = (target: string, id: number, part: Partial<MagicEdgeView>) => setViews(current =>
    current[target]?.id === id ? {...current, [target]: {...current[target], ...part}} : current);

  /** False (`{used: false}`) when this chart needs the zone plan instead: another symbol, too little history, or the trader asked for it.
   *  Only the trader's own choice keeps the gold plan, for the other timeframes. */
  async function start({chart, livePrice, loadContext}: MagicStart): Promise<MagicEdgeStartResult> {
    const target = scope, wantsZones = skip.current;
    skip.current = false;
    if (wantsZones) return {used: false};
    if (!loadContext || chart.symbol?.toUpperCase() !== 'XAUUSD' || chart.calendar === 'utc') { remove(target); return {used: false}; }
    const id = --run.current, load = {id, chart, loadContext};
    const quote = chart.mode === 'live' && typeof livePrice === 'number' && Number.isFinite(livePrice) && livePrice > 0 ? livePrice : undefined;
    setViews(current => ({...Object.fromEntries(Object.entries(current).filter(([key]) => key !== target).slice(1 - keptScopes)),
      [target]: {id, asOf: chart.asOf, mode: chart.mode, phase: 'loading', choice: 'main', hidden: false, collapsed: matchMedia(compact).matches, livePrice: quote}}));
    loads.current[target] = load;
    let source = await loadSource(load, chart.asOf);
    if (loads.current[target]?.id !== id) return {used: true, plan: undefined, asOf: chart.asOf, stale: true};
    // Only the oldest Replay dates have too little history. Anywhere else it is a failed download, so say that and try again.
    if (chart.mode === 'replay' && magicEdgeTooEarly(chart.asOf) && !evaluateMagicEdge(magicEdgeBars(source, chart.asOf), chart.asOf)) { remove(target); return {used: false}; }
    const latest = feedRef.current;
    const isLiveMode = chart.mode === 'live';
    const chartAtPress = buildSubChart(isLiveMode, latest.feed, latest.bars, chart.timeframeSeconds);
    const probe = magicEdgeBars(source, chart.asOf, chartAtPress);
    const needAtPress = magicEdgeFallbackNeed(probe, chart.asOf, chartAtPress);
    if (needAtPress?.fetchNow.length) {
      const key = fallbackRetryKey(id, needAtPress);
      fallbackRetry.current = {key, at: Date.now(), tries: 1, busy: true};
      const fb = await loadFallbackBars(load, chart.asOf, needAtPress);
      if (fallbackRetry.current.key === key) fallbackRetry.current = {key, at: Date.now(), tries: 1, busy: false};
      if (loads.current[target]?.id !== id) return {used: true, plan: undefined, asOf: chart.asOf, stale: true};
      if (fb.fallback5m?.length || fb.fallback15m?.length) source = {...source, ...fb};
    }
    change(target, id, {phase: 'ready', source});
    const finalChart = buildSubChart(isLiveMode, feedRef.current.feed, feedRef.current.bars, chart.timeframeSeconds);
    const initialPlan = evaluateMagicEdge(magicEdgeBars(source, chart.asOf, finalChart), chart.asOf);
    return {used: true, plan: initialPlan, asOf: chart.asOf};
  }

  const lastH4 = known?.h4.at(-1)?.time ?? 0;
  const onlyMissingFirstMinute = Boolean(
    plan?.state === 'data' && plan.reason === MAGIC_EDGE_MISSING_FORMING_REASON && known?.missingForming && fallbackNeed,
  );
  const owed = Boolean(view?.source) && (!plan || (plan.state === 'data' && !onlyMissingFirstMinute) || magicEdgeOverdue(lastH4, clock));
  useEffect(() => {
    const load = loads.current[scope], state = retry.current;
    if (!owed || !view || load?.id !== view.id || state.busy) return;
    const key = view.id + ':' + lastH4;
    const wait = state.key !== key ? 0 : state.at + (!plan && state.tries < 4 ? 10000 : state.tries < 10 ? minute : 10 * minute) - Date.now();
    if (wait > 0) {
      // A paused Replay has no clock of its own to bring the next try.
      const timer = setTimeout(() => setAgain(count => count + 1), wait);
      return () => clearTimeout(timer);
    }
    retry.current = {key, at: Date.now(), tries: state.key === key ? state.tries + 1 : 1, busy: true};
    void loadSource(load, now).then(next => { retry.current.busy = false; setViews(current => {
      const before = current[scope];
      if (before?.id !== view.id || !before.source) return current;
      const mergedH4 = merge(before.source.h4, next.h4);
      const mergedD1 = merge(before.source.d1, next.d1);
      const keptFallback = before.mode === 'live'
        ? pruneFallback(before.source, mergedH4)
        : {
          ...(before.source.fallback5m?.length ? {fallback5m: before.source.fallback5m} : {}),
          ...(before.source.fallback15m?.length ? {fallback15m: before.source.fallback15m} : {}),
        };
      return {...current, [scope]: {...before, source: {h4: mergedH4, d1: mergedD1, ...keptFallback}}};
    }); });
  }, [owed, view, scope, lastH4, clock, again]);

  useEffect(() => {
    const load = loads.current[scope], state = fallbackRetry.current;
    if (!fallbackNeed || !view?.source || load?.id !== view.id || state.busy) return;
    if (!fallbackNeed.fetchNow.length) {
      if (live && fallbackNeed.nextCloseAt !== undefined) {
        const waitMs = Math.max(1000, (fallbackNeed.nextCloseAt - clock) * 1000 + 1500);
        const timer = setTimeout(() => setAgain(count => count + 1), waitMs);
        return () => clearTimeout(timer);
      }
      return;
    }
    const key = fallbackRetryKey(view.id, fallbackNeed);
    const delay = state.tries < 3 ? 15000 : state.tries < 6 ? minute : 5 * minute;
    const wait = state.key !== key ? 0 : state.at + delay - Date.now();
    if (wait > 0) {
      const timer = setTimeout(() => setAgain(count => count + 1), wait);
      return () => clearTimeout(timer);
    }
    fallbackRetry.current = {key, at: Date.now(), tries: state.key === key ? state.tries + 1 : 1, busy: true};
    const asOf = live ? now : clock;
    void loadFallbackBars(load, asOf, fallbackNeed).then(fb => {
      if (fallbackRetry.current.key === key) fallbackRetry.current.busy = false;
      if (loads.current[scope]?.id !== view.id) return;
      if (!fb.fallback5m?.length && !fb.fallback15m?.length) {
        setAgain(count => count + 1);
        return;
      }
      setViews(current => {
        const before = current[scope];
        if (before?.id !== view.id || !before.source) return current;
        const nextFallback5m = fb.fallback5m?.length
          ? (before.mode === 'live' ? fb.fallback5m : merge(before.source.fallback5m ?? [], fb.fallback5m))
          : (before.mode === 'live' ? before.source.fallback5m?.filter(bar => bar.time === fallbackNeed.slotOpen) : before.source.fallback5m);
        const nextFallback15m = fb.fallback15m?.length
          ? (before.mode === 'live' ? fb.fallback15m : merge(before.source.fallback15m ?? [], fb.fallback15m))
          : (before.mode === 'live' ? before.source.fallback15m?.filter(bar => bar.time === fallbackNeed.slotOpen) : before.source.fallback15m);
        return {...current, [scope]: {...before, source: {
          h4: before.source.h4,
          d1: before.source.d1,
          ...(nextFallback5m?.length ? {fallback5m: nextFallback5m} : {}),
          ...(nextFallback15m?.length ? {fallback15m: nextFallback15m} : {}),
        }}};
      });
    });
  }, [fallbackNeed, view, scope, live, clock, again]);

  // Right after the page opens the live feed can still close a candle, and Codex must not get the numbers from before it.
  // A feed that stays away does not hold the question for long, and without a pairing nothing is sent: the form shows at once.
  const [waited, setWaited] = useState<number>();
  const settling = Boolean(live && view?.phase === 'ready' && plan && plan.state !== 'data' && feed?.settling && waited !== view.id);
  useEffect(() => {
    if (!settling) return;
    let left = false;
    const go = () => { if (!left) setWaited(view?.id); }, timer = setTimeout(go, settleMs);
    void isVpsPaired().then(paired => { if (!paired) go(); });
    return () => { left = true; clearTimeout(timer); };
  }, [settling, view?.id]);
  const liveQuote = view?.mode === 'live' ? (feed?.livePrice ?? view.livePrice) : undefined;
  const question = view?.phase === 'ready' && plan && plan.state !== 'data' && known && !settling
    ? goldQuestion(plan, known, view.mode === 'replay' ? clock : undefined, liveQuote) : undefined;
  const shown = view && view.id !== covered;
  const codex = useCodexOpinion(scope, shown ? view.id : undefined, shown ? question : undefined);

  const main = plan?.main, alt = plan?.alt;
  const active = view?.choice === 'alt' ? alt ?? main : main;
  const pinnable = active && active.status === 'ready' ? active : undefined;
  return {
    view, plan, main, alt, active, start, codex, settling, busy: view?.phase === 'loading' || codex.busy,
    /** The group of the pinned objects, so undo on the chart also undoes the pinned state. */
    group: pinnable && magicEdgeGroup(pinnable),
    drawings: (scoped?: Partial<Pick<Drawing, 'scope' | 'chartPeriod'>>) => {
      if (!view || !pinnable || !bars.length) return undefined;
      // A practice plan is pinned as labelled lines, never as a position box that reads like a real trade.
      const practice = isGoldPractice(pinnable, view.mode);
      const items = magicEdgeDrawings(pinnable, bars.at(-1)!.time, seconds, view.mode === 'replay' || practice, scoped);
      return practice ? items.map(item => ({...item, text: 'ซ้อม ' + item.text})) : items;
    },
    /** What the card needs to size a lot: the live price and whether it is arriving now. Not part of the AI question. */
    quote: view?.mode === 'live' ? {price: feed?.livePrice, status: feed?.quoteStatus} : undefined,
    /** The next press draws the older zone plan. */
    preferZones: () => { skip.current = true; },
    choose: (choice: MagicEdgeView['choice']) => { if (view) change(scope, view.id, {choice, hidden: false}); },
    toggleHidden: () => { if (view) change(scope, view.id, {hidden: !view.hidden}); },
    toggleCollapsed: () => { if (view) change(scope, view.id, {collapsed: !view.collapsed}); },
    close: () => { delete loads.current[scope]; remove(scope); },
  };
}
