import {z} from 'zod';
import type {PineDrawing, PineTable} from '../components/replay-chart';
import type {Bar, IndicatorSpec} from './engine';
import type {StudyStatus} from './pine-fallback';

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
export const chartAnalysisSchema = z.object({
  mode: z.enum(['live', 'replay']),
  source: z.string().trim().min(1).max(40).optional(),
  symbol: z.string().trim().min(2).max(24).optional(),
  label: z.string().trim().min(1).max(24).optional(),
  market: z.enum(['metal', 'crypto', 'forex', 'other']).optional(),
  currency: z.string().trim().min(2).max(8).optional(),
  pricePrecision: z.number().int().min(0).max(8).optional(),
  timeframeSeconds: z.number().int().min(1).max(604800),
  asOf: time,
  bars: z.array(barSchema).min(1).max(24),
  indicators: z.array(indicatorSchema).max(2),
}).refine(chart => chart.bars.every((bar, i) =>
  bar.time < chart.asOf && (i === 0 || chart.bars[i - 1].time < bar.time)));

export type ChartAnalysis = z.infer<typeof chartAnalysisSchema>;

const markerKinds = ['watch', 'confirmation', 'invalidation'] as const;
type MarkerKind = typeof markerKinds[number];
const markerRef = z.string().max(32).nullish().catch(undefined);
const markerRefsSchema = z.object({
  watch: markerRef, confirmation: markerRef, invalidation: markerRef,
}).nullish().catch(undefined);
type MarkerRefs = z.infer<typeof markerRefsSchema>;

type ChartAnchor = {time: number; low: number; high: number};
export type ChartAnalysisMark = ChartAnchor & {kind: MarkerKind};

export function verifyChartAnalysisRefs(chart: ChartAnalysis, refs: MarkerRefs) {
  if (!refs || !chart.bars.length) return [];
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
  return verifyChartAnalysisRefs(chart, refs).map(item => item.mark);
}

export const analysisPlanSchema = z.object({
  bias: z.enum(['long', 'short', 'wait']),
  reason: z.string().trim().min(1).max(650),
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
});
export const chartAnalysisResultSchema = analysisPlanSchema.extend({
  provider: z.enum(['go', 'free']),
  rules: z.array(z.object({id: z.string(), title: z.string(), source: z.string(), page: z.string()})).max(8).optional(),
});
export type ChartAnalysisResult = z.infer<typeof chartAnalysisResultSchema>;

export type AnalysisSteps = {
  legacy: boolean;
  direction: 'long' | 'short' | 'none';
  now: string;
  wait: string;
  pass: string;
  fail: string;
  insufficient?: string;
  triggerSide?: 'above' | 'below';
};

const stepPrice = new Intl.NumberFormat('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});

// A plan answers four questions in order: what now, what to wait for, what to do
// when it confirms and what cancels it. Older responses lack the step fields, so
// their existing sentences are shown as-is instead of inventing a trigger.
export function analysisSteps(
  plan: Omit<ChartAnalysisResult, 'provider'>,
  marks: readonly ChartAnalysisMark[],
  precision = 2,
): AnalysisSteps {
  const direction = plan.direction ?? (plan.bias === 'long' ? 'long' : plan.bias === 'short' ? 'short' : 'none');
  const confirmation = marks.find(mark => mark.kind === 'confirmation');
  const price = (value: number) => new Intl.NumberFormat('en-US',
    {minimumFractionDigits: precision, maximumFractionDigits: precision}).format(value);
  const trigger = plan.trigger ?? plan.confirmation ?? '';
  const wait = plan.triggerSide && confirmation
    ? 'รอ ' + (plan.triggerTimeframe ? plan.triggerTimeframe + ' ' : '') +
      (plan.triggerSide === 'above' ? 'ปิดเหนือ ' : 'ปิดใต้ ') + price(confirmation.low)
    : trigger;
  const legacy = !plan.trigger && !plan.onConfirm && !plan.onFail && !plan.action && !plan.insufficient;
  const now = plan.action ?? (plan.insufficient ? 'ข้อมูลยังไม่พอ'
    : plan.bias === 'wait' ? 'ยังไม่เข้า' : direction === 'long' ? 'ให้น้ำหนัก Long' : 'ให้น้ำหนัก Short');
  return {
    legacy, direction, now,
    wait: plan.insufficient ?? wait,
    pass: plan.onConfirm ?? '',
    fail: plan.onFail ?? plan.invalidation ?? '',
    insufficient: plan.insufficient,
    triggerSide: plan.triggerSide,
  };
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
  context: Pick<ChartAnalysis, 'mode' | 'source' | 'symbol' | 'label' | 'market' | 'currency' | 'pricePrecision' | 'timeframeSeconds' | 'asOf'>,
  bars: readonly Bar[],
  jobs: readonly Pick<IndicatorSpec, 'id' | 'builtinId'>[],
  frame: {drawings: PineDrawing[]; tables: PineTable[]; studies: StudyStatus[]; current: boolean},
): ChartAnalysis | null {
  const candles = bars.filter(bar => bar.time < context.asOf).slice(-24)
    .map(({time, open, high, low, close}) => ({time, open, high, low, close}));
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
  const result = chartAnalysisSchema.safeParse({...context, bars: candles, indicators});
  return result.success ? result.data : null;
}
