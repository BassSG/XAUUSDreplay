export type ChartLabelInput = {
  id: string;
  center: number;
  height: number;
  /** Side of the anchor where the tag naturally fits. */
  preferredSide: 'left' | 'right';
  /** The other side, when the tag fits there too. */
  otherSide: 'left' | 'right' | null;
};

export type ChartLabelPlacement = {
  id: string;
  center: number;
  top: number;
  side: 'left' | 'right';
};

/**
 * Place chart tags so they never cover each other. Tags keep their price
 * position; only when two tags sit on the same side at the same level does the
 * later one move to the free side of the anchor (right/left of the price line).
 * If both sides are busy, the tag is nudged down just enough to clear its
 * neighbour. The level line itself is never touched.
 */
export function placeChartLabels(
  labels: ChartLabelInput[],
  bounds: {min: number; max: number; gap?: number},
): ChartLabelPlacement[] {
  const gap = Math.max(0, bounds.gap ?? 2);
  const lastBySide: {left: {top: number; height: number} | null; right: {top: number; height: number} | null} = {
    left: null, right: null,
  };
  const ordered = labels
    .map((label, index) => ({...label, index, top: Math.max(bounds.min, Math.min(label.center - label.height / 2, bounds.max - label.height))}))
    .sort((a, b) => a.top - b.top || a.index - b.index);
  const placed = new Array<ChartLabelPlacement>(labels.length);

  const free = (side: 'left' | 'right', top: number, height: number) => {
    const last = lastBySide[side];
    return !last || top >= last.top + last.height + gap;
  };
  const bottom = (side: 'left' | 'right') => {
    const last = lastBySide[side];
    return last ? last.top + last.height + gap : -Infinity;
  };

  for (const label of ordered) {
    let side = label.preferredSide;
    let top = label.top;
    if (!free(side, top, label.height)) {
      if (label.otherSide && free(label.otherSide, top, label.height)) side = label.otherSide;
      else {
        // Both sides are busy: use the side with the earliest free slot.
        const other = label.otherSide;
        const sides: ('left' | 'right')[] = other ? [label.preferredSide, other] : [label.preferredSide];
        side = sides.reduce((best, candidate) => bottom(candidate) <= bottom(best) ? candidate : best, sides[0]);
        top = Math.max(top, bottom(side));
      }
    }
    top = Math.max(bounds.min, Math.min(top, bounds.max - label.height));
    lastBySide[side] = {top, height: label.height};
    placed[label.index] = {id: label.id, center: top + label.height / 2, top, side};
  }
  return placed;
}
