import type {IChartApi, IPaneApi, IPrimitivePaneRenderer, IPrimitivePaneView, IPanePrimitive, Time, UTCTimestamp} from 'lightweight-charts';

export type BackgroundPoint = {time: number; color?: string};

/**
 * Pane background bands for Pine `bgcolor()`.
 *
 * PineTS reports one point per bar for a `bgcolor()` call, each carrying its own
 * color and no color where the call evaluated to `na`. Every point paints the
 * full height of its pane from its own bar up to the next bar's coordinate, so a
 * run of equal colors reads as one rectangle and a `na` gap breaks the band
 * instead of bridging it.
 *
 * The renderer runs in the pane's media coordinate space, so a band spans the
 * pane top to bottom without needing the pane's price range. Bar widths come
 * from neighbouring bar coordinates rather than a fixed millisecond step, which
 * keeps weekend and session gaps correct.
 */
export class PineBackgroundLayer implements IPanePrimitive {
  private points: BackgroundPoint[];
  private readonly chart: IChartApi;
  private readonly pane: IPaneApi<Time>;

  constructor(points: BackgroundPoint[], chart: IChartApi, pane: IPaneApi<Time>) {
    this.points = points;
    this.chart = chart;
    this.pane = pane;
  }

  update(points: BackgroundPoint[]): void {
    this.points = points;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.view];
  }

  private readonly view: IPrimitivePaneView = {
    // Bottom of the pane stack: bands sit behind the candles, as on TradingView.
    zOrder: () => 'bottom',
    renderer: () => this.renderer,
  };

  private readonly renderer: IPrimitivePaneRenderer = {
    draw: target => this.paint(target),
    drawBackground: target => this.paint(target),
  };

  private paint(target: {useMediaCoordinateSpace(cb: (opts: {context: CanvasRenderingContext2D}) => void): void}): void {
    const {chart, pane, points} = this;
    if (!points.length) return;
    const scale = chart.timeScale();
    const range = scale.getVisibleRange();
    if (!range) return;
    // Visible range values are bar times; the skip tests below compare times
    // with times, never a pixel coordinate with a timestamp.
    const limitFrom = typeof range.from === 'number' ? range.from : null;
    const limitTo = typeof range.to === 'number' ? range.to : null;
    if (limitFrom === null || limitTo === null) return;
    const height = pane.getHeight();
    if (!(height > 0)) return;
    target.useMediaCoordinateSpace(({context}) => {
      for (let i = 0; i < points.length; i++) {
        const point = points[i];
        if (!point.color) continue;
        if (point.time > limitTo) break;
        const nextTime = i + 1 < points.length ? points[i + 1].time : null;
        // A band that ends before the visible range paints nothing.
        if (nextTime !== null && nextTime < limitFrom) continue;
        const from = scale.timeToCoordinate(point.time as UTCTimestamp);
        if (from === null) continue;
        // The band covers this bar only: up to the next bar's coordinate, or one
        // bar width to the right for the newest point.
        let to: number | null = null;
        if (nextTime !== null) to = scale.timeToCoordinate(nextTime as UTCTimestamp);
        if (to === null) {
          const previous = i > 0 ? scale.timeToCoordinate(points[i - 1].time as UTCTimestamp) : null;
          to = previous === null ? from + 1 : from + (from - previous);
        }
        context.fillStyle = point.color;
        context.fillRect(from, 0, Math.max(1, to - from), height);
      }
    });
  }
}
