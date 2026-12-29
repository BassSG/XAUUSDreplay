// What the plan looks like on the chart: which levels, boxes, route and words each state shows,
// and where they go so nothing covers anything else. Display only, every number comes from the plan.
import type {MagicEdge} from './magic-edge.ts';
import type {MagicProgress, MagicSetup} from './magic-plan.ts';
import {isGoldPractice} from './magic-real-use.ts';
import {magicEdgeGates} from './magic-when.ts';

export type Tone = 'entry' | 'target' | 'stop';
export type Rect = {x: number; y: number; w: number; h: number};
export type SceneLevel = {
  key: string; price: number; tone: Tone;
  /** Longest wording first; the layout takes the first that fits. */
  labels: string[];
  /** A gate is the gold bar the price has to pass. */
  gate?: boolean; passed?: boolean;
  /** The one thing to watch now: the only filled label. */
  watch?: boolean;
  /** The order number on the route, and which stop of the route carries it. */
  dot?: number; visit?: number;
  /** A gold close still ahead: its number stays exactly on this line, with or without a route. */
  onLine?: boolean;
};
export type SceneBox = {key: string; tone: 'stop' | 'target' | 'band'; from: number; to: number; far?: boolean};
export type SceneStatus = {tone: 'wait' | 'go' | 'stop' | 'muted'; title: string[]; detail: string[]; dots?: {done: number; total: number}};
export type Scene = {
  strength: 'faint' | 'strong' | 'faded';
  levels: SceneLevel[]; boxes: SceneBox[];
  /** Prices the route visits after the current one. */
  route: number[]; routeSolid: boolean; ring: boolean;
  /** The next price to reach for the distance ruler, and the distance in the status label's own words. */
  ruler?: number; distance?: string; status: SceneStatus;
};

type Format = (price: number) => string;

const empty = (status: SceneStatus): Scene => ({strength: 'faded', levels: [], boxes: [], route: [], routeSolid: false, ring: false, status});

/** A price that can be written and placed. Missing, NaN and Infinity never reach a label or a coordinate. */
const real = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
/** The latest price; the chart says 0 while it has no candles. */
const latest = (price: number) => real(price) && price > 0;
const NO_PRICE = ['รอราคาล่าสุด'];
/** Without the entry, the stop and the main target there is no plan to draw: only the words. */
const noPrices = () => empty({tone: 'muted', title: ['พัก · ราคาในแผนไม่ครบ', 'พัก · ราคาไม่ครบ'], detail: ['รอข้อมูลราคาใหม่']});
/** The ruler to the next price, written exactly as the status label writes that distance. */
const rule = (to: number | undefined, price: number, format: Format) =>
  to === undefined || !latest(price) ? {} : {ruler: to, distance: 'อีก ' + format(Math.abs(to - price))};

/** `soonest` says in a few words when one can get in at the earliest. It is left out when there is no answer. */
export function goldScene(
  plan: MagicEdge,
  price: number,
  statusText: string,
  pinned: boolean,
  format: Format,
  soonest?: string,
  choice?: 'main' | 'alt',
  // Replay is practice from end to end, so its lines say so even for the trend Buy.
  mode: 'live' | 'replay' = 'live',
): Scene {
  const {levels, state} = plan, far = (level: number) => format(Math.abs(level - price)), known = latest(price);
  const when = (words: string) => soonest ? [words + ' · ' + soonest] : [];
  if (state === 'data') return empty({tone: 'muted', title: ['พัก · ยังไม่ตัดสิน'], detail: [plan.reason ?? 'ข้อมูลยังไม่พอ']});
  if (state === 'skip') return empty({tone: 'muted', title: ['No trade · ข้ามไม้นี้'], detail: ['แท่งใหม่เปิดชิด SL']});

  const option = choice === 'alt' ? plan.alt ?? plan.main : plan.main;
  if (Array.isArray(plan.options) && !option) {
    return empty({
      tone: 'muted',
      title: ['ยังไม่เปิดไม้ใหม่ · ระบบมีไม้จำลองครบ 2 ช่อง', 'ยังไม่เปิดไม้ใหม่'],
      detail: ['รอไม้จำลองของระบบอย่างน้อย 1 ช่องปิดที่ SL/Trail หรือ TP ก่อน'],
    });
  }
  if (option) {
    const exit = option.exit;
    const isTrail = exit.kind === 'trail';
    const target = exit.kind === 'tp' ? exit.target : undefined;
    if (![option.entry, option.stop, ...(target !== undefined ? [target] : [])].every(real)) return noPrices();
    const long = option.side === 'long', sign = long ? 1 : -1;
    const practice = isGoldPractice(option, mode);
    const sideWord = long ? (option.kind === 'reversal' ? 'Buy กลับตัว (ซ้อม)' : practice ? 'Buy (ซ้อม)' : 'Buy') : 'Sell (ซ้อม)';
    const shortSide = long ? (option.kind === 'reversal' || practice ? 'ซ้อม Buy' : 'Buy') : 'ซ้อม Sell';
    const waiting = option.status === 'wait', ready = option.status === 'ready', open = option.status === 'open';
    const about = option.estimate ? '≈ ' : '';
    const ahead = (lvl: number) => sign * (lvl - price) > 0;
    const trig = real(option.trigger) ? option.trigger : option.entry;
    const roleTag = option.role === 'alt' ? 'สำรอง ' : '';
    const status: SceneStatus = waiting
      ? {
        tone: 'wait',
        title: [
          `รอ ${roleTag}${sideWord} · ปิด${long ? 'เหนือ' : 'ใต้'} ${format(trig)}`,
          `รอ ${shortSide} ${format(trig)}`,
        ],
        detail: !known ? NO_PRICE
          : ahead(trig) ? [...when('อีก ' + far(trig)), 'อีก ' + far(trig) + ' · ยังไม่เข้า']
          : [...when(long ? 'ราคาเหนือแล้ว' : 'ราคาต่ำกว่าแล้ว'), 'รอแท่ง H4 ปิดยืนยัน'],
        dots: {done: 0, total: 3},
      }
      : ready
      ? {
        tone: practice ? 'muted' : 'go',
        title: [
          exit.kind === 'trail' ? `${shortSide} ได้ · เลื่อน SL ตาม` : `${shortSide} ได้ · เป้า ${about}${format(exit.target)}`,
          `${shortSide} ได้`,
        ],
        detail: [statusText],
        dots: {done: 1, total: 3},
      }
      : {
        tone: 'muted',
        title: [
          exit.kind === 'trail'
            ? `${practice ? 'ไม้ซ้อมจำลอง' : 'ไม้จำลองระบบ'} ${sideWord} · เลื่อน SL ตาม`
            : `${practice ? 'ไม้ซ้อมจำลอง' : 'ไม้จำลองระบบ'} ${sideWord} · เป้า ${format(exit.target)}`,
          `${practice ? 'ไม้ซ้อม' : 'ไม้จำลอง'} ${shortSide}`,
        ],
        detail: !known ? NO_PRICE
          : isTrail ? ['SL เลื่อนตาม ' + format(option.stop) + ' · ไม่ไล่ราคา']
          : [ahead(target!) ? 'อีก ' + far(target!) + ' · ไม่ไล่ราคา' : 'ถึงราคาเป้าแล้ว · รอแท่งยืนยัน'],
        dots: {done: 2, total: 3},
      };
    if (pinned && !waiting) return {...empty(status), strength: 'strong'};

    const level = (key: string, value: number, tone: Tone, words: string[], extra?: Partial<SceneLevel>): SceneLevel =>
      ({key, price: value, tone, labels: words.map(word => word + ' ' + about + format(value)), ...extra});
    const entryLabels = practice
      ? (waiting ? [`รอ ${shortSide}`, shortSide] : [shortSide, shortSide])
      : (waiting ? [`รอ ${sideWord}`, sideWord] : [`เข้า ${sideWord}`, sideWord]);
    const stopLabels = isTrail && open ? ['SL เลื่อนตาม', 'SL'] : ['หยุด (SL)', 'หยุด', 'SL'];
    const sceneLevels: SceneLevel[] = [
      ...(target !== undefined ? [level('target', target, 'target', ['เป้า (TP)', 'เป้า', 'TP'], {watch: open})] : []),
      level('entry', option.entry, 'entry', entryLabels, {gate: true, passed: !waiting, watch: waiting || ready}),
      level('stop', option.stop, 'stop', stopLabels),
    ];
    const sceneBoxes: SceneBox[] = [
      ...(target !== undefined ? [{key: 'target', tone: 'target' as const, from: option.entry, to: target}] : []),
      {key: 'stop', tone: 'stop', from: option.entry, to: option.stop},
    ];
    // Trail plans never fabricate a target, so their route stops at entry (when waiting) and has no target ring.
    const route = target !== undefined
      ? (waiting ? (ahead(option.entry) ? [option.entry, target] : []) : open ? [target] : [option.entry, target])
      : (waiting && ahead(option.entry) ? [option.entry] : []);
    const next = waiting ? (ahead(option.entry) ? option.entry : undefined)
      : target !== undefined && ahead(target) ? target : undefined;
    return {
      strength: waiting ? 'faint' : 'strong',
      levels: sceneLevels,
      boxes: sceneBoxes,
      route,
      routeSolid: !waiting,
      ring: target !== undefined && route.length > 0,
      ...rule(next, price, format),
      status,
    };
  }

  if (state === 'off') {
    // Nothing to buy yet, so only the two closes that are still ahead: no entry, stop or target.
    const closes: {key: string; level: number; frame: string}[] = magicEdgeGates(plan, price, format).filter(gate => gate.ahead);
    // Two closes written as the same number are one line, with one number and one label.
    const both = closes.length === 2 && format(closes[0].level) === format(closes[1].level);
    const ahead = both ? [{key: 'h4d1', level: Math.max(closes[0].level, closes[1].level), frame: 'H4+D1'}] : closes;
    // Numbered in the order the route passes them: the nearer close is 1, whichever frame it is.
    const order = [...ahead].sort((a, b) => a.level - b.level);
    const gates = ahead.map((item): SceneLevel => {
      const {key, level, frame} = item, visit = order.indexOf(item), dot = visit + 1, at = format(level);
      return {key, price: level, tone: 'entry', gate: true, dot, visit, onLine: true,
        labels: both ? ['H4 และ D1 ปิดเหนือ ' + at, 'H4+D1 ' + at]
          : ['ด่าน ' + dot + ' · ' + frame + ' ปิดเหนือ ' + at, frame + ' ปิดเหนือ ' + at, frame + ' เหนือ ' + at, 'ด่าน ' + frame + ' ' + at, frame + ' ' + at]};
    });
    const route = order.map(item => item.level);
    const near = order[0];
    // The nearest close is the one to watch, whichever frame it is.
    for (const item of gates) if (item.price === route[0]) { item.watch = true; break; }
    const detail = !known ? NO_PRICE
      : real(plan.trendAbove) && price >= plan.trendAbove ? [...when('ราคาเหนือด่าน D1 แล้ว'), 'ราคาเหนือด่าน D1 แล้ว · รอ D1 ปิด', 'รอแท่ง D1 ปิดยืนยัน']
      : near ? [...when('ด่านใกล้สุด ' + near.frame + ' อีก ' + far(near.level)), 'ด่านใกล้สุด ' + near.frame + ' อีก ' + far(near.level), 'ด่านใกล้อีก ' + far(near.level)] : ['รอแท่งปิดยืนยัน'];
    return {strength: 'faint', levels: gates, boxes: [], route, routeSolid: false, ring: false, ...rule(near?.level, price, format),
      status: {tone: 'muted', title: ['ยังไม่เข้า · D1 ยังไม่ขึ้น'], detail, dots: {done: 0, total: 2}}};
  }

  if (!levels) return empty({tone: 'muted', title: ['ยังไม่มีแผน'], detail: [statusText]});
  if (![levels.entry, levels.stop, levels.target, ...(state === 'wait' ? [plan.trigger] : [])].every(real)) return noPrices();
  const target = levels.target!;
  const about = state === 'wait' || plan.estimate ? '≈ ' : '';
  const won = plan.result === 'target';
  const status: SceneStatus = state === 'wait' ? {tone: 'wait', title: ['รอ · H4 ปิดเหนือ ' + format(plan.trigger)],
    detail: !known ? NO_PRICE : price < plan.trigger ? [...when('อีก ' + far(plan.trigger)), 'อีก ' + far(plan.trigger) + ' · ยังไม่เข้า']
      : [...when('ราคาเหนือแล้ว'), 'ราคาเหนือแล้ว · รอแท่ง H4 ปิด'], dots: {done: 0, total: 3}}
    : state === 'go' ? {tone: 'go', title: ['Buy ได้ · เป้า ' + about + format(target), 'Buy ได้'], detail: [statusText], dots: {done: 1, total: 3}}
    : state === 'open' ? {tone: 'go', title: ['ถืออยู่ · ไปเป้า ' + format(target)],
      detail: !known ? NO_PRICE : [price < target ? 'อีก ' + far(target) + ' · ไม่ไล่ราคา' : 'ถึงราคาเป้าแล้ว · รอแท่งยืนยัน'], dots: {done: 2, total: 3}}
    : {tone: won ? 'go' : 'stop', title: [won ? 'จบไม้ · ถึงเป้าแล้ว' : 'จบไม้ · ชน SL แล้ว'], detail: ['รอสัญญาณใหม่'], dots: {done: won ? 3 : 2, total: 3}};
  // The pinned position tool already carries the levels.
  if (pinned && state !== 'wait') return {...empty(status), strength: state === 'done' ? 'faded' : 'strong'};

  const waiting = state === 'wait', done = state === 'done';
  const level = (key: string, value: number, tone: Tone, words: string[], extra?: Partial<SceneLevel>): SceneLevel =>
    ({key, price: value, tone, labels: words.map(word => word + ' ' + about + format(value)), ...extra});
  // Once the price is past the waiting line or the target, no distance is left to measure.
  const next = done || waiting && price >= levels.entry ? undefined : waiting ? levels.entry : price < target ? target : undefined;
  return {
    strength: done ? 'faded' : waiting ? 'faint' : 'strong',
    levels: [
      level('target', target, 'target', ['เป้า (TP)', 'เป้า', 'TP'], {watch: state === 'open', passed: done && won}),
      level('entry', levels.entry, 'entry', ['เข้า Buy', 'Buy'], {gate: true, passed: !waiting, watch: waiting || state === 'go'}),
      level('stop', levels.stop, 'stop', ['หยุด (SL)', 'หยุด', 'SL']),
    ],
    boxes: [{key: 'target', tone: 'target', from: levels.entry, to: target}, {key: 'stop', tone: 'stop', from: levels.entry, to: levels.stop}],
    // Once the price is past the waiting line, only the close is missing: no path is drawn back down to it.
    route: done || waiting && price >= levels.entry ? [] : state === 'open' ? [target] : [levels.entry, target],
    routeSolid: !waiting, ring: !done,
    ...rule(next, price, format),
    status,
  };
}

export function zoneScene(setup: MagicSetup, state: MagicProgress['state'], price: number, format: Format, pinned: boolean, live: boolean): Scene {
  if (![setup.entry, setup.stop, setup.tp1].every(real)) return noPrices();
  const long = setup.side === 'long', sign = long ? 1 : -1, side = long ? 'Buy' : 'Sell';
  // A second target that is there but unreadable still counts as one: the trade is not over at the first.
  const two = setup.tp2 !== undefined && setup.tp2 !== null;
  const tp2 = real(setup.tp2) ? setup.tp2 : undefined;
  const known = latest(price);
  const ahead = (level: number) => sign * (level - price) > 0;
  const far = (level: number) => format(Math.abs(level - price));
  const waiting = state === 'waiting' || state === 'broken' || state === 'in-zone';
  const running = state === 'active' || state === 'tp1' && two;
  const reached = state === 'tp2' || state === 'tp1' && !two;
  const breakout = setup.kind === 'breakout' && state === 'waiting';
  const over = long ? 'เหนือ' : 'ใต้';

  const status = ((): SceneStatus => {
    const dots = (done: number) => ({done, total: 3});
    if (state === 'waiting' && setup.kind === 'pullback') return {tone: 'wait',
      title: [long ? 'รอ · ราคาย่อเข้าโซน Buy' : 'รอ · ราคาเด้งเข้าโซน Sell', long ? 'รอ · ย่อเข้าโซน Buy' : 'รอ · เด้งเข้าโซน Sell'],
      // A pullback long waits for the price to come down to the zone, a short for it to come up.
      detail: !known ? NO_PRICE : ahead(setup.entry) ? ['อยู่ในโซน · รอแท่งปิดยืนยัน'] : ['อีก ' + far(setup.entry) + ' · แล้วรอแท่งปิดยืนยัน', 'อีก ' + far(setup.entry)], dots: dots(0)};
    if (state === 'waiting') return {tone: 'wait', title: ['รอ · ปิด' + over + (long ? 'แนวต้าน ' : 'แนวรับ ') + format(setup.entry), 'รอ · ปิด' + over + ' ' + format(setup.entry)],
      detail: !known ? NO_PRICE : ahead(setup.entry) ? ['อีก ' + far(setup.entry) + ' · แล้วรอย้อนทดสอบ', 'อีก ' + far(setup.entry)] : ['ผ่านราคาแล้ว · รอแท่งปิด'], dots: dots(0)};
    if (state === 'broken') return {tone: 'wait', title: ['รอ · ย้อนทดสอบโซน'], detail: [(long ? 'ทะลุ' : 'หลุด') + 'แล้ว · ยังไม่เข้า'], dots: dots(1)};
    if (state === 'in-zone') return {tone: 'wait', title: ['อยู่ในโซน · รอแท่งปิด'], detail: ['ปิด' + over + ' ' + format(setup.entry) + ' ถึงจะเข้า'], dots: dots(1)};
    if (state === 'active') return {tone: 'go', title: ['ถือ ' + side + ' · ไปเป้า ' + (two ? '1 ' : '') + format(setup.tp1)],
      detail: !known ? NO_PRICE : [ahead(setup.tp1) ? 'อีก ' + far(setup.tp1) : 'ถึงราคาเป้าแล้ว'], dots: dots(2)};
    if (running) return {tone: 'go', title: tp2 === undefined ? ['ถึงเป้า 1 แล้ว · ไปเป้า 2', 'ไปเป้า 2'] : ['ถึงเป้า 1 แล้ว · ไปเป้า 2 ' + format(tp2), 'ไปเป้า 2 ' + format(tp2)],
      detail: !known || tp2 === undefined ? NO_PRICE : [ahead(tp2) ? 'อีก ' + far(tp2) : 'ถึงราคาเป้าแล้ว'], dots: dots(2)};
    if (reached) return {tone: 'go', title: ['จบไม้ · ถึงเป้าแล้ว'], detail: ['รอแผนใหม่'], dots: dots(3)};
    if (state === 'stopped') return {tone: 'stop', title: ['จบไม้ · ชน SL แล้ว'], detail: ['รอแผนใหม่'], dots: dots(2)};
    if (state === 'cancelled') return {tone: 'muted', title: ['ยกเลิกแผน'], detail: ['หลุดจุดยกเลิกก่อนยืนยัน']};
    return {tone: 'muted', title: ['ไม่ไล่ราคา'], detail: ['ถึงเป้าโดยไม่เข้าโซน']};
  })();

  const rr = (value?: number) => real(value) ? ' · ≤' + value.toFixed(1) + 'R' : '';
  const target = (key: 'tp1' | 'tp2', value: number, ratio: number | undefined, watch: boolean): SceneLevel => {
    const [word, short] = !two ? ['เป้า (TP)', 'TP'] : key === 'tp1' ? ['เป้า 1', 'TP1'] : ['เป้า 2', 'TP2'];
    return {key, price: value, tone: 'target', watch, passed: reached || key === 'tp1' && state === 'tp1',
      labels: [word + ' ' + format(value) + rr(ratio), word + ' ' + format(value), short + ' ' + format(value)]};
  };
  // A cancelled or missed plan was never entered, so its line is only the planned entry.
  const entryWords = state === 'cancelled' || state === 'missed' ? 'จุดเข้าในแผน ' : (waiting ? 'รอ ' : 'เข้า ') + side + ' ';
  const levels: SceneLevel[] = [
    ...(tp2 === undefined ? [] : [target('tp2', tp2, setup.rr2, state === 'tp1')]),
    target('tp1', setup.tp1, setup.rr1, state === 'active'),
    {key: 'entry', price: setup.entry, tone: 'entry', gate: true, passed: running || reached, watch: waiting,
      ...(waiting ? {dot: breakout ? 2 : 1, visit: breakout ? 1 : 0} : {}),
      labels: [entryWords + format(setup.entry), side + ' ' + format(setup.entry)]},
    {key: 'stop', price: setup.stop, tone: 'stop', labels: ['หยุด (SL) ' + format(setup.stop), 'หยุด ' + format(setup.stop), 'SL ' + format(setup.stop)]},
  ];
  const targets = tp2 === undefined ? [setup.tp1] : [setup.tp1, tp2];
  const zone = real(setup.entryLow) && real(setup.entryHigh);
  const route = state === 'tp1' && two ? targets.slice(1) : state === 'active' ? targets
    : breakout ? [setup.entry + (setup.tp1 - setup.entry) * .35, setup.entry, ...targets]
    : waiting ? [zone ? (setup.entryLow + setup.entryHigh) / 2 : setup.entry, ...targets] : [];
  // The ruler shows only a distance that is still ahead, the way the status label reads it.
  const next = state === 'active' ? ahead(setup.tp1) ? setup.tp1 : undefined
    : state === 'tp1' && two ? tp2 !== undefined && ahead(tp2) ? tp2 : undefined
    : state === 'broken' ? setup.entry
    : waiting && (state === 'waiting' && setup.kind === 'pullback' ? !ahead(setup.entry) : ahead(setup.entry)) ? setup.entry : undefined;
  return {
    strength: waiting ? 'faint' : running ? 'strong' : 'faded',
    // Pinned objects carry their own labels; only the live position tool has no second target.
    levels: pinned ? levels.filter(item => live && item.key === 'tp2') : levels,
    boxes: pinned ? [] : [
      {key: 'stop', tone: 'stop', from: setup.entry, to: setup.stop},
      {key: 'target', tone: 'target', from: setup.entry, to: setup.tp1},
      ...(tp2 === undefined ? [] : [{key: 'far', tone: 'target' as const, far: true, from: setup.tp1, to: tp2}]),
      ...(zone ? [{key: 'band', tone: 'band' as const, from: setup.entryLow, to: setup.entryHigh}] : []),
    ],
    route, routeSolid: running, ring: route.length > 0,
    ...rule(next, price, format),
    status,
  };
}

/** Close enough to size a label; Thai marks above and below a letter take no room of their own. */
export function textWidth(text: string, size: number) {
  let width = 0;
  for (const letter of text) width += /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/.test(letter) ? 0 : /[\u0E00-\u0E7F]/.test(letter) ? .62
    : /[A-Z]/.test(letter) ? .7 : /[ .,:·'()]/.test(letter) ? .32 : /[≈≤↑↓–]/.test(letter) ? .66 : .6;
  return width * size;
}

export type Frame = {
  width: number; height: number; leftInset: number; rightInset: number; narrow: boolean;
  lastX: number | null; barWidth: number; price: number; last?: {high: number; low: number};
  yAt: (price: number) => number | null;
  /** Legend, chips and order handles that lie over the plot. */
  keepClear: Rect[]; bottomInset: number;
};
export type Point = {x: number; y: number};
export type Pill = Rect & {key: string; tone: Tone; text: string; solid: boolean; edge?: 'up' | 'down'; fontSize: number; leader?: {x: number; from: number; to: number}};
export type Segment = [Point, Point, Point, Point];
export type Layout = {
  x0: number; x1: number;
  boxes: (SceneBox & {x: number; y: number; w: number; h: number; yFrom: number; yTo: number; band?: 'up' | 'down'})[];
  lines: {key: string; tone: Tone; y: number; gate: boolean; passed: boolean}[];
  pills: Pill[];
  route: Segment[]; now?: Point; ring?: Point; dots: (Point & {n: number})[];
  ruler?: {x: number; y1: number; y2: number; label?: Rect & {text: string; fontSize: number}};
  status: Rect & {title: string; detail: string; titleSize: number; detailSize: number; dots?: {x: number; y: number; done: number; total: number}};
  tailFrom: number;
};

export const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
/** Room a price label keeps from the status label and the chips: 6 px to the eye, plus both outlines. */
const CLEAR = 7;
const around = (area: Rect): Rect => ({x: area.x - CLEAR, y: area.y - CLEAR, w: area.w + CLEAR * 2, h: area.h + CLEAR * 2});

export function layoutScene(scene: Scene, frame: Frame): Layout {
  const {width, height, narrow, barWidth, price, yAt} = frame;
  const right = width - frame.rightInset, floor = height - frame.bottomInset;
  const gap = narrow ? 12 : 26, x1 = right - (narrow ? 4 : 12);
  const lastX = real(frame.lastX) ? frame.lastX : null;
  const anchor = lastX ?? right * .7;
  const x0 = Math.min(Math.max(anchor + gap, x1 - (narrow ? 170 : 300), frame.leftInset + 8), x1 - 48);
  const tailFrom = Math.max(frame.leftInset, x0 - 210);

  // --- The one filter before drawing: a price that is not a number, or that the chart cannot place yet, is left out. ---
  const yOf = (value: number) => { const y = real(value) ? yAt(value) : null; return real(y) ? y : null; };
  /** Where a price is: on the chart, or past its top or bottom. Nothing when the chart has no coordinate for it. */
  const place = (value: number): {y: number; off?: 'up' | 'down'} | null => {
    const y = yOf(value);
    return y === null ? null : y < 6 ? {y, off: 'up'} : y > floor - 6 ? {y, off: 'down'} : {y};
  };
  const levels = scene.levels.flatMap(level => { const at = place(level.price); return at ? [{level, at}] : []; });

  const highY = frame.last ? yOf(frame.last.high) : null, lowY = frame.last ? yOf(frame.last.low) : null;
  const candle: Rect | null = lastX !== null && highY !== null && lowY !== null && lastX > 0 && lastX < right
    ? {x: lastX - barWidth / 2 - 3, y: highY - 3, w: barWidth + 6, h: lowY - highY + 6} : null;

  // --- The one status label, top left, past an open card and under the legend. ---
  const titleSize = narrow ? 13 : 14, detailSize = narrow ? 11 : 12;
  const statusX = narrow ? 8 : Math.max(10, frame.leftInset + 8);
  const room = right - statusX - 4;
  // Beside the plan is better than on top of it, when the words allow.
  const beside = levels.length ? Math.min(room, x0 - statusX - 6) : room;
  const {dots} = scene.status;
  const dotsW = dots ? (dots.total - 1) * 18 + 8 : 0;
  const titleWidth = (text: string) => textWidth(text, titleSize) * 1.07 + 28;
  const detailWidth = (text: string) => textWidth(text, detailSize) + 28;
  // Cut words before dropping the progress dots, and drop the dots before covering the plan.
  const arrange = (space: number, withDots: boolean) => {
    for (const title of scene.status.title) for (const detail of scene.status.detail) {
      if (!withDots) {
        const w = Math.max(titleWidth(title), detailWidth(detail));
        if (w <= space) return {title, detail, w, low: false, showDots: false};
        continue;
      }
      // The dots ride on the title line, or move down beside the shorter line when that keeps the label narrow.
      const onTitle = Math.max(titleWidth(title) + dotsW + 16, detailWidth(detail));
      const onDetail = Math.max(titleWidth(title), detailWidth(detail) + dotsW + 14);
      if (Math.min(onTitle, onDetail) <= space) return {title, detail, w: onTitle <= space ? onTitle : onDetail, low: onTitle > space, showDots: true};
    }
  };
  const choose = (spaces: number[]) => spaces.flatMap(space => [dots ? arrange(space, true) : undefined, arrange(space, false)]).find(Boolean);
  const statusH = narrow ? 40 : 44, fontSize = narrow ? 11 : 12, pillH = narrow ? 20 : 22;
  const topFor = (width: number) => {
    let y = 10;
    for (const area of [...frame.keepClear].sort((a, b) => a.y - b.y))
      if (overlaps({x: statusX, y, w: width, h: statusH}, area)) y = area.y + area.h + 6;
    return y;
  };
  let pick = choose([beside, room])
    ?? {title: scene.status.title.at(-1)!, detail: scene.status.detail.at(-1)!, w: room, low: false, showDots: false};
  // The latest candle and the gate's own label come first at the top of the chart: the status narrows for them.
  const claimed: Rect[] = candle ? [candle] : [];
  const gate = levels.find(item => item.level.key === 'entry');
  if (gate) {
    const w = textWidth(gate.level.labels.at(-1)!, fontSize) * 1.06 + 16;
    claimed.push(around({x: x1 - 2 - w, y: gate.at.y - pillH / 2, w, h: pillH}));
  }
  // Arrow labels stack down from the top edge: two of them reach the status label's row, so it narrows for them.
  const above = levels.filter(item => item.at.off === 'up');
  const arrowW = above.length ? Math.max(...above.map(item => textWidth('↑ ' + item.level.labels.at(-1)!, fontSize) * 1.06 + 16)) : 0;
  if (above.length) claimed.push(around({x: x1 - 2 - arrowW, y: 3, w: arrowW, h: above.length * (pillH + 1)}));
  const narrowFor = (areas: Rect[]) => {
    const hit = areas.filter(area => overlaps({x: statusX, y: topFor(pick!.w), w: pick!.w, h: statusH}, area));
    if (hit.length) pick = choose([Math.min(...hit.map(area => area.x - statusX - 2))]) ?? pick;
  };
  narrowFor(claimed);
  // A gold number cannot leave its line, so the status label also leaves it a place left of the arrow labels.
  if (above.length) narrowFor(levels.filter(item => item.level.onLine && !item.at.off)
    .map(item => ({x: x1 - arrowW - 26, y: item.at.y - 10, w: 20, h: 20})));
  const statusOf = ({title, detail, low, showDots, w}: NonNullable<typeof pick>): Layout['status'] => {
    const statusW = Math.min(room, w), top = topFor(statusW);
    const spots = [top, ...(candle ? [candle.y + candle.h + 8] : []), floor - statusH - 8];
    const statusY = spots.find(y => y >= 0 && y + statusH <= floor && !(candle && overlaps({x: statusX, y, w: statusW, h: statusH}, candle))) ?? top;
    return {x: statusX, y: statusY, w: statusW, h: statusH, title, detail, titleSize, detailSize,
      dots: showDots ? {x: statusX + statusW - 14 - dotsW + 4, y: statusY + (low ? statusH - (narrow ? 11 : 13) : narrow ? 13 : 15), done: dots!.done, total: dots!.total} : undefined};
  };
  let status = statusOf(pick);

  const boxes: Layout['boxes'] = scene.boxes.flatMap(box => {
    const a = place(box.from), b = place(box.to);
    if (!a || !b || a.off && a.off === b.off) return [];
    const yFrom = clamp(a.y, 0, floor), yTo = clamp(b.y, 0, floor);
    const span = Math.abs(yTo - yFrom), off = b.off ?? a.off;
    // A level far off the chart would paint half the screen: only a faint edge shows which way it is.
    if (off && span > floor * .45) {
      if (box.tone === 'band') return [];
      const y = off === 'up' ? 0 : floor - 44;
      return [{...box, x: x0, w: x1 - x0, y, h: 44, yFrom: off === 'up' ? 44 : y, yTo: off === 'up' ? 0 : floor, band: off}];
    }
    return [{...box, x: x0, w: x1 - x0, y: Math.min(yFrom, yTo), h: Math.max(2, span), yFrom, yTo}];
  });
  const lines = levels.flatMap(({level, at}) =>
    at.off ? [] : [{key: level.key, tone: level.tone, y: at.y, gate: Boolean(level.gate), passed: Boolean(level.passed)}]);

  // --- Labels share one column against the right edge; each takes the longest wording with room at its height. ---
  const pillRight = x1 - 2;
  const minX = narrow ? 4 : frame.leftInset + 8;
  const taking = (): Rect[] => [...[status, ...frame.keepClear].map(around), ...(candle ? [candle] : [])];
  let fixed = taking();
  const entryY = levels.find(item => item.level.key === 'entry')?.at.y ?? null;
  const gates = levels.filter(item => item.level.gate).map(item => item.level.price);
  const pillWidth = (text: string) => textWidth(text, fontSize) * 1.06 + 16;
  const items = levels.map(({level, at}) => {
    const lift = pillH / 2 + 11, small = pillH / 2 + 3;
    let centre = at.off === 'up' ? pillH / 2 + 3 : at.off === 'down' ? floor - pillH / 2 - 3 : at.y;
    if (at.off) { /* Arrow labels wait at the edge their level is past. */ }
    else if (level.key === 'entry') { /* The gate carries its own label. */ }
    else if (entryY !== null) {
      // Stop and target labels sit just outside their box, clear of the route that runs inside it.
      const out = at.y <= entryY ? -1 : 1;
      const last = level.key === 'stop' || scene.route.at(-1) === level.price || !scene.route.includes(level.price);
      centre += out * (last ? level.key === 'stop' ? small : lift : -small);
      if (centre - pillH / 2 < 2 || centre + pillH / 2 > floor - 2) centre = at.y - out * lift;
    } else if (level.gate) {
      // Two gates: the higher label goes above its line and the lower one below.
      centre += gates.length > 1 && level.price === Math.min(...gates) ? lift : -lift;
    }
    const arrow = at.off === 'up' ? '↑ ' : at.off === 'down' ? '↓ ' : '';
    const texts = level.labels.map(text => arrow + text);
    const band = {x: 0, y: centre - pillH / 2, w: pillRight, h: pillH};
    const limit = Math.max(minX, ...fixed.filter(area => area.x < pillRight && overlaps(band, area)).map(area => area.x + area.w));
    // Words are cut before a label reaches back over the candles.
    const past = lastX !== null && lastX > 0 && lastX < right ? lastX + barWidth / 2 + 6 : 0;
    const text = texts.find(item => pillRight - pillWidth(item) >= Math.max(limit, past)) ?? texts.at(-1)!;
    return {level, at, text, texts, w: pillWidth(text), want: centre};
  });
  type Item = typeof items[number];
  const columnLeft = items.length ? pillRight - Math.max(...items.map(item => item.w)) : x1;

  // --- The route: the gate first, then on to the target. ---
  const startY = latest(price) ? yOf(price) : null;
  const path = scene.route.flatMap((value, i) => { const at = place(value); return at ? [{at, i}] : []; });
  const hasRoute = path.length > 0 && lastX !== null && lastX > 0 && lastX < x1 - 40 && startY !== null;
  const firstX = clamp(Math.min(columnLeft - 16, x0 + (x1 - x0) * .25), x0 + 6, Math.max(x0 + 6, x1 - 40));
  const endX = x1 - 14;
  const steps = scene.route.length;
  const stepX = scene.route.map((_, i) => i === steps - 1 ? steps === 1 ? clamp(columnLeft - 14, x0 + 30, endX) : endX
    : firstX + (endX - firstX) * [0, .24, .56][Math.min(i, 2)]);
  // A route that only passes gates ends on the last one, not out at the target's place.
  if (!scene.ring && steps > 1) stepX[steps - 1] = clamp(columnLeft - 14, firstX + 30, endX);
  if (!scene.ring && steps === 1) stepX[0] = firstX;

  const pills: Pill[] = [];
  const route: Segment[] = [];
  const dotsOut: Layout['dots'] = [];
  let ring: Point | undefined, now: Point | undefined;
  const samples: Point[] = [];
  let crowded = false;

  const pill = ({level, at}: Item, rect: Rect, text: string): Pill => {
    const centre = rect.y + rect.h / 2;
    return {...rect, key: level.key, tone: level.tone, text, fontSize, solid: Boolean(level.watch), edge: at.off,
      leader: !at.off && Math.abs(centre - at.y) > pillH + 4 ? {x: rect.x + rect.w - 12, from: at.y, to: centre > at.y ? rect.y : rect.y + rect.h} : undefined};
  };

  // A label takes the free spot nearest to where it wants to be; it never lands on a marker, a candle or another label.
  const put = (item: Item) => {
    const {level, at, w} = item;
    const markers: Rect[] = [...dotsOut, ...(ring ? [ring] : []), ...(now ? [now] : [])].map(point => ({x: point.x - 10, y: point.y - 10, w: 20, h: 20}));
    const taken = [...fixed, ...markers, ...pills];
    const crossing = levels.filter(other => other.level !== level && !other.at.off).map(other => other.at.y);
    const covers = (rect: Rect) => samples.some(point => point.x > rect.x - 3 && point.x < rect.x + rect.w + 3 && point.y > rect.y - 3 && point.y < rect.y + rect.h + 3);
    const crosses = (rect: Rect) => rect.x + rect.w > x0 && crossing.some(line => line > rect.y && line < rect.y + rect.h);
    // Higher prices keep their labels higher.
    const upsets = (rect: Rect) => pills.some(other => { const price = scene.levels.find(entry => entry.key === other.key)!.price;
      return price !== level.price && (price > level.price) !== (other.y < rect.y); });
    // Against the right edge first; a few pixels further when that clears the status label;
    // and left of the plan for when the edge is full.
    const home = pillRight - w, aside = status.x + status.w + CLEAR;
    const columns = [
      {x: home, extra: 0},
      ...(aside > home ? [{x: aside, extra: aside - home}] : []),
      {x: Math.max(minX, Math.min(x0, stepX[0] ?? x0) - 12 - w), extra: level.key === 'entry' ? 24 : 54},
    ].filter(column => column.x >= 0 && column.x + w <= right - 1);
    let best: {rect: Rect; cost: number} | undefined;
    for (const column of columns) {
      for (let y = 3; y <= floor - pillH - 3; y++) {
        const rect = {x: column.x, y, w, h: pillH};
        const centre = y + pillH / 2;
        let cost = Math.abs(centre - item.want) + Math.abs(centre - at.y) * (at.off ? 0 : .2) + column.extra;
        if (best && cost >= best.cost) continue;
        if (taken.some(area => overlaps(rect, area))) continue;
        // Covering the route costs more than changing columns or moving well away from the level.
        if (covers(rect)) cost += 400;
        if (crosses(rect)) cost += 20;
        if (upsets(rect)) cost += 100;
        if (!best || cost < best.cost) best = {rect, cost};
      }
    }
    // No free spot: the whole set is placed again, so nothing is ever put on top of something else.
    if (!best) { crowded = true; return; }
    let rect = best.rect;
    let text = item.text;
    // A desktop target label pushed left of its box, onto the candles, takes shorter words inside the box when they fit nearby.
    if (!narrow && !at.off && level.tone === 'target' && rect.x < x0) for (const words of item.texts) {
      const size = pillWidth(words), x = pillRight - size;
      if (x < x0 + 4) continue;
      const free = Array.from({length: pillH * 4 + 1}, (_, i) => ({x, y: item.want - pillH / 2 + (i % 2 ? (i + 1) / 2 : -i / 2), w: size, h: pillH}))
        .find(spot => spot.y >= 3 && spot.y <= floor - pillH - 3 && !taken.some(area => overlaps(spot, area)) && !covers(spot) && !crosses(spot) && !upsets(spot));
      if (free) { rect = free; text = words; break; }
    }
    pills.push(pill(item, rect, text));
  };

  // --- No room the usual way: every label goes short and all are placed together, in price order. ---
  type Short = {item: Item; text: string; w: number};
  const arrangeAll = (list: Short[]) => {
    const grown = (rect: Rect): Rect => ({x: rect.x - 1, y: rect.y - 1, w: rect.w + 2, h: rect.h + 2});
    const clear = (rect: Rect, taken: Rect[]) => rect.x >= minX && rect.x + rect.w <= right - 1 && rect.y >= 3 && rect.y <= floor - pillH - 3
      && !taken.some(area => overlaps(rect, area));
    // Distance from where each label wants to be, and far more for a lower price sitting above a higher one.
    const miss = (rects: Rect[]) => rects.reduce((sum, rect, i) => sum + Math.abs(rect.y + pillH / 2 - list[i].item.want)
      + Math.abs(rect.x + rect.w - pillRight) * .5
      + rects.slice(i + 1).filter((other, j) => list[i].item.level.price > list[i + 1 + j].item.level.price && rect.y >= other.y).length * 1000, 0);
    const orders = (rest: number[]): number[][] => rest.length
      ? rest.flatMap(first => orders(rest.filter(i => i !== first)).map(tail => [first, ...tail])) : [[]];
    let best: Rect[] | undefined, cost = Infinity;
    // Four labels at most, so every order of placing them is tried, filling rows first and then columns first.
    for (const order of orders(list.map((_, i) => i))) for (const rowsFirst of [true, false]) {
      const rects: Rect[] = [], taken = [...fixed];
      for (const i of order) {
        const {w} = list[i], home = pillRight - w;
        const xs = [home, minX, right - 1 - w, ...taken.flatMap(area => [area.x - w, area.x + area.w])];
        const ys = [3, floor - pillH - 3, ...taken.flatMap(area => [area.y - pillH, area.y + area.h])];
        let spot: Rect | undefined, score = Infinity;
        for (const x of xs) for (const y of ys) {
          const value = rowsFirst ? y * 1e5 + Math.abs(x - home) : Math.abs(x - home) * 1e5 + y;
          if (value < score && clear({x, y, w, h: pillH}, taken)) { spot = {x, y, w, h: pillH}; score = value; }
        }
        if (!spot) break;
        rects[i] = spot; taken.push(grown(spot));
      }
      if (taken.length - fixed.length < list.length) continue;
      const total = miss(rects);
      if (total < cost) { best = rects; cost = total; }
    }
    if (!best) return;
    // Then each label settles as near its own line as the others allow.
    let chosen: Rect[] = best;
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < chosen.length; i++) {
      const taken = [...fixed, ...chosen.filter((_, j) => j !== i).map(grown)];
      for (const x of [chosen[i].x, pillRight - list[i].w]) for (let y = 3; y <= floor - pillH - 3; y++) {
        const spot = {x, y, w: list[i].w, h: pillH};
        if (!clear(spot, taken)) continue;
        const moved: Rect[] = chosen.map((rect, j) => j === i ? spot : rect), total = miss(moved);
        if (total < cost) { chosen = moved; cost = total; }
      }
    }
    return chosen;
  };
  /** The lowest goes first when there is no room for everything: passed, target 2, target, entry, watched, stop. */
  const need = ({key, tone, watch, passed}: SceneLevel) => key === 'stop' ? 5 : watch ? 4 : passed ? 0 : key === 'tp2' ? 1 : tone === 'target' ? 2 : 3;
  const repack = (): Pill[] => {
    const short = items.map(item => ({item, text: item.texts.at(-1)!, w: pillWidth(item.texts.at(-1)!)}))
      .sort((a, b) => b.item.level.price - a.item.level.price);
    while (short.length) {
      const rects = arrangeAll(short);
      if (rects) return short.map((entry, i) => pill(entry.item, rects[i], entry.text));
      short.splice(short.reduce((least, entry, i) => need(entry.item.level) < need(short[least].item.level) ? i : least, 0), 1);
    }
    return [];
  };

  // --- Numbers: 20 px across, clear of every label, inside the plot and 22 px from each other. ---
  const disc = ({x, y}: Point): Rect => ({x: x - 10, y: y - 10, w: 20, h: 20});
  const fits = (at: Point, blockers: Rect[]) => at.x >= 10 && at.x <= right - 10 && at.y >= 10 && at.y <= floor - 10
    && !blockers.some(area => overlaps(disc(at), area)) && dotsOut.every(dot => Math.hypot(dot.x - at.x, dot.y - at.y) >= 22);
  /** A gold number never leaves its line: it steps left past what is in the way, then right, or is not shown. */
  const alongLine = (y: number, wanted: number, forward: number) => {
    const blockers = [status, ...frame.keepClear, ...pills];
    const edges = [...blockers, ...dotsOut.map(disc)];
    const from = tailFrom + 10, to = x1 - 10, start = clamp(wanted, from, to);
    const spots = [start,
      ...edges.map(area => area.x - 11).filter(x => x < start).sort((a, b) => b - a),
      ...edges.map(area => area.x + area.w + 11).filter(x => x > start).sort((a, b) => a - b),
    ].filter(x => x >= from && x <= to && fits({x, y}, blockers));
    // On the route ahead of the price if it can be, otherwise wherever the line is free of the candle too.
    return spots.find(x => x >= forward) ?? spots.find(x => !candle || !overlaps(disc({x, y}), candle));
  };
  const gateLevels = levels.filter(item => item.level.onLine && !item.at.off).sort((a, b) => a.level.visit! - b.level.visit!);

  // --- Route points, kept inside the plot and out from under the status label. ---
  const inPlot = (x: number, y: number) => {
    // Only the arrow labels matter here: a point stays on the near side of any that sits where it lands.
    const over = pills.filter(pill => x > pill.x - 11 && x < pill.x + pill.w + 11);
    const top = Math.max(x < status.x + status.w + 8 && status.y < floor / 2 ? status.y + status.h + 12 : 12, ...over.filter(pill => pill.edge === 'up').map(pill => pill.y + pill.h + 11));
    return clamp(y, top, Math.min(floor - 12, ...over.filter(pill => pill.edge === 'down').map(pill => pill.y - 11)));
  };
  const trace = () => {
    if (!hasRoute) {
      // With no room for a route the gold numbers still belong on their lines.
      for (const {level, at} of gateLevels) {
        const x = alongLine(at.y, x0 + (x1 - x0) * .25, Infinity);
        if (x !== undefined) dotsOut.push({x, y: at.y, n: level.dot!});
      }
      return;
    }
    now = {x: lastX!, y: startY!};
    const points: (Point & {off?: 'up' | 'down'; i: number})[] = [];
    for (const {at, i} of path) {
      const {off} = at;
      if (off) {
        // The path ends under the arrow label that says where it is heading.
        const marks = pills.filter(pill => pill.edge === off);
        const y = off === 'up' ? Math.max(12, ...marks.map(pill => pill.y + pill.h + 9)) : Math.min(floor - 12, ...marks.map(pill => pill.y - 9));
        points.push({x: clamp(pillRight - 40, x0 + 6, x1 - 14), y: inPlot(x1, y), off, i});
        break;
      }
      // A gold close: the path goes through the number, exactly on the close's own line.
      const gate = gateLevels.find(item => item.level.visit === i);
      const x = gate && alongLine(at.y, stepX[i], (points.at(-1)?.x ?? lastX! - 8) + 22);
      if (gate && x !== undefined) {
        dotsOut.push({x, y: at.y, n: gate.level.dot!});
        points.push({x, y: at.y, i});
      } else points.push({x: stepX[i], y: inPlot(stepX[i], at.y), i});
    }
    if (scene.ring && points.length && !points.at(-1)!.off) ring = {x: points.at(-1)!.x, y: points.at(-1)!.y};
    let from: Point = now;
    points.forEach((to, i) => {
      const mid = from.x + (to.x - from.x) / 2;
      // Leaving a gate the path turns away at once, so it does not run along the gate's label.
      route.push(i === 0 ? [from, {x: mid, y: from.y}, {x: mid, y: to.y}, to]
        : [from, {x: from.x + (to.x - from.x) * .35, y: from.y + (to.y - from.y) * .2}, {x: from.x + (to.x - from.x) * .55, y: to.y}, to]);
      from = to;
    });
    const number = (step: number, n: number) => {
      const point = points.find(item => item.i === step);
      if (point && !point.off && fits(point, [status, ...pills, ...(ring ? [disc(ring)] : [])])) dotsOut.push({x: point.x, y: point.y, n});
    };
    for (const {level} of levels) if (level.dot !== undefined && !level.onLine) number(level.visit!, level.dot);
    // The breakout itself is step 1, before the retest.
    if (levels.some(({level}) => level.dot === 2 && level.key === 'entry')) number(0, 1);
    for (const [a, b, c, d] of route) for (let step = 0; step <= 24; step++) {
      const t = step / 24, u = 1 - t;
      const along = (key: 'x' | 'y') => u * u * u * a[key] + 3 * u * u * t * b[key] + 3 * u * t * t * c[key] + t * t * t * d[key];
      samples.push({x: along('x'), y: along('y')});
    }
  };

  // Past the edge first: the route has to stop short of these.
  items.filter(item => item.at.off).sort((a, b) => a.at.off === 'up' ? b.level.price - a.level.price : a.level.price - b.level.price).forEach(put);
  trace();
  // Then the labels on the chart, the one to watch first.
  const rank = (level: SceneLevel) => level.watch ? 0 : level.key === 'entry' ? 1 : level.key === 'stop' ? 3 : 2;
  items.filter(item => !item.at.off).sort((a, b) => rank(a.level) - rank(b.level)).forEach(put);
  if (crowded) {
    pills.length = 0; route.length = 0; dotsOut.length = 0; samples.length = 0; ring = now = undefined;
    let most = {status, list: repack()};
    // Still not all of them: the status label takes shorter words, a step at a time, while that brings more labels back.
    for (let next = choose([status.w - 1]); next && most.list.length < items.length; next = choose([next.w - 1])) {
      status = statusOf(next);
      fixed = taking();
      const list = repack();
      if (list.length > most.list.length) most = {status, list};
    }
    status = most.status;
    fixed = taking();
    pills.push(...most.list);
    trace();
    // In a crowd the ring gives way to the labels.
    if (ring && pills.some(item => overlaps(item, disc(ring!)))) ring = undefined;
  }

  // --- How far the next price is, beside the latest candle: only while that price is on the screen. ---
  let ruler: Layout['ruler'];
  const to = scene.ruler === undefined ? null : place(scene.ruler);
  const rulerX = x0 - 10;
  if (!narrow && scene.distance && to && startY !== null && startY >= 3 && startY <= floor - 3 && floor >= 40
    && lastX !== null && rulerX >= lastX + barWidth / 2 + 3 && rulerX >= 4 && rulerX + 4 <= right) {
    const y1 = clamp(to.y, 12, floor - 12), y2 = startY;
    if (Math.abs(y1 - y2) > 26) {
      const text = scene.distance;
      const w = textWidth(text, 11.5) * 1.06 + 16, middle = clamp((y1 + y2) / 2 - 10, 3, floor - 23);
      const label = [{x: rulerX - 8 - w, y: middle, w, h: 20}, {x: rulerX + 8, y: middle, w, h: 20}]
        .find(rect => rect.x >= 0 && rect.x + rect.w <= right
          && ![...fixed, ...pills, ...dotsOut.map(dot => ({x: dot.x - 11, y: dot.y - 11, w: 22, h: 22}))].some(area => overlaps(rect, area)));
      ruler = {x: rulerX, y1, y2, label: label && {...label, text, fontSize: 11.5}};
    }
  }

  return {x0, x1, boxes, lines, pills, route, now, ring, dots: dotsOut, ruler, status, tailFrom};
}
