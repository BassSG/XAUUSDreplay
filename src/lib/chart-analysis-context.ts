import {aggregate, type Bar, type CandleCalendar} from './engine.ts';
import {chartAnalysisContextPeriods, maxContextBars, type ChartAnalysisContextSource} from './chart-analysis.ts';
import {candleWindow, periods} from './live-market.ts';

export function replayAnalysisContext(
  baseBars: readonly Bar[], baseSeconds: number, timeframeSeconds: number, asOf: number, calendar: CandleCalendar,
): ChartAnalysisContextSource[] {
  return chartAnalysisContextPeriods(timeframeSeconds).flatMap(period => {
    const seconds = periods[period];
    if (seconds < baseSeconds || seconds % baseSeconds !== 0) return [];

    // A bucket touching the start of the loaded history or a data gap is not
    // a complete candle. Never complete a Replay bucket using unrevealed data.
    const counts = new Map<number, number>();
    const first = baseBars.findIndex(bar => bar.time >= asOf - (maxContextBars * seconds + 3 * periods['1d']));
    if (first === -1) return [];
    const eligible = baseBars.slice(first).filter(bar => {
      const window = candleWindow(bar.time, baseSeconds, calendar);
      const bucket = candleWindow(bar.time, seconds, calendar);
      if (window.open !== bar.time || window.close > bucket.close || bucket.close > asOf) return false;
      counts.set(bucket.open, (counts.get(bucket.open) ?? 0) + 1);
      return true;
    });
    const complete = aggregate(eligible, seconds, calendar).filter(bar =>
      counts.get(bar.time) === Math.round((candleWindow(bar.time, seconds, calendar).close - bar.time) / baseSeconds));
    return [{timeframeSeconds: seconds, bars: complete.slice(-maxContextBars)}];
  });
}
