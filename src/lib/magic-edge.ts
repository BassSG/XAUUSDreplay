import {aggregate, type Bar, type Drawing} from './engine.ts';
import type {MagicBar} from './magic-plan.ts';
import {atrValues, brokerTime, enters, expectedD1Day, paperMissingH4, paperTradingDay, trendVote} from './paper-trade.ts';

/**
 * The one gold plan that held up in the backtest: Buy only, while the daily trend is up, after an H4 candle
 * closes above the high of the 55 before it. SL is 2 ATR under that close, TP is a fixed 2R, one round at a time.
 * Results after costs are in magicEdgeRecord; the study is described in docs/magic-edge.md.
 */
const H4 = 14400, DAY = 86400, lookback = 55, trendBars = [20, 60, 120, 250];
export const MAGIC_EDGE = {h4: 320, d1: 330, minH4: 130, minD1: 251, reward: 2, stopAtr: 2, votes: 3};
export const magicEdgeRecord = {years: '2017–2026', trades: 189, win: 46, averageR: .29, losses: 6};

export type MagicEdgeState = 'data' | 'off' | 'wait' | 'go' | 'skip' | 'open' | 'done';
export type MagicEdgeLevels = {signalTime: number; openedAt?: number; entry: number; stop: number; target: number};
export type MagicEdge = {
  state: MagicEdgeState; reason?: string;
  /** How many of the four daily comparisons point up; three are needed. */
  votes: number; trendUp: boolean; trendAbove?: number; trigger: number; levels?: MagicEdgeLevels;
  /** Levels are only an estimate until the signal candle has closed. */
  estimate?: boolean; validUntil?: number; result?: 'target' | 'stop'; lastClosedAt: number;
};
export type MagicEdgeSource = {h4: readonly MagicBar[]; d1: readonly MagicBar[]};
type Chart = {bars: readonly Bar[]; seconds: number; settled?: number; live: boolean};

const plain = ({time, open, high, low, close}: MagicBar): MagicBar => ({time, open, high, low, close});
const brokerDay = (time: number) => Math.floor(brokerTime(time) / DAY);

/** Closed candles by `now`, continued from the open chart so the plan moves on without another download. */
export function magicEdgeBars(source: MagicEdgeSource, now: number, chart?: Chart) {
  const h4 = source.h4.filter(bar => bar.time + H4 <= now).map(plain);
  const d1 = source.d1.filter(bar => bar.time + DAY <= now).map(plain);
  let forming: MagicBar | undefined;
  const last = h4.at(-1);
  if (last && chart && chart.seconds <= H4 && chart.bars.length) {
    const from = last.time + H4;
    let start = chart.bars.length;
    while (start && chart.bars[start - 1].time >= from) start--;
    // The chart must reach back past the last known candle, or its first bucket could be cut.
    const next = start ? aggregate(chart.bars.slice(start).filter(bar => bar.time <= now), H4, 'eightcap') : [];
    next.forEach((bar, i) => {
      const newer = i < next.length - 1;
      if (bar.time + H4 <= now && (!chart.live || newer || bar.time + H4 <= (chart.settled ?? now))) h4.push(plain(bar));
      else if (!newer) forming = plain(bar);
    });
  }
  // A finished daily candle is exactly its H4 candles, so it never has to wait for the feed.
  const lastDay = d1.length ? brokerDay(d1.at(-1)!.time) : Infinity, newest = h4.length ? brokerDay(h4.at(-1)!.time) : 0;
  let days: MagicBar[] = [], day = 0;
  const flush = () => {
    if (days.length && (day < newest || brokerTime(days.at(-1)!.time) % DAY === DAY - H4)) d1.push({time: days[0].time - brokerTime(days[0].time) % DAY, open: days[0].open,
      high: Math.max(...days.map(bar => bar.high)), low: Math.min(...days.map(bar => bar.low)), close: days.at(-1)!.close});
    days = [];
  };
  if (newest > lastDay) for (const bar of h4.slice(-60)) {
    const current = brokerDay(bar.time);
    if (current <= lastDay) continue;
    if (current !== day) { flush(); day = current; }
    days.push(bar);
  }
  flush();
  return {h4, d1, forming};
}

/** The market is closed and every candle up to the last quote is here. A dropped request must not undo that. */
export const tradingStopped = (quote: {status: string; time: number} | null | undefined, minuteTime = 0) =>
  quote?.status === 'closed' && minuteTime <= quote.time && quote.time <= minuteTime + 120;

/** Gold history on this site: H4 from January 2021, D1 from 2015. After this date too few candles means a failed download. */
const historyFrom = Date.UTC(2021, 2, 1) / 1000;
export const magicEdgeTooEarly = (asOf: number) => asOf < historyFrom;

/** True when a newer H4 candle should already exist. */
export function magicEdgeOverdue(lastH4: number, now: number) {
  return now >= lastH4 + 2 * H4 && (paperMissingH4(lastH4, now) > 0 || paperTradingDay(brokerDay(lastH4 + H4)));
}

export function evaluateMagicEdge({h4, d1, forming}: ReturnType<typeof magicEdgeBars>, now: number): MagicEdge | undefined {
  if (h4.length < MAGIC_EDGE.minH4 || d1.length < MAGIC_EDGE.minD1) return;
  const last = h4.length - 1, atr = atrValues(h4), clock = h4.map(bar => brokerTime(bar.time)), dayClock = d1.map(bar => brokerTime(bar.time));
  const highest = (end: number) => { let high = -Infinity; for (let i = end - lookback; i < end; i++) high = Math.max(high, h4[i].high); return high; };
  let di = -1, signal: MagicEdgeLevels | undefined, round: MagicEdgeLevels | undefined, ended: MagicEdge['result'];
  const hit = (bar: MagicBar, levels: MagicEdgeLevels) => bar.low <= levels.stop ? 'stop' as const : bar.high >= levels.target ? 'target' as const : undefined;
  const open = (from: MagicEdgeLevels, bar: MagicBar, range: number): MagicEdgeLevels | undefined => enters(bar.open, from.stop, range)
    ? {...from, openedAt: bar.time, entry: bar.open, target: bar.open + MAGIC_EDGE.reward * (bar.open - from.stop)} : undefined;
  for (let i = lookback; i <= last; i++) {
    const bar = h4[i];
    while (di + 1 < d1.length && dayClock[di + 1] + DAY <= clock[i] + H4) di++;
    if (signal) { round = open(signal, bar, atr[i - 1]); signal = undefined; }
    // Order inside a candle is unknown, so the stop always counts first.
    if (round && hit(bar, round)) round = undefined;
    if (!round && di >= 250 && trendVote(d1, di) >= 2 && Number.isFinite(atr[i]) && bar.close > highest(i)) {
      const stop = bar.close - MAGIC_EDGE.stopAtr * atr[i];
      signal = {signalTime: bar.time, entry: bar.close, stop, target: bar.close + MAGIC_EDGE.reward * (bar.close - stop)};
    }
  }
  if (di < 250) return;
  const votes = trendBars.filter(n => d1[di].close > d1[di - n].close).length, trendUp = trendVote(d1, di) >= 2;
  const trigger = highest(last + 1), base = {votes, trendUp, trigger, lastClosedAt: h4[last].time + H4};
  if (!trendUp) Object.assign(base, {trendAbove: trendBars.map(n => d1[di + 1 - n].close).sort((a, b) => a - b)[MAGIC_EDGE.votes - 1]});
  const stop = (reason: string): MagicEdge => ({...base, state: 'data', reason});
  if (brokerDay(d1[di].time) < expectedD1Day(h4[last].time)) return stop('ยังขาดแท่ง D1 ล่าสุด');
  if (paperMissingH4(h4[last].time, now) > 0) return stop('รอแท่ง H4 ล่าสุด');
  let missing = 0;
  for (let i = last - lookback + 1; i <= last; i++) missing += paperMissingH4(h4[i - 1].time, h4[i].time);
  if (missing > 6) return stop('แท่ง H4 ขาดหลายช่วง');
  if (signal) {
    const entered = forming ? open(signal, forming, atr[last]) : signal;
    if (!entered) return {...base, state: 'skip'};
    ended = forming && hit(forming, entered);
    return ended ? {...base, state: 'done', levels: entered, result: ended}
      : {...base, state: 'go', levels: entered, estimate: !forming, validUntil: forming && forming.time + H4};
  }
  if (round) {
    ended = forming && hit(forming, round);
    return {...base, state: ended ? 'done' : 'open', levels: round, result: ended};
  }
  if (!trendUp) return {...base, state: 'off'};
  const range = MAGIC_EDGE.stopAtr * atr[last];
  return {...base, state: 'wait', estimate: true, levels: {signalTime: h4[last].time, entry: trigger, stop: trigger - range, target: trigger + MAGIC_EDGE.reward * range}};
}

export const magicEdgeGroup = (levels: MagicEdgeLevels) => 'magic-edge-' + levels.signalTime;

/** Real chart objects for a confirmed plan. Replay hides future anchors, so there it is kept as levels. */
export function magicEdgeDrawings(levels: MagicEdgeLevels, lastBarTime: number, seconds: number, replay: boolean,
  scope: Partial<Pick<Drawing, 'scope' | 'chartPeriod'>> = {}, newId: () => string = () => crypto.randomUUID()): Drawing[] {
  const base = () => ({id: newId(), group: magicEdgeGroup(levels), ...scope}), end = lastBarTime + seconds * 28;
  if (!replay) return [{...base(), kind: 'long', style: {width: 1, fillOpacity: .18}, points: [{time: lastBarTime, price: levels.entry},
    {time: end, price: levels.target}, {time: end, price: levels.stop}]}];
  return ([['BUY', levels.entry, '#f3d082'], ['SL', levels.stop, '#ff8a94'], ['TP', levels.target, '#6fd6c0']] as const).map(([name, price, color]) =>
    ({...base(), kind: 'hray', color, text: name + ' ' + price.toFixed(2), points: [{time: lastBarTime, price}], style: {width: 1, line: 'dashed'}}));
}
