import {analysisPeriodWindow, closedCandleWindow, maxContextBars, type ChartAnalysis, type DeskPlan} from './chart-analysis.ts';
import {summarizeDeskSessions} from './chart-analysis-desk.ts';
import {deriveDeskStructure, type DeskStructureLevel} from './desk-chart-structure.ts';
import type {CandleCalendar} from './engine.ts';

const D1 = 86400;
const M15 = 900;
const H1 = 3600;

const price = (value: number, digits = 2) => new Intl.NumberFormat('en-US', {
  minimumFractionDigits: digits, maximumFractionDigits: digits,
}).format(value);
const day = new Intl.DateTimeFormat('th-TH', {timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: 'numeric'});
const dateTime = new Intl.DateTimeFormat('th-TH', {timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short'});
const sessionName = {asia: 'Asia', london: 'London', newyork: 'NY'} as const;

function frame(chart: ChartAnalysis, seconds: number) {
  if (chart.timeframeSeconds === seconds) return chart.bars;
  return chart.contextFrames?.find(item => item.timeframeSeconds === seconds)?.bars;
}

export type DeskWatchLevel = {
  side: 'upper' | 'lower';
  price: number;
  timeframeSeconds: typeof M15 | typeof H1;
  closedAt: number;
  sourceRef: string;
};

type DeskPriceBar = {time: number; open: number; high: number; low: number; close: number};

/** Build complete higher-timeframe bars from settled lower-timeframe bars. Gaps or partial buckets are dropped. */
export function aggregateDeskBars(base: readonly DeskPriceBar[], baseSeconds: number, seconds: number,
  asOf: number, calendar: CandleCalendar): DeskPriceBar[] {
  const need = seconds / baseSeconds;
  const buckets = new Map<number, {open: number; close: number; bars: DeskPriceBar[]; valid: boolean}>();
  for (const bar of [...base].sort((a, b) => a.time - b.time)) {
    if (bar.time >= asOf) continue;
    let window: {open: number; close: number};
    try { window = analysisPeriodWindow(bar.time, seconds, calendar); } catch { continue; }
    if (bar.time < window.open || bar.time >= window.close || window.close > asOf) continue;
    if ((bar.time - window.open) % baseSeconds !== 0) continue;
    const bucket = buckets.get(window.open) ?? {open: window.open, close: window.close, bars: [], valid: true};
    if (bar.time !== window.open + bucket.bars.length * baseSeconds) bucket.valid = false;
    else bucket.bars.push(bar);
    buckets.set(window.open, bucket);
  }
  return [...buckets.values()]
    .filter(bucket => bucket.valid && bucket.bars.length === need &&
      bucket.bars.at(-1)!.time + baseSeconds === bucket.close)
    .sort((a, b) => a.open - b.open)
    .map(bucket => ({time: bucket.open, open: bucket.bars[0].open,
      high: Math.max(...bucket.bars.map(bar => bar.high)),
      low: Math.min(...bucket.bars.map(bar => bar.low)),
      close: bucket.bars.at(-1)!.close}));
}

/** Keep the raw frame authoritative; add reconstructed bars only before its oldest bar. */
export function mergeOlderDeskBars<T extends DeskPriceBar>(raw: readonly T[], derived: readonly T[]): T[] {
  if (!raw.length) return [...derived];
  const first = raw[0].time;
  const seen = new Set(raw.map(bar => bar.time));
  return [...derived.filter(bar => bar.time < first && !seen.has(bar.time)), ...raw]
    .sort((a, b) => a.time - b.time);
}

/** Pick one OHLC level per side of the latest settled structural close, before considering any plan. */
export function chartDeskWatchLevels(chart: ChartAnalysis, asOf = chart.asOf): DeskWatchLevel[] {
  const through = Math.min(chart.asOf, asOf);
  const calendar = chart.calendar ?? 'eightcap';
  let m15Context: readonly DeskPriceBar[] | undefined;
  let h1Context: readonly DeskPriceBar[] | undefined;
  let extendedContext = false;
  if (chart.timeframeSeconds !== M15) {
    const rawM15 = frame(chart, M15) ?? [];
    const rawH1 = frame(chart, H1) ?? [];
    if (chart.timeframeSeconds === 300 && chart.structureBars?.length && rawM15.length) {
      // M5 charts carry only the latest 16 M15 context bars, which roll forward
      // as the clock moves. Rebuild older closed M15 (and H1) bars from settled
      // M5 structure so historical levels stay tied to the same evidence.
      const derivedM15 = aggregateDeskBars(chart.structureBars, 300, M15, chart.asOf, calendar)
        .map(bar => ({...bar, closedAt: analysisPeriodWindow(bar.time, M15, calendar).close}));
      const rawM15Closed = rawM15.map(bar => ({...bar,
        closedAt: analysisPeriodWindow(bar.time, M15, calendar).close}));
      const canonicalM15 = mergeOlderDeskBars(rawM15Closed, derivedM15);
      const derivedH1 = aggregateDeskBars(canonicalM15, M15, H1, chart.asOf, calendar)
        .map(bar => ({...bar, closedAt: analysisPeriodWindow(bar.time, H1, calendar).close}));
      const rawH1Closed = rawH1.map(bar => ({...bar,
        closedAt: analysisPeriodWindow(bar.time, H1, calendar).close}));
      m15Context = canonicalM15;
      h1Context = mergeOlderDeskBars(rawH1Closed, derivedH1);
      extendedContext = true;
    }
  }
  const frames = ([M15, H1] as const).map(timeframeSeconds => {
    const structure = chart.timeframeSeconds === timeframeSeconds ? chart.structureBars : undefined;
    const contextBars = timeframeSeconds === M15 ? m15Context : h1Context;
    const candles = structure ?? contextBars ?? frame(chart, timeframeSeconds) ?? [];
    const cutoff = {timeframeSeconds, asOf: through, calendar: chart.calendar};
    let closed = candles.map((bar, index) => ({bar, index}))
      .filter(({bar}) => closedCandleWindow(cutoff, bar));
    if (extendedContext) {
      // Match the window that existed when a setup closed: 16 context bars
      // including the signal candle minus that signal candle, or 16 H1 bars.
      // A partial window is not enough evidence for a confirmed watch level.
      const keep = timeframeSeconds === M15 ? maxContextBars - 1 : maxContextBars;
      closed = closed.length >= keep ? closed.slice(-keep).map(({bar}, index) => ({bar, index})) : [];
    }
    return {timeframeSeconds, closed, prefix: structure ? 'sb' : 'b'};
  });
  const reference = frames[0].closed.at(-1)?.bar.close ?? frames[1].closed.at(-1)?.bar.close;
  if (reference === undefined) return [];

  const precision = chart.pricePrecision ?? 2;
  const displayedReference = Number(reference.toFixed(precision));
  const chosen = new Map<DeskWatchLevel['side'], DeskWatchLevel>();
  for (const {timeframeSeconds, closed, prefix} of frames) {
    // Match the minimum chart context. A shortened Replay warm-up is not a range.
    if (closed.length < 4) continue;
    const candidates = deriveDeskStructure(closed.map(({bar}) => bar))
      .sort((a, b) => Math.abs(a.price - reference) - Math.abs(b.price - reference) || b.time - a.time);
    for (const candidate of candidates) {
      const high = candidate.kind.endsWith('-high');
      const side = high ? 'upper' : 'lower';
      const displayedPrice = Number(candidate.price.toFixed(precision));
      if (chosen.has(side) || (high ? displayedPrice <= displayedReference : displayedPrice >= displayedReference))
        continue;
      const source = closed[candidate.barIndex];
      chosen.set(side, {side, price: candidate.price, timeframeSeconds,
        closedAt: analysisPeriodWindow(source.bar.time, timeframeSeconds, chart.calendar ?? 'eightcap').close,
        sourceRef: prefix + (source.index + 1) + (high ? '.high' : '.low')});
    }
  }
  return (['upper', 'lower'] as const).flatMap(side => chosen.get(side) ?? []);
}

export type ChartDeskLevels = {
  structure?: {timeframeSeconds: number; barCount: number; firstTime: number; lastTime: number;
    levels: DeskStructureLevel[]};
  dailySr?: {summary: string; asOf: number; high: number; low: number; close: number;
    pivot: number; r1: number; s1: number; swingHigh: number; swingLow: number};
  carryOver?: {summary: string; asOf: number};
  sessions: ReturnType<typeof summarizeDeskSessions>;
};

/** Daily SR and prior-session levels derive only from the chart snapshot. */
export function chartDeskLevels(chart: ChartAnalysis): ChartDeskLevels {
  const out: ChartDeskLevels = {sessions: []};
  const structureBars = chart.structureBars;
  if (structureBars?.length) out.structure = {timeframeSeconds: chart.timeframeSeconds,
    barCount: structureBars.length, firstTime: structureBars[0].time, lastTime: structureBars.at(-1)!.time,
    levels: deriveDeskStructure(structureBars)};
  const d1 = frame(chart, D1);
  if (d1 && d1.length >= 3) {
    const recent = d1.slice(-5);
    const last = d1.at(-1)!;
    const swingHigh = Math.max(...recent.map(bar => bar.high));
    const swingLow = Math.min(...recent.map(bar => bar.low));
    const pivot = (last.high + last.low + last.close) / 3;
    out.dailySr = {asOf: chart.asOf, high: last.high, low: last.low, close: last.close,
      pivot, r1: 2 * pivot - last.low, s1: 2 * pivot - last.high, swingHigh, swingLow,
      summary: 'D1 ' + day.format(last.time * 1000) + ': H ' + price(last.high) + ' L ' + price(last.low) +
        ' C ' + price(last.close) + ' · Pivot ' + price(pivot) + ' · R1 ' + price(2 * pivot - last.low) +
        ' · S1 ' + price(2 * pivot - last.high) + ' · Swing5 ' + price(swingLow) + '–' + price(swingHigh)};
  }
  const ranges = chart.deskSessionRanges?.length ? chart.deskSessionRanges
    : (() => { const bars = frame(chart, M15); return bars?.length ? summarizeDeskSessions(bars) : []; })();
  out.sessions = ranges;
  if (ranges.length >= 2) {
    const previous = ranges.at(-2)!;
    const before = ranges.at(-3);
    out.carryOver = {asOf: chart.asOf,
      summary: sessionName[previous.session] + ' H ' + price(previous.high) + ' L ' + price(previous.low) +
        ' C ' + price(previous.close) + (before ? ' · ' + sessionName[before.session] + ' H ' +
          price(before.high) + ' L ' + price(before.low) : '') + ' · ระดับจากเซสชันก่อน'};
  } else if (ranges.length === 1) {
    const only = ranges[0];
    out.carryOver = {asOf: chart.asOf,
      summary: sessionName[only.session] + ' H ' + price(only.high) + ' L ' + price(only.low) +
        ' C ' + price(only.close) + ' · เซสชันล่าสุดบนกราฟ'};
  }
  return out;
}

export type ChartDeskCheck = {label: string; pass: boolean; detail: string};

function freshFrame(chart: ChartAnalysis, seconds: number, name: string) {
  const bars = frame(chart, seconds);
  const last = bars?.at(-1);
  const close = last ? analysisPeriodWindow(last.time, seconds, chart.calendar ?? 'eightcap').close : undefined;
  const fresh = close !== undefined && close <= chart.asOf && chart.asOf - close < seconds;
  return {label: name + ' ปิดล่าสุด', pass: fresh,
    detail: last ? (fresh ? 'ข้อมูลแท่งพร้อม · ไม่ใช่หลักฐานยืนยัน ' + (seconds === M15 ? 'Setup' : 'Trigger')
      : 'ไม่มีแท่งปิดล่าสุดที่ใช้ได้ ณ เวลา snapshot') : 'รอข้อมูล ' + name};
}

/** Entry checklist stays chart-only; no supplementary source gates. */
export function chartDeskChecklist(chart: ChartAnalysis, plan?: DeskPlan): ChartDeskCheck[] {
  const levels = chartDeskLevels(chart);
  return [
    freshFrame(chart, M15, 'M15'),
    freshFrame(chart, 300, 'M5'),
    {label: 'แนวรับ–แนวต้าน D1', pass: Boolean(levels.dailySr),
      detail: levels.dailySr?.summary ?? 'รอแท่ง D1 ปิด'},
    {label: 'Entry / SL / TP1', pass: Boolean(plan),
      detail: plan ? 'Entry ' + price(plan.entry) + ' · SL ' + price(plan.stop) + ' · TP1 ' + price(plan.target)
        : 'ยังไม่มีแผนที่ตรวจระดับได้'},
  ];
}

export function chartDeskReportPlanMetrics(plan: DeskPlan) {
  return {grossR: plan.grossR, netR: plan.netQuality === 'verified' ? plan.netR : undefined,
    pass: plan.netQuality === 'verified' && plan.pass};
}

/** Remove cost-only clauses from user-facing AI prose unless broker costs were verified. */
export function chartDeskVisibleText(text: string | undefined, costsVerified: boolean) {
  if (!text || costsVerified) return text;
  const visible = text.split(/(?<=[!?。;])\s*|(?<=\.)(?=\s|$)\s*/u)
    .filter(sentence => !/(?:bid\s*\/\s*ask|\bnet\s*rr\b|ต้นทุนจริง|ต้นทุน)/i.test(sentence))
    .join(' ').trim();
  return visible || 'WAIT';
}

/** The current Worker supplies commentary and chart references, not structured, verified setup/trigger events. */
export function chartDeskDecision(chart: ChartAnalysis, plan?: DeskPlan, blocked?: string) {
  const m15 = freshFrame(chart, M15, 'M15');
  const m5 = freshFrame(chart, 300, 'M5');
  const bars = [m15, m5];
  const rr = !plan || plan.netQuality !== 'verified' || plan.netR === undefined ? 'UNKNOWN'
    : plan.pass ? 'PASS' : 'FAIL';
  const missingFrames = [!m15.pass && 'M15', !m5.pass && 'M5'].filter(Boolean).join(' / ');
  const reason = blocked || (missingFrames ? 'ข้อมูลแท่งปิดล่าสุดยังไม่พร้อม (' + missingFrames + ')'
    : rr === 'FAIL' ? 'Net RR ต่ำกว่า 1.10'
    : !plan ? 'ยังไม่มี Entry / SL / TP1 ที่ตรวจได้'
    : rr === 'UNKNOWN' ? 'ยังยืนยัน Net RR หลังต้นทุนไม่ได้' : 'ยังไม่ยืนยัน M15 Setup และ M5 Trigger');
  const next = rr === 'FAIL' ? 'รอแผนที่ Net RR ถึงเกณฑ์ แล้วทวน M15 Setup และ M5 Trigger'
    : blocked ? 'รอประเมินแผนใหม่เมื่อแท่งปิด แล้วทวน M15 Setup และ M5 Trigger'
    : missingFrames ? 'รอแท่ง ' + missingFrames + ' ปิด แล้วทวน M15 Setup และ M5 Trigger'
    : 'รอ M15 ยืนยัน Setup แล้วจึงตรวจ M5 ปิดยืนยัน Trigger';
  return {decision: 'WAIT', execution: 'BLOCKED', rr, reason, next, bars,
    setup: m15.pass ? 'PENDING' : 'UNKNOWN',
    trigger: m5.pass ? 'PENDING' : 'UNKNOWN'} as const;
}

export function chartDeskFrameRows(chart: ChartAnalysis) {
  return [604800, 86400, 14400, 3600, 900, 300, 60].map(seconds => {
    const window = (frame(chart, seconds) ?? []).flatMap(bar => {
      const closedAt = analysisPeriodWindow(bar.time, seconds, chart.calendar ?? 'eightcap').close;
      return closedAt !== undefined && closedAt <= chart.asOf ? [{bar, closedAt}] : [];
    });
    const latest = window.at(-1);
    const previous = window.at(-2);
    return {seconds, close: latest?.bar.close, closedAt: latest?.closedAt,
      delta: latest && previous ? latest.bar.close - previous.bar.close : undefined};
  });
}
