import {useEffect, useMemo, useRef, useState} from 'react';
import type {Bar, Drawing} from './engine.ts';
import type {ChartAnalysis} from './chart-analysis.ts';
import type {MagicBar} from './magic-plan.ts';
import type {MagicStart, PaperFeed} from './use-magic-plan.ts';
import {goldQuestion, isVpsPaired} from './codex-helper.ts';
import {useCodexOpinion} from './use-codex-opinion.ts';
import {isGoldPractice} from './magic-real-use.ts';
import {MAGIC_EDGE, evaluateMagicEdge, magicEdgeBars, magicEdgeDrawings, magicEdgeGroup, magicEdgeOverdue, magicEdgeTooEarly, type MagicEdge, type MagicEdgeSource} from './magic-edge.ts';

const keptScopes = 8, loadMs = 10000, settleMs = 10000, minute = 60000;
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
const merge = (before: readonly MagicBar[], next: readonly MagicBar[]) =>
  [...new Map([...before, ...next].map(bar => [bar.time, bar])).values()].sort((a, b) => a.time - b.time);

/**
 * The gold plan of the magic button: the same H4 + D1 answer on every timeframe, and it moves on with the chart.
 * `covered` is the view the trader has laid a zone plan over: it is kept, but asks Codex nothing meanwhile.
 */
export function useMagicEdge(scope: string, now: number, bars: readonly Bar[], feed?: PaperFeed, covered?: number) {
  const [views, setViews] = useState<Record<string, MagicEdgeView>>({});
  const run = useRef(0), skip = useRef(false), loads = useRef<Record<string, Load>>({});
  const retry = useRef({key: '', at: 0, tries: 0, busy: false});
  const [again, setAgain] = useState(0);
  const stored = views[scope];
  // Rewinding Replay before the press must not show a plan from the future.
  const view = stored && now >= stored.asOf ? stored : undefined;
  const live = view?.mode === 'live', clock = live ? Math.floor(now / 5) * 5 : now;
  const seconds = feed?.timeframeSeconds ?? 0, usable = feed?.active !== false && feed?.calendar !== 'utc' && seconds > 0;
  const minutes = live && feed?.minutes?.length ? feed.minutes : undefined;
  const replaySub = !live && feed?.subBars ? feed.subBars : undefined;
  const settled = !minutes ? feed?.settledThrough : feed?.marketClosed ? undefined : minutes.at(-1)!.time + 60;
  const subChart = minutes
    ? {bars: minutes, seconds: 60, settled, live: true}
    : replaySub
      ? {bars: replaySub.bars, seconds: replaySub.seconds, settled, live: false}
      : usable
        ? {bars, seconds, settled, live}
        : undefined;
  const feedRef = useRef({feed, bars});
  feedRef.current = {feed, bars};
  // Both Live (1m minutes) and Replay (tape base subBars) use timeframe-independent sub-bars so 1m..D1 stay identical.
  const known = useMemo(() => view?.source && magicEdgeBars(view.source, clock, subChart),
    [view?.source, subChart?.bars, subChart?.seconds, subChart?.settled, subChart?.live, clock]);
  const plan = useMemo(() => known && evaluateMagicEdge(known, clock), [known, clock]);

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
    const source = await loadSource(load, chart.asOf);
    if (loads.current[target]?.id !== id) return {used: true, plan: undefined, asOf: chart.asOf, stale: true};
    // Only the oldest Replay dates have too little history. Anywhere else it is a failed download, so say that and try again.
    if (chart.mode === 'replay' && magicEdgeTooEarly(chart.asOf) && !evaluateMagicEdge(magicEdgeBars(source, chart.asOf), chart.asOf)) { remove(target); return {used: false}; }
    change(target, id, {phase: 'ready', source});
    const latest = feedRef.current;
    const isLiveMode = chart.mode === 'live';
    const curFeed = latest.feed;
    const curMinutes = isLiveMode && curFeed?.minutes?.length ? curFeed.minutes : undefined;
    const curSub = !isLiveMode && curFeed?.subBars ? curFeed.subBars : undefined;
    const curSeconds = curFeed?.timeframeSeconds ?? chart.timeframeSeconds;
    const curUsable = curFeed?.active !== false && curFeed?.calendar !== 'utc' && curSeconds > 0;
    const curSettled = !curMinutes ? curFeed?.settledThrough : curFeed?.marketClosed ? undefined : curMinutes.at(-1)!.time + 60;
    const chartAtPress = curMinutes
      ? {bars: curMinutes, seconds: 60, settled: curSettled, live: true}
      : curSub
        ? {bars: curSub.bars, seconds: curSub.seconds, settled: curSettled, live: false}
        : curUsable
          ? {bars: latest.bars, seconds: curSeconds, settled: curSettled, live: isLiveMode}
          : undefined;
    const initialPlan = evaluateMagicEdge(magicEdgeBars(source, chart.asOf, chartAtPress), chart.asOf);
    return {used: true, plan: initialPlan, asOf: chart.asOf};
  }

  const lastH4 = known?.h4.at(-1)?.time ?? 0;
  const owed = Boolean(view?.source) && (!plan || plan.state === 'data' || magicEdgeOverdue(lastH4, clock));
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
      return before?.id !== view.id || !before.source ? current : {...current, [scope]: {...before,
        source: {h4: merge(before.source.h4, next.h4), d1: merge(before.source.d1, next.d1)}}};
    }); });
  }, [owed, view, scope, lastH4, clock, again]);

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
