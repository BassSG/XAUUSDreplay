import type {AnalysisPathPoint, ChartAnalysisMark} from './chart-analysis.ts';

export type MiniDirection = 'up' | 'down';
export type MiniDiagramPoint = {kind: 'start' | 'confirm' | 'retest' | 'end'; x: number; y: number};
export type MiniDiagramLabel = {
  kind: 'confirm' | 'retest' | 'end';
  x: number; y: number; text: string; anchor: 'start' | 'middle' | 'end';
};
export type MiniDiagram = {
  side: 'long' | 'short';
  points: MiniDiagramPoint[];
  polyline: string;
  directions: MiniDirection[];
  labels: MiniDiagramLabel[];
  arrowPolygon: string;
};

const fmt = (value: number, precision: number) => new Intl.NumberFormat('en-US',
  {minimumFractionDigits: precision, maximumFractionDigits: precision}).format(value);

export type AnalysisPathPresentation = 'axis' | 'diagram' | null;

export function analysisPathPresentation(points: readonly AnalysisPathPoint[]): AnalysisPathPresentation {
  if (points.length < 2) return null;
  return points.some(point => point.kind === 'target') ? 'axis' : 'diagram';
}

// A targetless route is a schematic, so it must not inherit the price/time
// geometry of the chart. Place its card beside the newest candle when the
// right-hand space is genuinely free; otherwise keep it at the left edge.
export function placeMiniDiagram({width, height, rightInset, lastBarX, lastBarY,
  boxW, boxH, narrow}: {
  width: number; height: number; rightInset: number;
  lastBarX?: number | null; lastBarY?: number | null;
  boxW: number; boxH: number; narrow: boolean;
}) {
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  const maxX = Math.max(10, width - rightInset - boxW - 10);
  const rightOfBar = !narrow && lastBarX !== null && lastBarX !== undefined &&
    width - rightInset - lastBarX >= boxW + 24;
  const x = rightOfBar ? clamp(lastBarX + 18, 10, maxX) : 10;
  const y = rightOfBar && lastBarY !== null && lastBarY !== undefined
    ? clamp(lastBarY - boxH / 2, 10, Math.max(10, height - boxH - 10))
    : Math.max(8, Math.min(92, height - boxH - 20));
  return {x, y};
}

export type AnalysisGuidance = {
  side: 'long' | 'short' | 'none';
  confirmation: {price: number; text: string};
  retest: {text: string; price?: number; low?: number; high?: number};
  invalidation?: {price: number; text: string};
};

// Guidance is derived only from verified marks/path and the plan's own side /
// timeframe. It never reads a price out of the model's prose.
export function buildAnalysisGuidance({marks, path, side, triggerSide, timeframe, pricePrecision}: {
  marks: readonly ChartAnalysisMark[];
  path: readonly AnalysisPathPoint[];
  side: 'long' | 'short' | 'none';
  triggerSide?: 'above' | 'below';
  timeframe?: string;
  pricePrecision: number;
}): AnalysisGuidance | undefined {
  const confirmation = marks.find(mark => mark.kind === 'confirmation');
  if (!confirmation) return undefined;
  const fmt = (value: number) => new Intl.NumberFormat('en-US',
    {minimumFractionDigits: pricePrecision, maximumFractionDigits: pricePrecision}).format(value);
  const resolvedSide = side !== 'none' ? side
    : triggerSide === 'above' ? 'long' : triggerSide === 'below' ? 'short' : 'none';
  const direction = resolvedSide === 'short' ? 'ใต้' : resolvedSide === 'long' ? 'เหนือ' : 'ที่';
  const lead = timeframe ? 'รอ ' + timeframe + ' ' : 'รอ';
  const retest = path.find(point => point.kind === 'retest');
  let retestText = 'จุดย่อยังไม่ชัด';
  const retestZone = retest && retest.low !== undefined && retest.high !== undefined && retest.low < retest.high;
  if (retest && retestZone) {
    retestText = 'ถ้าผ่าน รอ' + (resolvedSide === 'short' ? 'เด้ง' : 'ย่อ') + 'ทดสอบ ' +
      fmt(retest.low!) + '–' + fmt(retest.high!);
  } else if (retest && Number.isFinite(retest.price)) {
    retestText = 'ถ้าผ่าน รอ' + (resolvedSide === 'short' ? 'เด้ง' : 'ย่อ') + 'ทดสอบ ' + fmt(retest.price);
  }
  const invalidation = marks.find(mark => mark.kind === 'invalidation');
  const retestGuidance: AnalysisGuidance['retest'] = {text: retestText};
  if (retest && retestZone) {
    retestGuidance.price = (retest.low! + retest.high!) / 2;
    retestGuidance.low = retest.low;
    retestGuidance.high = retest.high;
  } else if (retest && Number.isFinite(retest.price)) {
    retestGuidance.price = retest.price;
  }
  return {
    side: resolvedSide,
    confirmation: {price: confirmation.low, text: lead + 'ปิด' + direction + ' ' + fmt(confirmation.low)},
    retest: retestGuidance,
    invalidation: invalidation ? {price: invalidation.low, text: 'เลิกแผน ' + fmt(invalidation.low)} : undefined,
  };
}

// SVG text cannot wrap by itself. The renderer splits a sentence before its
// trailing price so the level keeps its own line and never leaves the card.
export function splitGuidanceText(text: string): string[] {
  const tail = /\s(\d[\d,]*(?:\.\d+)?(?:–\d[\d,]*(?:\.\d+)?)?)$/;
  const match = text.match(tail);
  if (!match || match.index === undefined || match.index < 2) return [text];
  return [text.slice(0, match.index), match[1]];
}

// A conservative width estimate for Thai + digits, used only to choose a side
// and split a line before it can cross the price axis or a card border.
export function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const char of text) {
    if (char === ' ') units += 0.3;
    else if (/[\d.,–-]/.test(char)) units += 0.52;
    else if (/[\u0E00-\u0E7F]/.test(char)) units += 0.62;
    else units += 0.56;
  }
  return Math.ceil(units * fontSize);
}

export function fitGuidanceText(text: string, maxWidth: number, fontSize: number): {rows: string[]; fontSize: number} {
  let rows = estimateTextWidth(text, fontSize) <= maxWidth ? [text] : splitGuidanceText(text);
  let size = fontSize;
  const widest = () => Math.max(...rows.map(row => estimateTextWidth(row, size)));
  while (widest() > maxWidth && size > 9.5) size = Math.round((size - 0.5) * 10) / 10;
  return {rows, fontSize: size};
}

export function analysisPathPointText(point: AnalysisPathPoint, precision = 2): string {
  const arrow = point.arrow === 'up' ? ' ↑' : point.arrow === 'down' ? ' ↓' : '';
  if (point.kind === 'continue') return point.label + arrow;
  if (point.low !== undefined && point.high !== undefined && point.low < point.high)
    return point.label + ' ' + fmt(point.low, precision) + '–' + fmt(point.high, precision);
  return point.label + arrow + ' ' + fmt(point.price, precision);
}

function arrowPolygon(x1: number, y1: number, x2: number, y2: number) {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const size = 7;
  const left = angle - 0.48, right = angle + 0.48;
  return `${x2},${y2} ${x2 - size * Math.cos(left)},${y2 - size * Math.sin(left)} ` +
    `${x2 - size * Math.cos(right)},${y2 - size * Math.sin(right)}`;
}

// The compact card is a diagram, not a list: start (approach) -> confirm ->
// retest -> end. Long is up, down, up; short is down, up, down. The last
// segment is a direction-only arrow for a targetless plan; a verified target
// keeps its real level in the end label.
export function buildMiniDiagram(points: readonly AnalysisPathPoint[], precision = 2): MiniDiagram | undefined {
  if (points.length !== 3) return undefined;
  const confirm = points[0];
  const retest = points[1];
  const end = points[2];
  if (confirm.kind !== 'confirm' || retest.kind !== 'retest' ||
      (end.kind !== 'continue' && end.kind !== 'target')) return undefined;
  const side = confirm.arrow === 'up' ? 'long' : confirm.arrow === 'down' ? 'short'
    : end.price > confirm.price ? 'long' : end.price < confirm.price ? 'short' : undefined;
  if (!side) return undefined;
  const long = side === 'long';
  const xs = [10, 70, 130, 190];
  const ys = long ? [58, 20, 62, 16] : [22, 62, 20, 66];
  const path = [
    {kind: 'start' as const, x: xs[0], y: ys[0]},
    {kind: 'confirm' as const, x: xs[1], y: ys[1]},
    {kind: 'retest' as const, x: xs[2], y: ys[2]},
    {kind: 'end' as const, x: xs[3], y: ys[3]},
  ];
  const directions = path.slice(1).map((point, index): MiniDirection =>
    point.y < path[index].y ? 'up' : 'down');
  const labels: MiniDiagramLabel[] = [
    {kind: 'confirm', x: xs[1], y: long ? ys[1] - 7 : ys[1] + 14,
      text: analysisPathPointText(confirm, precision), anchor: 'middle'},
    {kind: 'retest', x: xs[2], y: long ? ys[2] + 14 : ys[2] - 7,
      text: analysisPathPointText(retest, precision), anchor: 'middle'},
    {kind: 'end', x: xs[3], y: long ? ys[3] - 7 : ys[3] + 14,
      text: analysisPathPointText(end, precision), anchor: 'end'},
  ];
  return {
    side,
    points: path,
    polyline: path.map(point => point.x + ',' + point.y).join(' '),
    directions,
    labels,
    arrowPolygon: arrowPolygon(xs[2], ys[2], xs[3], ys[3]),
  };
}
