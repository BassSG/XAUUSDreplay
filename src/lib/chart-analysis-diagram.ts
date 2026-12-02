import type {AnalysisPathPoint} from './chart-analysis.ts';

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
