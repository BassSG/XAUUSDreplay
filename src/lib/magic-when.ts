// The question after a press of the magic button: when can I get in? Which closes are awaited, at what price,
// when they are checked next and what to do then. Display only: every price and state comes from the plan.
import {brokerTimeToUtc} from './engine.ts';
import type {MagicEdge} from './magic-edge.ts';
import {brokerTime, paperTradingDay} from './paper-trade.ts';

const H4 = 14400, DAY = 86400;
/** A candle this long past its close without an answer is late data, so the next one is named instead. */
const LATE = 600;
/** Gold has its daily break in the first hour of the broker day, so a candle that opens there trades from here. */
const DAY_OPEN = 3600;
/** The most gold rose from one daily close to the next, in percent: 2 February 2026, in Eightcap D1 candles since February 2015.
 * Older years had wilder days, so the words always name the year the candles start. */
export const BIGGEST_DAY = 6.14;

type Format = (price: number) => string;
/** A price that can be written. Missing, NaN and Infinity never reach a label. */
const real = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** When the next H4 and D1 candles close; over a weekend or a holiday, the first ones after it. */
export function magicEdgeNextChecks(lastClosedAt: number, now: number): {h4: number; d1: number} {
  const from = (at: number) => {
    let slot = Math.floor(brokerTime(at) / H4) * H4;
    while (!paperTradingDay(Math.floor(slot / DAY))) slot = (Math.floor(slot / DAY) + 1) * DAY;
    return {h4: brokerTimeToUtc(slot + H4), d1: brokerTimeToUtc((Math.floor(slot / DAY) + 1) * DAY)};
  };
  const next = from(lastClosedAt);
  return next.h4 <= now - LATE ? from(now) : next;
}

/** When one can really buy after this close: the next H4 open, past the daily break, a weekend or a holiday. */
export function magicEdgeEntryAt(closedAt: number) {
  const slot = Math.round(brokerTime(closedAt) / H4) * H4;
  if (slot % DAY) return closedAt;
  let day = slot / DAY;
  while (!paperTradingDay(day)) day++;
  return brokerTimeToUtc(day * DAY + DAY_OPEN);
}

/** The first close that can confirm the plan. Undefined while no close is awaited. */
export function magicEdgeSoonest(plan: MagicEdge, now: number) {
  if (!['off', 'wait', 'skip', 'done'].includes(plan.state) || !real(plan.lastClosedAt) || !real(now)) return;
  const checks = magicEdgeNextChecks(plan.lastClosedAt, now);
  return plan.trendUp ? checks.h4 : checks.d1;
}

export type MagicGate = {key: 'd1' | 'h4'; frame: 'D1' | 'H4'; level: number;
  /** The price still has to rise to it. */
  ahead: boolean;
  /** 1 for the nearer close; two closes written as the same number share it. */
  step?: number};

/** The closes the plan waits for. The chart and the card both read this, so their numbers are always the same. */
export function magicEdgeGates(plan: MagicEdge, price: number | undefined, format: Format): MagicGate[] {
  const known = real(price) && price > 0;
  const gates = ([['d1', 'D1', plan.trendAbove], ['h4', 'H4', plan.trigger]] as const)
    .flatMap(([key, frame, level]) => real(level) ? [{key, frame, level, ahead: !known || price < level}] : []);
  const written = [...new Set(gates.filter(gate => gate.ahead).sort((a, b) => a.level - b.level).map(gate => format(gate.level)))];
  return gates.map(gate => gate.ahead ? {...gate, step: written.indexOf(format(gate.level)) + 1} : gate);
}

const weekdays = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
const months = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
/** Thai clock time in the words people use: today, tomorrow, or the day itself. */
export function magicWhenText(at: number, now: number) {
  const local = (time: number) => Math.floor(time) + 7 * 3600, date = new Date(local(at) * 1000);
  const days = Math.floor(local(at) / DAY) - Math.floor(local(now) / DAY), clock = date.toISOString().slice(11, 16) + ' น.';
  const day = days === 0 ? 'วันนี้' : days === 1 ? 'พรุ่งนี้' : days === -1 ? 'เมื่อวาน'
    : weekdays[date.getUTCDay()] + ' ' + date.getUTCDate() + ' ' + months[date.getUTCMonth()];
  return day + ' ' + clock;
}

/** The close that is still farther up than gold rose in any day since 2015. Naming a time for it would be a false hope. */
function farGate(gates: readonly MagicGate[], price: number | undefined) {
  const ahead = gates.filter(gate => gate.ahead), far = ahead.sort((a, b) => b.level - a.level)[0];
  return far && real(price) && price > 0 && (far.level / price - 1) * 100 > BIGGEST_DAY ? {...far, only: ahead.length === 1} : undefined;
}

/** The same answer in a few words, for the label on the chart. */
export function magicEdgeEarliest(plan: MagicEdge, price: number | undefined, now: number | undefined, time: (at: number) => string, format: Format) {
  const soonest = real(now) ? magicEdgeSoonest(plan, now) : undefined;
  if (soonest === undefined || soonest <= now!) return;
  const far = farGate(magicEdgeGates(plan, price, format), price);
  return far ? (far.only ? '' : far.frame + ' ') + 'ยังอีกไกล' : 'เร็วสุด ' + time(magicEdgeEntryAt(soonest));
}

const CHECKING = 'กำลังเช็กแท่งที่เพิ่งปิด';
export type MagicWhen = {
  /** The answer itself, then what it takes. */
  title: string; note?: string;
  /** The closes that must hold together, only when there are two. */
  steps: {key: string; n?: number; text: string; note: string}[];
  then?: string;
  /** One line for the phone dock and a folded card. */
  short?: string;
};

export function magicEdgeWhen(plan: MagicEdge, price: number | undefined, now: number | undefined, time: (at: number) => string, format: Format): MagicWhen | undefined {
  if (!real(now)) return;
  const known = real(price) && price > 0, {levels, state} = plan;
  if (state === 'go') {
    if (plan.validUntil) return {title: 'เข้าได้ตอนนี้', steps: [],
      note: (known && real(levels?.entry) ? 'ราคาห่างจุดเข้า ' + format(Math.abs(price - levels.entry)) + ' · ' : '') + 'หมดเวลาแล้วไม่ไล่ราคา'};
    const opens = real(plan.lastClosedAt) ? magicEdgeEntryAt(plan.lastClosedAt) : NaN;
    return {title: opens > now ? 'ตลาดเปิด ' + time(opens) : 'ตอนแท่ง H4 ถัดไปเปิด', steps: [], note: 'ถ้าเปิดชิด SL ให้ข้ามไม้นี้'};
  }
  if (state === 'open') return {title: 'รอบนี้เข้าไปแล้ว', steps: [], note: (levels?.openedAt ? 'เมื่อ ' + time(levels.openedAt) + ' · ' : '') + 'รอบใหม่รอถึง TP หรือ SL ก่อน'};
  const soonest = magicEdgeSoonest(plan, now), gates = magicEdgeGates(plan, price, format);
  if (soonest === undefined || !gates.length) return;
  const checks = magicEdgeNextChecks(plan.lastClosedAt, now), checking = soonest <= now;
  const rise = (level: number) => format(level - price!) + ' (' + ((level - price!) / price! * 100).toFixed(1) + '%)';
  // The farthest close still ahead is what the price really has to do.
  const far = known ? Math.max(...gates.filter(gate => gate.ahead).map(gate => gate.level)) : NaN;
  const two = gates.length > 1, distant = checking ? undefined : farGate(gates, price), first = 'เร็วสุด ' + time(magicEdgeEntryAt(soonest));
  const need = !known ? undefined : real(far) ? 'ต้องขึ้นอีก ' + rise(far) : 'ราคาเหนือด่านแล้ว · รอปิดแท่ง';
  const only = gates[0].frame + ' ปิดเหนือ ' + format(gates[0].level);
  return {
    title: checking ? CHECKING : distant ? 'ยังอีกไกล วันนี้ยังไม่ได้เข้า' : first,
    // The waiting status right above already names its one close.
    note: distant ? need + ' · ตั้งแต่ปี 2015 ทองขึ้นมากสุดวันละ ' + BIGGEST_DAY + '%' : two ? need && real(far) ? need + ' ให้ครบ 2 ด่าน' : need : state === 'wait' ? need : [only, need].filter(Boolean).join(' · '),
    steps: two ? [...gates].sort((a, b) => a.level - b.level).map(gate => {
      const at = checks[gate.key], close = at <= now ? CHECKING : 'ปิด ' + time(at);
      return {key: gate.key, n: gate.step, text: gate.frame + ' ปิดเหนือ ' + format(gate.level),
        note: !known ? close : (gate.ahead ? 'อีก ' + rise(gate.level) : 'ราคาเหนือแล้ว') + ' · ' + close};
    }) : [],
    then: (two ? 'ครบพร้อมกันแล้ว' : 'ปิดผ่านแล้ว') + ' Buy ตอนแท่ง H4 ถัดไปเปิด',
    short: checking ? CHECKING : distant ? 'ยังอีกไกล · ' + need : 'เข้าได้' + first + (!known ? '' : real(far) ? ' · ต้องขึ้นอีก ' + format(far - price) : ' · รอปิดแท่ง'),
  };
}
