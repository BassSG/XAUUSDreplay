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
  if (measure === undefined) {
    measure = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  }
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
  const head = chars.slice(0, from).join('').trimEnd();
  return head ? head + '…' : '';
}

export function pineLabelMetricsFrom(d: PineLabelDrawing, bounds?: {width: number; height: number}) {
  const caption = String(d.text ?? '');
  const sourceLines = caption.split('\n');
  const size = bounds ? Math.min(12, pineFontSize(d.size)) : pineFontSize(d.size);
  const maxText = bounds ? Math.min(180, bounds.width - 16) : Infinity;
  const lines = bounds ? [fitPineLine(sourceLines.join(' · '), maxText, size)] : sourceLines;
  const step = size * 1.25;
  return {lines, size, step, width: pineTextWidth(lines, size) + 8, height: lines.length * step + 4};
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
};

export type RightLaneLabelItem = {
  id: string;
  anchorY: number;
  height: number;
  priority: number;
};

export type RightLanePlacement = {
  id: string;
  center: number;
  visible: boolean;
  nudged: boolean;
};

export function labelPriority(d: PineLabelDrawing): number {
  const txt = String(d.text ?? '').trim();
  if (txt.startsWith('★')) return 100;
  if (d.indicatorId === 'webhook-tapro') return 50;
  if (/^(BSL|SSL)\b/.test(txt)) return 40;
  if (isEbwFiboDrawing(d)) {
    if (/^[0-9]+m\b/.test(txt) || /^[0-9]+H\b/.test(txt) || /^D\b/.test(txt) || /^1W\b/.test(txt)) {
      return txt.includes('เดิม') ? 35 : 70;
    }
    return 60;
  }
  return 30;
}

/**
 * Resolve vertical collisions for right-lane labels.
 * STRICT RULE: Off-screen labels (anchorY < 0 || anchorY > paneHeight) are
 * ALWAYS culled immediately and NEVER clamped to the top/bottom edge.
 */
export function resolveRightLaneLabels(
  items: RightLaneLabelItem[],
  paneHeight: number,
  options: {gap?: number; maxNudge?: number; edgePad?: number} = {},
): Map<string, RightLanePlacement> {
  const gap = options.gap ?? 3;
  const maxNudge = options.maxNudge ?? 36;
  const edgePad = options.edgePad ?? 4;
  const result = new Map<string, RightLanePlacement>();
  const eligible: RightLaneLabelItem[] = [];
  for (const item of items) {
    if (!Number.isFinite(item.anchorY) || item.anchorY < 0 || item.anchorY > paneHeight) {
      result.set(item.id, {id: item.id, center: item.anchorY, visible: false, nudged: false});
      continue;
    }
    eligible.push(item);
  }
  eligible.sort((a, b) => b.priority - a.priority || a.anchorY - b.anchorY);
  const placed: {top: number; bottom: number}[] = [];
  const overlaps = (top: number, bottom: number) =>
    placed.some(p => top < p.bottom + gap && bottom > p.top - gap);
  for (const item of eligible) {
    const half = item.height / 2;
    const minC = edgePad + half;
    const maxC = paneHeight - edgePad - half;
    if (minC > maxC) {
      result.set(item.id, {id: item.id, center: item.anchorY, visible: false, nudged: false});
      continue;
    }
    const base = Math.max(minC, Math.min(maxC, item.anchorY));
    let chosen: number | null = null;
    if (!overlaps(base - half, base + half)) {
      chosen = base;
    } else {
      const step = Math.max(2, Math.ceil(item.height / 4));
      for (let d = step; d <= maxNudge; d += step) {
        for (const dir of [1, -1]) {
          const c = base + dir * d;
          if (c < minC || c > maxC) continue;
          if (!overlaps(c - half, c + half)) {
            chosen = c;
            break;
          }
        }
        if (chosen !== null) break;
      }
    }
    if (chosen === null) {
      result.set(item.id, {id: item.id, center: item.anchorY, visible: false, nudged: false});
    } else {
      placed.push({top: chosen - half, bottom: chosen + half});
      result.set(item.id, {
        id: item.id,
        center: chosen,
        visible: true,
        nudged: Math.abs(chosen - item.anchorY) > 0.5,
      });
    }
  }
  return result;
}

export type ZoneLabelCandidate = {
  id: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  boxHeight: number;
  visibleWidth: number;
  priority: number;
};

export function resolveZoneLabelCollisions(
  candidates: ZoneLabelCandidate[],
  options: {minHeight?: number; minWidth?: number; margin?: number} = {},
): Set<string> {
  const minHeight = options.minHeight ?? 13;
  const minWidth = options.minWidth ?? 28;
  const margin = options.margin ?? 2;
  const kept = new Set<string>();
  const placed: {left: number; right: number; top: number; bottom: number}[] = [];
  const eligible = candidates
    .filter(c => c.boxHeight >= minHeight && c.visibleWidth >= minWidth)
    .sort((a, b) => b.priority - a.priority || b.boxHeight - a.boxHeight);
  for (const c of eligible) {
    const hits = placed.some(
      p =>
        c.left < p.right + margin &&
        c.right > p.left - margin &&
        c.top < p.bottom + margin &&
        c.bottom > p.top - margin,
    );
    if (!hits) {
      kept.add(c.id);
      placed.push({left: c.left, right: c.right, top: c.top, bottom: c.bottom});
    }
  }
  return kept;
}

export function computePineLabelLayout(
  d: PineLabelDrawing,
  x: number,
  y: number,
  anchorY?: number,
  side?: 'left' | 'right',
  bounds?: {width: number; height: number},
): PineLabelLayout | null {
  const {lines, size, step, width, height} = pineLabelMetricsFrom(d, bounds);
  const tip = 4, margin = 3;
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
  const bgColor = isFibo ? '#0b121c' : svgColor(d.color, 'transparent');
  const rawTextColor = svgColor(d.textcolor, '#e2e8f0');
  const opaqueText = rawTextColor.replace(/^rgba\((\d+),(\d+),(\d+),[^)]+\)$/i, 'rgb($1,$2,$3)');
  const normText = opaqueText.replace(/\s+/g, '').toLowerCase();
  const textColor = isFibo && (normText === '#9eabc0' || normText === 'rgb(158,171,192)') ? '#e2e8f0' : opaqueText;
  const textX = d.textalign === 'left' ? left + 4 : d.textalign === 'right' ? left + width - 4 : left + width / 2;
  const textAlign: 'start' | 'end' | 'middle' = d.textalign === 'left' ? 'start' : d.textalign === 'right' ? 'end' : 'middle';
  const title = d.tooltip || (bounds ? String(d.text ?? '') : '');
  return {
    left, top, width, height, style, pointerPts, leaderSeg,
    lines, size, step, textX, textAlign, bgColor, textColor, isFibo,
    fontWeight: isFibo ? 600 : 400, title,
  };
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
    if (l.style !== 'none') {
      if (l.leaderSeg) {
        const [x1, y1, x2, y2] = l.leaderSeg;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = l.isFibo ? l.textColor : (l.bgColor || '#94a3b8');
        ctx.globalAlpha = l.isFibo ? 0.65 : 1;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
      }
      if (l.pointerPts) {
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
      drawRoundedRect(ctx, l.left, l.top, l.width, l.height, 2);
      ctx.fillStyle = l.bgColor;
      ctx.fill();
      if (l.isFibo) {
        ctx.strokeStyle = l.textColor;
        ctx.globalAlpha = 0.65;
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.save();
    ctx.font = `${l.fontWeight} ${l.size}px ${PINE_FONT}`;
    ctx.fillStyle = l.textColor;
    ctx.textAlign = l.textAlign === 'start' ? 'left' : l.textAlign === 'end' ? 'right' : 'center';
    l.lines.forEach((line, i) => {
      ctx.fillText(line, l.textX, l.top + 2 + l.step / 2 + i * l.step);
    });
    ctx.restore();
  }
}
