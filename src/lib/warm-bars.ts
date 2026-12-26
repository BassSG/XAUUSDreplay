import type {Bar} from './engine.ts';
import {prependOlderBars} from './live-market.ts';

/** Saved candles may fill the screen only when they end close to the current price; otherwise the chart would jump. */
export function warmIsCurrent(bars: readonly Bar[], seconds: number, reference: number): boolean {
  const last = bars.at(-1);
  return last !== undefined && reference - (last.time + seconds) <= Math.max(30 * 60, seconds * 4);
}

/** Keep the saved history on the left while live pages are still loading, joined at a candle both sides have. */
export function joinWarmBars(live: Bar[], warm: Bar[]): Bar[] {
  const first = live[0];
  return first && warm.some(bar => bar.time === first.time) ? prependOlderBars(live, warm) : live;
}
