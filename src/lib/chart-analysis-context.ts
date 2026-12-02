import type {Bar, CandleCalendar} from './engine.ts';
import {analysisPeriods, analysisPeriodWindow, chartAnalysisContextPeriods, closedCandleWindow,
  type ChartAnalysisContextSource} from './chart-analysis.ts';

export function replayAnalysisContext(
  baseBars: readonly Bar[], baseSeconds: number, timeframeSeconds: number, asOf: number, calendar: CandleCalendar,
  symbol?: string,
): ChartAnalysisContextSource[] {
  return chartAnalysisContextPeriods({timeframeSeconds, symbol}).flatMap(period => {
    const seconds = analysisPeriods[period];
    if (seconds < baseSeconds || seconds % baseSeconds !== 0) return [];
    const bars = period === '1w'
      ? weeklyAnalysisBars(replayAnalysisBars(baseBars, baseSeconds, analysisPeriods['1d'], asOf, calendar), asOf, calendar)
      : replayAnalysisBars(baseBars, baseSeconds, seconds, asOf, calendar);
    return [{timeframeSeconds: seconds, bars}];
  });
}

export function replayAnalysisBars(base: readonly Bar[], baseSeconds: number, seconds: number, asOf: number, calendar: CandleCalendar) {
  if (seconds === baseSeconds) return base.filter(bar => closedCandleWindow({asOf, calendar, timeframeSeconds: seconds}, bar));

  // Do not use a Replay candle assembled from an incomplete bucket or a gap.
  const bars: Bar[] = [];
  let bucket: Bar | undefined;
  let limit = 0;
  let next = 0;
  for (const bar of base) {
    if (bar.time >= asOf) break;
    if (bar.time >= limit) {
      if (bucket && next === limit) bars.push(bucket);
      const window = analysisPeriodWindow(bar.time, seconds, calendar);
      limit = window.close;
      if (limit > asOf) return bars;
      bucket = bar.time === window.open ? {...bar} : undefined;
      next = bar.time + baseSeconds;
      continue;
    }
    if (!bucket) continue;
    if (bar.time !== next) {
      bucket = undefined;
      continue;
    }
    next += baseSeconds;
    bucket.high = Math.max(bucket.high, bar.high);
    bucket.low = Math.min(bucket.low, bar.low);
    bucket.close = bar.close;
    bucket.volume += bar.volume;
  }
  if (bucket && next === limit) bars.push(bucket);
  return bars;
}

export function weeklyAnalysisBars(daily: readonly Bar[], asOf: number, calendar: CandleCalendar) {
  const weeks = new Map<number, {bar: Bar; days: number}>();
  for (const bar of daily) {
    if (!closedCandleWindow({asOf, calendar, timeframeSeconds: analysisPeriods['1d']}, bar)) continue;
    const week = analysisPeriodWindow(bar.time, analysisPeriods['1w'], calendar);
    if (week.close > asOf) continue;
    const existing = weeks.get(week.open);
    if (!existing) {
      weeks.set(week.open, {bar: {...bar, time: week.open}, days: 1});
      continue;
    }
    existing.days++;
    existing.bar.high = Math.max(existing.bar.high, bar.high);
    existing.bar.low = Math.min(existing.bar.low, bar.low);
    existing.bar.close = bar.close;
    existing.bar.volume += bar.volume;
  }
  // Leave holidays or gaps unverified. A partial week is not a weekly candle.
  return [...weeks.values()].filter(week => week.days === 5).map(week => week.bar);
}
