import {useEffect, useMemo, useRef, useState} from 'react';
import type {Bar, Drawing} from './engine.ts';
import {analysisPeriods, type AnalysisPeriod, type ChartAnalysis, type ChartAnalysisContextSource} from './chart-analysis.ts';
import {MAGIC_LIMITS, buildMagicBasis, magicTimeframe, systemMagicReading, type MagicBasis, type MagicInput,
  type MagicReading, type MagicSetup} from './magic-plan.ts';
import {magicFramePeriods, magicInput} from './magic-source.ts';
import {useMagicEdge} from './use-magic-edge.ts';
import type {MagicEdge} from './magic-edge.ts';
import {CodexError, askZone, getPairedVps, isVpsPaired} from './codex-helper.ts';
import {advanceAnyPaper, isDualPaperState, paperClosedH4, paperH4Aligned, paperNeedsD1, startDualPaper, type AnyPaperState} from './paper-trade.ts';

const keptScopes = 8;
const queueMs = 15000;
const paperRetryMs = 600000;

/** The data feeding the open chart. Paper Trade advances only on the XAUUSD H4 session it was started on. */
export type PaperFeed = {key: string; symbol: string; timeframeSeconds: number; calendar?: ChartAnalysis['calendar'];
  /** False while the chart shows backup or archive bars instead of its own session. */
  active?: boolean; settledThrough?: number;
  /** Live only: the newest closed 1m candles, the same ones whatever timeframe is open, and whether trading has stopped after them. */
  minutes?: readonly Bar[]; marketClosed?: boolean; livePrice?: number;
  /** Live only: whether livePrice is from a quote that is arriving now. The card gives no lot and no ticket without 'live'. */
  quoteStatus?: 'live' | 'closed' | 'stale';
  /** Replay only: the finest tape candles cut at the Replay cursor, identical across every timeframe (1m..D1). */
  subBars?: {bars: readonly Bar[]; seconds: number};
  /** Live only: the first quote or the minutes back to the last H4 candle are still on their way, so that candle may not count as closed yet. */
  settling?: boolean};
const paperBars = (bars: readonly Bar[], calendar?: ChartAnalysis['calendar']) =>
  calendar === 'utc' ? bars : bars.filter(bar => paperH4Aligned(bar.time));
const paperSignature = (state: AnyPaperState) => JSON.stringify([state.version, state.books, state.cursor, state.lastBarTime, state.h4.length, state.d1.length]);

export type MagicContextOptions = {
  /** Gold 5m/15m first-minute fallback only: require a real closed broker bar starting at this timestamp. */
  fallbackOpen?: number;
};
export type MagicContextLoader = (
  period: AnalysisPeriod,
  chart: ChartAnalysis,
  signal: AbortSignal,
  need?: number,
  options?: MagicContextOptions,
) => Promise<ChartAnalysisContextSource['bars']>;
export type MagicStart = {chart: ChartAnalysis; bars: readonly Bar[]; drawings: readonly Drawing[]; livePrice?: number;
  loadContext?: MagicContextLoader};
export type MagicStartOutcome = {kind: 'gold'; plan: MagicEdge | undefined; asOf: number; stale?: boolean} | {kind: 'zone'};
export type MagicView = {
  id: number; asOf: number; mode: ChartAnalysis['mode']; lastBarTime: number;
  phase: 'frames' | 'thinking' | 'ready' | 'failed';
  barCount: number; frames: string[]; missing: string[]; input?: MagicInput; basis?: MagicBasis; reading?: MagicReading; error?: string;
  /** Codex has not answered: the card asks to pair with VPS, or says why, until the trader asks for the rule plan. */
  codex?: 'pair' | 'failed'; codexErrorCode?: string; requestId?: string; showRules?: boolean; seconds?: number; answeredAt?: number;
  choice: 'main' | 'alt'; hidden: boolean; collapsed: boolean;
  /** Drawing group per plan, so undo on the chart also undoes the pinned state. */
  pinned: Record<string, string>;
  /** The gold plan this zone plan was opened over. That one stays, for the other timeframes. */
  over?: {scope: string; id: number};
};
export type MagicPlan = ReturnType<typeof useMagicPlan>;

/**
 * One press, one plan per chart. The plan stays while Replay or the live market moves on.
 * `chartKey` names the open chart whatever feed it shows, so a press made while the chart
 * still shows backup bars survives until its live bars arrive.
 * `goldScope` is the same on every timeframe of one chart, because the gold plan is: it stays open when the timeframe changes.
 */
export function useMagicPlan(scope: string, now: number, bars: readonly Bar[], chartKey = scope, feed?: PaperFeed, goldScope = scope) {
  const paperKey = 'xau-paper-v2:' + (feed?.key ?? scope);
  const paperSymbol = feed?.symbol === 'XAUUSD';
  const paperLive = paperSymbol && feed.timeframeSeconds === 14400 && feed.active !== false;
  const readPaper=(key:string):AnyPaperState|undefined=>{try{const value=JSON.parse(localStorage.getItem(key)??'null');
    if(!value||(value.mode!=='live'&&value.mode!=='replay')||value.symbol!=='XAUUSD'||!Number.isFinite(value.startedAt)||!Array.isArray(value.h4)||!Array.isArray(value.d1))return undefined;
    if(value.version===2&&Array.isArray(value.books?.single?.rounds)&&Array.isArray(value.books?.add2R?.rounds))return value as AnyPaperState;
    if(value.version===3&&value.strategy==='h4-dual'&&Array.isArray(value.books?.breakout?.rounds)&&Array.isArray(value.books?.pullback?.rounds))return value as AnyPaperState;
    return undefined;}catch{return undefined;}};
  const [paperEntry,setPaperEntry]=useState<{key:string;value?:AnyPaperState}>(()=>({key:paperKey,value:readPaper(paperKey)}));
  const paperKeyRef=useRef(paperKey);paperKeyRef.current=paperKey;
  const paperInputRef=useRef({now,bars,live:paperLive,settled:feed?.settledThrough,calendar:feed?.calendar});
  paperInputRef.current={now,bars,live:paperLive,settled:feed?.settledThrough,calendar:feed?.calendar};
  const paperStored=paperEntry.key===paperKey?paperEntry.value:undefined;
  const setPaper=(value:AnyPaperState|undefined)=>{if(paperKeyRef.current===paperKey)setPaperEntry({key:paperKey,value});};
  const [paperError, setPaperError] = useState('');
  const paperSource=useRef<{key:string;chart:ChartAnalysis;loadContext?:MagicContextLoader}|undefined>(undefined);
  const paperRefresh=useRef({id:'',at:0});
  const paperRequest=useRef(0);
  const savePaper=(state:AnyPaperState)=>{setPaper(state);try{localStorage.setItem(paperKey,JSON.stringify(state));}catch{setPaperError('บันทึกสถานะ Paper Trade ในเครื่องไม่ได้');}};
  const [views, setViews] = useState<Record<string, MagicView>>({});
  const stored = views[scope];
  // Rewinding Replay before the press must not show a plan from the future.
  const kept = stored && now >= stored.asOf ? stored : undefined;
  const gold = useMagicEdge(goldScope, now, bars, feed, kept?.over?.id);
  // A zone plan shows over the gold plan it was opened from. A newer gold plan shows over it.
  const covered = Boolean(gold.view && gold.view.id === kept?.over?.id);
  /** Closing a card leaves this chart empty: no older plan comes out from under it. */
  const close = () => { gold.close(); closeZones(); };
  const edge = covered ? {...gold, close, view: undefined, plan: undefined, group: undefined, drawings: () => undefined, settling: false, busy: false}
    : {...gold, close};
  const [queue, setQueue] = useState<{chartKey: string; state: 'waiting' | 'missed'}>();
  useEffect(()=>{if(paperEntry.key!==paperKey){setPaperError('');setPaperEntry({key:paperKey,value:readPaper(paperKey)});}},[paperKey,paperEntry.key]);
  useEffect(() => {
    if (!queue) return;
    if (queue.chartKey !== chartKey) { setQueue(undefined); return; }
    if (queue.state !== 'waiting') return;
    const timer = setTimeout(() => setQueue({chartKey, state: 'missed'}), queueMs);
    return () => clearTimeout(timer);
  }, [queue, chartKey]);
  const queued = queue?.chartKey === chartKey ? queue.state : undefined;
  const run = useRef(0);
  const latest = useRef<Record<string, number>>({});
  // Counts the Codex reads of each chart. Only the latest may change the card, and opening the pairing form drops it too.
  const reads = useRef<Record<string, number>>({});
  // Without a pairing no answer stays on a card, whichever card or chart the unpair was pressed on.
  const unpaired = kept?.phase === 'ready' && !kept.codex && kept.reading?.source === 'ai' && !getPairedVps();
  const zones = useMemo<MagicView | undefined>(() => !unpaired || !kept?.basis ? kept
    : {...kept, reading: systemMagicReading(kept.basis), codex: 'pair', codexErrorCode: 'not_paired', error: undefined, requestId: undefined, answeredAt: undefined},
  [kept, unpaired]);
  const view = edge.view ? undefined : zones;
  /** What the VPS could not confirm about a replaced pairing. It stays until closed, on whichever card is open. */
  const [revokeNote, setRevokeNote] = useState<string>();
  /** Set by a press: the next card drawn is brought into view, which a phone can otherwise open below the fold. */
  const unseen = useRef(false);

  const change = (target: string, id: number, part: Partial<MagicView>) => setViews(current =>
    current[target]?.id === id ? {...current, [target]: {...current[target], ...part}} : current);
  const update = (part: Partial<MagicView>) => { if (view) change(scope, view.id, part); };

  async function beginPaper(chart: ChartAnalysis, h4Bars: readonly Bar[], loadContext?: MagicContextLoader) {
    setPaperError('');
    const requestKey=paperKey, request=++paperRequest.current;
    if (chart.symbol?.toUpperCase() !== 'XAUUSD') {setPaperError('Paper Trade ใช้ได้กับ XAUUSD เท่านั้น');return;}
    if (chart.timeframeSeconds !== 14400) {setPaperError('เลือกกรอบ H4 ก่อนเริ่ม Paper Trade');return;}
    if (!paperInputRef.current.live) {setPaperError('กราฟนี้ยังเป็นข้อมูลสำรองหรือย้อนหลัง · รอข้อมูลของรอบนี้ก่อน');return;}
    const signal = AbortSignal.timeout(10000);
    let d1: ChartAnalysisContextSource['bars'] = chart.contextFrames?.find(frame=>frame.timeframeSeconds===86400)?.bars ?? [];
    if (loadContext) {
      try { const loaded=await loadContext('1d',chart,signal,300); if(loaded.length>d1.length)d1=loaded; }
      catch { /* Missing history is reported below. */ }
    }
    // A newer press, a stop or another chart replaces this request.
    if(paperKeyRef.current!==requestKey||paperRequest.current!==request)return;
    if(chart.mode==='replay'&&paperInputRef.current.now!==chart.asOf){setPaperError('ตำแหน่ง Replay เปลี่ยนระหว่างเตรียมข้อมูล · กดเริ่มอีกครั้งที่แท่งที่ต้องการ');return;}
    const live=chart.mode==='live', settled=paperInputRef.current.settled;
    const source=paperBars(h4Bars,chart.calendar);
    const completeH4=paperClosedH4(source,chart.asOf,live,settled);
    const completeD1=d1.filter(b=>b.time+86400<=chart.asOf);
    const saved=paperStored??readPaper(paperKey);
    const needH4=saved&&!isDualPaperState(saved)?70:50, needD1=saved&&!isDualPaperState(saved)?251:56;
    if(completeH4.length<needH4||completeD1.length<needD1) {
      setPaperError(`ข้อมูลยังไม่พอ · H4 ปิด ${completeH4.length}/${needH4} · D1 ปิด ${completeD1.length}/${needD1} · รอโหลดสักครู่แล้วกดอีกครั้ง`);return;
    }
    paperSource.current={key:paperKey,chart,loadContext};paperRefresh.current={id:'',at:0};
    if(saved&&saved.mode===chart.mode&&chart.asOf>=saved.startedAt){
      savePaper(advanceAnyPaper(saved,source,completeD1,chart.asOf,settled));return;
    }
    const startedAt=live?completeH4.at(-1)!.time+14400:chart.asOf;
    const fresh=advanceAnyPaper(startDualPaper(chart.mode,'XAUUSD',startedAt,completeH4,completeD1),source,completeD1,chart.asOf,settled);
    const stale=isDualPaperState(fresh)?fresh.books.breakout.stale:fresh.books.single.stale;
    if(live&&stale){
      const latest=new Intl.DateTimeFormat('th-TH',{timeZone:'Asia/Bangkok',dateStyle:'short',timeStyle:'short'}).format(new Date(startedAt*1000));
      setPaperError(`ข้อมูล H4 Live เก่า · แท่งปิดล่าสุด ${latest} น. · งดเริ่มจนมีแท่งใหม่`);return;
    }
    savePaper(fresh);
  }
  const registerPaperSource=(chart:ChartAnalysis,loadContext?:MagicContextLoader)=>{paperSource.current={key:paperKey,chart,loadContext};};
  const stopPaper=()=>{paperRequest.current++;setPaperError('');setPaper(undefined);try{localStorage.removeItem(paperKey);}catch{}}
  // Replay rewound before the start: hold the state instead of showing later history.
  const paperEarly=paperStored?.mode==='replay'&&now<paperStored.startedAt;
  // Also covers paused states and the render before the effect below: never show past the Replay position.
  const paperShown=useMemo(()=>paperStored?.mode!=='replay'||now>=paperStored.cursor?paperStored
    :now>0?advanceAnyPaper(paperStored,[],[],now):undefined,[paperStored,now]);
  useEffect(()=>{
    const paper=paperStored;
    if(!paper||!paperLive||paperEarly)return;
    // A rewind drops the later D1 rows, so the same day must be loadable again on the way forward.
    if(paper.mode==='replay'&&now<paper.cursor)paperRefresh.current={id:'',at:0};
    const next=advanceAnyPaper(paper,paperBars(bars,feed?.calendar),paper.d1,now,feed?.settledThrough);
    if(paperSignature(next)!==paperSignature(paper))savePaper(next);
    const source=paperSource.current, due=paperNeedsD1(next);
    if(due===undefined||source?.key!==paperKey||!source.loadContext)return;
    const id=paperKey+':'+due;
    if(paperRefresh.current.id===id&&Date.now()-paperRefresh.current.at<paperRetryMs)return;
    paperRefresh.current={id,at:Date.now()};
    const request=paperRequest.current;
    const minD1=isDualPaperState(paper)?56:251;
    void source.loadContext('1d',{...source.chart,asOf:now},AbortSignal.timeout(10000),330).then(loaded=>{
      if(paperKeyRef.current!==paperKey||paperRequest.current!==request||loaded.length<minD1)return;
      const latest=paperInputRef.current;if(!latest.live)return;
      setPaperEntry(current=>{
        if(current.key!==paperKey||!current.value)return current;
        const refreshed=advanceAnyPaper(current.value,paperBars(latest.bars,latest.calendar),loaded,latest.now,latest.settled);
        try{localStorage.setItem(paperKey,JSON.stringify(refreshed));}catch{/* The next advance saves again. */}
        return {key:paperKey,value:refreshed};
      });
    }).catch(()=>{setPaperError('โหลดข้อมูล D1 ใหม่ไม่ได้ · จะลองอีกครั้ง');});
  },[bars,now,paperStored,paperKey,paperLive,feed?.settledThrough]);

  async function read(target: string, id: number, input: MagicInput, basis: MagicBasis) {
    const turn = reads.current[target] = (reads.current[target] ?? 0) + 1;
    const settle = (part: Partial<MagicView>) => { if (reads.current[target] === turn) change(target, id, part); };
    change(target, id, {phase: 'thinking', reading: undefined, seconds: undefined, answeredAt: undefined, error: undefined, codex: undefined, codexErrorCode: undefined, requestId: undefined, showRules: false});
    // Without Codex only the rule plan exists, and it is never shown as an AI answer.
    const rules = (codex: 'pair' | 'failed', error?: string, codexErrorCode?: string, requestId?: string) =>
      settle({phase: 'ready', reading: systemMagicReading(basis), codex, error, codexErrorCode, requestId, answeredAt: undefined});
    const paired = await isVpsPaired();
    // The pairing form or a newer press took over while the pairing was read.
    if (reads.current[target] !== turn) return;
    if (!paired) return rules('pair', undefined, 'not_paired');
    try {
      const answer = await askZone(input);
      settle({phase: 'ready', reading: answer.value, seconds: answer.seconds, requestId: answer.requestId, answeredAt: answer.answeredAt});
    } catch (error) {
      const code = error instanceof CodexError ? error.code : 'codex_failed';
      const requestId = error instanceof CodexError ? error.requestId : undefined;
      const needsPair = code === 'not_paired' || code === 'device_revoked' || code === 'device_unauthorized';
      rules(needsPair ? 'pair' : 'failed', error instanceof CodexError ? error.message : 'Codex ตอบไม่สำเร็จ', code, requestId);
    }
  }

  /** This chart's zone plan, and those opened over the same gold plan on its other timeframes. */
  function closeZones(target = scope) {
    delete latest.current[target];
    setViews(current => Object.fromEntries(Object.entries(current).filter(([key, item]) => key !== target && item.over?.scope !== goldScope)));
  }

  async function start(press: MagicStart): Promise<MagicStartOutcome> {
    const {chart, bars, drawings, livePrice, loadContext} = press;
    const target = scope, id = ++run.current, over = gold.view && {scope: goldScope, id: gold.view.id};
    latest.current[target] = id;
    unseen.current = true;
    setQueue(undefined);
    // Gold uses the plan that held up in the backtest; zones remain for other symbols and short histories.
    const goldOutcome = await edge.start(press);
    if (goldOutcome.used) { closeZones(target); return {kind: 'gold', plan: goldOutcome.plan, asOf: goldOutcome.asOf, stale: goldOutcome.stale}; }
    if (latest.current[target] !== id) return {kind: 'zone'};
    const base = magicInput(chart, bars, drawings, [], livePrice);
    setViews(current => {
      const others = Object.entries(current).filter(([key]) => key !== target).slice(1 - keptScopes);
      return {...Object.fromEntries(others), [target]: {id, asOf: chart.asOf, mode: chart.mode, phase: 'frames',
        lastBarTime: base.bars.at(-1)?.[0] ?? chart.asOf, barCount: base.bars.length, frames: [], missing: [], choice: 'main', hidden: false,
        // Codex is asked about the plan on screen only, so the gold plan waits underneath until this one closes.
        over,
        // A phone keeps the chart in view first; the full plan is one tap away.
        collapsed: matchMedia('(max-width: 720px), (orientation: landscape) and (max-height: 500px) and (pointer: coarse)').matches, pinned: {}}};
    });
    const signal = AbortSignal.timeout(7500);
    const deadline = new Promise<ChartAnalysisContextSource['bars']>(resolve =>
      signal.addEventListener('abort', () => resolve([]), {once: true}));
    const load = async (period: AnalysisPeriod, need: number) =>
      loadContext ? Promise.race([loadContext(period, chart, signal, need).catch(() => []), deadline]) : [];
    // Replay leaves out candles whose minutes have a gap, such as the last one before a weekend, and right after its start
    // the older ones are still on their way. Both come from the history.
    const own = (chart.mode === 'replay' || base.bars.length < 30) && (Object.keys(analysisPeriods) as AnalysisPeriod[]).find(period => analysisPeriods[period] === chart.timeframeSeconds);
    const [stored, frames] = await Promise.all([own ? load(own, MAGIC_LIMITS.bars) : [], Promise.all(magicFramePeriods(chart.timeframeSeconds).map(async period => {
      const timeframeSeconds = analysisPeriods[period], loaded = await load(period, MAGIC_LIMITS.frameBars);
      return {timeframeSeconds, bars: loaded.length >= 4 ? loaded
        : chart.contextFrames?.find(frame => frame.timeframeSeconds === timeframeSeconds)?.bars ?? []};
    }))]);
    const all = [...new Map([...stored, ...bars].map(bar => [bar.time, bar])).values()].sort((a, b) => a.time - b.time);
    // The live chart alone decides which candle counts as closed: its minutes can still be on their way.
    const last = chart.mode === 'replay' ? Math.max(chart.lastClosedTime ?? 0, stored.at(-1)?.time ?? 0) : 0;
    const input = magicInput(last ? {...chart, lastClosedTime: last} : chart, all, drawings, frames, livePrice);
    if (stored.length) change(target, id, {barCount: input.bars.length, lastBarTime: input.bars.at(-1)?.[0] ?? chart.asOf});
    const basis = input.bars.length >= 30 ? buildMagicBasis(input) : null;
    if (!basis?.setups.length) {
      change(target, id, {phase: 'failed', error: input.bars.length < 30
        ? 'แท่งปิดยังไม่ถึง 30 แท่ง เลื่อนกราฟหรือเปลี่ยนกรอบเวลาแล้วกดใหม่' : 'กราฟช่วงนี้ยังไม่มีโซนพอให้วางแผน'});
      return {kind: 'zone'};
    }
    const shown = input.frames.map(frame => magicTimeframe(frame.timeframeSeconds));
    if (latest.current[target] !== id) return {kind: 'zone'};
    change(target, id, {input, basis, frames: shown,
      missing: frames.map(frame => magicTimeframe(frame.timeframeSeconds)).filter(name => !shown.includes(name))});
    await read(target, id, input, basis);
    return {kind: 'zone'};
  }

  /** Shows the pairing form for the chart's latest plan, even when an older render's button calls this. */
  function openPair(note?: string) {
    reads.current[scope] = (reads.current[scope] ?? 0) + 1;
    setViews(current => {
      const shown = current[scope];
      // Without candles yet there is nothing to ask about: the press reaches the form by itself.
      if (!shown?.basis) return current;
      return {...current, [scope]: {...shown, phase: 'ready', reading: systemMagicReading(shown.basis), answeredAt: undefined,
        codex: 'pair', error: note, codexErrorCode: 'not_paired', requestId: undefined, showRules: false}};
    });
  }

  const setup = (which: 'main' | 'alt'): MagicSetup | undefined =>
    view?.basis?.setups.find(item => item.id === view.reading?.[which]);
  return {
    view, now, start, edge,
    paper: paperSymbol ? paperShown : undefined, paperError: paperSymbol ? paperError : '', beginPaper, stopPaper, registerPaperSource,
    paperPaused: !paperLive ? 'พักไว้ · เปิดกราฟ XAUUSD H4 ของรอบนี้เพื่อเดินต่อ' : paperEarly ? 'Replay อยู่ก่อนจุดเริ่มจำลอง · เลื่อนไปข้างหน้าเพื่อเดินต่อ' : '',
    paperNeedsSource: Boolean(paperStored) && paperSource.current?.key !== paperKey,
    /** A press that came before the bars did. */
    waiting: queued === 'waiting', missed: queued === 'missed',
    wait: () => setQueue({chartKey, state: 'waiting'}),
    busy: edge.busy || view?.phase === 'frames' || view?.phase === 'thinking',
    main: setup('main'), alt: setup('alt'),
    active: view?.choice === 'alt' ? setup('alt') ?? setup('main') : setup('main'),
    retry: () => {
      if (!view?.input || !view.basis || view.phase === 'thinking') return;
      // The pairing form of the gold plan underneath has been answered here.
      gold.codex.pairedElsewhere();
      void read(scope, view.id, view.input, view.basis);
    },
    openPair,
    revokeNote,
    noteRevoke: (message?: string) => setRevokeNote(message),
    /** The card's ref. It scrolls only after a press, and only as far as needed. */
    reveal: (card: HTMLElement | null) => {
      if (!card || !unseen.current) return;
      unseen.current = false;
      card.scrollIntoView({block: 'nearest', inline: 'nearest'});
    },
    showRules: () => update({showRules: true}),
    choose: (choice: MagicView['choice']) => update({choice, hidden: false}),
    toggleHidden: () => update({hidden: !view?.hidden}),
    toggleCollapsed: () => update({collapsed: !view?.collapsed}),
    markPinned: (id: string, group: string) => update({pinned: {...view?.pinned, [id]: group}}),
    close,
  };
}
