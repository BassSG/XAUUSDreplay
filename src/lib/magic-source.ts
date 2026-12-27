import type {Bar, Drawing} from './engine.ts';
import {analysisPeriods, type AnalysisPeriod, type ChartAnalysis} from './chart-analysis.ts';
import {drawingFibLevels} from './drawing-geometry.ts';
import {MAGIC_LIMITS, magicPrice, type MagicBasis, type MagicInput, type MagicSetup} from './magic-plan.ts';

type Mark = MagicInput['marks'][number];
const pinnedPrefix = 'magic-';
const row = (bar: Pick<Bar, 'time' | 'open' | 'high' | 'low' | 'close'>): MagicInput['bars'][number] =>
  [bar.time, bar.open, bar.high, bar.low, bar.close];

/** Price levels the trader and the enabled indicators already put on this chart. */
export function magicMarks(chart: Pick<ChartAnalysis, 'asOf' | 'indicators'>, drawings: readonly Drawing[]): Mark[] {
  const marks: Mark[] = [];
  const add = (source: Mark['source'], low: number | undefined, high = low) => {
    if (low !== undefined && high !== undefined && Number.isFinite(low) && Number.isFinite(high) && low > 0 && high > 0)
      marks.push({source, low: Math.min(low, high), high: Math.max(low, high)});
  };
  for (const drawing of drawings) {
    // A plan pinned earlier is our own output, not new evidence.
    if (drawing.hidden || drawing.pane || drawing.group?.startsWith(pinnedPrefix)) continue;
    const [first, second] = drawing.points;
    if (!first || drawing.points.some(point => point.screen)) continue;
    if (drawing.kind === 'hline' || drawing.kind === 'hray') add('user', first.price);
    else if (!second) continue;
    else if (drawing.kind === 'rect') add('user', first.price, second.price);
    else if (drawing.kind === 'fib') {
      const change = second.price - first.price;
      for (const level of drawingFibLevels(drawing)) if (level.enabled)
        add('user', drawing.fib?.reverse ? second.price - change * level.value : first.price + change * level.value);
    } else if (['trend', 'ray', 'extended'].includes(drawing.kind) && first.time !== second.time) {
      const [a, b] = first.time < second.time ? [first, second] : [second, first];
      if (drawing.kind === 'trend' && b.time < chart.asOf) continue;
      add('user', a.price + (b.price - a.price) * (chart.asOf - a.time) / (b.time - a.time));
    }
  }
  const user = marks.splice(0).slice(-MAGIC_LIMITS.marks);
  for (const indicator of chart.indicators) for (const drawing of indicator.drawings) {
    const source = indicator.name === 'EBW Fibo' ? 'fibo' : 'indy';
    if (drawing.kind === 'box') add(source, drawing.low, drawing.high);
    else if (drawing.kind === 'label') add(source, drawing.price);
    // A sloped line has no single price; only flat levels are marks.
    else if (drawing.fromPrice !== undefined && drawing.toPrice !== undefined &&
      Math.abs(drawing.fromPrice - drawing.toPrice) <= drawing.toPrice * 1e-5) add(source, drawing.toPrice);
  }
  return [...user, ...marks].slice(0, MAGIC_LIMITS.marks);
}

/** The next larger candles traders check, nearest first. */
export function magicFramePeriods(seconds: number): AnalysisPeriod[] {
  return (['15m', '1h', '4h', '1d', '1w'] as const).filter(period => analysisPeriods[period] > seconds).slice(0, MAGIC_LIMITS.frames);
}

export function magicInput(chart: ChartAnalysis, bars: readonly Pick<Bar, 'time' | 'open' | 'high' | 'low' | 'close'>[], drawings: readonly Drawing[],
  frames: {timeframeSeconds: number; bars: readonly Pick<Bar, 'time' | 'open' | 'high' | 'low' | 'close'>[]}[],
  livePrice?: number): MagicInput {
  const through = chart.lastClosedTime ?? chart.bars.at(-1)!.time;
  const settled = bars.filter(bar => bar.time <= through).slice(-MAGIC_LIMITS.bars);
  return {
    symbol: chart.symbol ?? 'CHART', label: (chart.label ?? chart.symbol ?? 'Chart').slice(0, 24), mode: chart.mode,
    timeframeSeconds: chart.timeframeSeconds, precision: chart.pricePrecision ?? 2, asOf: chart.asOf,
    price: chart.livePrice?.value ?? livePrice ?? settled.at(-1)!.close,
    bars: settled.map(row),
    frames: frames.filter(frame => frame.bars.length >= 4)
      .map(frame => ({timeframeSeconds: frame.timeframeSeconds, bars: frame.bars.slice(-MAGIC_LIMITS.frameBars).map(row)})),
    marks: magicMarks(chart, drawings),
  };
}

/** While a new plan is on screen, earlier pinned plans step aside so two entries never compete. They stay saved. */
export function drawingsBesidePlan(drawings: readonly Drawing[], pinned: Readonly<Record<string, string>>) {
  const current = Object.values(pinned);
  return drawings.filter(({group}) => !group?.startsWith(pinnedPrefix) || current.includes(group));
}

/** Real chart objects the trader can move, edit, undo and save. */
export function magicDrawings(basis: MagicBasis, setup: MagicSetup, lastBarTime: number, replay: boolean,
  scope: Partial<Pick<Drawing, 'scope' | 'chartPeriod'>> = {}, newId: () => string = () => crypto.randomUUID()): Drawing[] {
  const group = pinnedPrefix + newId();
  const base = () => ({id: newId(), group, ...scope});
  const start = lastBarTime - basis.timeframeSeconds * 12;
  const zone: Drawing = {...base(), kind: 'rect', color: '#e5c688', fillColor: '#e5c688', textColor: '#f3d082',
    points: [{time: start, price: setup.entryHigh}, {time: lastBarTime, price: setup.entryLow}],
    style: {width: 1, fillOpacity: .16, extendRight: true}};
  if (!replay) return [zone, {...base(), kind: setup.side,
    points: [{time: lastBarTime, price: setup.entry}, {time: lastBarTime + basis.timeframeSeconds * 28, price: setup.tp1},
      {time: lastBarTime + basis.timeframeSeconds * 28, price: setup.stop}], style: {width: 1, fillOpacity: .18}}];
  // Replay hides any object with a future anchor, so the plan is kept as levels.
  const level = (part: string, price: number, color: string): Drawing => ({...base(), kind: 'hray', color,
    text: part.toUpperCase() + ' ' + magicPrice(price, basis.precision), points: [{time: lastBarTime, price}], style: {width: 1, line: 'dashed'}});
  return [zone, level('sl', setup.stop, '#ff8a94'), level('tp1', setup.tp1, '#6fd6c0'),
    ...(setup.tp2 === undefined ? [] : [level('tp2', setup.tp2, '#6fd6c0')])];
}
