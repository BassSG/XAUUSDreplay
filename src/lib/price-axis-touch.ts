export type PriceRange = {from: number; to: number};

export type PriceAxisPane = {
  paneIndex(): number;
  getHeight(): number;
  getHTMLElement(): HTMLElement | null;
};

export type PriceAxisScale = {
  width(): number;
  getVisibleRange(): PriceRange | null;
  setVisibleRange(range: PriceRange): void;
};

export type PriceAxisChart = {
  panes(): PriceAxisPane[];
  priceScale(id: string, pane?: number): PriceAxisScale;
};

// Mirrors the coefficient used by Lightweight Charts for a mouse drag on the
// price axis, so a one-finger drag feels exactly like the desktop gesture.
const SCALE_PADDING = 0.2;
const MIN_SCALE = 0.1;

export function priceScaleCoefficient(startY: number, currentY: number, paneHeight: number): number {
  if (!(paneHeight > 0)) return 1;
  const start = Math.max(0, paneHeight - startY);
  const current = Math.max(0, paneHeight - currentY);
  const padding = (paneHeight - 1) * SCALE_PADDING;
  return Math.max(MIN_SCALE, (start + padding) / (current + padding));
}

// Desktop axis dragging rescales the visible price range around its midpoint.
// Only the price range is returned — the time scale is never touched.
export function scalePriceRange(range: PriceRange, startY: number, currentY: number,
  paneHeight: number): PriceRange {
  const span = range.to - range.from;
  if (!(span > 0) || !(paneHeight > 0)) return range;
  const coefficient = priceScaleCoefficient(startY, currentY, paneHeight);
  const center = (range.from + range.to) / 2;
  return {
    from: center + (range.from - center) * coefficient,
    to: center + (range.to - center) * coefficient,
  };
}

type AxisHit = {
  scale: PriceAxisScale;
  top: number;
  height: number;
};

// Lightweight Charts 5 handles axisPressedMouseMove with the mouse only: its
// touch path deliberately leaves vertical drags to page scrolling. Bind a
// narrow, touch-only gesture to the price axis of the pane under the finger.
// Touches outside that strip are left to the chart, so pan, pinch and the time
// axis keep their native behavior; mouse events are untouched.
export function bindPriceAxisTouch(host: HTMLElement, chart: PriceAxisChart) {
  let gesture: {identifier: number; startY: number; range: PriceRange; hit: AxisHit; moved: boolean} | null = null;

  const hitAt = (clientX: number, clientY: number): AxisHit | null => {
    for (const pane of chart.panes()) {
      const element = pane.getHTMLElement();
      if (!element) continue;
      const rect = element.getBoundingClientRect();
      if (clientY < rect.top || clientY > rect.bottom) continue;
      const scale = chart.priceScale('right', pane.paneIndex());
      const width = scale.width();
      if (!width || clientX < rect.right - width || clientX > rect.right) return null;
      return {scale, top: rect.top, height: pane.getHeight()};
    }
    return null;
  };

  const start = (event: TouchEvent) => {
    if (event.touches.length !== 1 || gesture) return;
    const target = event.target as Element | null;
    if (target?.closest?.('button,a,input,select,textarea,[role="button"]')) return;
    const touch = event.touches[0];
    const hit = hitAt(touch.clientX, touch.clientY);
    if (!hit || !(hit.height > 0)) return;
    const range = hit.scale.getVisibleRange();
    if (!range || !(range.to > range.from)) return;
    gesture = {identifier: touch.identifier, startY: touch.clientY - hit.top, range, hit, moved: false};
    event.preventDefault();
    event.stopPropagation();
  };

  const move = (event: TouchEvent) => {
    if (!gesture) return;
    if (event.touches.length !== 1) {
      gesture = null;
      return;
    }
    const touch = Array.from(event.touches).find(item => item.identifier === gesture!.identifier)
      ?? event.touches[0];
    const y = touch.clientY - gesture.hit.top;
    if (!gesture.moved) {
      // Match the desktop mouse gesture: a tap or a few pixels of jitter must
      // not switch the scale off autoScale.
      if (Math.abs(y - gesture.startY) < 5) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      gesture.moved = true;
    }
    gesture.hit.scale.setVisibleRange(
      scalePriceRange(gesture.range, gesture.startY, y, gesture.hit.height));
    event.preventDefault();
    event.stopPropagation();
  };

  const end = (event: TouchEvent) => {
    if (!gesture) return;
    gesture = null;
    event.preventDefault();
    event.stopPropagation();
  };

  host.addEventListener('touchstart', start, {capture: true, passive: false});
  host.addEventListener('touchmove', move, {capture: true, passive: false});
  host.addEventListener('touchend', end, {capture: true, passive: false});
  host.addEventListener('touchcancel', end, {capture: true, passive: false});
  return () => {
    host.removeEventListener('touchstart', start, true);
    host.removeEventListener('touchmove', move, true);
    host.removeEventListener('touchend', end, true);
    host.removeEventListener('touchcancel', end, true);
  };
}
