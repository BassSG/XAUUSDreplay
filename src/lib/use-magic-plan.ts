import {useEffect, useRef, useState} from 'react';
import type {Bar, Drawing} from './engine.ts';
import {analysisPeriods, type AnalysisPeriod, type ChartAnalysis, type ChartAnalysisContextSource} from './chart-analysis.ts';
import {MAGIC_LIMITS, buildMagicBasis, magicReadingSchema, magicTimeframe, repeatMagicReading, systemMagicReading, type MagicBasis, type MagicInput,
  type MagicReading, type MagicSetup} from './magic-plan.ts';
import {magicFramePeriods, magicInput} from './magic-source.ts';

const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
const endpoint = local ? import.meta.env.BASE_URL + 'api/magic'
  : 'https://xauusd-replay-analysis.bass1135.workers.dev/api/magic';
const keptScopes = 8;
const queueMs = 15000;

export type MagicContextLoader = (period: AnalysisPeriod, chart: ChartAnalysis, signal: AbortSignal, need?: number) =>
  Promise<ChartAnalysisContextSource['bars']>;
export type MagicStart = {chart: ChartAnalysis; bars: readonly Bar[]; drawings: readonly Drawing[]; livePrice?: number;
  loadContext?: MagicContextLoader};
export type MagicView = {
  id: number; asOf: number; mode: ChartAnalysis['mode']; lastBarTime: number;
  phase: 'frames' | 'thinking' | 'ready' | 'failed';
  barCount: number; frames: string[]; missing: string[]; input?: MagicInput; basis?: MagicBasis; reading?: MagicReading; repeated?: boolean; error?: string;
  choice: 'main' | 'alt'; hidden: boolean; collapsed: boolean;
  /** Drawing group per plan, so undo on the chart also undoes the pinned state. */
  pinned: Record<string, string>;
};
export type MagicPlan = ReturnType<typeof useMagicPlan>;

async function askMagic(input: MagicInput): Promise<MagicReading> {
  const response = await fetch(endpoint, {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(input), signal: AbortSignal.timeout(28000), redirect: 'error'})
    .catch(() => { throw Error('ติดต่อ AI ไม่ได้'); });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw Error(typeof data?.error === 'string' ? data.error : 'AI ไม่พร้อมใช้งานชั่วคราว');
  const reading = magicReadingSchema.safeParse(data);
  if (!reading.success) throw Error('อ่านคำตอบ AI ไม่ได้');
  return reading.data;
}

/**
 * One press, one plan per chart. The plan stays while Replay or the live market moves on.
 * `chartKey` names the open chart whatever feed it shows, so a press made while the chart
 * still shows backup bars survives until its live bars arrive.
 */
export function useMagicPlan(scope: string, now: number, chartKey = scope) {
  const [queue, setQueue] = useState<{chartKey: string; state: 'waiting' | 'missed'}>();
  useEffect(() => {
    if (!queue) return;
    if (queue.chartKey !== chartKey) { setQueue(undefined); return; }
    if (queue.state !== 'waiting') return;
    const timer = setTimeout(() => setQueue({chartKey, state: 'missed'}), queueMs);
    return () => clearTimeout(timer);
  }, [queue, chartKey]);
  const queued = queue?.chartKey === chartKey ? queue.state : undefined;
  const [views, setViews] = useState<Record<string, MagicView>>({});
  const run = useRef(0);
  const stored = views[scope];
  // Rewinding Replay before the press must not show a plan from the future.
  const view = stored && now >= stored.asOf ? stored : undefined;

  const change = (target: string, id: number, part: Partial<MagicView>) => setViews(current =>
    current[target]?.id === id ? {...current, [target]: {...current[target], ...part}} : current);
  const update = (part: Partial<MagicView>) => { if (view) change(scope, view.id, part); };

  async function read(target: string, id: number, input: MagicInput, basis: MagicBasis) {
    change(target, id, {phase: 'thinking', error: undefined});
    try {
      change(target, id, {phase: 'ready', reading: await askMagic(input)});
    } catch (error) {
      change(target, id, {phase: 'ready', reading: systemMagicReading(basis), error: (error as Error).message});
    }
  }

  async function start({chart, bars, drawings, livePrice, loadContext}: MagicStart) {
    const target = scope, id = ++run.current, before = view;
    setQueue(undefined);
    const base = magicInput(chart, bars, drawings, [], livePrice);
    setViews(current => {
      const others = Object.entries(current).filter(([key]) => key !== target).slice(1 - keptScopes);
      return {...Object.fromEntries(others), [target]: {id, asOf: chart.asOf, mode: chart.mode, phase: 'frames',
        lastBarTime: base.bars.at(-1)?.[0] ?? chart.asOf, barCount: base.bars.length, frames: [], missing: [], choice: 'main', hidden: false,
        // A phone keeps the chart in view first; the full plan is one tap away.
        collapsed: matchMedia('(max-width: 720px), (orientation: landscape) and (max-height: 500px) and (pointer: coarse)').matches, pinned: {}}};
    });
    const signal = AbortSignal.timeout(7500);
    const deadline = new Promise<ChartAnalysisContextSource['bars']>(resolve =>
      signal.addEventListener('abort', () => resolve([]), {once: true}));
    const frames = await Promise.all(magicFramePeriods(chart.timeframeSeconds).map(async period => {
      const timeframeSeconds = analysisPeriods[period];
      const loaded = loadContext ? await Promise.race([loadContext(period, chart, signal, MAGIC_LIMITS.frameBars).catch(() => []), deadline]) : [];
      return {timeframeSeconds, bars: loaded.length >= 4 ? loaded
        : chart.contextFrames?.find(frame => frame.timeframeSeconds === timeframeSeconds)?.bars ?? []};
    }));
    const input = magicInput(chart, bars, drawings, frames, livePrice);
    const basis = input.bars.length >= 30 ? buildMagicBasis(input) : null;
    if (!basis?.setups.length) {
      change(target, id, {phase: 'failed', error: input.bars.length < 30
        ? 'แท่งปิดยังไม่ถึง 30 แท่ง เลื่อนกราฟหรือเปลี่ยนกรอบเวลาแล้วกดใหม่' : 'กราฟช่วงนี้ยังไม่มีโซนพอให้วางแผน'});
      return;
    }
    const shown = input.frames.map(frame => magicTimeframe(frame.timeframeSeconds));
    change(target, id, {input, basis, frames: shown,
      missing: frames.map(frame => magicTimeframe(frame.timeframeSeconds)).filter(name => !shown.includes(name))});
    const same = repeatMagicReading(before, input, basis);
    if (same) change(target, id, {phase: 'ready', reading: same, repeated: true});
    else await read(target, id, input, basis);
  }

  const setup = (which: 'main' | 'alt'): MagicSetup | undefined =>
    view?.basis?.setups.find(item => item.id === view.reading?.[which]);
  return {
    view, now, start,
    /** A press that came before the bars did. */
    waiting: queued === 'waiting', missed: queued === 'missed',
    wait: () => setQueue({chartKey, state: 'waiting'}),
    busy: view?.phase === 'frames' || view?.phase === 'thinking',
    main: setup('main'), alt: setup('alt'),
    active: view?.choice === 'alt' ? setup('alt') ?? setup('main') : setup('main'),
    retry: () => { if (view?.input && view.basis) void read(scope, view.id, view.input, view.basis); },
    choose: (choice: MagicView['choice']) => update({choice, hidden: false}),
    toggleHidden: () => update({hidden: !view?.hidden}),
    toggleCollapsed: () => update({collapsed: !view?.collapsed}),
    markPinned: (id: string, group: string) => update({pinned: {...view?.pinned, [id]: group}}),
    close: () => setViews(current => {
      const {[scope]: _closed, ...rest} = current;
      return rest;
    }),
  };
}
