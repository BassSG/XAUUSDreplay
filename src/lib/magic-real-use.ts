// Decision layer for the Gold Magic Card (H4 Dual-Plan).
// Pure functions + verified per-leg stats + shared leg helpers. Trade size is left to the user.
// Never changes entry/SL/exit rules, Paper Trade, or the Codex AI request payload.
import {brokerTimeToUtc} from './engine.ts';
import {
  GOLD_DUAL,
  nextH4Slot,
  type GoldPlanSlot,
  type MagicEdge,
  type MagicEdgePlanOption,
  type MagicEdgeSystemPosition,
} from './magic-edge.ts';
import {brokerTime, paperTradingDay} from './paper-trade.ts';

const H4 = 14400;
const DAY = 86400;
const LATE = 600;
const THAI_OFFSET = 7 * 3600;
const THAI_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const SLOTS: readonly GoldPlanSlot[] = ['breakout', 'pullback'];

export const GOLD_FOLLOW_MAX_BARS = 2;
export const GOLD_NO_CHASE_HELD_NOTE = 'ถ้าถือไม้นี้อยู่ ให้ถือต่อตาม SL นี้ · ถ้ายังไม่ได้เข้า ไม่ต้องไล่ตาม';
export const GOLD_TOO_CLOSE_HELD_NOTE = 'ราคาชิด SL (≤ 0.15 ATR) · ถ้าถือไม้นี้อยู่ ให้ถือต่อตาม SL นี้ · ถ้ายังไม่ได้เข้า ไม่ต้องเข้า';
export const GOLD_REPLAY_NOTE = 'ดูย้อนหลัง ไม่ใช่ราคาตอนนี้';

export const GOLD_LEG_STATS_SOURCE = 'backtestGoldDual ของเว็บเอง · แท่งปิด มิ.ย. 2005 ถึง 28 ธ.ค. 2026 · หักต้นทุนแล้ว';
export const GOLD_LEG_STATS_PERIOD = 'มิ.ย. 2005–ธ.ค. 2026';
export const GOLD_TREND_BUY_REALITY_NOTE =
  'แพ้ราว 2 ใน 3 ไม้ · เคยแพ้ติดกัน 14 ไม้ · เคยไม่ทำกำไรใหม่นาน 87 เดือน (ก.ย. 2012–ม.ค. 2020) · กำไรส่วนใหญ่มาจากไม้ใหญ่ไม่กี่ไม้ · ไม่การันตีอนาคต';

export type GoldLegStatsRow = {
  key: 'trendBuy' | 'sell' | 'reversalBuy';
  label: string;
  trades: number;
  winPct: number;
  netR: number;
  pf: number;
  ddR: number;
  losingRun: number;
  longestFlat?: {months: number; from: string; to: string};
  best20R?: number;
};

/** Verified per-leg backtest statistics matching legs.json (June 2005 – 28 Dec 2026, net of costs). */
export const GOLD_LEG_STATS = {
  source: GOLD_LEG_STATS_SOURCE,
  period: GOLD_LEG_STATS_PERIOD,
  trendBuyNote: GOLD_TREND_BUY_REALITY_NOTE,
  trendBuy: {
    key: 'trendBuy',
    label: 'Buy ตามเทรนด์ (D1 ปิดเหนือ EMA50)',
    trades: 615,
    winPct: 34.5,
    netR: 165,
    pf: 1.87,
    ddR: 11,
    losingRun: 14,
    longestFlat: {months: 87, from: '2012-09', to: '2020-01'},
    best20R: 125.5,
  } as GoldLegStatsRow,
  sell: {
    key: 'sell',
    label: 'Sell',
    trades: 595,
    winPct: 32.6,
    netR: -10.5,
    pf: 0.9,
    ddR: 16.3,
    losingRun: 31,
  } as GoldLegStatsRow,
  reversalBuy: {
    key: 'reversalBuy',
    label: 'Buy กลับตัว',
    trades: 157,
    winPct: 28,
    netR: -5.5,
    pf: 0.8,
    ddR: 9.1,
    losingRun: 13,
  } as GoldLegStatsRow,
  all: {
    trades: 1367,
    winPct: 32.9,
    netR: 149,
    pf: 1.46,
    ddR: 16.8,
    losingRun: 21,
  },
} as const;

export const GOLD_LEG_STATS_ROWS: readonly GoldLegStatsRow[] = [
  GOLD_LEG_STATS.trendBuy,
  GOLD_LEG_STATS.sell,
  GOLD_LEG_STATS.reversalBuy,
];

// --- Shared leg helpers used across card, tabs, dock, chart, history, and AI copy ---

export type GoldLegLike = {
  side?: 'long' | 'short' | string;
  kind?: 'breakout' | 'pullback' | 'reversal' | string;
  id?: string;
};

/** Single source of truth for Sell and the reversal Buy: they are system legs and never make a copy ticket. */
export function isGoldPracticeLeg(leg: GoldLegLike | null | undefined): boolean {
  if (!leg) return false;
  if (leg.side === 'short') return true;
  if (leg.kind === 'reversal') return true;
  if (typeof leg.id === 'string' && /(?:^|-)reversal(?:-|$)/.test(leg.id)) return true;
  return false;
}

/** True when the leg has no ticket: Sell, the reversal Buy, or any leg while the chart is in Replay. */
export function isGoldPractice(leg: GoldLegLike | null | undefined, mode: 'live' | 'replay' = 'live'): boolean {
  return mode === 'replay' || isGoldPracticeLeg(leg);
}

/** Short side name of a leg. */
export function goldLegSideTag(leg: GoldLegLike | null | undefined): string {
  if (leg?.side === 'short') return 'Sell';
  const isReversal = leg?.kind === 'reversal' || (typeof leg?.id === 'string' && /(?:^|-)reversal(?:-|$)/.test(leg.id));
  return isReversal ? 'Buy กลับตัว' : 'Buy';
}

/** Status wording for tabs, docks, and history. */
export function goldLegStatusLabel(leg: GoldLegLike | null | undefined, status: 'ready' | 'wait' | 'open'): string {
  if (isGoldPracticeLeg(leg)) return status === 'ready' ? 'เข้าได้' : status === 'open' ? 'ถือจำลอง' : 'รอ';
  if (status === 'ready') return 'เข้า Buy ได้';
  if (status === 'open') return 'ถือต่อ';
  return 'รอ Buy';
}

// --- Formatting & broker calendar helpers ---

const n2 = (value: number) => Number(value.toFixed(2));
const real = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export const formatUsd2 = (value: number): string =>
  value.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});

/** Thai short date + 24h clock in Asia/Bangkok (UTC+7), e.g. "7 ม.ค. 13:00 น." or "4 ก.ย. 00:00 น.". */
export function formatThaiShortDateTime(epochSec: number): string {
  const local = Math.floor(epochSec) + THAI_OFFSET;
  const date = new Date(local * 1000);
  const day = date.getUTCDate();
  const month = THAI_MONTHS[date.getUTCMonth()];
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${day} ${month} ${hh}:${mm} น.`;
}

/**
 * Expiry timestamp for an entry opened on the H4 candle starting at `openedAt`:
 * the close of the 2nd tradable H4 candle after the opening candle, using `nextH4Slot`
 * so weekends, holidays, daily breaks, and DST transitions (e.g. 14 Mar 2027) match the broker calendar.
 */
export function followWindowUntil(openedAt: number): number {
  const bar1 = nextH4Slot(openedAt);
  const bar2 = nextH4Slot(bar1.time);
  return bar2.close;
}

/** Next tradable D1 close timestamp after `lastClosedAt`, advancing to `now` when data is overdue. */
export function nextD1CloseAt(lastClosedAt: number, now: number): number {
  const from = (at: number) => {
    let slot = Math.floor(brokerTime(at) / H4) * H4;
    while (!paperTradingDay(Math.floor(slot / DAY))) slot = (Math.floor(slot / DAY) + 1) * DAY;
    return {
      h4: brokerTimeToUtc(slot + H4),
      d1: brokerTimeToUtc((Math.floor(slot / DAY) + 1) * DAY),
    };
  };
  const next = from(lastClosedAt);
  return next.h4 <= now - LATE ? from(now).d1 : next.d1;
}

// --- Copy ticket ---

const finitePositive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/** The plan as three lines of text. How much to trade is the user's own decision, so no size is written. */
export function formatGoldCopyTicket(params: {price: number; stop: number; untilThai: string}): string {
  return [
    `XAUUSD Buy ราคาตลาด ≈ ${formatUsd2(params.price)}`,
    `SL ${formatUsd2(params.stop)} · ไม่มี TP`,
    `ใช้ได้ถึง ${params.untilThai} หลังจากนี้ไม่ไล่ตาม`,
  ].join('\n');
}

// --- Full real-use evaluation ---

export type MagicRealUseQuoteStatus = 'live' | 'closed' | 'stale';

export type MagicRealUseInput = {
  plan: MagicEdge | undefined;
  price?: number;
  quoteStatus?: MagicRealUseQuoteStatus;
  marketOpen?: boolean;
  mode?: 'live' | 'replay';
  now: number;
};

export type GoldTicketState = 'ready' | 'quote_not_live' | 'market_closed' | 'replay';

export type GoldActionableEntry = {
  id: string;
  slot: GoldPlanSlot;
  slotLabel: string;
  kind: 'breakout' | 'pullback';
  label: string;
  source: 'ready' | 'follow';
  show: 'สัญญาณสด' | 'ตามได้';
  barsSinceOpen: number;
  openedAt: number;
  openedAtThai: string;
  until: number;
  untilThai: string;
  entryPrice: number;
  marketPrice?: number;
  stop: number;
  stopInstruction: string;
  invalidationText: string;
  riskR: number;
  distance?: number;
  minStopDistance: number;
  ticketState: GoldTicketState;
  notice?: string;
  canCopyTicket: boolean;
  ticketText?: string;
  ticketBlockReason?: string;
};

export type GoldPendingOpenEntry = {
  id: string;
  slot: GoldPlanSlot;
  slotLabel: string;
  kind: 'breakout' | 'pullback';
  label: string;
  estimatedEntry: number;
  stop: number;
  stopInstruction: string;
  riskR: number;
  message: string;
};

export type GoldTooCloseSlot = {
  slot: GoldPlanSlot;
  slotLabel: string;
  source: 'ready' | 'follow';
  stop: number;
  distance: number;
  minStopDistance: number;
  reason: string;
};

export type GoldHeldPosition = {
  id: string;
  slot: GoldPlanSlot;
  slotLabel: string;
  kind: 'breakout' | 'pullback';
  label: string;
  openedAt: number;
  openedAtThai: string;
  entry: number;
  stop: number;
  initialStop: number;
  barsSinceOpen: number;
  stopInstruction: string;
  followStatus: 'followable' | 'too_close_sl' | 'expired' | 'trend_down';
  noChaseNote?: string;
};

export type GoldD1Distance = {
  needD1CloseAbove: number;
  aboveLine: boolean;
  fromPrice?: number;
  percent?: number;
  nextD1CloseAt: number;
  nextD1CloseThai: string;
  summary: string;
};

export type GoldSlotShow =
  | 'สัญญาณสด'
  | 'ตามได้'
  | 'รอเปิดแท่ง'
  | 'ถือต่ออย่างเดียว'
  | 'ชิด SL'
  | 'ไม้ระบบ'
  | 'ไม่มีไม้';

export type GoldSlotSummary = {
  slot: GoldPlanSlot;
  show: GoldSlotShow;
  stop?: number;
  until?: number;
  untilThai?: string;
  barsSinceOpen?: number;
};

export type GoldNewTradeDecision = {
  rule: 1 | 2 | 3 | 4 | 5 | 6;
  badge: string;
  /** Canonical rule badge from SPEC section 1 table. */
  canonicalBadge: 'พัก' | 'เข้า Buy ได้' | 'รอ Buy' | 'ยังไม่เปิดไม้ใหม่' | 'ยังไม่เข้า Buy';
  tone: 'no' | 'wait' | 'go';
  message: string;
  entries: GoldActionableEntry[];
  pendingOpenEntries: GoldPendingOpenEntry[];
  tooCloseSlots: GoldTooCloseSlot[];
};

export type MagicRealUseView = {
  mode: 'live' | 'replay';
  isReplay: boolean;
  isMarketOpen: boolean;
  isQuoteLive: boolean;
  quoteBlockReason?: string;
  newTrade: GoldNewTradeDecision;
  d1Distance?: GoldD1Distance;
  heldPositions: GoldHeldPosition[];
  slots: Record<GoldPlanSlot, GoldSlotSummary>;
  stats: typeof GOLD_LEG_STATS;
};

const slotLabelOf = (slot: GoldPlanSlot) => (slot === 'breakout' ? 'ช่องเบรก' : 'ช่องย่อ');

function buildD1Distance(plan: MagicEdge, price: number | undefined, now: number): GoldD1Distance | undefined {
  if (!real(plan.d1Ema50)) return undefined;
  const needD1CloseAbove = n2(plan.d1Ema50);
  const closeAt = real(plan.lastClosedAt) && real(now) ? nextD1CloseAt(plan.lastClosedAt, now) : NaN;
  const nextD1CloseThai = real(closeAt) ? formatThaiShortDateTime(closeAt) : '—';
  const hasPrice = finitePositive(price);
  const aboveLine = hasPrice && price > plan.d1Ema50;
  const fromPrice = hasPrice ? (aboveLine ? 0 : n2(plan.d1Ema50 - price)) : undefined;
  const percent = hasPrice ? (aboveLine ? 0 : Number((((plan.d1Ema50 - price) / price) * 100).toFixed(1))) : undefined;

  let summary: string;
  if (!hasPrice) {
    summary = `ต้องให้ D1 ปิดเหนือ ${formatUsd2(needD1CloseAbove)} · D1 ปิดครั้งหน้า ${nextD1CloseThai}`;
  } else if (aboveLine) {
    summary = `ราคาสดเหนือเส้น ${formatUsd2(needD1CloseAbove)} แล้ว · รอ D1 ปิดยืนยัน · D1 ปิดครั้งหน้า ${nextD1CloseThai}`;
  } else {
    summary = `ต้องให้ D1 ปิดเหนือ ${formatUsd2(needD1CloseAbove)} · ห่างจากราคาตอนนี้ $${formatUsd2(fromPrice!)} (${percent!.toFixed(1)}%) · D1 ปิดครั้งหน้า ${nextD1CloseThai}`;
  }

  return {
    needD1CloseAbove,
    aboveLine,
    ...(fromPrice !== undefined ? {fromPrice} : {}),
    ...(percent !== undefined ? {percent} : {}),
    nextD1CloseAt: closeAt,
    nextD1CloseThai,
    summary,
  };
}

function emptySlots(): Record<GoldPlanSlot, GoldSlotSummary> {
  return {
    breakout: {slot: 'breakout', show: 'ไม่มีไม้'},
    pullback: {slot: 'pullback', show: 'ไม่มีไม้'},
  };
}

/**
 * Pure evaluator for the Gold Magic Card.
 * Applies SPEC rules 1–6 in priority order, tracks held Trend Buy positions even when D1 flips down,
 * keeps tickets for the trend Buy only, and enforces live-quote/market-open gates.
 */
export function evaluateMagicRealUse(input: MagicRealUseInput): MagicRealUseView {
  const mode = input.mode ?? 'live';
  const isReplay = mode === 'replay';
  const quoteStatus = input.quoteStatus;
  const isMarketOpen = input.marketOpen !== undefined ? input.marketOpen : quoteStatus !== 'closed';
  const isQuoteLive = !isReplay && quoteStatus === 'live' && isMarketOpen;
  const quoteBlockReason = isReplay
    ? GOLD_REPLAY_NOTE
    : !isMarketOpen
      ? 'ตลาดปิดอยู่'
      : quoteStatus !== 'live'
        ? 'ราคายังไม่สด'
        : undefined;

  const slots = emptySlots();
  // Rule 1: Missing plan or incomplete data (`state === 'data'`).
  // Must NEVER show held positions.
  const plan = input.plan;
  if (!plan || plan.state === 'data') {
    return {
      mode,
      isReplay,
      isMarketOpen,
      isQuoteLive,
      quoteBlockReason,
      newTrade: {
        rule: 1,
        badge: 'พัก',
        canonicalBadge: 'พัก',
        tone: 'no',
        message: 'ข้อมูลไม่ครบ ยังไม่มีแผน',
        entries: [],
        pendingOpenEntries: [],
        tooCloseSlots: [],
      },
      heldPositions: [],
      slots,
      stats: GOLD_LEG_STATS,
    };
  }

  const price = finitePositive(input.price) ? input.price : undefined;
  const minStopDistance = real(plan.h4Atr14) && plan.h4Atr14 > 0 ? GOLD_DUAL.minRiskAtr * plan.h4Atr14 : 0;
  const d1Distance = buildD1Distance(plan, price, input.now);

  const planOptions = Array.isArray(plan.options) ? plan.options : [];
  const sysPositions = Array.isArray(plan.systemPositions) ? plan.systemPositions : [];

  // Sell and the reversal Buy keep their slot busy but never make a ticket.
  for (const pos of sysPositions) {
    if (isGoldPracticeLeg(pos)) slots[pos.slot] = {slot: pos.slot, show: 'ไม้ระบบ', barsSinceOpen: pos.barsSinceOpen};
  }

  // Helper to construct a Rule 2 actionable entry with all live/market gates applied.
  const makeActionableEntry = (params: {
    id: string;
    slot: GoldPlanSlot;
    kind: 'breakout' | 'pullback';
    label: string;
    source: 'ready' | 'follow';
    barsSinceOpen: number;
    openedAt: number;
    entryPrice: number;
    stop: number;
    riskR: number;
  }): GoldActionableEntry => {
    const shownStop = n2(params.stop);
    const until = followWindowUntil(params.openedAt);
    const untilThai = formatThaiShortDateTime(until);
    const distance = price !== undefined ? n2(price - shownStop) : undefined;
    const stopInstruction = `ตั้ง SL ที่ ${formatUsd2(shownStop)} · ไม่มี TP`;
    const invalidationText = `ชน SL ที่ ${formatUsd2(shownStop)} · เลย ${untilThai} ไม่ไล่ราคา`;

    let ticketState: GoldTicketState = 'ready';
    let notice: string | undefined;
    let ticketText: string | undefined;
    if (isReplay) {
      ticketState = 'replay';
      notice = GOLD_REPLAY_NOTE;
    } else if (!isMarketOpen) {
      ticketState = 'market_closed';
      notice = 'ตลาดปิดอยู่';
    } else if (quoteStatus !== 'live' || price === undefined) {
      ticketState = 'quote_not_live';
      notice = 'ราคายังไม่สด';
    } else ticketText = formatGoldCopyTicket({price, stop: shownStop, untilThai});

    return {
      id: params.id,
      slot: params.slot,
      slotLabel: slotLabelOf(params.slot),
      kind: params.kind,
      label: params.label,
      source: params.source,
      show: params.source === 'ready' ? 'สัญญาณสด' : 'ตามได้',
      barsSinceOpen: params.barsSinceOpen,
      openedAt: params.openedAt,
      openedAtThai: formatThaiShortDateTime(params.openedAt),
      until,
      untilThai,
      entryPrice: params.entryPrice,
      ...(price !== undefined ? {marketPrice: price} : {}),
      stop: shownStop,
      stopInstruction,
      invalidationText,
      riskR: params.riskR,
      ...(distance !== undefined ? {distance} : {}),
      minStopDistance: n2(minStopDistance),
      ticketState,
      ...(notice ? {notice, ticketBlockReason: notice} : {}),
      canCopyTicket: Boolean(ticketText),
      ...(ticketText ? {ticketText} : {}),
    };
  };

  // Evaluate real-money Trend Buy positions (held) and signals.
  const trendPositions = sysPositions.filter(
    (pos): pos is MagicEdgeSystemPosition & {kind: 'breakout' | 'pullback'} =>
      !isGoldPracticeLeg(pos) && pos.side === 'long' && (pos.kind === 'breakout' || pos.kind === 'pullback'),
  );
  const trendOptions = planOptions.filter(
    (opt): opt is MagicEdgePlanOption & {kind: 'breakout' | 'pullback'} =>
      !isGoldPracticeLeg(opt) && opt.side === 'long' && (opt.kind === 'breakout' || opt.kind === 'pullback'),
  );

  const actionableEntries: GoldActionableEntry[] = [];
  const pendingOpenEntries: GoldPendingOpenEntry[] = [];
  const tooCloseSlots: GoldTooCloseSlot[] = [];
  const heldPositions: GoldHeldPosition[] = [];

  for (const pos of trendPositions) {
    const shownStop = n2(pos.stop);
    const withinWindow = plan.trendUp && pos.barsSinceOpen <= GOLD_FOLLOW_MAX_BARS;
    const distance = price !== undefined ? price - shownStop : undefined;
    const tooClose = withinWindow && distance !== undefined && !(distance > minStopDistance);
    const followable = withinWindow && !tooClose;

    let followStatus: GoldHeldPosition['followStatus'];
    let noChaseNote: string | undefined;
    if (!plan.trendUp) {
      followStatus = 'trend_down';
      noChaseNote = GOLD_NO_CHASE_HELD_NOTE;
    } else if (pos.barsSinceOpen > GOLD_FOLLOW_MAX_BARS) {
      followStatus = 'expired';
      noChaseNote = GOLD_NO_CHASE_HELD_NOTE;
    } else if (tooClose) {
      followStatus = 'too_close_sl';
      noChaseNote = GOLD_TOO_CLOSE_HELD_NOTE;
    } else {
      followStatus = 'followable';
    }

    heldPositions.push({
      id: pos.id,
      slot: pos.slot,
      slotLabel: slotLabelOf(pos.slot),
      kind: pos.kind,
      label: pos.label,
      openedAt: pos.openedAt,
      openedAtThai: formatThaiShortDateTime(pos.openedAt),
      entry: n2(pos.entry),
      stop: shownStop,
      initialStop: n2(pos.initialStop),
      barsSinceOpen: pos.barsSinceOpen,
      stopInstruction: `ตั้ง SL ที่ ${formatUsd2(shownStop)}`,
      followStatus,
      ...(noChaseNote ? {noChaseNote} : {}),
    });

    if (followable) {
      const entry = makeActionableEntry({
        id: pos.id,
        slot: pos.slot,
        kind: pos.kind,
        label: pos.label,
        source: 'follow',
        barsSinceOpen: pos.barsSinceOpen,
        openedAt: pos.openedAt,
        entryPrice: pos.entry,
        stop: pos.stop,
        riskR: GOLD_DUAL.bullSlotRisk,
      });
      actionableEntries.push(entry);
      slots[pos.slot] = {
        slot: pos.slot,
        show: 'ตามได้',
        stop: n2(pos.stop),
        until: entry.until,
        untilThai: entry.untilThai,
        barsSinceOpen: pos.barsSinceOpen,
      };
    } else if (tooClose) {
      tooCloseSlots.push({
        slot: pos.slot,
        slotLabel: slotLabelOf(pos.slot),
        source: 'follow',
        stop: n2(pos.stop),
        distance: n2(distance!),
        minStopDistance: n2(minStopDistance),
        reason: `ช่อง${pos.slot === 'breakout' ? 'เบรก' : 'ย่อ'}ราคาชิด SL (≤ 0.15 ATR) นับว่าเข้าไม่ได้`,
      });
      slots[pos.slot] = {
        slot: pos.slot,
        show: 'ชิด SL',
        stop: n2(pos.stop),
        barsSinceOpen: pos.barsSinceOpen,
      };
    } else {
      slots[pos.slot] = {
        slot: pos.slot,
        show: 'ถือต่ออย่างเดียว',
        stop: n2(pos.stop),
        barsSinceOpen: pos.barsSinceOpen,
      };
    }
  }

  // Rule 6: D1 closed not above EMA50 -> no real-money new trade, but held Trend Buy positions still show!
  if (!plan.trendUp) {
    return {
      mode,
      isReplay,
      isMarketOpen,
      isQuoteLive,
      quoteBlockReason,
      newTrade: {
        rule: 6,
        badge: 'ยังไม่เข้า Buy',
        canonicalBadge: 'ยังไม่เข้า Buy',
        tone: 'no',
        message: d1Distance?.summary ?? 'D1 ยังไม่ปิดเหนือ EMA50',
        entries: [],
        pendingOpenEntries: [],
        tooCloseSlots: [],
      },
      d1Distance,
      heldPositions,
      slots,
      stats: GOLD_LEG_STATS,
    };
  }

  // D1 is Bull (close > EMA50): check ready Trend Buy signals as well.
  for (const opt of trendOptions) {
    if (opt.status !== 'ready') continue;
    if (opt.estimate) {
      pendingOpenEntries.push({
        id: opt.id,
        slot: opt.slot,
        slotLabel: slotLabelOf(opt.slot),
        kind: opt.kind,
        label: opt.label,
        estimatedEntry: opt.entry,
        stop: opt.stop,
        stopInstruction: `SL ประมาณ ${formatUsd2(opt.stop)} · ไม่มี TP`,
        riskR: GOLD_DUAL.bullSlotRisk,
        message: 'เข้าเมื่อแท่ง 4 ชม. ถัดไปเปิด',
      });
      slots[opt.slot] = {slot: opt.slot, show: 'รอเปิดแท่ง', stop: n2(opt.stop)};
      continue;
    }

    const shownStop = n2(opt.stop);
    const distance = price !== undefined ? price - shownStop : undefined;
    const tooClose = distance !== undefined && !(distance > minStopDistance);
    // The candle that opens the trade: the system already holds it, so its stop belongs in the held list
    // (otherwise the card would say there is no trade open and tell the user to close it).
    if (!heldPositions.some(held => held.slot === opt.slot)) {
      const heldOpenedAt = opt.openedAt ?? opt.signalTime ?? plan.lastClosedAt;
      heldPositions.push({
        id: opt.id,
        slot: opt.slot,
        slotLabel: slotLabelOf(opt.slot),
        kind: opt.kind,
        label: opt.label,
        openedAt: heldOpenedAt,
        openedAtThai: formatThaiShortDateTime(heldOpenedAt),
        entry: n2(opt.entry),
        stop: shownStop,
        initialStop: n2(opt.initialStop ?? opt.stop),
        barsSinceOpen: 0,
        stopInstruction: `ตั้ง SL ที่ ${formatUsd2(shownStop)}`,
        followStatus: tooClose ? 'too_close_sl' : 'followable',
        ...(tooClose ? {noChaseNote: GOLD_TOO_CLOSE_HELD_NOTE} : {}),
      });
    }
    if (tooClose) {
      tooCloseSlots.push({
        slot: opt.slot,
        slotLabel: slotLabelOf(opt.slot),
        source: 'ready',
        stop: n2(opt.stop),
        distance: n2(distance!),
        minStopDistance: n2(minStopDistance),
        reason: `ช่อง${opt.slot === 'breakout' ? 'เบรก' : 'ย่อ'}ราคาชิด SL (≤ 0.15 ATR) นับว่าเข้าไม่ได้`,
      });
      slots[opt.slot] = {slot: opt.slot, show: 'ชิด SL', stop: n2(opt.stop), barsSinceOpen: 0};
      continue;
    }

    const openedAt = opt.openedAt ?? opt.signalTime ?? plan.lastClosedAt;
    const entry = makeActionableEntry({
      id: opt.id,
      slot: opt.slot,
      kind: opt.kind,
      label: opt.label,
      source: 'ready',
      barsSinceOpen: 0,
      openedAt,
      entryPrice: opt.entry,
      stop: opt.stop,
      riskR: GOLD_DUAL.bullSlotRisk,
    });
    actionableEntries.push(entry);
    slots[opt.slot] = {
      slot: opt.slot,
      show: 'สัญญาณสด',
      stop: n2(opt.stop),
      until: entry.until,
      untilThai: entry.untilThai,
      barsSinceOpen: 0,
    };
  }

  // Deterministic ordering: breakout first, then pullback (matches SPEC & two-slot ticket rule).
  actionableEntries.sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot));
  pendingOpenEntries.sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot));
  heldPositions.sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot));

  // Rule 2: D1 up and at least one fresh ready Buy or followable Trend Buy.
  if (actionableEntries.length > 0) {
    const first = actionableEntries[0];
    const parts: string[] = [];
    if (actionableEntries.length === 2) {
      parts.push('เข้าได้ 2 ช่อง');
    } else {
      parts.push(`ถึง ${first.untilThai}`);
      parts.push(`SL ${formatUsd2(first.stop)}`);
      if (first.notice) parts.push(first.notice);
    }
    return {
      mode,
      isReplay,
      isMarketOpen,
      isQuoteLive,
      quoteBlockReason,
      newTrade: {
        rule: 2,
        badge: 'เข้า Buy ได้',
        canonicalBadge: 'เข้า Buy ได้',
        tone: 'go',
        message: parts.join(' · '),
        entries: actionableEntries,
        pendingOpenEntries,
        tooCloseSlots,
      },
      d1Distance,
      heldPositions,
      slots,
      stats: GOLD_LEG_STATS,
    };
  }

  // Rule 3: D1 up, signal confirmed on closed bar, waiting for next H4 candle to open.
  if (pendingOpenEntries.length > 0) {
    return {
      mode,
      isReplay,
      isMarketOpen,
      isQuoteLive,
      quoteBlockReason,
      newTrade: {
        rule: 3,
        badge: 'เข้า Buy ได้',
        canonicalBadge: 'เข้า Buy ได้',
        tone: 'go',
        message: 'เข้าเมื่อแท่ง 4 ชม. ถัดไปเปิด',
        entries: [],
        pendingOpenEntries,
        tooCloseSlots,
      },
      d1Distance,
      heldPositions,
      slots,
      stats: GOLD_LEG_STATS,
    };
  }

  // Rule 4: D1 up, at least one free Trend Buy waiting channel (including when the other channel was too close to SL).
  const waitingTrend = trendOptions.filter(opt => opt.status === 'wait');
  if (waitingTrend.length > 0) {
    const primaryWait = waitingTrend[0];
    const waitLevel = primaryWait.trigger ?? primaryWait.entry;
    const baseMessage = `ให้แท่ง 4 ชม. ปิดเหนือ ${formatUsd2(waitLevel)} ก่อน`;
    const message = tooCloseSlots.length > 0
      ? `${baseMessage} · ${tooCloseSlots[0].reason}`
      : baseMessage;
    return {
      mode,
      isReplay,
      isMarketOpen,
      isQuoteLive,
      quoteBlockReason,
      newTrade: {
        rule: 4,
        badge: 'รอ Buy',
        canonicalBadge: 'รอ Buy',
        tone: 'wait',
        message,
        entries: [],
        pendingOpenEntries: [],
        tooCloseSlots,
      },
      d1Distance,
      heldPositions,
      slots,
      stats: GOLD_LEG_STATS,
    };
  }

  // Rule 5: D1 up, both slots occupied and past follow window (or blocked by too-close SL).
  const rule5Message = tooCloseSlots.length > 0
    ? `รออย่างน้อย 1 ช่องปิดก่อน · ${tooCloseSlots[0].reason}`
    : 'รออย่างน้อย 1 ช่องปิดก่อน';
  return {
    mode,
    isReplay,
    isMarketOpen,
    isQuoteLive,
    quoteBlockReason,
    newTrade: {
      rule: 5,
      badge: 'ยังไม่เปิดไม้ใหม่',
      canonicalBadge: 'ยังไม่เปิดไม้ใหม่',
      tone: 'no',
      message: rule5Message,
      entries: [],
      pendingOpenEntries: [],
      tooCloseSlots,
    },
    d1Distance,
    heldPositions,
    slots,
    stats: GOLD_LEG_STATS,
  };
}
