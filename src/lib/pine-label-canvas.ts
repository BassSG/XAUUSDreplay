import type {PineVisualStyle} from './pine-visual-style';

export type PineLabelDrawing = {
  kind?: string;
  indicatorId?: string;
  indicatorName?: string;
  builtinId?: string;
  text?: unknown;
  size?: unknown;
  style?: unknown;
  color?: unknown;
  textcolor?: unknown;
  textalign?: unknown;
  tooltip?: string;
};

const px: Record<string, number> = {tiny: 8, small: 10, normal: 12, large: 16, huge: 20};
export function pineFontSize(size: unknown) {
  return px[String(size)] ?? (Number(size) > 0 ? Number(size) : 12);
}

export const PINE_FONT = "'Segoe UI',sans-serif";
let measure: CanvasRenderingContext2D | null | undefined;
export function pineTextWidth(text: string[], size: number) {
  measure ??= typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  if (measure) measure.font = size + 'px ' + PINE_FONT;
  return Math.ceil(Math.max(...text.map(line => measure?.measureText(line).width ?? line.length * size * .55)));
}

export function fitPineLine(line: string, width: number, size: number) {
  if (pineTextWidth([line], size) <= width) return line;
  if (pineTextWidth(['…'], size) > width) return '';
  const chars = Array.from(line);
  let from = 0, to = chars.length;
  while (from < to) {
    const middle = Math.ceil((from + to) / 2);
    if (pineTextWidth([chars.slice(0, middle).join('') + '…'], size) <= width) from = middle;
    else to = middle - 1;
  }
  return chars.slice(0, from).join('').trimEnd() + '…';
}

export function pineLabelMetricsFrom(
  d: PineLabelDrawing,
  bounds?: {width: number; height: number},
  visualStyle: PineVisualStyle = 'classic',
) {
  const caption = String(d.text ?? '');
  const sourceLines = caption.split('\n');
  const size = bounds ? Math.min(12, pineFontSize(d.size)) : pineFontSize(d.size);
  const maxText = bounds ? Math.min(180, bounds.width - 16) : Infinity;
  const lines = bounds ? [fitPineLine(sourceLines.join(' · '), maxText, size)] : sourceLines;
  const step = size * 1.25;
  const isCircle = visualStyle === 'neon' && /^(B|C)$/.test(caption.trim());
  const dotPad = visualStyle === 'neon' && !isCircle ? 10 : 0;
  const rawW = pineTextWidth(lines, size) + 8 + dotPad;
  const h = lines.length * step + 4;
  return {lines, size, step, width: isCircle ? Math.max(h, rawW) : rawW, height: h};
}

export function svgColor(raw: unknown, fallback: string) {
  const value = String(raw ?? '').trim();
  if (!value || value === 'na') return fallback;
  // Convert 8-digit hex (#rrggbbaa) to rgba() so alpha is handled consistently.
  if (/^#[0-9a-f]{8}$/i.test(value)) {
    const r = parseInt(value.slice(1, 3), 16);
    const g = parseInt(value.slice(3, 5), 16);
    const b = parseInt(value.slice(5, 7), 16);
    const a = +(parseInt(value.slice(7, 9), 16) / 255).toFixed(3);
    return `rgba(${r},${g},${b},${a})`;
  }
  return value;
}

const FIBO_PANEL_COLORS = new Set(['#131c27', '#0b121c', '#0f161f', '#131c27c7', 'rgba(19,28,39,0.78)', 'rgb(19,28,39)']);

export function isEbwFiboDrawing(d: PineLabelDrawing): boolean {
  if (d.indicatorId === 'webhook-tapro' || d.builtinId === 'ebw-focus-all-indy') return false;
  if (d.builtinId === 'ebw-focus-fibo') return true;
  const meta = `${d.indicatorName ?? ''} ${d.indicatorId ?? ''}`.toLowerCase();
  if (meta.includes('ebw') && meta.includes('fibo')) return true;
  // Fallback for cached legacy EBW Fibo scripts saved without builtinId.
  const bg = svgColor(d.color, '').replace(/\s+/g, '').toLowerCase();
  const txt = String(d.text ?? '').trim();
  if (FIBO_PANEL_COLORS.has(bg) && (/^(B|C)$/.test(txt) || /รอ\s*Break/.test(txt) || /\d+(?:\.\d+)?%\s+\d+\.\d+/.test(txt))) {
    return true;
  }
  return false;
}

export type PineLabelLayout = {
  left: number;
  top: number;
  width: number;
  height: number;
  style: string;
  pointerPts: [number, number][] | null;
  leaderSeg: [number, number, number, number] | null;
  lines: string[];
  size: number;
  step: number;
  textX: number;
  textAlign: 'start' | 'end' | 'middle';
  bgColor: string;
  textColor: string;
  isFibo: boolean;
  fontWeight: number;
  title: string;
  visualStyle: PineVisualStyle;
  isCircle: boolean;
  dotColor: string;
  borderColor: string;
  anchorX: number;
  anchorY: number;
};

export function computePineLabelLayout(
  d: PineLabelDrawing,
  x: number,
  y: number,
  anchorY?: number,
  side?: 'left' | 'right',
  bounds?: {width: number; height: number},
  visualStyle: PineVisualStyle = 'neon',
): PineLabelLayout | null {
  const {lines, size, step, width, height} = pineLabelMetricsFrom(d, bounds, visualStyle);
  const tip = 4, margin = 3;
  const rawCaption = String(d.text ?? '').trim();
  const isCircle = visualStyle === 'neon' && /^(B|C)$/.test(rawCaption);
  const hasDot = visualStyle === 'neon' && !isCircle;
  let style = String(d.style ?? 'style_label_down').replace(/^style_(label_)?/, '');
  if (bounds) {
    // A near-right projection can keep its tag by flipping it inward. Leave
    // off-screen swing marks unmounted when the user pans away from them.
    const projected = style === 'left' && x <= bounds.width * 1.25;
    const visibleY = anchorY ?? y;
    if (x < 0 || (x > bounds.width && !projected) || visibleY < 0 || visibleY > bounds.height) return null;
    x = Math.min(x, bounds.width - margin);
    if (style === 'left' && x + tip + width > bounds.width - margin) style = 'right';
    else if (style === 'right' && x - width - tip < margin) style = 'left';
  }
  if (side) style = side;
  const isVertical = ['up', 'down', 'upper_left', 'upper_right', 'lower_left', 'lower_right'].includes(style);
  const below = style === 'up' || style.startsWith('upper');
  let left = x - width / 2, top = y - height / 2;
  if (style === 'left') left = x + tip;
  else if (style === 'right') left = x - width - tip;
  else if (isVertical) {
    if (style.endsWith('_left')) left = x;
    if (style.endsWith('_right')) left = x - width;
    top = below ? y + tip : y - height - tip;
  }
  if (bounds) {
    left = Math.max(margin, Math.min(left, bounds.width - width - margin));
    top = Math.max(margin, Math.min(top, bounds.height - height - margin));
  }
  let pointerPts: [number, number][] | null = null;
  let leaderSeg: [number, number, number, number] | null = null;
  const centreY = top + height / 2;
  const anchor = anchorY ?? y;
  if (style === 'left') {
    if (Math.abs(anchor - centreY) > .5) leaderSeg = [x, anchor, left + 1, centreY];
    else pointerPts = [[x, anchor], [left + 1, centreY - tip], [left + 1, centreY + tip]];
  } else if (style === 'right') {
    if (Math.abs(anchor - centreY) > .5) leaderSeg = [x, anchor, left + width - 1, centreY];
    else pointerPts = [[x, anchor], [left + width - 1, centreY - tip], [left + width - 1, centreY + tip]];
  } else if (isVertical) {
    const base = below ? top + 1 : top + height - 1;
    const mid = Math.max(left + tip, Math.min(x, left + width - tip));
    pointerPts = [[x, y], [mid - tip, base], [mid + tip, base]];
  }
  const isFibo = isEbwFiboDrawing(d);
  const rawBg = svgColor(d.color, 'transparent');
  const bgColor = visualStyle === 'neon' && style !== 'none'
    ? 'rgba(10, 15, 26, 0.92)'
    : isFibo ? '#0b121c' : rawBg;
  const rawTextColor = svgColor(d.textcolor, '#e2e8f0');
  const opaqueText = rawTextColor.replace(/^rgba\((\d+),(\d+),(\d+),[^)]+\)$/i, 'rgb($1,$2,$3)');
  const normText = opaqueText.replace(/\s+/g, '').toLowerCase();
  const textColor = isFibo && (normText === '#9eabc0' || normText === 'rgb(158,171,192)') ? '#e2e8f0' : opaqueText;
  const accentSource = rawBg && rawBg !== 'transparent' && rawBg !== 'rgba(19,28,39,0.78)' && !FIBO_PANEL_COLORS.has(rawBg.replace(/\s+/g, '').toLowerCase())
    ? rawBg.replace(/^rgba\((\d+),(\d+),(\d+),[^)]+\)$/i, 'rgb($1,$2,$3)')
    : textColor;
  const dotColor = visualStyle === 'neon' ? accentSource : textColor;
  const borderColor = visualStyle === 'neon' ? accentSource : textColor;
  const dotOffset = hasDot ? 5 : 0;
  const textX = d.textalign === 'left'
    ? left + 4 + (hasDot ? 10 : 0)
    : d.textalign === 'right'
      ? left + width - 4
      : left + width / 2 + dotOffset;
  const textAlign: 'start' | 'end' | 'middle' = d.textalign === 'left' ? 'start' : d.textalign === 'right' ? 'end' : 'middle';
  const title = d.tooltip || (bounds ? String(d.text ?? '') : '');
  return {
    left, top, width, height, style, pointerPts, leaderSeg,
    lines, size, step, textX, textAlign, bgColor, textColor, isFibo,
    fontWeight: isFibo || visualStyle === 'neon' ? 600 : 400, title,
    visualStyle, isCircle, dotColor, borderColor, anchorX: x, anchorY: anchor,
  };
}

export function resolvePineLabelCollisions(
  layouts: PineLabelLayout[],
  bounds?: {width: number; height: number},
  gap = 2,
): PineLabelLayout[] {
  const minTop = 3;
  const maxBottom = bounds ? bounds.height - 3 : Infinity;
  // Keep B/C swing circles pinned to their exact price/bar anchors; nudge pill tags vertically when overlapping.
  const pills = layouts
    .map((l, index) => ({l, index}))
    .filter(({l}) => l.visualStyle === 'neon' && !l.isCircle && (l.style === 'left' || l.style === 'right'));
  pills.sort((a, b) => a.l.top - b.l.top);
  const placed: {left: number; right: number; top: number; bottom: number}[] = [];
  const next = layouts.slice();
  for (const {l, index} of pills) {
    let top = Math.max(minTop, l.top);
    let bottom = top + l.height;
    for (const p of placed) {
      const overlapX = l.left < p.right + gap && l.left + l.width > p.left - gap;
      const overlapY = top < p.bottom + gap && bottom > p.top - gap;
      if (overlapX && overlapY) {
        top = p.bottom + gap;
        bottom = top + l.height;
      }
    }
    if (bottom > maxBottom) {
      top = Math.max(minTop, maxBottom - l.height);
    }
    placed.push({left: l.left, right: l.left + l.width, top, bottom: top + l.height});
    if (Math.abs(top - l.top) > 0.5) {
      const centreY = top + l.height / 2;
      const edgeX = l.style === 'left' ? l.left + 1 : l.left + l.width - 1;
      next[index] = {
        ...l,
        top,
        pointerPts: null,
        leaderSeg: [l.anchorX, l.anchorY, edgeX, centreY],
      };
    }
  }
  return next;
}

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

// Rasterize Pine labels (especially EBW Fibo) onto a 2D canvas so Android/Samsung
// Force Dark heuristics can never invert individual SVG <rect>/<polygon> primitives.
export function drawPineLabelsCanvas(
  canvas: HTMLCanvasElement,
  layouts: PineLabelLayout[],
  width: number,
  height: number,
  dpr = typeof window !== 'undefined' ? Math.max(1, Math.min(window.devicePixelRatio || 1, 3)) : 1,
) {
  const targetW = Math.max(1, Math.round(width * dpr));
  const targetH = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== targetW) canvas.width = targetW;
  if (canvas.height !== targetH) canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.textBaseline = 'middle';
  for (const l of layouts) {
    const isNeon = l.visualStyle === 'neon';
    const radius = isNeon ? l.height / 2 : 2;
    if (l.style !== 'none') {
      if (l.leaderSeg) {
        const [x1, y1, x2, y2] = l.leaderSeg;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = isNeon ? l.borderColor : (l.isFibo ? l.textColor : (l.bgColor || '#94a3b8'));
        ctx.globalAlpha = isNeon || l.isFibo ? 0.55 : 1;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
      if (l.pointerPts && !isNeon) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(l.pointerPts[0][0], l.pointerPts[0][1]);
        ctx.lineTo(l.pointerPts[1][0], l.pointerPts[1][1]);
        ctx.lineTo(l.pointerPts[2][0], l.pointerPts[2][1]);
        ctx.closePath();
        ctx.fillStyle = l.bgColor;
        ctx.fill();
        ctx.restore();
      }
      ctx.save();
      drawRoundedRect(ctx, l.left, l.top, l.width, l.height, radius);
      ctx.fillStyle = l.bgColor;
      ctx.fill();
      if (isNeon) {
        ctx.shadowColor = l.borderColor;
        ctx.shadowBlur = 5;
        ctx.strokeStyle = l.borderColor;
        ctx.globalAlpha = 0.72;
        ctx.lineWidth = 0.9;
        ctx.stroke();
      } else if (l.isFibo) {
        ctx.strokeStyle = l.textColor;
        ctx.globalAlpha = 0.65;
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }
      ctx.restore();
      if (isNeon && !l.isCircle) {
        ctx.save();
        const dotX = l.left + 8;
        const dotY = l.top + l.height / 2;
        ctx.shadowColor = l.dotColor;
        ctx.shadowBlur = 6;
        ctx.fillStyle = l.dotColor;
        ctx.beginPath();
        ctx.arc(dotX, dotY, 2.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.font = `${l.fontWeight} ${l.size}px ${PINE_FONT}`;
    ctx.fillStyle = l.textColor;
    ctx.textAlign = l.textAlign === 'start' ? 'left' : l.textAlign === 'end' ? 'right' : 'center';
    l.lines.forEach((line, i) => {
      ctx.fillText(line, l.textX, l.top + 2 + l.step / 2 + i * l.step);
    });
    ctx.restore();
  }
}
