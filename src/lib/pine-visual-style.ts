export type PineVisualStyle = 'neon' | 'classic';

export const PINE_VISUAL_STYLE_KEY = 'xau-pine-visual-style';
export const PINE_VISUAL_STYLE_EVENT = 'xau-pine-visual-style-change';

export function resolvePineVisualStyle(value: unknown): PineVisualStyle {
  return value === 'classic' ? 'classic' : 'neon';
}

export function readPineVisualStyle(): PineVisualStyle {
  try {
    return resolvePineVisualStyle(typeof localStorage !== 'undefined' ? localStorage.getItem(PINE_VISUAL_STYLE_KEY) : null);
  } catch {
    return 'neon';
  }
}

export function savePineVisualStyle(style: PineVisualStyle): PineVisualStyle {
  const next = resolvePineVisualStyle(style);
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(PINE_VISUAL_STYLE_KEY, next);
  } catch {
    // Ignore storage quota/privacy mode failures; live state still updates via event.
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent<PineVisualStyle>(PINE_VISUAL_STYLE_EVENT, {detail: next}));
  }
  return next;
}
