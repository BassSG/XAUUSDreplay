import {z} from 'zod';
import type {PineDrawing, PineTable} from '../components/replay-chart';
import {brokerTimeToUtc, utcToBrokerTime, type Bar, type CandleCalendar, type IndicatorSpec} from './engine.ts';
import {candleWindow, periods} from './live-market.ts';
import type {StudyStatus} from './pine-fallback';
import {deriveDeskStructure} from './desk-chart-structure.ts';
import {analysisHistorySchema, deskEvidenceSchema, deskSectionTextSchema, deskSessionRangesSchema, isTradingDesk,
  deskExecutionSections, deskStatusSchema, summarizeAnalysisHistory, summarizeDeskSessions} from './chart-analysis-desk.ts';

/** The browser waits longer than the server budget so the Worker's own timeout
 * reaches the client as a readable error instead of a browser network abort. */
export const CHART_ANALYSIS_TIMEOUTS = {
  goMs: 45000, freeMs: 16000, clientMs: 60000,
} as const;

const price = z.number().finite();
const time = z.number().int().min(1).max(253402300799);
const barSchema = z.object({
  time, open: price, high: price, low: price, close: price,
}).refine(bar => bar.low <= Math.min(bar.open, bar.close) && bar.high >= Math.max(bar.open, bar.close));
const drawingSchema = z.object({
  kind: z.enum(['box', 'line', 'label']),
  low: price.optional(), high: price.optional(), fromPrice: price.optional(),
  toPrice: price.optional(), price: price.optional(), label: z.string().max(120).optional(),
});
const indicatorSchema = z.object({
  name: z.enum(['All Indy', 'EBW Fibo']),
  drawings: z.array(drawingSchema).max(16),
  rows: z.array(z.array(z.string().max(120)).max(6)).max(16).optional(),
});
const contextPeriods = ['1d', '4h', '1h', '15m'] as const;
const deskPeriods = ['1w', ...contextPeriods, '5m', '1m'] as const;
export const analysisPeriods = {...periods, '1w': 604800} as const;
export type AnalysisPeriod = typeof deskPeriods[number];
const minContextBars = 4;
export const maxContextBars = 16;
// M1 is a suppressor only: it must cover every closed minute from the M15 setup
// to the cutoff, while the M5 context window can reach 16 bars (80 minutes).
export const maxM1ContextBars = 96;

export function chartAnalysisContextPeriods(chart: {timeframeSeconds: number; symbol?: string}): AnalysisPeriod[] {
  if (isTradingDesk(chart)) return deskPeriods.filter(period => analysisPeriods[period] !== chart.timeframeSeconds);
  return contextPeriods.filter(period => analysisPeriods[period] > chart.timeframeSeconds);
}

export function analysisPeriodWindow(time: number, seconds: number, calendar: CandleCalendar) {
  if (seconds !== analysisPeriods['1w']) return candleWindow(time, seconds, calendar);
  const raw = calendar === 'eightcap' ? utcToBrokerTime(time) : time;
  const monday = Math.floor((raw - 345600) / seconds) * seconds + 345600;
  return calendar === 'eightcap'
    ? {open: brokerTimeToUtc(monday), close: brokerTimeToUtc(monday + seconds)}
    : {open: monday, close: monday + seconds};
}

export type ChartAnalysisContextSource = {timeframeSeconds: number; bars: readonly z.infer<typeof barSchema>[]};

export const costModelSchema = z.object({
  spread: price.nonnegative(),
  commissionPerLot: price.nonnegative(),
  slippage: price.nonnegative(),
  contractSize: price.positive(),
  basis: z.enum(['broker', 'simulation']).optional(),
  source: z.string().trim().min(1).max(120),
  observedAt: time,
}).strict();
export type CostModel = z.infer<typeof costModelSchema>;

export const bidAskSchema = z.object({
  bid: price.positive(), ask: price.positive(), time,
  status: z.enum(['live', 'stale', 'closed']).optional(),
  source: z.string().trim().min(1).max(80).optional(),
}).refine(quote => quote.ask >= quote.bid);
export type BidAsk = z.infer<typeof bidAskSchema>;

export const chartAnalysisSchema = z.object({
  mode: z.enum(['live', 'replay']),
  source: z.string().trim().min(1).max(40).optional(),
  symbol: z.string().trim().min(2).max(24).optional(),
  label: z.string().trim().min(1).max(24).optional(),
  market: z.enum(['metal', 'crypto', 'forex', 'other']).optional(),
  currency: z.string().trim().min(2).max(8).optional(),
  pricePrecision: z.number().int().min(0).max(8).optional(),
  timeframeSeconds: z.number().int().min(1).max(604800),
  // asOf is the real analysis clock (live capture time or Replay cut), never
  // the close of a bar that is still forming. lastClosedAt is the market
  // reference: the close time of the newest bar that is actually settled.
  asOf: time,
  calendar: z.enum(['utc', 'eightcap']).optional(),
  lastClosedTime: time.optional(),
  lastClosedAt: time.optional(),
  livePrice: z.object({
    value: price, time, kind: z.enum(['bid', 'last']),
    status: z.enum(['live', 'stale', 'closed']),
  }).optional(),
  bidAsk: bidAskSchema.optional(),
  bars: z.array(barSchema).min(1).max(24),
  // Historical, closed bars from the active chart TF. Kept apart from the
  // detailed 24-bar execution window and optional for older saved records.
  structureBars: z.array(barSchema).max(300).optional(),
  indicators: z.array(indicatorSchema).max(2),
  costs: costModelSchema.optional(),
  history: analysisHistorySchema.optional(),
  deskEvidence: deskEvidenceSchema.optional(),
  deskStatus: deskStatusSchema.optional(),
  deskSessionRanges: deskSessionRangesSchema.optional(),
  contextFrames: z.array(z.object({
    timeframeSeconds: z.number().int(),
    bars: z.array(barSchema).min(minContextBars).max(maxM1ContextBars),
    history: analysisHistorySchema.optional(),
  })).max(deskPeriods.length).refine(frames => frames.every(frame =>
    frame.bars.length <= (frame.timeframeSeconds === analysisPeriods['1m'] ? maxM1ContextBars : maxContextBars)), {
      message: 'context frame has more bars than allowed for its timeframe',
    }).optional(),
}).refine(chart => chart.bars.every((bar, i) =>
  bar.time < chart.asOf && (i === 0 || chart.bars[i - 1].time < bar.time)))
  // A bar is evidence only when its complete candle window closed before the
  // analysis clock. Old clients omit the new fields and keep the old contract.
  .refine(chart => chart.lastClosedAt === undefined || (
    chart.lastClosedTime !== undefined &&
    chart.lastClosedAt === candleClose(chart.lastClosedTime, chart.timeframeSeconds, chart.calendar ?? 'eightcap') &&
    chart.bars.at(-1)?.time === chart.lastClosedTime &&
    chart.lastClosedAt <= chart.asOf &&
    chart.bars.every(bar => {
      const close = candleClose(bar.time, chart.timeframeSeconds, chart.calendar ?? 'eightcap');
      return close !== undefined && close <= chart.asOf;
    })))
  .refine(chart => chart.structureBars === undefined || (isTradingDesk(chart) &&
    chart.structureBars.at(-1)?.time === chart.bars.at(-1)?.time &&
    chart.structureBars.every((bar, i, all) => {
      const close = candleClose(bar.time, chart.timeframeSeconds, chart.calendar ?? 'eightcap');
      return close !== undefined && close <= chart.asOf &&
        (i === 0 || all[i - 1].time < bar.time);
    })))
  .refine(chart => (chart.history === undefined ||
    historyMatches(chart.history, chart.bars, chart.timeframeSeconds, chart.asOf, chart.calendar ?? 'eightcap')) &&
    (chart.deskEvidence === undefined || (isTradingDesk(chart) &&
      Object.values(chart.deskEvidence).every(item => item.observedAt <= chart.asOf))) &&
    (chart.deskStatus === undefined || (isTradingDesk(chart) &&
      chart.deskStatus.every(item => item.observedAt === undefined || item.observedAt <= chart.asOf))) &&
    (chart.costs === undefined || chart.costs.observedAt <= chart.asOf) &&
    (chart.bidAsk === undefined || chart.bidAsk.time <= chart.asOf) &&
    (chart.livePrice === undefined || chart.livePrice.time <= chart.asOf) &&
    (chart.deskSessionRanges === undefined || (isTradingDesk(chart) && chart.deskSessionRanges.every((range, i, all) =>
      range.lastTime < chart.asOf && (i === 0 || all[i - 1].lastTime < range.firstTime)))))
  .refine(chart => chart.contextFrames?.every((frame, i, frames) =>
    chartAnalysisContextPeriods(chart).some(period => analysisPeriods[period] === frame.timeframeSeconds) &&
    (i === 0 || frames[i - 1].timeframeSeconds > frame.timeframeSeconds) &&
    (frame.history === undefined ||
      historyMatches(frame.history, frame.bars, frame.timeframeSeconds, chart.asOf, chart.calendar ?? 'eightcap')) &&
    frame.bars.every((bar, j) => {
      const window = analysisCandleWindow(bar.time, frame.timeframeSeconds, chart.calendar ?? 'eightcap');
      return window?.open === bar.time && window.close <= chart.asOf &&
        (j === 0 || frame.bars[j - 1].time < bar.time);
    })) ?? true);

export type ChartAnalysis = z.infer<typeof chartAnalysisSchema>;

// The broker DST handover has no candle; an unverifiable bar is not evidence.
function analysisCandleWindow(time: number, seconds: number, calendar: CandleCalendar) {
  try { return analysisPeriodWindow(time, seconds, calendar); } catch { return undefined; }
}

function candleClose(time: number, seconds: number, calendar: CandleCalendar) {
  return analysisCandleWindow(time, seconds, calendar)?.close;
}

function historyMatches(history: z.infer<typeof analysisHistorySchema>, bars: readonly {time: number}[],
  seconds: number, asOf: number, calendar: CandleCalendar) {
  return history.barCount >= bars.length && history.blocks[0].firstTime <= bars[0].time &&
    history.blocks.at(-1)?.lastTime === bars.at(-1)?.time &&
    history.blocks.every(block => {
      const last = analysisCandleWindow(block.lastTime, seconds, calendar);
      return last?.open === block.lastTime && last.close <= asOf &&
        [block.firstTime, block.highTime, block.lowTime].every(time =>
          analysisCandleWindow(time, seconds, calendar)?.open === time);
    });
}

export function closedCandleWindow(
  chart: Pick<ChartAnalysis, 'asOf' | 'timeframeSeconds' | 'calendar'>,
  bar: Pick<Bar, 'time'>,
) {
  const close = candleClose(bar.time, chart.timeframeSeconds, chart.calendar ?? 'eightcap');
  return bar.time < chart.asOf && close !== undefined && close <= chart.asOf;
}

export function withChartAnalysisContext(chart: ChartAnalysis, sources: readonly ChartAnalysisContextSource[]): ChartAnalysis {
  const calendar = chart.calendar ?? 'eightcap';
  const contextFrames = chartAnalysisContextPeriods(chart).flatMap(period => {
    const timeframeSeconds = analysisPeriods[period];
    const source = sources.find(candidate => candidate.timeframeSeconds === timeframeSeconds);
    const existing = chart.contextFrames?.find(frame => frame.timeframeSeconds === timeframeSeconds);
    const bars = source?.bars.filter(bar => {
      const window = analysisCandleWindow(bar.time, timeframeSeconds, calendar);
      return window?.open === bar.time && window.close <= chart.asOf;
    });
    if (bars && bars.length >= minContextBars && bars.length >= (existing?.history?.barCount ?? 0)) {
      const limit = timeframeSeconds === analysisPeriods['1m'] ? maxM1ContextBars : maxContextBars;
      const candidate = {timeframeSeconds, history: isTradingDesk(chart) ? summarizeAnalysisHistory(bars) : undefined,
        bars: bars.slice(-limit).map(({time, open, high, low, close}) => ({time, open, high, low, close}))};
      if (chartAnalysisSchema.safeParse({...chart, contextFrames: [candidate]}).success) return [candidate];
    }
    return existing ? [existing] : [];
  });
  const sessionBars = sources.find(source => source.timeframeSeconds === analysisPeriods['15m'])?.bars;
  const closedSessions = isTradingDesk(chart) && sessionBars && chart.timeframeSeconds !== analysisPeriods['15m']
    ? sessionBars.filter(bar => closedCandleWindow({...chart, timeframeSeconds: analysisPeriods['15m']}, bar)) : [];
  const deskSessionRanges = closedSessions.length
    ? summarizeDeskSessions(closedSessions) : undefined;
  const activeSessions = chart.deskSessionRanges;
  const useLoadedSessions = deskSessionRanges?.length && (!activeSessions?.length ||
    deskSessionRanges.at(-1)!.lastTime > activeSessions.at(-1)!.lastTime ||
    (deskSessionRanges.at(-1)!.lastTime === activeSessions.at(-1)!.lastTime &&
      deskSessionRanges[0].firstTime <= activeSessions[0].firstTime));
  const result = chartAnalysisSchema.safeParse({...chart, contextFrames, deskSessionRanges: useLoadedSessions ? deskSessionRanges : activeSessions});
  return result.success ? result.data : chart;
}

const markerKinds = ['watch', 'confirmation', 'invalidation'] as const;
type MarkerKind = typeof markerKinds[number];
const markerRef = z.string().max(32).nullish().catch(undefined);
const markerRefsSchema = z.object({
  watch: markerRef, confirmation: markerRef, invalidation: markerRef,
}).nullish().catch(undefined);
type MarkerRefs = z.infer<typeof markerRefsSchema>;
type MarkerRefsObject = {watch?: string | null; confirmation?: string | null; invalidation?: string | null};

type ChartAnchor = {time: number; low: number; high: number};
export type ChartAnalysisMark = ChartAnchor & {kind: MarkerKind};

function chartAnchors(chart: ChartAnalysis) {
  const anchors = new Map<string, ChartAnchor>();
  function add(ref: string, time: number, low: number, high = low) {
    if (time >= chart.asOf || !Number.isFinite(low) || !Number.isFinite(high) || low > high) return;
    anchors.set(ref, {time, low, high});
  }
  chart.bars.forEach((bar, index) => {
    const ref = 'b' + (index + 1);
    for (const field of ['open', 'high', 'low', 'close'] as const) add(ref + '.' + field, bar.time, bar[field]);
    add(ref + '.range', bar.time, bar.low, bar.high);
  });
  chart.structureBars?.forEach((bar, index) => {
    const ref = 'sb' + (index + 1);
    for (const field of ['open', 'high', 'low', 'close'] as const) add(ref + '.' + field, bar.time, bar[field]);
    add(ref + '.range', bar.time, bar.low, bar.high);
  });
  deriveDeskStructure(chart.structureBars ?? []).forEach(level => {
    add(level.ref + '.price', level.time, level.price);
    add(level.ref + '.zone', level.time, level.zoneLow, level.zoneHigh);
  });
  const time = chart.bars[chart.bars.length - 1].time;
  chart.indicators.forEach((indicator, i) => indicator.drawings.forEach((drawing, j) => {
    const ref = 'd' + (i + 1) + '.' + (j + 1);
    if (drawing.kind === 'box' && drawing.low !== undefined && drawing.high !== undefined && drawing.low <= drawing.high) {
      add(ref + '.zone', time, drawing.low, drawing.high);
      add(ref + '.low', time, drawing.low);
      add(ref + '.high', time, drawing.high);
    }
    if (drawing.kind === 'line' && drawing.fromPrice !== undefined && drawing.fromPrice === drawing.toPrice)
      add(ref + '.price', time, drawing.fromPrice);
    if (drawing.kind === 'label' && drawing.price !== undefined) add(ref + '.price', time, drawing.price);
  }));
  return anchors;
}

export function verifyChartAnalysisRefs(chart: ChartAnalysis, refs: MarkerRefs) {
  if (!refs || !chart.bars.length) return [];
  const anchors = chartAnchors(chart);
  const verified: {ref: string; mark: ChartAnalysisMark}[] = [];
  for (const kind of markerKinds) {
    const ref = refs[kind];
    const anchor = ref ? anchors.get(ref) : undefined;
    if (ref && anchor && (kind === 'watch' || anchor.low === anchor.high)) {
      verified.push({ref, mark: {...anchor, kind}});
    }
  }
  return verified;
}

export function resolveChartAnalysisMarks(chart: ChartAnalysis, refs: MarkerRefs): ChartAnalysisMark[] {
  const marks = verifyChartAnalysisRefs(chart, refs).map(item => item.mark);
  // A single watch at the invalidation price is the same level, not a second
  // piece of evidence. Keeping both would draw a duplicate label and look like
  // a retest level that the plan never verified.
  const invalidation = marks.find(mark => mark.kind === 'invalidation');
  if (!invalidation) return marks;
  return marks.filter(mark => !(mark.kind === 'watch' &&
    mark.low === invalidation.low && mark.high === invalidation.high));
}

const pathPointSchema = z.object({
  kind: z.enum(['confirm', 'retest', 'target', 'zone']),
  ref: z.string().trim().min(3).max(32),
  label: z.string().trim().min(1).max(60),
});
const scenarioSchema = z.object({
  order: z.enum(['retest-first', 'target-first']).optional(),
  points: z.array(pathPointSchema).min(2).max(5),
}).nullish().catch(undefined);

export const analysisPlanSchema = z.object({
  bias: z.enum(['long', 'short', 'wait']),
  reason: z.string().trim().min(1).max(650),
  overview: z.string().trim().min(1).max(420).optional().catch(undefined),
  strategicBias: z.enum(['long', 'short', 'wait']).optional().catch(undefined),
  tacticalBias: z.enum(['long', 'short', 'wait']).optional().catch(undefined),
  deskSections: deskSectionTextSchema.optional().catch(undefined),
  watch: z.string().trim().min(1).max(650),
  confirmation: z.string().trim().min(1).max(650),
  invalidation: z.string().trim().min(1).max(650),
  markerRefs: markerRefsSchema,
  ruleRefs: z.array(z.string().trim().min(2).max(24)).max(8).nullish().catch(undefined),
  direction: z.enum(['long', 'short']).optional().catch(undefined),
  action: z.string().trim().min(1).max(220).optional().catch(undefined),
  trigger: z.string().trim().min(1).max(220).optional().catch(undefined),
  onConfirm: z.string().trim().min(1).max(220).optional().catch(undefined),
  onFail: z.string().trim().min(1).max(220).optional().catch(undefined),
  triggerSide: z.enum(['above', 'below']).optional().catch(undefined),
  triggerTimeframe: z.string().trim().min(1).max(8).optional().catch(undefined),
  insufficient: z.string().trim().min(1).max(220).optional().catch(undefined),
  scenario: scenarioSchema,
});
export type AnalysisPlan = z.infer<typeof analysisPlanSchema>;

export const deskPlanSchema = z.object({
  direction: z.enum(['long', 'short']),
  entry: z.number().finite(), stop: z.number().finite(), target: z.number().finite(),
  grossR: z.number().finite(),
  netR: z.number().finite().optional(), cost: z.number().finite().optional(),
  netQuality: z.enum(['verified', 'simulated', 'missing']),
  pass: z.boolean(), notes: z.array(z.string().trim().min(1).max(160)).max(3),
}).strict();
export type DeskPlan = z.infer<typeof deskPlanSchema>;

export const chartAnalysisResultSchema = analysisPlanSchema.extend({
  provider: z.enum(['go', 'free', 'openrouter']),
  modelId: z.string().trim().min(1).max(80).optional().catch(undefined),
  promptHash: z.string().regex(/^[a-f0-9]{64}$/).optional().catch(undefined),
  rules: z.array(z.object({id: z.string(), title: z.string(), source: z.string(), page: z.string()})).max(8).optional(),
  // Derived from verified chart refs and captured quote/cost evidence.
  deskPlan: deskPlanSchema.optional().catch(undefined),
  // Filled by the verifier, never by the model: why the pass branch was
  // stopped and which contradictory marks were removed.
  blocked: z.string().trim().min(1).max(160).optional().catch(undefined),
  notes: z.array(z.string().trim().min(1).max(160)).max(4).optional().catch(undefined),
});
export type ChartAnalysisResult = z.infer<typeof chartAnalysisResultSchema>;

export type AnalysisSteps = {
  legacy: boolean;
  direction: 'long' | 'short' | 'none';
  now: string;
  wait: string;
  pass: string;
  fail: string;
  pathText: string;
  insufficient?: string;
  triggerSide?: 'above' | 'below';
  timeframe?: string;
};

const stepPrice = new Intl.NumberFormat('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});

// A plan answers four questions in order: what now, what to wait for, what to do
// when it confirms and what cancels it. Older responses lack the step fields, so
// their existing sentences are shown as-is instead of inventing a trigger.
export function analysisSteps(
  plan: Omit<ChartAnalysisResult, 'provider'>,
  marks: readonly ChartAnalysisMark[],
  precision = 2,
  path: readonly AnalysisPathPoint[] = [],
): AnalysisSteps {
  const direction = plan.blocked ? 'none'
    : plan.direction ?? (plan.bias === 'long' ? 'long' : plan.bias === 'short' ? 'short' : 'none');
  const confirmation = marks.find(mark => mark.kind === 'confirmation');
  const price = (value: number) => new Intl.NumberFormat('en-US',
    {minimumFractionDigits: precision, maximumFractionDigits: precision}).format(value);
  const trigger = plan.trigger ?? plan.confirmation ?? '';
  const wait = plan.triggerSide && confirmation
    ? 'รอ ' + (plan.triggerTimeframe ? plan.triggerTimeframe + ' ' : '') +
      (plan.triggerSide === 'above' ? 'ปิดเหนือ ' : 'ปิดใต้ ') + price(confirmation.low)
    : trigger;
  const blocked = plan.blocked !== undefined;
  const legacy = !blocked && !plan.trigger && !plan.onConfirm && !plan.onFail && !plan.action && !plan.insufficient;
  const now = blocked ? 'ยังไม่เข้า'
    : plan.action ?? (plan.insufficient ? 'ข้อมูลยังไม่พอ'
      : plan.bias === 'wait' ? 'ยังไม่เข้า' : direction === 'long' ? 'ให้น้ำหนัก Long' : 'ให้น้ำหนัก Short');
  return {
    legacy, direction, now,
    wait: plan.blocked ?? plan.insufficient ?? wait,
    pass: blocked ? '' : plan.onConfirm ?? '',
    fail: plan.onFail ?? plan.invalidation ?? '',
    pathText: blocked ? '' : analysisPathText(path, precision),
    insufficient: plan.insufficient,
    triggerSide: blocked ? undefined : plan.triggerSide,
    timeframe: blocked || !confirmation ? undefined : plan.triggerTimeframe,
  };
}

export type AnalysisPathKind = 'confirm' | 'retest' | 'target' | 'zone' | 'continue';
export type AnalysisPathPoint = {
  kind: AnalysisPathKind;
  price: number;
  label: string;
  low?: number;
  high?: number;
  arrow?: 'up' | 'down';
};

const pathArrow = (point: AnalysisPathPoint) => point.arrow === 'up' ? ' ↑' : point.arrow === 'down' ? ' ↓' : '';

export function analysisPathText(points: readonly AnalysisPathPoint[], precision = 2): string {
  const fmt = new Intl.NumberFormat('en-US', {minimumFractionDigits: precision, maximumFractionDigits: precision});
  return points.map(point => {
    const arrow = pathArrow(point);
    if (point.kind === 'continue') return point.label + arrow;
    if (point.low !== undefined && point.high !== undefined && point.low < point.high)
      return point.label + ' ' + fmt.format(point.low) + '–' + fmt.format(point.high);
    return point.label + arrow + ' ' + fmt.format(point.price);
  }).join(' → ');
}

// A scenario is a schematic sequence, so every point must resolve to one exact
// price already present in the captured snapshot. The whole path is dropped if
// any ref, direction or order does not hold; no partial invented route.
export function resolveChartAnalysisPath(
  chart: ChartAnalysis,
  plan: Pick<ChartAnalysisResult, 'scenario' | 'bias' | 'direction' | 'triggerSide' | 'onConfirm' | 'insufficient' | 'markerRefs'>,
): AnalysisPathPoint[] {
  const points = plan.scenario?.points;
  const order = plan.scenario?.order;
  if (!points || points.length < 2 || plan.insufficient || !order) return [];
  const anchors = chartAnchors(chart);
  const resolved: AnalysisPathPoint[] = [];
  for (const point of points) {
    const anchor = anchors.get(point.ref);
    if (!anchor || anchor.low !== anchor.high) return [];
    resolved.push({kind: point.kind, price: anchor.low, label: point.label});
  }
  const first = resolved[0];
  const last = resolved[resolved.length - 1];
  if (first.kind === 'target' || first.kind === 'retest') return [];
  if (last.kind !== 'target') return [];
  const targets = resolved.filter(point => point.kind === 'target');
  if (!targets.length) return [];
  const side = plan.direction ?? (plan.bias === 'long' ? 'long' : plan.bias === 'short' ? 'short' : undefined);
  const inferred = targets[0].price > first.price ? 'long' : targets[0].price < first.price ? 'short' : undefined;
  if (!inferred || (side && side !== inferred)) return [];
  const sign = inferred === 'long' ? 1 : -1;
  if (plan.triggerSide && (plan.triggerSide === 'above' ? inferred !== 'long' : inferred !== 'short')) return [];
  const marks = verifyChartAnalysisRefs(chart, plan.markerRefs);
  const mark = (kind: 'watch' | 'confirmation' | 'invalidation') => marks.find(item => item.mark.kind === kind)?.mark;
  const confirmation = mark('confirmation');
  if (confirmation && (first.kind !== 'confirm' || first.price !== confirmation.low)) return [];
  const firstTargetIndex = resolved.findIndex(point => point.kind === 'target');
  const retestIndex = resolved.findIndex(point => point.kind === 'retest');
  if (order === 'retest-first' && (retestIndex < 0 || retestIndex > firstTargetIndex)) return [];
  if (order === 'target-first' && retestIndex >= 0 && retestIndex < firstTargetIndex) return [];
  const text = plan.onConfirm ?? '';
  const retestMentioned = /retest|ย่อ|ทดสอบซ้ำ/i.test(text);
  if (retestMentioned && retestIndex < 0) return [];
  if (order === 'target-first' && /(?:retest|ย่อ|ทดสอบซ้ำ)[^.]{0,40}ก่อน[^.]{0,10}(?:เป้าแรก|first target)/i.test(text)) return [];
  if (order === 'retest-first' && /(?:เป้าแรก|first target)[^.]{0,30}(?:แล้ว|ก่อน)[^.]{0,20}(?:ย่อ|retest)/i.test(text)) return [];
  const close = chart.bars[chart.bars.length - 1]?.close;
  if (first.kind === 'confirm' && plan.triggerSide && Number.isFinite(close)) {
    if (plan.triggerSide === 'above' ? first.price <= close : first.price >= close) return [];
  }
  for (const target of targets) if ((target.price - first.price) * sign <= 0) return [];
  for (let index = 1; index < targets.length; index += 1) {
    if ((targets[index].price - targets[index - 1].price) * sign <= 0) return [];
  }
  const watch = mark('watch');
  const invalidation = mark('invalidation');
  if (confirmation && invalidation && (invalidation.low - confirmation.low) * sign >= 0) return [];
  if (watch && watch.low !== watch.high && invalidation &&
      (sign > 0 ? watch.low < invalidation.low : watch.high > invalidation.low)) return [];
  for (const retest of resolved.filter(point => point.kind === 'retest')) {
    // A retest must sit inside a verified zone. A single watch level, or the
    // trigger level reused as a "zone", is not a retest zone.
    if (!watch || watch.low === watch.high) return [];
    if (retest.price < watch.low || retest.price > watch.high) return [];
    if (retest.price === first.price) return [];
    if (invalidation && (sign > 0 ? retest.price <= invalidation.low : retest.price >= invalidation.low)) return [];
    const before = targets.filter(target => resolved.indexOf(target) < resolved.indexOf(retest)).at(-1);
    if (before && (retest.price - before.price) * sign > 0) return [];
  }
  if (watch && watch.low !== watch.high &&
      (sign > 0 ? watch.low >= targets[0].price : watch.high <= targets[0].price)) return [];
  for (let index = 1; index < resolved.length; index += 1) {
    if (resolved[index].price === resolved[index - 1].price) return [];
  }
  return resolved;
}

// A targetless plan is still a valid conditional route when the confirmation,
// the retest area and the invalidation come from the same verified snapshot.
// It draws confirm -> retest -> a direction-only continuation; no price is
// invented for the last step.
export function resolveConditionalPath(
  chart: ChartAnalysis,
  plan: Pick<ChartAnalysisResult, 'bias' | 'direction' | 'triggerSide' | 'blocked' | 'markerRefs'>,
): AnalysisPathPoint[] {
  if (plan.blocked || !plan.markerRefs) return [];
  const marks = verifyChartAnalysisRefs(chart, plan.markerRefs);
  const mark = (kind: MarkerKind) => marks.find(item => item.mark.kind === kind)?.mark;
  const confirmation = mark('confirmation');
  const watch = mark('watch');
  const invalidation = mark('invalidation');
  if (!confirmation || !watch || !invalidation) return [];
  const side = plan.direction ?? (plan.triggerSide === 'above' ? 'long' : plan.triggerSide === 'below' ? 'short'
    : plan.bias === 'long' ? 'long' : plan.bias === 'short' ? 'short' : undefined);
  if (!side) return [];
  if (plan.triggerSide && (plan.triggerSide === 'above') !== (side === 'long')) return [];
  const close = chart.bars.at(-1)?.close;
  if (close === undefined || !Number.isFinite(close)) return [];
  if (side === 'long' ? confirmation.low <= close : confirmation.low >= close) return [];
  if (side === 'long' ? invalidation.low >= confirmation.low : invalidation.low <= confirmation.low) return [];
  // A setup whose last settled close is already past its invalidation is no
  // longer a future scenario, even when the marker refs themselves agree.
  if (side === 'long' ? close <= invalidation.low : close >= invalidation.low) return [];

  let low: number | undefined, high: number | undefined;
  let retestPrice: number;
  if (watch.low < watch.high) {
    low = watch.low;
    high = watch.high;
    if (side === 'long') {
      if (high > confirmation.low || low <= invalidation.low) return [];
    } else if (low < confirmation.low || high >= invalidation.low) return [];
    // The retest must be a pullback, not a second breakout level.
    if (side === 'long' ? low >= confirmation.low : high <= confirmation.low) return [];
    retestPrice = (low + high) / 2;
  } else {
    // A single watch level is a valid retest price, but it is not a zone.
    // Never manufacture a band by pairing it with the confirmation level.
    retestPrice = watch.low;
    if (side === 'long'
      ? retestPrice >= confirmation.low || retestPrice <= invalidation.low
      : retestPrice <= confirmation.low || retestPrice >= invalidation.low) return [];
  }

  return [
    {kind: 'confirm', price: confirmation.low, label: 'ปิดยืนยัน', arrow: side === 'long' ? 'up' : 'down'},
    {kind: 'retest', price: retestPrice, low, high, label: side === 'long' ? 'ย่อทดสอบ' : 'เด้งทดสอบ'},
    {kind: 'continue', price: retestPrice, label: side === 'long' ? 'ถ้ายืนได้' : 'ถ้าไม่ผ่าน',
      arrow: side === 'long' ? 'up' : 'down'},
  ];
}

// A verified target scenario stays authoritative; only when it cannot resolve
// do we fall back to the marker-only conditional route.
export function resolveAnalysisPath(
  chart: ChartAnalysis,
  plan: ChartAnalysisResult | Pick<ChartAnalysisResult, 'scenario' | 'bias' | 'direction' | 'triggerSide' | 'onConfirm' | 'insufficient' | 'markerRefs' | 'blocked'>,
): AnalysisPathPoint[] {
  const target = resolveChartAnalysisPath(chart, plan);
  return target.length ? target : resolveConditionalPath(chart, plan);
}

function hasMeasuredDeskQuote(quote: BidAsk | undefined, asOf: number): quote is BidAsk {
  return Boolean(quote && quote.time <= asOf && asOf - quote.time <= 2 * 60 * 60 &&
    quote.ask >= quote.bid && quote.status === 'live');
}

function roundTripDeskCost(costs: CostModel, spread: number) {
  return spread + 2 * costs.slippage + 2 * costs.commissionPerLot / costs.contractSize;
}

export function chartBrokerCost(costs: CostModel | undefined, quote: BidAsk, asOf: number) {
  if (costs?.basis !== 'broker' || costs.observedAt > asOf || asOf - costs.observedAt > 2 * 60 * 60 ||
    !hasMeasuredDeskQuote(quote, asOf)) return undefined;
  const cost = roundTripDeskCost(costs, quote.ask - quote.bid);
  return Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

// Calculate gross RR from verified chart references even when broker costs
// are missing. Net RR may be shown as simulated, but it can pass only when a
// fresh broker cost model and measured live Bid/Ask are both present.
export function deskTradePlan(
  chart: ChartAnalysis,
  plan: Pick<ChartAnalysisResult, 'scenario' | 'bias' | 'direction' | 'triggerSide' | 'onConfirm' | 'insufficient' | 'markerRefs' | 'blocked'>,
): DeskPlan | undefined {
  if (!isTradingDesk(chart) || plan.blocked) return undefined;
  const path = resolveAnalysisPath(chart, plan);
  const targetIndex = path.findIndex(point => point.kind === 'target');
  if (targetIndex < 0) return undefined;
  const targetPoint = path[targetIndex];
  const entryPoint = path.slice(0, targetIndex).filter(point => point.kind === 'retest').at(-1)
    ?? path.slice(0, targetIndex).find(point => point.kind === 'confirm')
    ?? path.slice(0, targetIndex).find(point => point.kind === 'zone');
  const invalidation = verifyChartAnalysisRefs(chart, plan.markerRefs ?? {})
    .find(item => item.mark.kind === 'invalidation')?.mark;
  if (!entryPoint || !invalidation) return undefined;
  const entry = entryPoint.price;
  const stop = invalidation.low;
  const target = targetPoint.price;
  const direction = plan.direction ?? (plan.bias === 'long' ? 'long' : plan.bias === 'short' ? 'short'
    : target > entry ? 'long' : target < entry ? 'short' : undefined);
  if (!direction || (direction === 'long' ? !(stop < entry && entry < target) : !(stop > entry && entry > target))) return undefined;
  const risk = Math.abs(entry - stop);
  const reward = Math.abs(target - entry);
  if (!(risk > 0) || !(reward > 0)) return undefined;
  const grossR = reward / risk;
  const costs = chart.costs;
  const quote = chart.bidAsk;
  const measuredCost = quote && chartBrokerCost(costs, quote, chart.asOf);
  const spread = costs?.basis === 'broker' && hasMeasuredDeskQuote(quote, chart.asOf)
    ? quote.ask - quote.bid : costs?.spread;
  const cost = costs && spread !== undefined ? roundTripDeskCost(costs, spread) : undefined;
  if (cost !== undefined && (!Number.isFinite(cost) || cost < 0)) return undefined;
  const netR = cost === undefined ? undefined : (reward - cost) / (risk + cost);
  const netQuality = !costs ? 'missing' : measuredCost !== undefined ? 'verified' : 'simulated';
  const notes = ['Entry ' + (entryPoint.kind === 'retest' ? 'retest' : entryPoint.kind === 'zone' ? 'โซน' : 'confirm') + ' · TP1 เดียว'];
  if (cost !== undefined) notes.push((netQuality === 'verified'
    ? 'Net RR คำนวณจาก spread Bid/Ask จริงและต้นทุน broker ที่ timestamp สด'
    : 'Net RR เป็นค่าจำลอง/ยังยืนยันต้นทุนจริงไม่ได้') + ' · ' + cost.toFixed(2) + ' USD/oz');
  else notes.push('ไม่มี Bid/Ask และต้นทุนจริงครบ จึงแสดงเฉพาะ Gross RR');
  if (cost !== undefined && cost >= reward) notes.push('ต้นทุนกินเป้าทั้งหมด');
  return {direction, entry, stop, target, grossR, ...(netR !== undefined ? {netR} : {}),
    ...(cost !== undefined ? {cost} : {}), netQuality,
    pass: netQuality === 'verified' && netR !== undefined && netR >= 1.1 - 1e-9, notes};
}

const planPricePattern = /(?<![\d.,])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?![\d])/g;
const planPriceToken = (text: string) => [...text.matchAll(planPricePattern)]
  .map(match => Number(match[1].replaceAll(',', ''))).filter(Number.isFinite);

// The visible text and the drawn line must quote one level. The tolerance
// only covers price rounding, not a different bar.
function textKeepsLevel(text: string | undefined, level: number) {
  if (!text) return true;
  const prices = planPriceToken(text);
  if (!prices.length) return true;
  const tolerance = Math.max(0.005, Math.abs(level) * 1e-5);
  return prices.some(value => Math.abs(value - level) <= tolerance);
}

function planSides(text: string) {
  const sides = new Set<'long' | 'short'>();
  if (/\b(long|buy)\b/i.test(text) || /ฝั่งซื้อ/.test(text)) sides.add('long');
  if (/\b(short|sell)\b/i.test(text) || /ฝั่งขาย/.test(text)) sides.add('short');
  return sides;
}

export type AnalysisPlanReview = {plan: AnalysisPlan; blocked?: string; notes: string[]; deskPlan?: DeskPlan};

// Chart-only Entry QC: the two closed frames needed for setup and trigger.
// Supplementary sources are deliberately not part of this path.
export function deskExecutionBlock(chart: ChartAnalysis) {
  if (!isTradingDesk(chart) || !chart.history) return undefined;
  const missing: string[] = [];
  for (const [seconds, name] of [[analysisPeriods['15m'], 'M15'], [analysisPeriods['5m'], 'M5']] as const) {
    const bars = chart.timeframeSeconds === seconds ? chart.bars
      : chart.contextFrames?.find(frame => frame.timeframeSeconds === seconds)?.bars;
    const last = bars?.at(-1);
    const close = last && candleClose(last.time, seconds, chart.calendar ?? 'eightcap');
    if (close === undefined || close > chart.asOf || chart.asOf - close >= seconds) missing.push(name);
  }
  return missing.length ? 'รอแท่งปิด ' + missing.join(' / ') + ' ก่อนยืนยัน Entry' : undefined;
}

// The model returns free text plus a few structured refs. Before either the
// Worker or the chart accepts a plan, the text, the direction and the levels
// must agree. A contradiction removes the pass branch and falls back to WAIT
// instead of drawing a half-long, half-short path.
export function reviewAnalysisPlan(chart: ChartAnalysis, input: AnalysisPlan): AnalysisPlanReview {
  const notes: string[] = [];
  const markerRefs: MarkerRefsObject = {...input.markerRefs};
  const plan: AnalysisPlan = {...input, markerRefs};
  let blocked: string | undefined;
  const block = (reason: string) => { blocked ??= reason; };
  const marks = verifyChartAnalysisRefs(chart, markerRefs);
  const mark = (kind: MarkerKind) => marks.find(item => item.mark.kind === kind)?.mark;
  const confirmation = mark('confirmation');

  if ((plan.bias === 'long' && plan.direction === 'short') || (plan.bias === 'short' && plan.direction === 'long'))
    block('Bias กับทิศทางแผนไม่ตรงกัน');
  const direction = plan.bias === 'long' ? 'long' : plan.bias === 'short' ? 'short' : plan.direction;
  const expected = direction ?? (plan.triggerSide === 'above' ? 'long' : plan.triggerSide === 'below' ? 'short' : undefined);
  if (plan.triggerSide && expected && plan.triggerSide !== (expected === 'long' ? 'above' : 'below'))
    block('เงื่อนไขยืนยันขัดกับฝั่งของแผน');
  if (plan.trigger && plan.triggerSide && /ปิด(?:เหนือ|ใต้)/.test(plan.trigger)) {
    const above = /ปิดเหนือ/.test(plan.trigger);
    if ((plan.triggerSide === 'above') !== above) block('เงื่อนไขยืนยันขัดกับฝั่งของแผน');
  }
  const branch = [plan.action, plan.trigger, plan.onConfirm].filter(Boolean).join(' ');
  const sides = planSides(branch);
  if (sides.size > 1) block('ขั้นยืนยันมีเงื่อนไขสองฝั่ง');
  else if (sides.size === 1 && expected && !sides.has(expected)) block('ขั้นยืนยันพูดถึงอีกฝั่ง');
  if (confirmation && !textKeepsLevel(plan.confirmation, confirmation.low)) {
    block('ราคายืนยันในข้อความไม่ตรงกับเส้นที่อ้าง');
    delete markerRefs.confirmation;
    notes.push('ตัดจุดยืนยันที่ราคาในข้อความไม่ตรงกับเส้น');
  }

  const watch = mark('watch');
  const invalidation = mark('invalidation');
  if (watch && confirmation && watch.low === watch.high && watch.low === confirmation.low) {
    delete markerRefs.watch;
    notes.push('ตัด «โซนเฝ้ารอ» ที่ใช้ระดับเดียวกับจุดยืนยัน');
  }
  if (invalidation && confirmation && direction) {
    const wrong = direction === 'long' ? invalidation.low >= confirmation.low : invalidation.low <= confirmation.low;
    if (wrong) {
      delete markerRefs.invalidation;
      plan.invalidation = 'ยังไม่มีจุดยกเลิกที่ตรวจได้';
      notes.push('ตัดจุดยกเลิกที่อยู่ผิดฝั่งของจุดยืนยัน');
    }
  }
  if (invalidation && !textKeepsLevel(plan.invalidation, invalidation.low)) {
    delete markerRefs.invalidation;
    plan.invalidation = 'ยังไม่มีจุดยกเลิกที่ตรวจได้';
    notes.push('ตัดจุดยกเลิกที่ราคาในข้อความไม่ตรงกับเส้น');
  }

  const actionable = plan.bias !== 'wait' || Boolean(plan.direction || plan.triggerSide || plan.onConfirm || plan.scenario);
  const deskPlan = isTradingDesk(chart) && chart.history
    ? deskTradePlan(chart, {...plan, blocked}) : undefined;
  // A closed M15/M5 is an Execution condition, not a reason to erase the
  // structural chart plan. Keep the plan and let the report show WAIT.
  if (actionable && isTradingDesk(chart) && chart.history) {
    if (!deskPlan) block('ยังไม่มี Entry / SL / TP1 ที่คำนวณ RR ได้');
    // Missing/simulated costs keep Execution at WAIT in the report, but do not
    // erase a structural chart plan. A verified RR below 1.10 still blocks.
    else if (deskPlan.netQuality === 'verified' && !deskPlan.pass)
      block('Net RR ' + deskPlan.netR!.toFixed(2) + ' ต่ำกว่า 1.10 หลังต้นทุน');
  }
  if (blocked && isTradingDesk(chart) && chart.history && plan.deskSections) {
    plan.deskSections = Object.fromEntries(Object.entries(plan.deskSections)
      .filter(([id]) => !deskExecutionSections.has(id)));
  }

  if (blocked) {
    // A stopped plan must not leak any actionable branch, level or reason.
    // The older schema still requires these text fields, so every one is
    // replaced with the same short WAIT instead of an old plan sentence.
    const wait = 'รอประเมินใหม่เมื่อแท่งปิด';
    plan.bias = 'wait';
    plan.reason = blocked + ' จึง' + wait;
    plan.watch = wait;
    plan.confirmation = wait;
    plan.invalidation = wait;
    plan.direction = undefined;
    plan.action = undefined;
    plan.trigger = undefined;
    plan.triggerSide = undefined;
    plan.triggerTimeframe = undefined;
    plan.onConfirm = undefined;
    plan.onFail = undefined;
    plan.insufficient = undefined;
    plan.ruleRefs = undefined;
    plan.markerRefs = {};
    plan.scenario = undefined;
    notes.length = 0;
  }
  if (plan.scenario && !resolveChartAnalysisPath(chart, plan).length) {
    plan.scenario = undefined;
    notes.push('ตัดเส้นทางที่ระดับหรือลำดับไม่ตรงกับหลักฐาน');
  }
  return {plan, blocked, notes, deskPlan};
}

const analysisNames: Readonly<Record<string, 'All Indy' | 'EBW Fibo'>> = {
  'ebw-focus-all-indy': 'All Indy',
  'ebw-focus-fibo': 'EBW Fibo',
};
const label = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 120) : undefined;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function readDrawing(drawing: PineDrawing): ChartAnalysis['indicators'][number]['drawings'][number] | undefined {
  // All Indy marks the STRUCT/S-D overlap with a gold guide box. It is a visual
  // guide, not another zone, so it must not become AI evidence or shift refs.
  if (drawing.kind === 'box' && String(drawing.text ?? '').includes('∩')) return undefined;
  if (drawing.kind === 'box' && finite(drawing.top) && finite(drawing.bottom))
    return {kind: 'box', low: drawing.bottom, high: drawing.top, label: label(drawing.text)};
  if (drawing.kind === 'line' && finite(drawing.y1) && finite(drawing.y2))
    return {kind: 'line', fromPrice: drawing.y1, toPrice: drawing.y2};
  if (drawing.kind === 'label' && finite(drawing.y) && label(drawing.text))
    return {kind: 'label', price: drawing.y, label: label(drawing.text)};
}

export function captureChartAnalysis(
  context: Pick<ChartAnalysis, 'mode' | 'source' | 'symbol' | 'label' | 'market' | 'currency' | 'pricePrecision' | 'timeframeSeconds' | 'asOf'> & {
    calendar?: CandleCalendar;
    livePrice?: ChartAnalysis['livePrice'];
    bidAsk?: ChartAnalysis['bidAsk'];
    costs?: ChartAnalysis['costs'];
    // For Live aggregation the newest settled minute proves how far the source
    // actually reaches. A clock that passed the bar close is not enough when
    // the minute stream is delayed or has a gap.
    settledThrough?: number;
  },
  bars: readonly Bar[],
  jobs: readonly Pick<IndicatorSpec, 'id' | 'builtinId'>[],
  frame: {drawings: PineDrawing[]; tables: PineTable[]; studies: StudyStatus[]; current: boolean},
  contextSources?: readonly ChartAnalysisContextSource[],
): ChartAnalysis | null {
  // A forming candle is not evidence: keep only bars whose full window closed
  // before the capture clock, and let the newest settled bar define the market
  // reference time. This covers Live aggregation, Replay cuts and native feeds.
  const calendar = context.calendar ?? 'eightcap';
  const settled = Math.min(context.asOf, context.settledThrough ?? context.asOf);
  const closed = bars.filter(bar => closedCandleWindow({...context, calendar, asOf: settled}, bar));
  const last = closed.at(-1);
  if (!last) return null;
  const candles = closed.slice(-24)
    .map(({time, open, high, low, close}) => ({time, open, high, low, close}));
  const structureBars = isTradingDesk(context) ? closed.slice(-300)
    .map(({time, open, high, low, close}) => ({time, open, high, low, close})) : undefined;
  const indicators: ChartAnalysis['indicators'] = [];
  if (frame.current) {
    for (const [id, name] of Object.entries(analysisNames)) {
      const job = jobs.find(candidate => candidate.builtinId === id);
      if (!job || !frame.studies.some(study => study.id === job.id && !study.error && !study.stale)) continue;
      const drawings = frame.drawings.filter(drawing => drawing.indicatorId === job.id)
        .map(readDrawing).filter(drawing => drawing !== undefined).slice(-16);
      const rows = frame.tables.filter(table => table.indicatorId === job.id)
        .flatMap(table => (table.cells ?? []).map(row => row.slice(0, 6).map(cell => label(cell?.text) ?? '')))
        .filter(row => row.some(Boolean)).slice(0, 16);
      indicators.push({name, drawings, rows});
    }
  }
  // Candle spread is historical market data, not a complete live broker cost model.
  // Do not invent commission/slippage defaults or let a future quote enter Replay.
  const costs = context.costs && context.costs.observedAt <= context.asOf ? context.costs : undefined;
  const bidAsk = context.bidAsk && context.bidAsk.time <= context.asOf ? context.bidAsk : undefined;
  const livePrice = context.livePrice && context.livePrice.time <= context.asOf ? context.livePrice : undefined;
  const result = chartAnalysisSchema.safeParse({...context, calendar, costs, bidAsk, livePrice,
    lastClosedTime: last.time, lastClosedAt: candleWindow(last.time, context.timeframeSeconds, calendar).close,
    bars: candles, structureBars, history: isTradingDesk(context) ? summarizeAnalysisHistory(closed) : undefined, indicators,
    deskSessionRanges: isTradingDesk(context) && context.timeframeSeconds <= analysisPeriods['15m']
      ? summarizeDeskSessions(closed) : undefined});
  if (!result.success) return null;
  return contextSources ? withChartAnalysisContext(result.data, contextSources) : result.data;
}
