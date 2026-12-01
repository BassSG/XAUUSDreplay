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
  return verifyChartAnalysisRefs(chart, refs).map(item => item.mark);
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

export type AnalysisPathKind = 'confirm' | 'retest' | 'target' | 'zone';
export type AnalysisPathPoint = {kind: AnalysisPathKind; price: number; label: string};

export function analysisPathText(points: readonly AnalysisPathPoint[], precision = 2): string {
  const fmt = new Intl.NumberFormat('en-US', {minimumFractionDigits: precision, maximumFractionDigits: precision});
  return points.map(point => point.label + ' ' + fmt.format(point.price)).join(' → ');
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
  for (const retest of resolved.filter(point => point.kind === 'retest')) {
    const inWatch = Boolean(watch && retest.price >= watch.low && retest.price <= watch.high);
    // A pullback may cross the confirmation level when it stays inside the
    // validated watch zone; otherwise it must stay on the entry side.
    if (!inWatch && (retest.price - first.price) * sign < 0) return [];
    if (invalidation && (sign > 0 ? retest.price <= invalidation.low : retest.price >= invalidation.low)) return [];
    const before = targets.filter(target => resolved.indexOf(target) < resolved.indexOf(retest)).at(-1);
    if (before && (retest.price - before.price) * sign > 0) return [];
  }
  for (let index = 1; index < resolved.length; index += 1) {
    if (resolved[index].price === resolved[index - 1].price) return [];
  }
  return resolved;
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
