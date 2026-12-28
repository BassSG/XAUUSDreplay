import {z} from 'zod';

// Shared by the browser and the Worker. Every price here is computed from closed
// candles or from marks already on the chart; the model only chooses and explains.
export type MagicBar = {time: number; open: number; high: number; low: number; close: number};

const num = z.number().finite();
const barTuple = z.tuple([z.number().int().positive(), num, num, num, num])
  .refine(([, open, high, low, close]) => low <= Math.min(open, close) && high >= Math.max(open, close));
const barList = (max: number) => z.array(barTuple).max(max)
  .refine(bars => bars.every((bar, i) => i === 0 || bars[i - 1][0] < bar[0]));
export const MAGIC_LIMITS = {bars: 300, frameBars: 120, frames: 3, marks: 40} as const;

export const magicInputSchema = z.object({
  symbol: z.string().regex(/^[A-Z0-9._/-]{2,24}$/i),
  label: z.string().trim().min(1).max(24),
  mode: z.enum(['live', 'replay']),
  timeframeSeconds: z.number().int().min(1).max(604800),
  precision: z.number().int().min(0).max(8),
  asOf: z.number().int().positive(),
  price: num.positive(),
  bars: barList(MAGIC_LIMITS.bars).refine(bars => bars.length >= 30),
  frames: z.array(z.object({timeframeSeconds: z.number().int().min(1).max(604800), bars: barList(MAGIC_LIMITS.frameBars)}))
    .max(MAGIC_LIMITS.frames),
  marks: z.array(z.object({source: z.enum(['user', 'fibo', 'indy']), low: num, high: num}))
    .max(MAGIC_LIMITS.marks),
}).strict();
export type MagicInput = z.infer<typeof magicInputSchema>;

export type MagicSide = 'long' | 'short';
export type MagicTrend = {timeframe: string; dir: 'up' | 'down' | 'side'};
export type MagicZone = {id: string; low: number; high: number; price: number; sources: string[]; holds: number;
  strength: number; firstTime: number};
export type MagicCheck = {ok: boolean; label: string};
export type MagicSetup = {
  id: string; side: MagicSide; kind: 'pullback' | 'breakout'; zoneId: string;
  entryLow: number; entryHigh: number; entry: number; stop: number;
  tp1: number; tp2?: number; tp1Source: string; tp2Source?: string;
  rr1: number; rr2?: number; checks: MagicCheck[]; score: number; distanceAtr: number;
};
export type MagicBasis = {
  timeframe: string; timeframeSeconds: number; asOf: number; price: number; precision: number; atr: number;
  barCount: number; trends: MagicTrend[]; zones: MagicZone[]; setups: MagicSetup[];
};

export function magicTimeframe(seconds: number) {
  if (seconds === 604800) return 'W1';
  if (seconds >= 86400) return 'D' + seconds / 86400;
  return seconds >= 3600 ? 'H' + seconds / 3600 : 'M' + seconds / 60;
}

export function averageRange(bars: readonly MagicBar[], length = 14) {
  const recent = bars.slice(-length);
  const start = bars.length - recent.length;
  return recent.reduce((sum, bar, i) => {
    const previous = bars[start + i - 1]?.close ?? bar.open;
    return sum + Math.max(bar.high, previous) - Math.min(bar.low, previous);
  }, 0) / Math.max(1, recent.length);
}

function ema(bars: readonly MagicBar[], length: number) {
  const k = 2 / (length + 1);
  return bars.reduce((value, bar, i) => i ? value + k * (bar.close - value) : bar.close, 0);
}

function pivots(bars: readonly MagicBar[], radius: number) {
  const highs: {time: number; price: number}[] = [], lows: {time: number; price: number}[] = [];
  for (let i = radius; i < bars.length - radius; i++) {
    let high = true, low = true;
    for (let j = i - radius; j <= i + radius; j++) {
      if (j === i) continue;
      // The later of two equal extremes wins, so a flat top gives one pivot.
      if (bars[j].high > bars[i].high || (j > i && bars[j].high === bars[i].high)) high = false;
      if (bars[j].low < bars[i].low || (j > i && bars[j].low === bars[i].low)) low = false;
    }
    if (high) highs.push({time: bars[i].time, price: bars[i].high});
    if (low) lows.push({time: bars[i].time, price: bars[i].low});
  }
  return {highs, lows};
}

export function magicTrend(bars: readonly MagicBar[]): MagicTrend['dir'] {
  if (bars.length < 10) return 'side';
  const fast = ema(bars, 20), slow = ema(bars, 50);
  const {highs, lows} = pivots(bars, 2);
  const rising = (points: {price: number}[]) => points.length < 2 ? 0
    : Math.sign(points.at(-1)!.price - points.at(-2)!.price);
  const score = Math.sign(bars.at(-1)!.close - fast) + Math.sign(fast - slow) + rising(highs) + rising(lows);
  return score >= 2 ? 'up' : score <= -2 ? 'down' : 'side';
}

type Level = {low: number; high: number; time: number; source: string; weight: number};

/** How often price came to the zone and left on the side it came from. */
function countHolds(bars: readonly MagicBar[], low: number, high: number, atr: number) {
  let holds = 0, from: 'above' | 'below' | null = null, inside = false;
  for (const bar of bars) {
    const above = bar.close > high + atr * .5, below = bar.close < low - atr * .5;
    if (bar.low <= high && bar.high >= low) inside = true;
    if (!above && !below) continue;
    const side = above ? 'above' : 'below';
    if (inside && from === side) holds++;
    from = side;
    inside = false;
  }
  return holds;
}

const markNames = {user: 'เส้นที่คุณวาด', fibo: 'EBW Fibo', indy: 'All Indy'} as const;

function findZones(input: MagicInput, bars: MagicBar[], frames: {seconds: number; bars: MagicBar[]}[], atr: number) {
  const levels: Level[] = [];
  const name = magicTimeframe(input.timeframeSeconds);
  const add = (price: number, time: number, source: string, weight: number) =>
    levels.push({low: price, high: price, time, source, weight});
  const own = pivots(bars, bars.length >= 80 ? 3 : 2);
  for (const point of [...own.highs, ...own.lows]) add(point.price, point.time, 'สวิง ' + name, 1);
  frames.forEach((frame, i) => {
    const swing = pivots(frame.bars, 2);
    for (const point of [...swing.highs, ...swing.lows])
      add(point.price, point.time, 'สวิง ' + magicTimeframe(frame.seconds), 1.5 + i * .5);
    const last = frame.bars.at(-1);
    if (last && frame.seconds >= 86400) {
      const label = frame.seconds === 604800 ? 'สัปดาห์ก่อน' : 'วันก่อน';
      add(last.high, last.time, 'ไฮ' + label, 2);
      add(last.low, last.time, 'โลว์' + label, 2);
    }
  });
  for (const mark of input.marks) {
    const low = Math.min(mark.low, mark.high), high = Math.max(mark.low, mark.high);
    const source = markNames[mark.source], weight = mark.source === 'user' ? 2 : 1.5;
    // A tall box is not one level: only its edges are.
    if (high - low <= atr) levels.push({low, high, time: input.asOf, source, weight});
    else { add(low, input.asOf, source, weight); add(high, input.asOf, source, weight); }
  }
  const near = levels.filter(level => level.high >= input.price - atr * 14 && level.low <= input.price + atr * 14)
    .sort((a, b) => a.low + a.high - b.low - b.high);
  const groups: Level[][] = [];
  for (const level of near) {
    const group = groups.at(-1);
    if (group && level.high - Math.min(...group.map(item => item.low)) <= atr * .9 &&
      level.low - group.at(-1)!.high <= atr * .35) group.push(level);
    else groups.push([level]);
  }
  const pad = atr * .125;
  return groups.map((group): MagicZone => {
    let low = Math.min(...group.map(item => item.low)), high = Math.max(...group.map(item => item.high));
    const price = (low + high) / 2;
    if (high - low < pad * 2) { low = price - pad; high = price + pad; }
    const best = new Map<string, number>();
    for (const item of group) best.set(item.source, Math.max(best.get(item.source) ?? 0, item.weight));
    const holds = countHolds(bars, low, high, atr);
    const times = group.map(item => item.time).filter(time => time >= bars[0].time);
    return {id: '', low, high, price, holds, sources: [...best].sort((a, b) => b[1] - a[1]).map(([source]) => source),
      strength: [...best.values()].reduce((sum, weight) => sum + weight, 0) + Math.min(holds, 4) * .6 +
        Math.min(group.length - 1, 3) * .3,
      firstTime: times.length ? Math.min(...times) : bars[0].time};
  }).map((zone, i) => ({...zone, id: 'z' + (i + 1)}));
}

function findSetups(input: MagicInput, zones: MagicZone[], trends: MagicTrend[], atr: number) {
  const setups: MagicSetup[] = [];
  const higher = trends.slice(1).filter(trend => trend.dir !== 'side');
  for (const side of ['long', 'short'] as const) {
    const sign = side === 'long' ? 1 : -1;
    const want = side === 'long' ? 'up' : 'down';
    // near/far edge as seen by price moving with the trade.
    const front = (zone: MagicZone) => side === 'long' ? zone.high : zone.low;
    const back = (zone: MagicZone) => side === 'long' ? zone.low : zone.high;
    for (const zone of zones) {
      const distance = Math.max(0, zone.low - input.price, input.price - zone.high) / atr;
      if (distance > 6 || zone.strength < 1.5) continue;
      const kind = sign * (input.price - back(zone)) >= 0 ? 'pullback' : 'breakout';
      // Conservative: RR is measured from the worst edge of the entry zone.
      const entry = front(zone);
      const other = kind === 'pullback' ? back(zone)
        : entry - sign * Math.min(zone.high - zone.low, atr * .35);
      // Room beyond the zone, and never a stop inside one normal candle.
      const stop = sign > 0 ? Math.min(back(zone) - atr * .4, entry - atr * .8) : Math.max(back(zone) + atr * .4, entry + atr * .8);
      const risk = Math.abs(entry - stop);
      const ahead = zones.filter(item => item.id !== zone.id && item.strength >= 1.5 && sign * (back(item) - entry) > atr * .2)
        .sort((a, b) => sign * (back(a) - back(b)));
      const first = ahead.findIndex(item => sign * (back(item) - entry) >= risk);
      const blocked = first > 0 || (first < 0 && ahead.length > 0);
      const target = ahead[first];
      const tp1 = target ? back(target) : entry + sign * risk * 2;
      const second = target && ahead.slice(first + 1).find(item => sign * (back(item) - tp1) >= atr * .7);
      const rr = (price: number) => Math.abs(price - entry) / risk;
      const check = (ok: boolean, yes: string, no: string): MagicCheck => ({ok, label: ok ? yes : no});
      const backed = higher.length > 0 && higher.filter(trend => trend.dir === want).length > higher.length / 2;
      // A failed check says what is wrong, so neither the card nor the model can read it as a pass.
      const checks: MagicCheck[] = [
        check(backed, 'กรอบใหญ่ไปทางเดียวกัน', higher.length ? 'กรอบใหญ่ยังไม่หนุนทิศนี้' : 'กรอบใหญ่ยังไม่เลือกทาง'),
        check(trends[0].dir === want, trends[0].timeframe + ' หนุนทิศนี้', trends[0].timeframe + ' ยังไม่หนุนทิศนี้'),
        check(zone.sources.length >= 2, 'โซนมีหลักฐานซ้อน ' + zone.sources.length + ' แหล่ง', 'โซนมีหลักฐานแหล่งเดียว'),
        check(zone.holds >= 2, 'โซนเคยรับ/ต้านอยู่ ' + zone.holds + ' ครั้ง',
          zone.holds ? 'โซนเคยรับ/ต้านแค่ครั้งเดียว' : 'โซนยังไม่เคยถูกพิสูจน์ในกราฟนี้'),
        check(rr(tp1) >= 1.5, 'เป้าแรกคุ้มเสี่ยง ' + rr(tp1).toFixed(1) + 'R', 'เป้าแรกได้แค่ ' + rr(tp1).toFixed(1) + 'R'),
        check(!blocked, 'ทางไปเป้าแรกไม่มีแนวขวาง', 'มีแนวขวางก่อนถึงเป้าแรก'),
      ];
      setups.push({id: '', side, kind, zoneId: zone.id, entry, entryLow: Math.min(entry, other), entryHigh: Math.max(entry, other),
        stop, tp1, tp1Source: target ? target.sources[0] : 'คำนวณ 2R · ไม่มีแนวถัดไปในข้อมูล',
        ...(second ? {tp2: back(second), tp2Source: second.sources[0], rr2: rr(back(second))} : {}),
        rr1: rr(tp1), checks, score: checks.filter(check => check.ok).length, distanceAtr: distance});
    }
  }
  const rank = (setup: MagicSetup) => setup.score - setup.distanceAtr * .35 - (setup.kind === 'breakout' ? .4 : 0)
    + (setup.checks[0].ok ? .6 : 0);
  const sorted = setups.filter(setup => setup.stop > 0 && setup.tp1 > 0).sort((a, b) => rank(b) - rank(a));
  // Always leave the model both directions to choose from.
  const kept = sorted.slice(0, 5);
  for (const side of ['long', 'short'] as const) {
    const best = sorted.find(setup => setup.side === side);
    if (best && !kept.includes(best)) kept.push(best);
  }
  return kept.map((setup, i) => ({...setup, id: 'p' + (i + 1)}));
}

export function buildMagicBasis(input: MagicInput): MagicBasis | null {
  const unpack = (rows: MagicInput['bars']): MagicBar[] =>
    rows.map(([time, open, high, low, close]) => ({time, open, high, low, close}));
  const bars = unpack(input.bars);
  const frames = input.frames.filter(frame => frame.timeframeSeconds > input.timeframeSeconds && frame.bars.length >= 4)
    .sort((a, b) => a.timeframeSeconds - b.timeframeSeconds)
    .map(frame => ({seconds: frame.timeframeSeconds, bars: unpack(frame.bars)}));
  const atr = averageRange(bars);
  if (!(atr > 0)) return null;
  const trends = [{seconds: input.timeframeSeconds, bars}, ...frames].map(frame =>
    ({timeframe: magicTimeframe(frame.seconds), dir: magicTrend(frame.bars)}));
  const zones = findZones(input, bars, frames, atr);
  const setups = findSetups(input, zones, trends, atr);
  return {timeframe: trends[0].timeframe, timeframeSeconds: input.timeframeSeconds, asOf: input.asOf, price: input.price,
    precision: input.precision, atr, barCount: bars.length, trends, zones, setups};
}

/** Zones worth drawing: the ones the plans use, then the strongest near price. */
export function magicVisibleZones(basis: MagicBasis, setups: readonly (MagicSetup | undefined)[]) {
  const used = new Set(setups.flatMap(setup => setup ? [setup.zoneId] : []));
  const strongest = (zones: MagicZone[]) => zones.sort((a, b) => b.strength - a.strength).slice(0, 2);
  const near = basis.zones.filter(zone => Math.abs(zone.price - basis.price) <= basis.atr * 7 && zone.strength >= 1.5);
  for (const zone of [...strongest(near.filter(zone => zone.price >= basis.price)),
    ...strongest(near.filter(zone => zone.price < basis.price))]) used.add(zone.id);
  return basis.zones.filter(zone => used.has(zone.id));
}

export const magicAnswerSchema = z.object({
  main: z.string().max(8).nullable().catch(null),
  alt: z.string().max(8).nullable().catch(null),
  stance: z.enum(['ready', 'wait', 'avoid']).catch('wait'),
  headline: z.string().trim().max(200).catch(''),
  story: z.string().trim().max(700).catch(''),
  why: z.array(z.string().trim().max(240)).max(6).catch([]),
  caution: z.string().trim().max(400).catch(''),
});
export type MagicReading = {
  source: 'ai' | 'system'; model?: string;
  main?: string; alt?: string; stance: 'ready' | 'wait' | 'avoid';
  headline: string; story: string; why: string[]; caution: string;
};
export const magicReadingSchema: z.ZodType<MagicReading> = z.object({
  source: z.enum(['ai', 'system']), model: z.string().max(80).optional(),
  main: z.string().max(8).optional(), alt: z.string().max(8).optional(),
  stance: z.enum(['ready', 'wait', 'avoid']),
  headline: z.string().max(200), story: z.string().max(700), why: z.array(z.string().max(240)).max(4), caution: z.string().max(400),
});

const sideName = {long: 'Buy', short: 'Sell'} as const;
const kindName = {pullback: {long: 'รอย่อเข้าโซนรับ', short: 'รอเด้งเข้าโซนต้าน'},
  breakout: {long: 'รอทะลุแล้วย้อนทดสอบ', short: 'รอหลุดแล้วเด้งทดสอบ'}} as const;
export const magicSetupName = (setup: Pick<MagicSetup, 'side' | 'kind'>) =>
  sideName[setup.side] + ' · ' + kindName[setup.kind][setup.side];

export function magicPrice(value: number, precision: number) {
  return new Intl.NumberFormat('en-US', {minimumFractionDigits: precision, maximumFractionDigits: precision}).format(value);
}

export function magicWaitText(basis: MagicBasis, setup: MagicSetup) {
  const p = (value: number) => magicPrice(value, basis.precision);
  const area = p(setup.entryLow) + '–' + p(setup.entryHigh);
  const edge = p(setup.entry), over = setup.side === 'long' ? 'เหนือ ' : 'ใต้ ';
  return setup.kind === 'pullback'
    ? 'รอราคาแตะ ' + area + ' แล้วแท่ง ' + basis.timeframe + ' ปิด' + over + edge
    : 'รอแท่ง ' + basis.timeframe + ' ปิด' + over + edge + ' แล้วย้อนทดสอบ ' + area + ' และปิด' + over + 'โซนอีกครั้ง';
}

/** Where price is now against the plan, in words both the model and the card can use. */
export function magicSetupNow(setup: MagicSetup) {
  if (setup.kind === 'breakout') return setup.side === 'long' ? 'ยังไม่ทะลุแนวต้าน' : 'ยังไม่หลุดแนวรับ';
  return setup.distanceAtr > 0 ? 'ราคายังมาไม่ถึงโซน' : 'ราคาอยู่ในโซน รอแท่งปิดยืนยัน';
}

/** Rule-based reading used when the model is unavailable; labelled as such in the UI. */
export function systemMagicReading(basis: MagicBasis): MagicReading {
  const main = basis.setups[0];
  const alt = basis.setups.find(setup => main && setup.side !== main.side) ?? basis.setups[1];
  if (!main) return {source: 'system', stance: 'avoid', headline: 'ยังไม่มีแผนที่คุ้มความเสี่ยง',
    story: 'แนวใกล้ราคายังไม่พอสำหรับวางจุดเข้าและจุดยกเลิก', why: [], caution: ''};
  return {source: 'system', main: main.id, alt: alt?.id, stance: main.score >= 4 ? 'wait' : 'avoid',
    headline: main.score >= 4 ? magicSetupName(main) : 'รอดูก่อน เงื่อนไขยังไม่ครบ',
    story: 'แผนนี้จัดอันดับจากเช็กลิสต์ของระบบ ผ่าน ' + main.score + ' จาก ' + main.checks.length + ' ข้อ',
    why: main.checks.filter(check => check.ok).map(check => check.label).slice(0, 3),
    caution: main.checks.find(check => !check.ok)?.label ?? ''};
}

/** Drop any sentence that carries a price the chart cannot confirm or a made-up probability. */
export function verifiedMagicText(text: string, basis: MagicBasis) {
  if (!text || /%|เปอร์เซ็นต์|การันตี|แน่นอน 100/.test(text)) return '';
  const known = [basis.price, basis.atr, ...basis.zones.flatMap(zone => [zone.low, zone.high, zone.price]),
    ...basis.setups.flatMap(setup => [setup.entryLow, setup.entryHigh, setup.stop, setup.tp1, setup.tp2 ?? setup.tp1])];
  const tolerance = Math.max(10 ** -basis.precision, basis.atr * .02);
  const numbers = text.replace(/\b[MHDWpz]\d+\b/g, '').match(/\d[\d,]*(?:\.\d+)?/g) ?? [];
  return numbers.every(raw => {
    const value = Number(raw.replaceAll(',', ''));
    // Small counts such as "2 ครั้ง" are fine; anything that could be a price must match one.
    if (Number.isInteger(value) && value <= 10 && basis.price > 20) return true;
    return known.some(item => Math.abs(item - value) <= tolerance);
  }) ? text : '';
}

export function verifyMagicAnswer(raw: unknown, basis: MagicBasis, model?: string): MagicReading | null {
  const parsed = magicAnswerSchema.safeParse(raw);
  if (!parsed.success) return null;
  const fallback = systemMagicReading(basis);
  const answer = parsed.data;
  const top = Math.max(0, ...basis.setups.map(setup => setup.score));
  const pick = (id: string | null) => basis.setups.find(setup => setup.id === id);
  let main = pick(answer.main);
  // The model may prefer a close second, never a plan that clearly fails the checklist.
  const replaced = !main || main.score < top - 1;
  if (replaced) main = basis.setups.find(setup => setup.id === fallback.main);
  let alt = pick(answer.alt);
  if (!alt || alt.id === main?.id) alt = basis.setups.find(setup => main && setup.side !== main.side) ??
    basis.setups.find(setup => setup.id !== main?.id);
  const clean = (text: string) => verifiedMagicText(text, basis);
  // The model sometimes says price reached the zone while it is still away.
  const early = main && magicSetupNow(main).startsWith('ราคาอยู่') === false &&
    /(เข้า|แตะ|ถึง|อยู่ใน)(โซน|แนว)\S*แล้ว|(ทะลุ|หลุด)\S*แล้ว/.test(answer.headline);
  const headline = replaced ? '' : early ? magicSetupName(main!) + ' · ' + magicSetupNow(main!) : clean(answer.headline), story = replaced ? '' : clean(answer.story);
  // An answer whose own words did not survive the check is not an AI reading.
  if (!headline || !story) return null;
  const stance = !main || main.score <= 2 ? 'avoid'
    : answer.stance === 'ready' && (main.distanceAtr > 0 || main.kind === 'breakout') ? 'wait' : answer.stance;
  // Same for a clear path to the target when a level sits in the way.
  const honest = (text: string) => main?.checks.at(-1)?.ok || !/ไม่มี(แนว|อะไร)\S*ขวาง|ทาง(โล่ง|สะดวก|เปิด)/.test(text);
  return {source: 'ai', model, main: main?.id, alt: alt?.id, stance, headline, story,
    why: answer.why.map(clean).filter(text => text && honest(text)).slice(0, 3), caution: clean(answer.caution)};
}

export type MagicProgress = {
  state: 'waiting' | 'broken' | 'in-zone' | 'active' | 'tp1' | 'tp2' | 'stopped' | 'cancelled' | 'missed';
  time?: number;
};

/** Replays the plan over candles after the press. Touch, confirmation and result stay separate. */
export function trackMagicSetup(setup: MagicSetup, bars: readonly (MagicBar & {closed: boolean})[]): MagicProgress {
  const sign = setup.side === 'long' ? 1 : -1;
  const past = (price: number, level: number) => sign * (price - level) >= 0;
  const best = (bar: MagicBar) => sign > 0 ? bar.high : bar.low;
  const worst = (bar: MagicBar) => sign > 0 ? bar.low : bar.high;
  const far = sign > 0 ? setup.entryLow : setup.entryHigh;
  let progress: MagicProgress = {state: 'waiting'};
  for (const bar of bars) {
    const set = (state: MagicProgress['state']) => { progress = {state, time: bar.time}; };
    if (progress.state === 'active' || progress.state === 'tp1') {
      // Both sides inside one candle: count the stop, the order cannot be proven.
      if (!past(worst(bar), setup.stop) || worst(bar) === setup.stop) {
        if (progress.state === 'active') set('stopped');
        return progress;
      }
      if (setup.tp2 !== undefined && past(best(bar), setup.tp2)) { set('tp2'); return progress; }
      if (progress.state === 'active' && past(best(bar), setup.tp1)) {
        set('tp1');
        if (setup.tp2 === undefined) return progress;
      }
      continue;
    }
    if (progress.state === 'waiting' && setup.kind === 'breakout') {
      if (bar.closed && sign * (bar.close - setup.entry) > 0) set('broken');
      continue;
    }
    const touched = !past(worst(bar), setup.entry) || worst(bar) === setup.entry;
    if (progress.state !== 'in-zone') {
      if (!touched) {
        if (past(best(bar), setup.tp1)) { set('missed'); return progress; }
        continue;
      }
      set('in-zone');
    }
    if (!past(worst(bar), setup.stop) || worst(bar) === setup.stop) { set('cancelled'); return progress; }
    if (bar.closed && sign * (bar.close - setup.entry) > 0 && past(bar.close, far)) set('active');
  }
  return progress;
}

/** While the entry is not confirmed, here is no trade: say where to wait instead. */
export function magicNoTrade(basis: Pick<MagicBasis, 'precision' | 'timeframe'>, setup: MagicSetup, state: MagicProgress['state']) {
  const p = (value: number) => magicPrice(value, basis.precision);
  const side = sideName[setup.side], area = p(setup.entryLow) + '–' + p(setup.entryHigh);
  const over = setup.side === 'long' ? 'เหนือ ' : 'ใต้ ';
  switch (state) {
    case 'waiting': return setup.kind === 'pullback' ? 'ไปรอ ' + side + ' ที่ ' + area
      : 'รอ' + (setup.side === 'long' ? 'ทะลุ ' : 'หลุด ') + p(setup.entry) + ' ก่อน ค่อยหา ' + side;
    case 'broken': return 'ไปรอ ' + side + ' ที่ ' + area;
    case 'in-zone': return 'รอ ' + side + ' · ' + basis.timeframe + ' ปิด' + over + p(setup.entry);
    case 'active': case 'tp1': return null;
    default: return 'แผนนี้จบแล้ว กดปุ่มวิเศษหาจุดรอใหม่';
  }
}

/** Where the entry is in time: when the candle now forming closes (live only), and whether the confirming candle is the newest closed one. */
export type MagicEntryTime = {closeAt?: string; fresh?: boolean};
/** What must still happen before the entry, in order. */
export function magicZoneWhen(basis: Pick<MagicBasis, 'precision' | 'timeframe'>, setup: MagicSetup, state: MagicProgress['state'], entry: MagicEntryTime = {}) {
  const side = sideName[setup.side], over = setup.side === 'long' ? 'ปิดเหนือ ' : 'ปิดใต้ ';
  const close = basis.timeframe + ' ' + over + magicPrice(setup.entry, basis.precision);
  switch (state) {
    case 'waiting': return setup.kind === 'pullback' ? 'ราคาแตะโซน → ' + close + ' → ' + side
      : close + ' → ย้อนมาแตะโซน → ' + over.trim() + 'อีกครั้ง → ' + side;
    case 'broken': return 'ราคาแตะโซน → ' + close + ' → ' + side;
    case 'in-zone': return (entry.closeAt ? 'แท่งนี้ปิด ' + entry.closeAt + ' ถ้า' : 'แท่งไหน') + over.trim() + 'แนวนี้ → ' + side;
    case 'active': if (entry.fresh) return 'แท่งเพิ่งปิดยืนยัน จุด ' + side + ' คือตอนนี้';
    // falls through
    case 'tp1': return 'จุดเข้าผ่านไปแล้ว ไม่ไล่ราคา';
    default: return null;
  }
}

export type MagicScore = {score: number; cuts: {points: number; text: string}[]};

/** How complete a gold plan is: 100 minus what the chart lacks at the press. The weights were fixed on
 * 2021-2024 candles. On 2025-2026 a high score only broke even after costs, so it is not a win rate or a signal. */
export function scoreMagicSetup(setup: MagicSetup, basis: MagicBasis, input: Pick<MagicInput, 'symbol' | 'bars'>): MagicScore | null {
  const zone = basis.zones.find(item => item.id === setup.zoneId);
  if (input.symbol !== 'XAUUSD' || !zone) return null;
  const cuts: MagicScore['cuts'] = [];
  const cut = (points: number, text: string) => { cuts.push({points, text}); };
  if (zone.holds < 2) cut(22, zone.holds ? 'โซนเพิ่งรับ/ต้านอยู่ครั้งเดียว' : 'โซนยังไม่เคยพิสูจน์');
  else if (zone.holds >= 4) cut(17, 'โซนโดนทดสอบ ' + zone.holds + ' ครั้ง เริ่มช้ำ');
  const largest = basis.trends.at(-1)!;
  if (largest.dir !== (setup.side === 'long' ? 'up' : 'down'))
    cut(18, largest.timeframe + (largest.dir === 'side' ? ' ยังไม่เลือกทาง' : ' สวนทาง'));
  if (zone.sources.length < 2) cut(18, 'โซนมีหลักฐานเดียว');
  // $0.30 a round trip, as in the backtest.
  const cost = .3 / Math.abs(setup.entry - setup.stop);
  if (cost > .05) cut(cost > .12 ? 32 : cost > .08 ? 22 : 9, 'SL แคบ สเปรดกินกำไร');
  if (input.bars.length >= 199) {
    const bars = input.bars.map(([time, open, high, low, close]) => ({time, open, high, low, close}));
    if (basis.atr / averageRange(bars, 199) < .9) cut(7, 'ตลาดแกว่งแคบ');
  }
  return {score: 100 - cuts.reduce((sum, item) => sum + item.points, 0), cuts: cuts.sort((a, b) => b.points - a.points)};
}

/** What supports the plan, in one short line. */
export function magicGoodText(setup: MagicSetup, basis: MagicBasis) {
  const want = setup.side === 'long' ? 'up' : 'down', zone = basis.zones.find(item => item.id === setup.zoneId);
  const frames = basis.trends.filter(trend => trend.dir === want).map(trend => trend.timeframe);
  return [
    ...(frames.length ? [frames.join(' ') + ' หนุน ' + sideName[setup.side]] : []),
    ...(zone && zone.holds >= 2 && zone.holds < 4 ? ['โซนเอาอยู่มาแล้ว ' + zone.holds + ' ครั้ง'] : []),
    ...(zone && zone.sources.length >= 2 ? ['หลักฐานซ้อน ' + zone.sources.length + ' แหล่ง'] : []),
  ].slice(0, 2).join(' · ');
}

/** Pressing again on the same candles must not swap sides: keep the AI's choice while both of its plans still stand. */
export function repeatMagicReading(before: {input?: MagicInput; basis?: MagicBasis; reading?: MagicReading} | undefined,
  input: MagicInput, basis: MagicBasis): MagicReading | null {
  const {reading} = before ?? {};
  if (!before?.input || !before.basis || reading?.source !== 'ai' || !reading.main) return null;
  const data = ({symbol, timeframeSeconds, bars, frames, marks}: MagicInput) => JSON.stringify([symbol, timeframeSeconds, bars, frames, marks]);
  if (data(before.input) !== data(input)) return null;
  const key = (setup: MagicSetup) => [setup.side, setup.kind, setup.entry, setup.stop, setup.tp1].join();
  const find = (id?: string) => {
    const old = before.basis!.setups.find(setup => setup.id === id);
    return old && basis.setups.find(setup => key(setup) === key(old))?.id;
  };
  const main = find(reading.main), alt = find(reading.alt);
  return main && (alt || !reading.alt) ? {...reading, main, alt} : null;
}

/** Candles that can prove something after the press. The candle that was forming then
 * may hold a high or low from before the plan, so only its later close counts. */
export function magicBarsAfter(bars: readonly MagicBar[], basis: Pick<MagicBasis, 'asOf' | 'price' | 'timeframeSeconds'>, now: number) {
  const after: (MagicBar & {closed: boolean})[] = [];
  for (let i = bars.length - 1; i >= 0; i--) {
    const {time, open, high, low, close} = bars[i];
    if (time + basis.timeframeSeconds <= basis.asOf) break;
    const closed = time + basis.timeframeSeconds <= now;
    after.unshift(time >= basis.asOf ? {time, open, high, low, close, closed}
      : {time, open: basis.price, high: Math.max(basis.price, close), low: Math.min(basis.price, close), close, closed});
  }
  return after;
}
