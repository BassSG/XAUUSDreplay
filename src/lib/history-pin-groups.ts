import type {DeskHistoryPinData} from './desk-history.ts';

export type HistoryPinPoint = {pin: DeskHistoryPinData; x: number};

export type HistoryPinGroup = {
  /** Newest press in the group: its status is shown and a click opens it. */
  latest: DeskHistoryPinData;
  /** Press whose bar the stem points at: the selected one when it is in the group, else the newest. */
  anchor: DeskHistoryPinData;
  anchorX: number;
  count: number;
  selected: boolean;
  badgeX: number;
  badgeW: number;
};

const badgeGap = 4;

/**
 * One row of badges that never cover each other. Presses are placed newest first:
 * one whose badge would collide with a badge already there joins it. A badge
 * stays where its newest press put it, so a run of nearby bars cannot drag one
 * group across the chart, and selecting an older press cannot regroup them.
 */
export function groupHistoryPins(points: readonly HistoryPinPoint[], {compact, left, right, selectedId}: {
  compact: boolean; left: number; right: number; selectedId?: string | null;
}): HistoryPinGroup[] {
  const groups: HistoryPinGroup[] = [];
  const newestFirst = [...points].sort((a, b) => b.pin.ordinal - a.pin.ordinal || b.pin.anchorTime - a.pin.anchorTime);
  for (const {pin, x} of newestFirst) {
    // Sized for "#ordinal STATUS", which is never shorter than the group's "STATUS ×count".
    const chars = ('#' + pin.ordinal + ' ' + pin.status).length;
    const badgeW = Math.max(compact ? 68 : 80, Math.ceil(chars * (compact ? 9.5 : 10.5) * 0.66) + 12);
    const badgeX = Math.max(left, Math.min(x - badgeW / 2, right - badgeW));
    const center = badgeX + badgeW / 2;
    const distance = (group: HistoryPinGroup) => Math.abs(group.badgeX + group.badgeW / 2 - center);
    const host = groups
      .filter(group => badgeX < group.badgeX + group.badgeW + badgeGap && group.badgeX < badgeX + badgeW + badgeGap)
      .sort((a, b) => distance(a) - distance(b))[0];
    const selected = pin.id === selectedId;
    if (!host) {
      groups.push({latest: pin, anchor: pin, anchorX: x, count: 1, selected, badgeX, badgeW});
      continue;
    }
    host.count += 1;
    if (selected) { host.selected = true; host.anchor = pin; host.anchorX = x; }
  }
  return groups.sort((a, b) => a.badgeX - b.badgeX);
}
