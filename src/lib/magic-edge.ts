import {brokerTimeToUtc, type Bar, type Drawing} from './engine.ts';
import type {MagicBar} from './magic-plan.ts';
import {brokerTime, evaluateDualEntryBar, expectedD1Day, paperMissingH4, paperTradingDay} from './paper-trade.ts';

/**
 * XAU/USD H4 Dual-Plan engine (PORT_H4_DUAL from run-phase4-final.mjs):
 * Two independent H4 channels (Breakout N=30 + Pullback EMA20), steered by closed D1 EMA50 / EMA20.
 * - Bull (D1 close > D1 EMA50):
 *   - Breakout slot (0.5R): H4 closes above highest high of prior 30 bars -> Buy, SL 2 ATR, Trail 5 ATR.
 *   - Pullback slot (0.5R): lowest low of 5 bars ending at i < H4 EMA20, H4 closes > EMA20 and > prev high -> Buy, SL 2 ATR, Trail 5 ATR.
 * - Bear confirmed (D1 close < D1 EMA50 and D1 EMA20 < D1 EMA50):
 *   - Breakout slot (0.25R): H4 closes below lowest low of prior 30 bars -> Sell, SL 2 ATR, fixed TP 2R.
 *   - Pullback slot (0.25R): highest high of 5 bars ending at i > H4 EMA20, H4 closes < EMA20 and < prev low -> Sell, SL 2 ATR, fixed TP 2R.
 * - Bear (any D1 close <= D1 EMA50):
 *   - Breakout slot reversal (0.25R): H4 closes above highest high of prior 30 bars -> Buy, SL 2 ATR, Trail 5 ATR.
 * Closed candles only; entries fill at the next H4 open if risk > 0.15 * ATR(14).
 */
const H4 = 14400, DAY = 86400;

export const GOLD_DUAL = {
  breakoutLookback: 30,
  pullbackWindow: 5,
  h4Ema: 20,
  d1EmaFast: 20,
  d1EmaSlow: 50,
  atrPeriod: 14,
  stopAtr: 2,
  trailAtr: 5,
  sellReward: 2,
  minRiskAtr: 0.15,
  minD1Index: 55,
  bullSlotRisk: 0.5,
  bearSlotRisk: 0.25,
  costFlat: 0.5,
  costPct: 0.00015,
  swapLong: 0.06,
  swapShort: 0.01,
} as const;

export const MAGIC_EDGE = {
  h4: 500,
  d1: 330,
  minH4: 50,
  minD1: GOLD_DUAL.minD1Index + 1,
  reward: GOLD_DUAL.sellReward,
  stopAtr: GOLD_DUAL.stopAtr,
  trailAtr: GOLD_DUAL.trailAtr,
  lookback: GOLD_DUAL.breakoutLookback,
};

export const GOLD_SELL_NOTE = 'ฝั่ง Sell 10 ปีราว -1.5R ยังไม่พิสูจน์ว่าทำกำไร';
export const MAGIC_EDGE_MISSING_FORMING_REASON = 'ไม่มีข้อมูลแท่งย่อยของแท่ง H4 รอบนี้ · ยังไม่แสดงราคาเข้า';
export type MagicEdgeOpenFallback = '5m' | '15m';

export function magicEdgeOpenFallbackNote(fallback: MagicEdgeOpenFallback | undefined): string | undefined {
  if (fallback === '5m') return 'นาทีแรกของแท่งหาย ใช้ราคาเปิดจากแท่ง 5 นาทีแทน';
  if (fallback === '15m') return 'นาทีแรกของแท่งหาย ใช้ราคาเปิดจากแท่ง 15 นาทีแทน';
  return undefined;
}

/** Verified self-run backtest record on merged-20261228.json (2017–7 Oct 2026 OOS; Sell -1.5R covers 2017–28 Dec 2026). */
export const magicEdgeRecord = {
  years: '2017–ต.ค. 2026',
  trades: 589,
  win: 32,
  totalR: 91.0,
  averageR: 0.15,
  drawdownR: 12.3,
  oldDrawdownR: 7.7,
  sellTenYearR: -1.5,
  losses: 21,
};

export type MagicEdgeState = 'data' | 'wait' | 'go' | 'open' | 'off' | 'skip' | 'done';
export type GoldRegime = 'bull' | 'bear-confirmed' | 'bear-unconfirmed';
export type GoldPlanSlot = 'breakout' | 'pullback';
export type GoldPlanSide = 'long' | 'short';
export type GoldPlanStatus = 'ready' | 'wait' | 'open';
export type GoldPlanExit =
  | {kind: 'trail'; trailAtr: number; trailStop?: number}
  | {kind: 'tp'; rr: number; target: number};

export type MagicEdgeLevels = {
  signalTime: number;
  openedAt?: number;
  entry: number;
  stop: number;
  target?: number;
  trailAtr?: number;
};

export type MagicEdgePlanOption = {
  id: string;
  role: 'main' | 'alt';
  slot: GoldPlanSlot;
  kind: 'breakout' | 'pullback' | 'reversal';
  label: string;
  side: GoldPlanSide;
  status: GoldPlanStatus;
  /** Levels are estimated until the H4 confirmation bar closes and the next H4 opens. */
  estimate: boolean;
  riskR: number;
  entry: number;
  stop: number;
  initialStop: number;
  exit: GoldPlanExit;
  condition: string;
  invalidation: string;
  invalidationLevel?: number;
  trigger?: number;
  triggerDir?: 'above' | 'below';
  needsD1BearConfirm?: boolean;
  needsPullbackTouch?: boolean;
  signalTime?: number;
  openedAt?: number;
  validUntil?: number;
  sellNote?: string;
};

export type MagicEdgeSystemPosition = {
  id: string;
  slot: GoldPlanSlot;
  kind: 'breakout' | 'pullback' | 'reversal';
  label: string;
  side: GoldPlanSide;
  riskR: number;
  entry: number;
  stop: number;
  initialStop: number;
  exit: GoldPlanExit;
  invalidation: string;
  signalTime: number;
  openedAt: number;
  barsSinceOpen: number;
  sellNote?: string;
};

export type MagicEdgeSlotEvent = {
  slot: GoldPlanSlot;
  kind: 'skip' | 'stop' | 'target';
  side: GoldPlanSide;
  at: number;
};

export type MagicEdge = {
  state: MagicEdgeState;
  reason?: string;
  regime: GoldRegime;
  trendUp: boolean;
  bearConfirmed: boolean;
  d1Close: number;
  d1Ema20: number;
  d1Ema50: number;
  h4Close: number;
  h4Ema20: number;
  h4Atr14: number;
  high30: number;
  low30: number;
  /** Primary trigger kept for display/back-compat; matches the active enterable main plan when waiting. */
  trigger: number;
  trendAbove?: number;
  /** Primary and backup enterable plans (ready first, then wait; undefined when both slots have open system positions). */
  main?: MagicEdgePlanOption;
  alt?: MagicEdgePlanOption;
  /** Enterable plans only (ready / wait). Never includes open system simulated positions. */
  options: MagicEdgePlanOption[];
  /** Open simulated positions tracked by the system rules (separated from enterable plans). */
  systemPositions?: MagicEdgeSystemPosition[];
  /** Shown when both channels have open system positions so no new entry plan can be created yet. */
  nextPlanCondition?: string;
  levels?: MagicEdgeLevels;
  estimate?: boolean;
  validUntil?: number;
  result?: 'target' | 'stop';
  lastEvent?: MagicEdgeSlotEvent;
  lastClosedAt: number;
  /** Present only when the current H4 candle's missing first 1m bar was replaced by a closed 5m or 15m bar. Display-only; never sent to AI. */
  openFallback?: MagicEdgeOpenFallback;
};

export type MagicEdgeSource = {
  h4: readonly MagicBar[];
  d1: readonly MagicBar[];
  fallback5m?: readonly MagicBar[];
  fallback15m?: readonly MagicBar[];
};
export type MagicEdgeFallbackNeed = {
  slotOpen: number;
  fetchNow: readonly MagicEdgeOpenFallback[];
  nextCloseAt?: number;
};
type Chart = {bars: readonly Bar[]; seconds: number; settled?: number; live: boolean};
const M5 = 300, M15 = 900;

const plain = ({time, open, high, low, close}: MagicBar): MagicBar => ({time, open, high, low, close});
const brokerDay = (time: number) => Math.floor(brokerTime(time) / DAY);
const fmt2 = (value: number) => value.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
export type H4Slot = {
  /** H4 candle timestamp on the chart/source (broker slot start in UTC). */
  time: number;
  /** First tradable timestamp of this H4 candle (01:00 broker for the 00:00..04:00 slot; equals `time` otherwise). */
  open: number;
  /** Close timestamp of this H4 candle (`time + H4` on trading days). */
  close: number;
};

/** Next scheduled H4 slot after a closed H4 bar starting at `prevBarTime`.
 *  Preserves broker wall clock across daily 1h breaks, weekends, holidays, and DST transitions. */
export function nextH4Slot(prevBarTime: number): H4Slot {
  const prevBroker = brokerTime(prevBarTime);
  const subOffset = ((prevBroker % H4) + H4) % H4;
  let slotBroker = prevBroker + H4;
  let day = Math.floor(slotBroker / DAY);
  if (!paperTradingDay(day)) {
    while (!paperTradingDay(day)) day++;
    slotBroker = day * DAY + subOffset;
  }
  const time = brokerTimeToUtc(slotBroker);
  const open = subOffset === 0 && slotBroker % DAY === 0
    ? brokerTimeToUtc(slotBroker + 3600)
    : time;
  const close = brokerTimeToUtc(slotBroker + H4);
  return {time, open, close};
}

/** Exponential moving average seeded at values[0], matching engine.mjs `ema`. */
export function emaValues(values: readonly number[] | Float64Array, period: number): Float64Array {
  const n = values.length, out = new Float64Array(n);
  if (!n) return out;
  const k = 2 / (period + 1);
  let v = values[0];
  for (let i = 0; i < n; i++) {
    v += k * (values[i] - v);
    out[i] = v;
  }
  return out;
}

/** Wilder ATR(14) matching engine.mjs `atr` bit-for-bit. */
export function goldAtrValues(bars: readonly MagicBar[], period = GOLD_DUAL.atrPeriod): Float64Array {
  const n = bars.length, out = new Float64Array(n);
  if (!n) return out;
  let v = bars[0].high - bars[0].low;
  for (let i = 0; i < n; i++) {
    const prev = i ? bars[i - 1].close : bars[0].open;
    const tr = Math.max(bars[i].high, prev) - Math.min(bars[i].low, prev);
    v = i < period ? (v * i + tr) / (i + 1) : v + (tr - v) / period;
    out[i] = v;
  }
  return out;
}

/** Rolling highest/lowest of the `period` values ending at index `i` inclusive, matching engine.mjs `roll`. */
export function rollingExtremum(values: readonly number[] | Float64Array, period: number, max: boolean): Float64Array {
  const n = values.length, out = new Float64Array(n).fill(Number.NaN);
  const q: number[] = [];
  let head = 0;
  for (let i = 0; i < n; i++) {
    while (q.length > head && (max ? values[q[q.length - 1]] <= values[i] : values[q[q.length - 1]] >= values[i])) q.pop();
    q.push(i);
    if (q[head] <= i - period) head++;
    if (i >= period - 1) out[i] = values[q[head]];
  }
  return out;
}

/** Closed candles by `now`, continued from timeframe-independent sub-bars so every timeframe yields the same plan. */
export function magicEdgeBars(source: MagicEdgeSource, now: number, chart?: Chart) {
  const closedSourceH4 = new Map<number, MagicBar>();
  for (const bar of source.h4) {
    if (bar.time + H4 <= now) closedSourceH4.set(bar.time, plain(bar));
  }
  const h4 = [...closedSourceH4.values()].sort((a, b) => a.time - b.time);
  const d1 = source.d1.filter(bar => bar.time + DAY <= now).map(plain);

  // Collect strictly closed sub-bars once so Replay never leaks future OHLC and Live respects closed sub-bar bounds.
  const closedSubs: Bar[] = [];
  if (chart && chart.seconds < H4 && chart.bars.length) {
    const byTime = new Map<number, Bar>();
    for (const bar of chart.bars) {
      if (bar.time + chart.seconds <= now) byTime.set(bar.time, bar);
    }
    closedSubs.push(...[...byTime.values()].sort((a, b) => a.time - b.time));
  }
  const newestClosedSub = closedSubs.at(-1)?.time ?? -Infinity;

  // (a) Fill closed H4 bars slot-by-slot from the latest closed H4 bar:
  // prefer a direct closed H4 bar first, else aggregate complete sub-bars for that slot's actual open market hours.
  let missingClosed = false;
  if (h4.length && chart && chart.seconds < H4 && closedSubs.length) {
    for (let guard = 0; guard < 200; guard++) {
      const slot = nextH4Slot(h4.at(-1)!.time);
      if (slot.close > now) break;
      const directClosed = closedSourceH4.get(slot.time);
      if (directClosed) {
        h4.push(directClosed);
        continue;
      }
      if (brokerTime(slot.time) % H4 !== 0) break;
      const duration = slot.close - slot.open;
      if (duration <= 0 || duration % chart.seconds !== 0) break;
      const expectedCount = duration / chart.seconds;
      const settled = !chart.live || newestClosedSub >= slot.close || slot.close <= (chart.settled ?? now);
      if (!settled) break;
      const group = closedSubs.filter(bar => bar.time >= slot.open && bar.time < slot.close);
      const complete = group.length === expectedCount
        && group.every((bar, index) => bar.time === slot.open + index * chart.seconds);
      if (!complete) {
        if (!chart.live || newestClosedSub >= slot.close || now >= nextH4Slot(slot.time).open) {
          missingClosed = true;
        }
        break;
      }
      let high = group[0].high, low = group[0].low;
      for (let i = 1; i < group.length; i++) {
        if (group[i].high > high) high = group[i].high;
        if (group[i].low < low) low = group[i].low;
      }
      h4.push({time: slot.time, open: group[0].open, high, low, close: group.at(-1)!.close});
    }
  }

  // (b) Derive the current H4 slot's open time from the latest closed H4 bar AFTER filling closed slots.
  // (c) Open price must come strictly from a bar starting at that exact open time (direct H4 time/open only, or first sub-bar).
  //     When the first 1m bar is missing, a closed 5m (else 15m) bar starting at that exact open time and covering the full gap may substitute.
  const latestClosed = h4.at(-1);
  let forming: MagicBar | undefined;
  let missingForming = false;
  let openFallback: MagicEdgeOpenFallback | undefined;
  if (latestClosed && chart) {
    const currentSlot = nextH4Slot(latestClosed.time);
    const waitingLiveSettle = chart.live && now >= currentSlot.close
      && chart.settled !== undefined && chart.settled < currentSlot.close
      && newestClosedSub < currentSlot.close;
    const inCurrentWindow = now >= currentSlot.open && (now < currentSlot.close || waitingLiveSettle);
    if (inCurrentWindow) {
      const matchDirect = (bar: {time: number}) => bar.time === currentSlot.time || bar.time === currentSlot.open;
      const directOpen = source.h4.find(matchDirect);
      const chartOpen = chart.seconds === H4 ? chart.bars.find(matchDirect) : undefined;
      const currentClosedSubs = chart.seconds < H4
        ? closedSubs.filter(bar => bar.time >= currentSlot.open && bar.time < currentSlot.close)
        : [];
      const firstClosedSub = currentClosedSubs[0]?.time === currentSlot.open ? currentClosedSubs[0] : undefined;
      const firstLiveSub = !firstClosedSub && chart.live && chart.seconds < H4
        ? chart.bars.find(bar => bar.time === currentSlot.open && bar.time <= now)
        : undefined;
      const openSource = directOpen ?? chartOpen ?? firstClosedSub ?? firstLiveSub;
      let fallbackBar: MagicBar | undefined;
      if (!openSource && chart.seconds === 60) {
        const pickFallback = (bars: readonly MagicBar[] | undefined, sec: number): MagicBar | undefined => {
          if (!bars?.length) return undefined;
          const bar = bars.find(item => item.time === currentSlot.open);
          if (!bar) return undefined;
          if (!Number.isFinite(bar.open) || !Number.isFinite(bar.high) || !Number.isFinite(bar.low) || !Number.isFinite(bar.close)
            || bar.high < Math.max(bar.open, bar.close) || bar.low > Math.min(bar.open, bar.close)) return undefined;
          const fbClose = currentSlot.open + sec;
          if (fbClose > now) return undefined;
          const covered = currentClosedSubs.length > 0
            ? currentClosedSubs[0].time <= fbClose
            : now < fbClose + chart.seconds;
          return covered ? bar : undefined;
        };
        const bar5m = pickFallback(source.fallback5m, M5);
        if (bar5m) {
          fallbackBar = bar5m;
          openFallback = '5m';
        } else {
          const bar15m = pickFallback(source.fallback15m, M15);
          if (bar15m) {
            fallbackBar = bar15m;
            openFallback = '15m';
          }
        }
      }
      if (openSource) {
        const open = openSource.open;
        if (currentClosedSubs.length) {
          let high = open, low = open;
          for (const bar of currentClosedSubs) {
            if (bar.high > high) high = bar.high;
            if (bar.low < low) low = bar.low;
          }
          forming = {time: currentSlot.time, open, high, low, close: currentClosedSubs.at(-1)!.close};
        } else {
          // Direct H4 or in-progress Live first sub-bar supplies ONLY time and open (never future HLC).
          forming = {time: currentSlot.time, open, high: open, low: open, close: open};
        }
      } else if (fallbackBar && openFallback) {
        const fbSec = openFallback === '5m' ? M5 : M15;
        const fbClose = currentSlot.open + fbSec;
        let high = fallbackBar.high;
        let low = fallbackBar.low;
        for (const bar of currentClosedSubs) {
          if (bar.high > high) high = bar.high;
          if (bar.low < low) low = bar.low;
        }
        const lastSub = currentClosedSubs.at(-1);
        const close = lastSub && lastSub.time + chart.seconds >= fbClose ? lastSub.close : fallbackBar.close;
        forming = {time: currentSlot.time, open: fallbackBar.open, high, low, close};
      } else if (now > currentSlot.open) {
        const hasLaterBarInSlot = chart.seconds < H4
          && chart.bars.some(bar => bar.time > currentSlot.open && bar.time < currentSlot.close && bar.time <= now);
        if (!chart.live) {
          missingForming = chart.seconds >= H4 || hasLaterBarInSlot || now >= currentSlot.open + chart.seconds;
        } else {
          missingForming = chart.seconds > H4 || hasLaterBarInSlot
            || (chart.settled !== undefined && chart.settled >= currentSlot.open + chart.seconds);
        }
      }
    } else if (now >= currentSlot.close && !waitingLiveSettle) {
      missingForming = true;
    }
  }
  // A finished daily candle is exactly its H4 candles, so it never has to wait for the feed.
  const lastDay = d1.length ? brokerDay(d1.at(-1)!.time) : Infinity, newest = h4.length ? brokerDay(h4.at(-1)!.time) : 0;
  let days: MagicBar[] = [], day = 0;
  const flush = () => {
    if (days.length && (day < newest || brokerTime(days.at(-1)!.time) % DAY === DAY - H4)) d1.push({
      time: days[0].time - brokerTime(days[0].time) % DAY,
      open: days[0].open,
      high: Math.max(...days.map(bar => bar.high)),
      low: Math.min(...days.map(bar => bar.low)),
      close: days.at(-1)!.close,
    });
    days = [];
  };
  if (newest > lastDay) for (const bar of h4.slice(-60)) {
    const current = brokerDay(bar.time);
    if (current <= lastDay) continue;
    if (current !== day) { flush(); day = current; }
    days.push(bar);
  }
  flush();
  return {
    h4,
    d1,
    forming,
    ...(missingForming ? {missingForming: true} : {}),
    ...(missingClosed ? {missingClosed: true} : {}),
    ...(openFallback ? {openFallback} : {}),
  };
}

/**
 * Reports whether the current H4 candle is missing its first 1m bar and which fallback timeframes (5m / 15m)
 * can validly cover the missing gap now or when they close next. Returns undefined whenever 1m is complete.
 */
export function magicEdgeFallbackNeed(
  known: Pick<ReturnType<typeof magicEdgeBars>, 'h4' | 'missingForming' | 'openFallback'>,
  now: number,
  chart?: Chart,
): MagicEdgeFallbackNeed | undefined {
  if (!known.missingForming || known.openFallback || !chart || chart.seconds !== 60) return undefined;
  const latestClosed = known.h4.at(-1);
  if (!latestClosed) return undefined;
  const currentSlot = nextH4Slot(latestClosed.time);
  const closedSubs = chart.bars
    .filter(bar => bar.time + chart.seconds <= now)
    .sort((a, b) => a.time - b.time);
  const newestClosedSub = closedSubs.at(-1)?.time ?? -Infinity;
  const waitingLiveSettle = chart.live && now >= currentSlot.close
    && chart.settled !== undefined && chart.settled < currentSlot.close
    && newestClosedSub < currentSlot.close;
  const inCurrentWindow = now >= currentSlot.open && (now < currentSlot.close || waitingLiveSettle);
  if (!inCurrentWindow) return undefined;
  const currentClosedSubs = closedSubs.filter(bar => bar.time >= currentSlot.open && bar.time < currentSlot.close);
  const firstSubTime = currentClosedSubs[0]?.time;
  const fetchNow: MagicEdgeOpenFallback[] = [];
  let nextCloseAt: number | undefined;
  for (const [tf, sec] of [['5m', M5], ['15m', M15]] as const) {
    const fbClose = currentSlot.open + sec;
    const canCover = firstSubTime !== undefined
      ? firstSubTime <= fbClose
      : now < fbClose + chart.seconds;
    if (!canCover) continue;
    if (fbClose <= now) fetchNow.push(tf);
    else nextCloseAt = nextCloseAt === undefined ? fbClose : Math.min(nextCloseAt, fbClose);
  }
  if (!fetchNow.length && nextCloseAt === undefined) return undefined;
  return {slotOpen: currentSlot.open, fetchNow, ...(nextCloseAt !== undefined ? {nextCloseAt} : {})};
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

// --- Core pure signal + position engine shared by live evaluation and parity backtest ---

type SlotSignal = {
  slot: GoldPlanSlot;
  kind: 'breakout' | 'pullback' | 'reversal';
  side: 1 | -1;
  signalIndex: number;
  signalTime: number;
  signalClose: number;
  stop: number;
  atr: number;
  riskR: number;
  exit: {kind: 'trail'; trailAtr: number} | {kind: 'tp'; rr: number};
};

type OpenPosition = {
  slot: GoldPlanSlot;
  kind: 'breakout' | 'pullback' | 'reversal';
  side: 1 | -1;
  signalIndex: number;
  signalTime: number;
  openedIndex: number;
  openedAt: number;
  entry: number;
  initialStop: number;
  stop: number;
  risk: number;
  best: number;
  riskR: number;
  target?: number;
  trailAtr?: number;
};

export type GoldDualTrade = {
  slot: GoldPlanSlot;
  kind: 'breakout' | 'pullback' | 'reversal';
  side: 1 | -1;
  signalIndex: number;
  signalTime: number;
  entryTime: number;
  exitTime: number;
  entry: number;
  initialStop: number;
  exitStop: number;
  exitPrice: number;
  risk: number;
  riskR: number;
  grossR: number;
  costR: number;
  netR: number;
  weightedR: number;
  reason: 'stop' | 'tp' | 'end';
};

type PreparedDual = {
  h4: readonly MagicBar[];
  d1: readonly MagicBar[];
  h4Clock: Float64Array;
  d1Clock: Float64Array;
  h4ToD1: Int32Array;
  d1Ema20: Float64Array;
  d1Ema50: Float64Array;
  h4Ema20: Float64Array;
  h4Atr: Float64Array;
  h4H30: Float64Array;
  h4L30: Float64Array;
  h4L5: Float64Array;
  h4H5: Float64Array;
};

function prepareDual(h4: readonly MagicBar[], d1: readonly MagicBar[], clockMode: 'utc' | 'broker' = 'utc'): PreparedDual {
  const toClock = clockMode === 'broker' ? (t: number) => t : brokerTime;
  const h4Clock = Float64Array.from(h4, bar => toClock(bar.time));
  const d1Clock = Float64Array.from(d1, bar => toClock(bar.time));
  const h4ToD1 = new Int32Array(h4.length);
  let di = -1;
  for (let i = 0; i < h4.length; i++) {
    const closedAt = h4Clock[i] + H4;
    while (di + 1 < d1.length && d1Clock[di + 1] + DAY <= closedAt) di++;
    h4ToD1[i] = di;
  }
  const d1Close = Float64Array.from(d1, bar => bar.close);
  const h4Close = Float64Array.from(h4, bar => bar.close);
  const h4High = Float64Array.from(h4, bar => bar.high);
  const h4Low = Float64Array.from(h4, bar => bar.low);
  return {
    h4, d1, h4Clock, d1Clock, h4ToD1,
    d1Ema20: emaValues(d1Close, GOLD_DUAL.d1EmaFast),
    d1Ema50: emaValues(d1Close, GOLD_DUAL.d1EmaSlow),
    h4Ema20: emaValues(h4Close, GOLD_DUAL.h4Ema),
    h4Atr: goldAtrValues(h4, GOLD_DUAL.atrPeriod),
    h4H30: rollingExtremum(h4High, GOLD_DUAL.breakoutLookback, true),
    h4L30: rollingExtremum(h4Low, GOLD_DUAL.breakoutLookback, false),
    h4L5: rollingExtremum(h4Low, GOLD_DUAL.pullbackWindow, false),
    h4H5: rollingExtremum(h4High, GOLD_DUAL.pullbackWindow, true),
  };
}

function regimeAt(prep: PreparedDual, di: number): {reg: 0 | 1 | -1; bearConf: boolean} {
  if (di < GOLD_DUAL.minD1Index || di >= prep.d1.length) return {reg: 0, bearConf: false};
  const close = prep.d1[di].close, e20 = prep.d1Ema20[di], e50 = prep.d1Ema50[di];
  if (close > e50) return {reg: 1, bearConf: false};
  return {reg: -1, bearConf: close < e50 && e20 < e50};
}

/** Exact sigM1 (breakout slot, scaled by 0.5 for PORT_H4_DUAL) and sigM2 (pullback slot, scaled by 0.5). */
function slotSignalAt(prep: PreparedDual, slot: GoldPlanSlot, i: number): SlotSignal | null {
  if (i < GOLD_DUAL.breakoutLookback) return null;
  const di = prep.h4ToD1[i];
  const {reg, bearConf} = regimeAt(prep, di);
  if (reg === 0) return null;
  const bar = prep.h4[i], atr = prep.h4Atr[i];
  if (!Number.isFinite(atr) || !(atr > 0)) return null;

  if (slot === 'breakout') {
    const h30Prev = prep.h4H30[i - 1], l30Prev = prep.h4L30[i - 1];
    if (reg === 1 && bar.close > h30Prev) {
      return {
        slot, kind: 'breakout', side: 1, signalIndex: i, signalTime: bar.time, signalClose: bar.close,
        stop: bar.close - GOLD_DUAL.stopAtr * atr, atr, riskR: GOLD_DUAL.bullSlotRisk,
        exit: {kind: 'trail', trailAtr: GOLD_DUAL.trailAtr},
      };
    }
    if (reg === -1) {
      if (bearConf && bar.close < l30Prev) {
        return {
          slot, kind: 'breakout', side: -1, signalIndex: i, signalTime: bar.time, signalClose: bar.close,
          stop: bar.close + GOLD_DUAL.stopAtr * atr, atr, riskR: GOLD_DUAL.bearSlotRisk,
          exit: {kind: 'tp', rr: GOLD_DUAL.sellReward},
        };
      }
      if (bar.close > h30Prev) {
        return {
          slot, kind: 'reversal', side: 1, signalIndex: i, signalTime: bar.time, signalClose: bar.close,
          stop: bar.close - GOLD_DUAL.stopAtr * atr, atr, riskR: GOLD_DUAL.bearSlotRisk,
          exit: {kind: 'trail', trailAtr: GOLD_DUAL.trailAtr},
        };
      }
    }
    return null;
  }

  // Pullback slot (sigM2)
  const e20 = prep.h4Ema20[i];
  if (reg === 1 && prep.h4L5[i] < e20 && bar.close > e20 && bar.close > prep.h4[i - 1].high) {
    return {
      slot, kind: 'pullback', side: 1, signalIndex: i, signalTime: bar.time, signalClose: bar.close,
      stop: bar.close - GOLD_DUAL.stopAtr * atr, atr, riskR: GOLD_DUAL.bullSlotRisk,
      exit: {kind: 'trail', trailAtr: GOLD_DUAL.trailAtr},
    };
  }
  if (reg === -1 && bearConf && prep.h4H5[i] > e20 && bar.close < e20 && bar.close < prep.h4[i - 1].low) {
    return {
      slot, kind: 'pullback', side: -1, signalIndex: i, signalTime: bar.time, signalClose: bar.close,
      stop: bar.close + GOLD_DUAL.stopAtr * atr, atr, riskR: GOLD_DUAL.bearSlotRisk,
      exit: {kind: 'tp', rr: GOLD_DUAL.sellReward},
    };
  }
  return null;
}

function tryOpenPosition(sig: SlotSignal, bar: MagicBar, index: number): OpenPosition | null {
  const entry = bar.open;
  const risk = sig.side * (entry - sig.stop);
  if (!(risk > GOLD_DUAL.minRiskAtr * sig.atr)) return null;
  return {
    slot: sig.slot,
    kind: sig.kind,
    side: sig.side,
    signalIndex: sig.signalIndex,
    signalTime: sig.signalTime,
    openedIndex: index,
    openedAt: bar.time,
    entry,
    initialStop: sig.stop,
    stop: sig.stop,
    risk,
    best: entry,
    riskR: sig.riskR,
    target: sig.exit.kind === 'tp' ? entry + sig.side * sig.exit.rr * risk : undefined,
    trailAtr: sig.exit.kind === 'trail' ? sig.exit.trailAtr : undefined,
  };
}

function checkExitOnBar(pos: OpenPosition, bar: MagicBar, isEntryBar: boolean): {reason: 'stop' | 'tp'; price: number} | null {
  if (pos.side > 0 ? bar.low <= pos.stop : bar.high >= pos.stop) {
    const gapThrough = pos.side * (bar.open - pos.stop) < 0 && !isEntryBar;
    return {reason: 'stop', price: gapThrough ? bar.open : pos.stop};
  }
  if (pos.target !== undefined) {
    const favorable = pos.side > 0 ? bar.high : bar.low;
    if (pos.side * (favorable - pos.target) >= 0) return {reason: 'tp', price: pos.target};
  }
  return null;
}

function updateTrailAfterBar(pos: OpenPosition, bar: MagicBar, atr: number) {
  pos.best = pos.side > 0 ? Math.max(pos.best, bar.high) : Math.min(pos.best, bar.low);
  if (pos.trailAtr !== undefined && Number.isFinite(atr)) {
    const candidate = pos.best - pos.side * pos.trailAtr * atr;
    pos.stop = pos.side > 0 ? Math.max(pos.stop, candidate) : Math.min(pos.stop, candidate);
  }
}

function tradeCostR(entry: number, side: 1 | -1, risk: number, openClock: number, closeClock: number): number {
  const nights = Math.max(0, Math.floor(closeClock / DAY) - Math.floor(openClock / DAY));
  const spread = Math.max(GOLD_DUAL.costFlat, GOLD_DUAL.costPct * entry);
  const swap = entry * (side > 0 ? GOLD_DUAL.swapLong : GOLD_DUAL.swapShort) * nights / 365;
  return (spread + swap) / risk;
}

/**
 * Pure backtest runner using the exact same signal and exit logic as `evaluateMagicEdge`.
 * Matches `run-phase4-final.mjs` (`sigM1`, `sigM2`, `runFlex`, `PORT_H4_DUAL`) trade-for-trade.
 */
export function backtestGoldDual(
  h4: readonly MagicBar[],
  d1: readonly MagicBar[],
  options: {from: number; to: number; clock?: 'utc' | 'broker'; minStartIndex?: number},
): {breakout: GoldDualTrade[]; pullback: GoldDualTrade[]; all: GoldDualTrade[]} {
  const prep = prepareDual(h4, d1, options.clock ?? 'utc');
  const minStart = options.minStartIndex ?? 300;
  let first = 0;
  {
    let hi = h4.length;
    while (first < hi) {
      const mid = (first + hi) >> 1;
      if (prep.h4Clock[mid] + H4 >= options.from) hi = mid;
      else first = mid + 1;
    }
  }
  const start = Math.max(first, minStart);

  const runSlot = (slot: GoldPlanSlot): GoldDualTrade[] => {
    const trades: GoldDualTrade[] = [];
    for (let i = start; i < h4.length - 1 && prep.h4Clock[i] + H4 < options.to; i++) {
      const sig = slotSignalAt(prep, slot, i);
      if (!sig) continue;
      const j0 = i + 1;
      if (j0 >= h4.length) break;
      const pos = tryOpenPosition(sig, h4[j0], j0);
      if (!pos) continue;
      let j = j0, reason: 'stop' | 'tp' | 'end' = 'end', exitPrice = h4[h4.length - 1].close;
      for (; j < h4.length; j++) {
        const hit = checkExitOnBar(pos, h4[j], j === j0);
        if (hit) { reason = hit.reason; exitPrice = hit.price; break; }
        updateTrailAfterBar(pos, h4[j], prep.h4Atr[j]);
      }
      if (j >= h4.length) { j = h4.length - 1; exitPrice = h4[j].close; }
      const grossR = pos.side * (exitPrice - pos.entry) / pos.risk;
      const costR = tradeCostR(pos.entry, pos.side, pos.risk, prep.h4Clock[j0], prep.h4Clock[j]);
      const netR = grossR - costR;
      trades.push({
        slot, kind: pos.kind, side: pos.side, signalIndex: i, signalTime: sig.signalTime,
        entryTime: h4[j0].time, exitTime: h4[j].time, entry: pos.entry,
        initialStop: pos.initialStop, exitStop: pos.stop, exitPrice,
        risk: pos.risk, riskR: pos.riskR, grossR, costR, netR, weightedR: netR * pos.riskR, reason,
      });
      // Next signal evaluation starts at the exit bar's close, matching runFlex (`i = j - 1`).
      i = j - 1;
    }
    return trades;
  };

  const breakout = runSlot('breakout');
  const pullback = runSlot('pullback');
  const all = [...breakout, ...pullback].sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
  return {breakout, pullback, all};
}

// --- Live / Replay plan evaluation ---

type SlotLiveState = {
  pending: SlotSignal | null;
  open: OpenPosition | null;
  lastEvent?: MagicEdgeSlotEvent;
};

function simulateSlotLive(prep: PreparedDual, slot: GoldPlanSlot): SlotLiveState {
  let pending: SlotSignal | null = null;
  let open: OpenPosition | null = null;
  let lastEvent: MagicEdgeSlotEvent | undefined;
  const last = prep.h4.length - 1;

  for (let i = GOLD_DUAL.breakoutLookback; i <= last; i++) {
    const bar = prep.h4[i];
    if (pending) {
      const opened = tryOpenPosition(pending, bar, i);
      if (opened) open = opened;
      else lastEvent = {slot, kind: 'skip', side: pending.side > 0 ? 'long' : 'short', at: bar.time};
      pending = null;
    }
    if (open) {
      const hit = checkExitOnBar(open, bar, open.openedIndex === i);
      if (hit) {
        lastEvent = {slot, kind: hit.reason === 'tp' ? 'target' : 'stop', side: open.side > 0 ? 'long' : 'short', at: bar.time};
        open = null;
      } else {
        updateTrailAfterBar(open, bar, prep.h4Atr[i]);
      }
    }
    if (!open) {
      const sig = slotSignalAt(prep, slot, i);
      if (sig) pending = sig;
    }
  }
  return {pending, open, lastEvent};
}

function optionLabel(kind: MagicEdgePlanOption['kind'], side: GoldPlanSide): string {
  if (kind === 'reversal') return 'กลับตัว Buy (เบรก 30 แท่ง)';
  if (kind === 'breakout') return side === 'long' ? 'เบรก 30 แท่ง Buy' : 'เบรกหลุด 30 แท่ง Sell';
  return side === 'long' ? 'ย่อ EMA20 Buy' : 'เด้ง EMA20 Sell';
}

function fromSystemPosition(pos: OpenPosition, barsSinceOpen: number): MagicEdgeSystemPosition {
  const side: GoldPlanSide = pos.side > 0 ? 'long' : 'short';
  const exit: GoldPlanExit = pos.target !== undefined
    ? {kind: 'tp', rr: GOLD_DUAL.sellReward, target: pos.target}
    : {kind: 'trail', trailAtr: pos.trailAtr ?? GOLD_DUAL.trailAtr, trailStop: pos.stop};
  return {
    id: `${pos.slot}-${pos.kind}-${side}`,
    slot: pos.slot,
    kind: pos.kind,
    label: optionLabel(pos.kind, side),
    side,
    riskR: pos.riskR,
    entry: pos.entry,
    stop: pos.stop,
    initialStop: pos.initialStop,
    exit,
    invalidation: exit.kind === 'trail'
      ? `ปิดเมื่อชน SL/Trail ที่ ${fmt2(pos.stop)} (SL ตั้งต้น ${fmt2(pos.initialStop)})`
      : `ปิดเมื่อชน SL ที่ ${fmt2(pos.stop)} หรือถึง TP 2R ที่ ${fmt2(exit.target)}`,
    signalTime: pos.signalTime,
    openedAt: pos.openedAt,
    barsSinceOpen,
    ...(side === 'short' ? {sellNote: GOLD_SELL_NOTE} : {}),
  };
}

function fromReadySignal(
  sig: SlotSignal,
  forming: MagicBar | undefined,
  role: 'main' | 'alt',
): {option?: MagicEdgePlanOption; event?: MagicEdgeSlotEvent} {
  const side: GoldPlanSide = sig.side > 0 ? 'long' : 'short';
  if (forming) {
    const checked = evaluateDualEntryBar({
      side,
      stop: sig.stop,
      atr: sig.atr,
      exitKind: sig.exit.kind,
      rr: sig.exit.kind === 'tp' ? sig.exit.rr : undefined,
    }, forming);
    if (checked.status !== 'open') {
      return {event: {slot: sig.slot, kind: checked.status === 'tp' ? 'target' : checked.status, side, at: forming.time}};
    }
    const exit: GoldPlanExit = checked.target !== undefined
      ? {kind: 'tp', rr: GOLD_DUAL.sellReward, target: checked.target}
      : {kind: 'trail', trailAtr: sig.exit.kind === 'trail' ? sig.exit.trailAtr : GOLD_DUAL.trailAtr, trailStop: checked.stop};
    return {
      option: {
        id: `${sig.kind}-${side}`,
        role,
        slot: sig.slot,
        kind: sig.kind,
        label: optionLabel(sig.kind, side),
        side,
        status: 'ready',
        estimate: false,
        riskR: sig.riskR,
        entry: checked.entry,
        stop: checked.stop,
        initialStop: checked.stop,
        exit,
        condition: `H4 ปิดยืนยันแล้ว · เข้า ${side === 'long' ? 'Buy' : 'Sell'} แท่งเปิดรอบนี้`,
        invalidation: `ชน SL ที่ ${fmt2(checked.stop)} · หมดแท่งนี้ไม่ไล่ราคา`,
        invalidationLevel: checked.stop,
        signalTime: sig.signalTime,
        openedAt: forming.time,
        validUntil: forming.time + H4,
        ...(side === 'short' ? {sellNote: GOLD_SELL_NOTE} : {}),
      },
    };
  }
  const risk = sig.side * (sig.signalClose - sig.stop);
  const exit: GoldPlanExit = sig.exit.kind === 'tp'
    ? {kind: 'tp', rr: sig.exit.rr, target: sig.signalClose + sig.side * sig.exit.rr * risk}
    : {kind: 'trail', trailAtr: sig.exit.trailAtr, trailStop: sig.stop};
  return {
    option: {
      id: `${sig.kind}-${side}`,
      role,
      slot: sig.slot,
      kind: sig.kind,
      label: optionLabel(sig.kind, side),
      side,
      status: 'ready',
      estimate: true,
      riskR: sig.riskR,
      entry: sig.signalClose,
      stop: sig.stop,
      initialStop: sig.stop,
      exit,
      condition: `H4 ปิดยืนยันแล้ว · รอเข้า ${side === 'long' ? 'Buy' : 'Sell'} ตอนแท่ง H4 ถัดไปเปิด`,
      invalidation: `ถ้าแท่งเปิดชิด SL (${fmt2(sig.stop)}) เกิน 0.15 ATR ให้ข้ามไม้นี้`,
      invalidationLevel: sig.stop,
      signalTime: sig.signalTime,
      ...(side === 'short' ? {sellNote: GOLD_SELL_NOTE} : {}),
    },
  };
}

export function evaluateMagicEdge(
  {h4, d1, forming, missingForming, missingClosed, openFallback}: ReturnType<typeof magicEdgeBars>,
  now: number,
  options?: {clock?: 'utc' | 'broker'},
): MagicEdge | undefined {
  if (h4.length < MAGIC_EDGE.minH4 || d1.length < MAGIC_EDGE.minD1) return;
  const prep = prepareDual(h4, d1, options?.clock ?? 'utc');
  const last = h4.length - 1, di = prep.h4ToD1[last];
  if (di < GOLD_DUAL.minD1Index) return;

  const {reg, bearConf} = regimeAt(prep, di);
  const regime: GoldRegime = reg === 1 ? 'bull' : bearConf ? 'bear-confirmed' : 'bear-unconfirmed';
  const trendUp = reg === 1;
  const d1Close = d1[di].close, d1Ema20 = prep.d1Ema20[di], d1Ema50 = prep.d1Ema50[di];
  const lastBar = h4[last], h4Close = lastBar.close, h4Ema20 = prep.h4Ema20[last], h4Atr14 = prep.h4Atr[last];
  const high30 = prep.h4H30[last], low30 = prep.h4L30[last];
  const lastClosedAt = lastBar.time + H4;
  const baseFields = {
    regime, trendUp, bearConfirmed: bearConf,
    d1Close, d1Ema20, d1Ema50, h4Close, h4Ema20, h4Atr14, high30, low30,
    trigger: high30,
    ...(trendUp ? {} : {trendAbove: d1Ema50}),
    lastClosedAt,
  };

  const dataStop = (reason: string): MagicEdge => ({...baseFields, state: 'data', reason, options: []});
  if (brokerDay(d1[di].time) < expectedD1Day(lastBar.time)) return dataStop('ยังขาดแท่ง D1 ล่าสุด');
  if (missingClosed || paperMissingH4(lastBar.time, now) > 0) return dataStop('รอแท่ง H4 ล่าสุด');
  let missing = 0;
  for (let i = last - GOLD_DUAL.breakoutLookback + 1; i <= last; i++) missing += paperMissingH4(h4[i - 1].time, h4[i].time);
  if (missing > 6) return dataStop('แท่ง H4 ขาดหลายช่วง');
  if (![d1Close, d1Ema20, d1Ema50, h4Close, h4Ema20, h4Atr14, high30, low30].every(Number.isFinite) || !(h4Atr14 > 0)) {
    return dataStop('ข้อมูลราคาหรือ ATR ไม่สมบูรณ์');
  }

  // Simulate both independent channels across closed H4 candles.
  const slots: Record<GoldPlanSlot, SlotLiveState> = {
    breakout: simulateSlotLive(prep, 'breakout'),
    pullback: simulateSlotLive(prep, 'pullback'),
  };

  // Never guess an entry price or active position outcome when the current H4 candle has opened without sub-bar data.
  if (missingForming && (slots.breakout.pending || slots.pullback.pending || slots.breakout.open || slots.pullback.open)) {
    return dataStop(MAGIC_EDGE_MISSING_FORMING_REASON);
  }

  // Resolve forming candle for ready signals and open system simulated positions separately.
  const readyBySlot: Partial<Record<GoldPlanSlot, MagicEdgePlanOption>> = {};
  const openBySlot: Partial<Record<GoldPlanSlot, MagicEdgeSystemPosition>> = {};
  let latestEvent: MagicEdgeSlotEvent | undefined = slots.breakout.lastEvent;
  if (slots.pullback.lastEvent && (!latestEvent || slots.pullback.lastEvent.at > latestEvent.at)) {
    latestEvent = slots.pullback.lastEvent;
  }

  for (const slot of ['breakout', 'pullback'] as const) {
    const st = slots[slot];
    if (st.pending) {
      const resolved = fromReadySignal(st.pending, forming, 'main');
      if (resolved.option) readyBySlot[slot] = resolved.option;
      else if (resolved.event) latestEvent = resolved.event;
    } else if (st.open) {
      if (forming) {
        const hit = checkExitOnBar(st.open, forming, false);
        if (hit) {
          latestEvent = {slot, kind: hit.reason === 'tp' ? 'target' : 'stop', side: st.open.side > 0 ? 'long' : 'short', at: forming.time};
          continue;
        }
      }
      openBySlot[slot] = fromSystemPosition(st.open, last - st.open.openedIndex + 1);
    }
  }

  // Last 4 closed H4 bars determine whether the 5-bar pullback touch condition is already satisfied on the next bar.
  let minLow4 = Infinity, maxHigh4 = -Infinity;
  for (let i = Math.max(0, last - 3); i <= last; i++) {
    minLow4 = Math.min(minLow4, h4[i].low);
    maxHigh4 = Math.max(maxHigh4, h4[i].high);
  }
  const refPrice = forming?.close ?? h4Close;
  const slDist = GOLD_DUAL.stopAtr * h4Atr14;

  // Helpers to build waiting plans with explicit estimated prices (never inventing fixed TP for Trail).
  const waitBreakoutBuy = (reversal: boolean): MagicEdgePlanOption => ({
    id: reversal ? 'reversal-long' : 'breakout-long',
    role: 'main',
    slot: 'breakout',
    kind: reversal ? 'reversal' : 'breakout',
    label: optionLabel(reversal ? 'reversal' : 'breakout', 'long'),
    side: 'long',
    status: 'wait',
    estimate: true,
    riskR: reversal ? GOLD_DUAL.bearSlotRisk : GOLD_DUAL.bullSlotRisk,
    entry: high30,
    stop: high30 - slDist,
    initialStop: high30 - slDist,
    exit: {kind: 'trail', trailAtr: GOLD_DUAL.trailAtr},
    trigger: high30,
    triggerDir: 'above',
    condition: reversal
      ? `รอ H4 ปิดเหนือ High 30 แท่ง (${fmt2(high30)}) เพื่อเข้า Buy กลับตัว (0.25R) ตอนเปิดแท่งถัดไป`
      : `D1 ขาขึ้นอยู่แล้ว · รอ H4 ปิดเหนือ High 30 แท่ง (${fmt2(high30)}) แล้วเข้า Buy ตอนเปิดแท่งถัดไป`,
    invalidation: reversal
      ? `H4 ปิดหลุด Low 30 แท่ง (${fmt2(low30)}) หรือแท่งเปิดชิด SL เกิน 0.15 ATR`
      : `D1 ปิดไม่เหนือ EMA50 (${fmt2(d1Ema50)}) หรือแท่งเปิดชิด SL เกิน 0.15 ATR`,
    invalidationLevel: reversal ? low30 : d1Ema50,
    signalTime: lastBar.time,
  });

  const waitPullbackBuy = (): MagicEdgePlanOption => {
    const trig = Math.max(h4Ema20, lastBar.high);
    const dipped = minLow4 < h4Ema20 || (forming ? forming.low < h4Ema20 : false);
    return {
      id: 'pullback-long',
      role: 'main',
      slot: 'pullback',
      kind: 'pullback',
      label: optionLabel('pullback', 'long'),
      side: 'long',
      status: 'wait',
      estimate: true,
      riskR: GOLD_DUAL.bullSlotRisk,
      entry: trig,
      stop: trig - slDist,
      initialStop: trig - slDist,
      exit: {kind: 'trail', trailAtr: GOLD_DUAL.trailAtr},
      trigger: trig,
      triggerDir: 'above',
      needsPullbackTouch: !dipped,
      condition: dipped
        ? `ราคาเคยย่อใต้ EMA20 (${fmt2(h4Ema20)}) แล้ว · รอ H4 ปิดเหนือ ${fmt2(trig)} เพื่อเข้า Buy`
        : `รอ H4 ย่อแตะใต้ EMA20 (${fmt2(h4Ema20)}) แล้วปิดคืนเหนือทั้ง EMA20 และ High แท่งก่อน (${fmt2(trig)})`,
      invalidation: `D1 ปิดไม่เหนือ EMA50 (${fmt2(d1Ema50)}) หรือแท่งเปิดชิด SL เกิน 0.15 ATR`,
      invalidationLevel: d1Ema50,
      signalTime: lastBar.time,
    };
  };

  const waitBreakoutSell = (needsD1Bear: boolean): MagicEdgePlanOption => ({
    id: needsD1Bear ? 'breakout-short-wait-d1' : 'breakout-short',
    role: 'main',
    slot: 'breakout',
    kind: 'breakout',
    label: optionLabel('breakout', 'short'),
    side: 'short',
    status: 'wait',
    estimate: true,
    riskR: GOLD_DUAL.bearSlotRisk,
    entry: low30,
    stop: low30 + slDist,
    initialStop: low30 + slDist,
    exit: {kind: 'tp', rr: GOLD_DUAL.sellReward, target: low30 - GOLD_DUAL.sellReward * slDist},
    trigger: low30,
    triggerDir: 'below',
    needsD1BearConfirm: needsD1Bear || undefined,
    condition: needsD1Bear
      ? `รอ D1 ยืนยันขาลง (EMA20 < EMA50 และปิดใต้ ${fmt2(d1Ema50)}) พร้อม H4 ปิดใต้ Low 30 แท่ง (${fmt2(low30)})`
      : `D1 ขาลงยืนยันแล้ว · รอ H4 ปิดใต้ Low 30 แท่ง (${fmt2(low30)}) แล้วเข้า Sell (0.25R)`,
    invalidation: `D1 ปิดเหนือ EMA50 (${fmt2(d1Ema50)}) หรือ D1 EMA20 กลับเหนือ EMA50`,
    invalidationLevel: d1Ema50,
    signalTime: lastBar.time,
    sellNote: GOLD_SELL_NOTE,
  });

  const waitPullbackSell = (needsD1Bear = false): MagicEdgePlanOption => {
    const trig = Math.min(h4Ema20, lastBar.low);
    const bounced = maxHigh4 > h4Ema20 || (forming ? forming.high > h4Ema20 : false);
    return {
      id: needsD1Bear ? 'pullback-short-wait-d1' : 'pullback-short',
      role: 'main',
      slot: 'pullback',
      kind: 'pullback',
      label: optionLabel('pullback', 'short'),
      side: 'short',
      status: 'wait',
      estimate: true,
      riskR: GOLD_DUAL.bearSlotRisk,
      entry: trig,
      stop: trig + slDist,
      initialStop: trig + slDist,
      exit: {kind: 'tp', rr: GOLD_DUAL.sellReward, target: trig - GOLD_DUAL.sellReward * slDist},
      trigger: trig,
      triggerDir: 'below',
      needsD1BearConfirm: needsD1Bear || undefined,
      needsPullbackTouch: !bounced,
      condition: needsD1Bear
        ? `รอ D1 ยืนยันขาลง (EMA20 < EMA50 และปิดใต้ ${fmt2(d1Ema50)}) แล้ว H4 เด้ง EMA20 ปิดใต้ ${fmt2(trig)}`
        : bounced
        ? `ราคาเคยเด้งเหนือ EMA20 (${fmt2(h4Ema20)}) แล้ว · รอ H4 ปิดใต้ ${fmt2(trig)} เพื่อเข้า Sell (0.25R)`
        : `รอ H4 เด้งเหนือ EMA20 (${fmt2(h4Ema20)}) แล้วปิดใต้ทั้ง EMA20 และ Low แท่งก่อน (${fmt2(trig)})`,
      invalidation: `D1 ปิดเหนือ EMA50 (${fmt2(d1Ema50)}) หรือ D1 EMA20 กลับเหนือ EMA50`,
      invalidationLevel: d1Ema50,
      signalTime: lastBar.time,
      sellNote: GOLD_SELL_NOTE,
    };
  };

  // Assemble enterable candidate options ONLY for channels without an open system simulated position.
  const raw: MagicEdgePlanOption[] = [];
  if (regime === 'bull') {
    if (!openBySlot.breakout) raw.push(readyBySlot.breakout ?? waitBreakoutBuy(false));
    if (!openBySlot.pullback) raw.push(readyBySlot.pullback ?? waitPullbackBuy());
  } else if (regime === 'bear-confirmed') {
    if (!openBySlot.breakout) {
      if (readyBySlot.breakout) raw.push(readyBySlot.breakout);
      else {
        raw.push(waitBreakoutSell(false));
        raw.push(waitBreakoutBuy(true));
      }
    }
    if (!openBySlot.pullback) raw.push(readyBySlot.pullback ?? waitPullbackSell(false));
  } else {
    // bear-unconfirmed: D1 close <= EMA50 but EMA20 >= EMA50 (or exact tie).
    if (!openBySlot.breakout) raw.push(readyBySlot.breakout ?? waitBreakoutBuy(true));
    if (!openBySlot.pullback) raw.push(readyBySlot.pullback ?? (openBySlot.breakout ? waitPullbackSell(true) : waitBreakoutSell(true)));
  }

  // Prioritize enterable plans only: ready > wait; then directly actionable over D1-gated; then nearer trigger.
  const statusRank = (s: GoldPlanStatus) => s === 'ready' ? 2 : 1;
  const waitScore = (o: MagicEdgePlanOption) => {
    const dist = Math.abs((o.trigger ?? o.entry) - refPrice);
    const penalty = (o.needsD1BearConfirm ? 1e6 : 0) + (o.needsPullbackTouch ? 500 : 0);
    return dist + penalty;
  };

  const sorted = [...raw].sort((a, b) => {
    const diff = statusRank(b.status) - statusRank(a.status);
    if (diff !== 0) return diff;
    if (a.status === 'wait' && b.status === 'wait') {
      // In bear-confirmed waiting mode, prefer Sell as primary trend plan and Reversal Buy as backup.
      if (regime === 'bear-confirmed' && a.side !== b.side) return a.side === 'short' ? -1 : 1;
      return waitScore(a) - waitScore(b);
    }
    return a.slot === 'breakout' ? -1 : 1;
  });

  // Ensure main + alt show distinct sides when available in bear-confirmed mode (e.g. main Sell + alt Reversal Buy).
  let ordered = sorted;
  if (regime === 'bear-confirmed' && sorted.length >= 3 && sorted[0].status === 'wait') {
    const mainSell = sorted.find(o => o.side === 'short')!;
    const revBuy = sorted.find(o => o.side === 'long')!;
    const secondSell = sorted.find(o => o !== mainSell && o !== revBuy)!;
    ordered = [mainSell, revBuy, secondSell];
  } else if (sorted.length >= 3 && sorted[0].side === 'short' && sorted[1].side === 'short' && sorted[1].status === 'wait') {
    const opposite = sorted.find(o => o.side === 'long');
    if (opposite) ordered = [sorted[0], opposite, ...sorted.filter(o => o !== sorted[0] && o !== opposite)];
  }

  const assigned: MagicEdgePlanOption[] = ordered.map((opt, idx) => ({...opt, role: idx === 0 ? 'main' : 'alt'}));
  const systemPositions: MagicEdgeSystemPosition[] = (['breakout', 'pullback'] as const)
    .map(slot => openBySlot[slot])
    .filter((item): item is MagicEdgeSystemPosition => Boolean(item));
  const main = assigned[0];
  const alt = assigned[1];

  const hasReady = assigned.some(o => o.status === 'ready');
  const state: MagicEdgeState = hasReady ? 'go' : assigned.length > 0 ? 'wait' : 'open';

  const toLevels = (opt: MagicEdgePlanOption): MagicEdgeLevels => ({
    signalTime: opt.signalTime ?? lastBar.time,
    openedAt: opt.openedAt,
    entry: opt.entry,
    stop: opt.stop,
    ...(opt.exit.kind === 'tp' ? {target: opt.exit.target} : {trailAtr: opt.exit.trailAtr}),
  });

  const nextPlanCondition = assigned.length === 0 && systemPositions.length > 0
    ? 'ทั้ง 2 ช่องมีไม้จำลองของระบบเปิดอยู่ กฎจึงยังไม่เปิดไม้ใหม่ · แผนใหม่จะเกิดเมื่อไม้จำลองอย่างน้อย 1 ช่องปิดที่ SL/Trail หรือ TP 2R ก่อน'
    : undefined;

  return {
    ...baseFields,
    state,
    trigger: main ? (main.trigger ?? main.entry) : (trendUp ? high30 : low30),
    main,
    alt,
    options: assigned,
    systemPositions,
    ...(nextPlanCondition ? {nextPlanCondition} : {}),
    levels: main ? toLevels(main) : undefined,
    estimate: main ? main.estimate : false,
    validUntil: main?.validUntil,
    lastEvent: latestEvent,
    ...(openFallback ? {openFallback} : {}),
  };
}

export const magicEdgeGroup = (target: MagicEdgeLevels | MagicEdgePlanOption) =>
  'id' in target ? `magic-edge-${target.id}-${target.signalTime ?? 'wait'}` : 'magic-edge-' + target.signalTime;

/** Real chart objects for a confirmed plan. Never invents a fixed TP on Trail plans. */
export function magicEdgeDrawings(
  target: MagicEdgeLevels | MagicEdgePlanOption,
  lastBarTime: number,
  seconds: number,
  replay: boolean,
  scope: Partial<Pick<Drawing, 'scope' | 'chartPeriod'>> = {},
  newId: () => string = () => crypto.randomUUID(),
): Drawing[] {
  const base = () => ({id: newId(), group: magicEdgeGroup(target), ...scope}), end = lastBarTime + seconds * 28;
  const isOption = 'id' in target;
  const side: GoldPlanSide = isOption ? target.side : 'long';
  const entry = target.entry, stop = target.stop;
  const tp = isOption ? (target.exit.kind === 'tp' ? target.exit.target : undefined) : target.target;
  const trailAtr = isOption ? (target.exit.kind === 'trail' ? target.exit.trailAtr : undefined) : target.trailAtr;
  const sideLabel = side === 'long' ? 'BUY' : 'SELL';

  // Fixed-TP plan in Live uses the native long/short position box; Trail plans have no fixed TP so draw Entry + SL rays.
  if (!replay && tp !== undefined) {
    return [{
      ...base(),
      kind: side === 'long' ? 'long' : 'short',
      style: {width: 1, fillOpacity: .18},
      points: [{time: lastBarTime, price: entry}, {time: end, price: tp}, {time: end, price: stop}],
    }];
  }
  const lines: [string, number, string][] = [
    [sideLabel, entry, '#f3d082'],
    [trailAtr ? `SL (Trail ${trailAtr} ATR)` : 'SL', stop, '#ff8a94'],
    ...(tp !== undefined ? [['TP', tp, '#6fd6c0'] as [string, number, string]] : []),
  ];
  return lines.map(([name, price, color]) => ({
    ...base(),
    kind: 'hray',
    color,
    text: `${name} ${price.toFixed(2)}`,
    points: [{time: lastBarTime, price}],
    style: {width: 1, line: 'dashed'},
  }));
}
