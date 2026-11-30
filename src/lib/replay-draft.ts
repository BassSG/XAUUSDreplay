export type DraftSide = 'long' | 'short';

export function draftLevelsValid(side: DraftSide, entry: number, sl: number, tp: number): boolean {
  if (![entry, sl, tp].every(value => Number.isFinite(value) && value > 0)) return false;
  return side === 'long' ? sl < entry && entry < tp : tp < entry && entry < sl;
}

export function defaultDraftLevels(side: DraftSide, price: number): {sl: number; tp: number} {
  return side === 'long' ? {sl: price - 5, tp: price + 15} : {sl: price + 5, tp: price - 15};
}

/** After a Replay jump, a market draft must still bracket the new executable price. */
export function repairDraftLevels(side: DraftSide, entry: number, sl: number, tp: number, price: number): {sl: number; tp: number} | null {
  if (draftLevelsValid(side, entry, sl, tp)) return null;
  return defaultDraftLevels(side, price);
}
