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
  source: z.enum(['Eightcap MT5', 'Replay dataset']).optional(),
  timeframeSeconds: z.number().int().min(1).max(604800),
  asOf: time,
  bars: z.array(barSchema).min(1).max(24),
  indicators: z.array(indicatorSchema).max(2),
}).refine(chart => chart.bars.every((bar, i) =>
  bar.time < chart.asOf && (i === 0 || chart.bars[i - 1].time < bar.time)));

export type ChartAnalysis = z.infer<typeof chartAnalysisSchema>;
export const analysisPlanSchema = z.object({
  bias: z.enum(['long', 'short', 'wait']),
  reason: z.string().trim().min(1).max(650),
  watch: z.string().trim().min(1).max(650),
  confirmation: z.string().trim().min(1).max(650),
  invalidation: z.string().trim().min(1).max(650),
});
export const chartAnalysisResultSchema = analysisPlanSchema.extend({provider: z.enum(['go', 'free'])});
export type ChartAnalysisResult = z.infer<typeof chartAnalysisResultSchema>;

const analysisNames: Readonly<Record<string, 'All Indy' | 'EBW Fibo'>> = {
  'ebw-focus-all-indy': 'All Indy',
  'ebw-focus-fibo': 'EBW Fibo',
};
const label = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 120) : undefined;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function readDrawing(drawing: PineDrawing): ChartAnalysis['indicators'][number]['drawings'][number] | undefined {
  if (drawing.kind === 'box' && finite(drawing.top) && finite(drawing.bottom))
    return {kind: 'box', low: drawing.bottom, high: drawing.top, label: label(drawing.text)};
  if (drawing.kind === 'line' && finite(drawing.y1) && finite(drawing.y2))
    return {kind: 'line', fromPrice: drawing.y1, toPrice: drawing.y2};
  if (drawing.kind === 'label' && finite(drawing.y) && label(drawing.text))
    return {kind: 'label', price: drawing.y, label: label(drawing.text)};
}

export function captureChartAnalysis(
  context: Pick<ChartAnalysis, 'mode' | 'source' | 'timeframeSeconds' | 'asOf'>,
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
