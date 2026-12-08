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
  visible: boolean;
};

/** A price tag is only drawn when its real price sits inside the pane. */
export function chartLabelVisible(center: number, paneHeight: number): boolean {
  return Number.isFinite(center) && center >= 0 && center <= paneHeight;
}

/**
 * Place chart tags so they never cover each other. Tags keep their price
 * position; only when two tags sit on the same side at the same level does the
 * later one move to the free side of the anchor (right/left of the price line).
 * A tight bottom edge is packed as a block, so clamping cannot fold two tags
 * onto the same row. The level line itself is never touched.
 */
export function placeChartLabels(
  labels: ChartLabelInput[],
  bounds: {min: number; max: number; gap?: number},
): ChartLabelPlacement[] {
  const gap = Math.max(0, bounds.gap ?? 2);
  const desired = labels
    .map((label, index) => ({
      ...label, index,
      top: Math.max(bounds.min, Math.min(label.center - label.height / 2, bounds.max - label.height)),
    }))
    .sort((a, b) => a.top - b.top || a.index - b.index);
  const placed = new Array<ChartLabelPlacement>(labels.length);
  if (!desired.length) return placed;

  // First choose a side for each tag. A tag that would share a row with its
  // neighbour moves to the free side of the line before any vertical nudge.
  const sideById = new Map<string, 'left' | 'right'>();
  const lastBySide: {left: {top: number; height: number} | null; right: {top: number; height: number} | null} = {
    left: null, right: null,
  };
  const free = (side: 'left' | 'right', top: number, height: number) => {
    const last = lastBySide[side];
    return !last || top >= last.top + last.height + gap;
  };
  const bottom = (side: 'left' | 'right') => {
    const last = lastBySide[side];
    return last ? last.top + last.height + gap : -Infinity;
  };
  for (const label of desired) {
    let side = label.preferredSide;
    if (!free(side, label.top, label.height)) {
      if (label.otherSide && free(label.otherSide, label.top, label.height)) side = label.otherSide;
      else {
        const sides: ('left' | 'right')[] = label.otherSide ? [label.preferredSide, label.otherSide] : [label.preferredSide];
        side = sides.reduce((best, candidate) => bottom(candidate) <= bottom(best) ? candidate : best, sides[0]);
      }
    }
    sideById.set(label.id, side);
    lastBySide[side] = {top: label.top, height: label.height};
  }

  // Pack each side independently. The backward pass pulls the bottom of a
  // crowded lane back inside the pane without turning the last two tags into
  // the same row. If the pane is too short for the whole lane, the card above
  // keeps those prices and the chart labels are omitted.
  for (const side of ['left', 'right'] as const) {
    const lane = desired.filter(label => sideById.get(label.id) === side);
    if (!lane.length) continue;
    const tops = lane.map(label => label.top);
    for (let i = 1; i < lane.length; i++) {
      const floor = tops[i - 1] + lane[i - 1].height + gap;
      if (tops[i] < floor) tops[i] = floor;
    }
    const last = lane.length - 1;
    if (tops[last] + lane[last].height > bounds.max) {
      tops[last] = bounds.max - lane[last].height;
      for (let i = last - 1; i >= 0; i--) {
        const ceiling = tops[i + 1] - lane[i].height - gap;
        if (tops[i] > ceiling) tops[i] = ceiling;
      }
    }
    const visible = tops[0] >= bounds.min - 1e-9;
    for (let i = 0; i < lane.length; i++) {
      const label = lane[i];
      placed[label.index] = {
        id: label.id, top: tops[i], center: tops[i] + label.height / 2, side, visible,
      };
    }
  }
  return placed;
}
