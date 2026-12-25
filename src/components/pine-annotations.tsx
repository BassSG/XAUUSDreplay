import type {PineDrawing} from './replay-chart';
import {
  PINE_FONT,
  computePineLabelLayout,
  drawPineLabelsCanvas,
  fitPineLine,
  isEbwFiboDrawing,
  pineFontSize,
  pineLabelMetricsFrom,
  pineTextWidth,
  resolvePineLabelCollisions,
  svgColor,
  type PineLabelLayout,
} from '../lib/pine-label-canvas';
import type {PineVisualStyle} from '../lib/pine-visual-style';

export {computePineLabelLayout, drawPineLabelsCanvas, isEbwFiboDrawing, resolvePineLabelCollisions, type PineLabelLayout};

export function pineStroke(style: unknown) {
  return String(style ?? '').split('_').at(-1);
}
export function pineDash(style: unknown) {
  const pattern = pineStroke(style);
  return pattern === 'dashed' || pattern === 'd' ? '6 4' : pattern === 'dotted' || pattern === 'o' ? '1 3' : undefined;
}

function opaqueAccent(raw: unknown, fallback = '#22b8a9') {
  const value = svgColor(raw, fallback);
  if (!value || value === 'transparent') return fallback;
  return value.replace(/^rgba\((\d+),(\d+),(\d+),[^)]+\)$/i, 'rgb($1,$2,$3)');
}

function zoneGradientStops(borderColor: string, caption: string): [string, string, number, number] {
  const text = caption.toLowerCase();
  if (text.includes('supply') || /\b(s|ss)\b/.test(text)) return [borderColor, '#2d1219', 0.24, 0.05];
  if (text.includes('demand') || /\b(d|sb)\b/.test(text)) return [borderColor, '#0d2626', 0.22, 0.05];
  if (text.includes('struct') || borderColor.toLowerCase().includes('ffd166') || borderColor.toLowerCase().includes('e6c77b')) {
    return [borderColor, '#2a220f', 0.26, 0.06];
  }
  return [borderColor, '#0f172a', 0.2, 0.04];
}

export function PineBox({d,left,right,top,bottom,paneWidth,showText,compact=false,visualStyle='neon'}: {
  d: PineDrawing; left: number; right: number; top: number; bottom: number; paneWidth: number; showText: boolean; compact?: boolean; visualStyle?: PineVisualStyle;
}) {
  const x = Math.min(left,right), y = Math.min(top,bottom), x2 = Math.max(left,right), y2 = Math.max(top,bottom);
  const extend = String(d.extend), start = ['left','both','l','b'].includes(extend) ? Math.min(0,x) : x;
  const end = ['right','both','r','b'].includes(extend) ? Math.max(paneWidth,x2) : x2;
  const boxW = Math.max(0, end - start), boxH = Math.max(0, y2 - y);
  const align = d.text_halign, valign = d.text_valign;
  const size = compact ? Math.min(11,pineFontSize(d.text_size)) : pineFontSize(d.text_size), lineHeight = size * 1.2;
  const caption = String(d.text ?? '');
  const captionLeft = compact ? Math.max(0,x) : x;
  const captionRight = compact ? Math.min(paneWidth,x2) : x2;
  const available = captionRight - captionLeft - 6;
  const lines = compact ? [fitPineLine(caption.replace(/\s*\n\s*/g,' · '),available,size)] : caption.split('\n');
  const tx = align === 'right' ? captionRight-3 : align === 'left' ? captionLeft+3 : (captionLeft+captionRight)/2;
  const ty = valign === 'top' ? y+2+size/2 : valign === 'bottom' ? y2-2-size/2-(lines.length-1)*lineHeight : (y+y2-(lines.length-1)*lineHeight)/2;

  if (visualStyle !== 'neon') {
    return <g className="pine-zone"><rect x={start} y={y} width={boxW} height={boxH}
      fill={d.bgcolor || 'transparent'} stroke={d.border_color || 'transparent'}
      strokeWidth={d.border_width ?? 1} strokeDasharray={pineDash(d.border_style)}/>
      {showText && compact && caption && <title>{caption}</title>}
      {showText && lines.some(Boolean) && <text x={tx} y={ty} textAnchor={align === 'right' ? 'end' : align === 'left' ? 'start' : 'middle'}
        dominantBaseline="central" fontSize={size} fontFamily={PINE_FONT} fill={d.text_color || '#dbe4ef'}>
        {lines.map((line,i)=><tspan key={i} x={tx} dy={i ? lineHeight : 0}>{line}</tspan>)}</text>}</g>;
  }

  const accent = opaqueAccent(d.border_color || d.text_color, '#22b8a9');
  const gradId = `ng-${String(d.indicatorId ?? 'p').replace(/[^a-z0-9]/gi, '')}-${String(d.id ?? '0').replace(/[^a-z0-9]/gi, '')}-${Math.round(y)}-${Math.round(y2)}`;
  const [topStop, bottomStop, topAlpha, bottomAlpha] = zoneGradientStops(accent, caption);
  const pillText = lines.filter(Boolean).join(' · ');
  const visibleStart = Math.max(0, start);
  const visibleEnd = Math.min(paneWidth, end);
  const visibleW = Math.max(0, visibleEnd - visibleStart);
  const basePillH = Math.min(18, Math.max(13, size + 5));
  const pillH = boxH >= basePillH + 2 ? basePillH : Math.max(11, Math.min(basePillH, boxH));
  const pillPad = 20;
  const maxPillW = Math.max(0, visibleW - 6);
  const fittedPill = showText && pillText && maxPillW >= 24 ? fitPineLine(pillText, Math.max(0, maxPillW - pillPad), size) : '';
  const showPill = Boolean(fittedPill) && boxH >= 8;
  const pillW = showPill ? Math.min(maxPillW, Math.max(28, pineTextWidth([fittedPill], size) + pillPad)) : 0;
  const rawPillX = align === 'right' ? visibleEnd - pillW - 3 : align === 'left' ? visibleStart + 3 : visibleStart + (visibleW - pillW) / 2;
  const pillX = showPill ? Math.max(visibleStart + 3, Math.min(visibleEnd - pillW - 3, rawPillX)) : 0;
  const pillY = boxH < basePillH + 2
    ? y + (boxH - pillH) / 2
    : valign === 'top' ? y + 3 : valign === 'bottom' ? y2 - pillH - 3 : y + (boxH - pillH) / 2;
  const textColor = opaqueAccent(d.text_color || accent, '#e2e8f0');

  return <g className="pine-zone pine-zone-neon">
    <defs>
      <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor={topStop} stopOpacity={topAlpha}/>
        <stop offset="100%" stopColor={bottomStop} stopOpacity={bottomAlpha}/>
      </linearGradient>
    </defs>
    <rect x={start} y={y} width={boxW} height={boxH} rx={3}
      fill={`url(#${gradId})`} stroke={accent} strokeOpacity={0.55}
      strokeWidth={Math.min(1.2, d.border_width ?? 1)} strokeDasharray={pineDash(d.border_style)}/>
    {boxW > 4 && <>
      <line x1={start + 1} y1={y + 0.5} x2={end - 1} y2={y + 0.5} stroke={accent} strokeOpacity={0.78} strokeWidth={1}/>
      <line x1={start + 1} y1={y2 - 0.5} x2={end - 1} y2={y2 - 0.5} stroke={accent} strokeOpacity={0.45} strokeWidth={0.8}/>
    </>}
    {showText && compact && caption && <title>{caption}</title>}
    {showPill && <g className="pine-zone-pill">
      <rect x={pillX} y={pillY} width={pillW} height={pillH} rx={pillH / 2}
        fill="rgba(9, 14, 24, 0.88)" stroke={accent} strokeOpacity={0.62} strokeWidth={0.8}/>
      <circle cx={pillX + 7} cy={pillY + pillH / 2} r={2.2} fill={accent}/>
      <text x={pillX + 13} y={pillY + pillH / 2} textAnchor="start" dominantBaseline="central"
        fontSize={size} fontWeight={600} fontFamily={PINE_FONT} fill={textColor}>{fittedPill}</text>
    </g>}
  </g>;
}

export function pineLabelMetrics(d: PineDrawing, bounds?: {width:number;height:number}) {
  return pineLabelMetricsFrom(d, bounds);
}

export function PineLabel({d,x,y,anchorY,side,bounds}: {
  d: PineDrawing; x: number; y: number; anchorY?: number; side?: 'left'|'right'; bounds?: {width:number;height:number};
}) {
  const layout = computePineLabelLayout(d, x, y, anchorY, side, bounds);
  if (!layout) return null;
  const {left, top, width, height, style, pointerPts, leaderSeg, lines, size, step, textX, textAlign, bgColor, textColor, isFibo, fontWeight, title} = layout;
  const pointer = pointerPts ? pointerPts.map(p => p.join(',')).join(' ') : '';
  const leader = leaderSeg ? `M${leaderSeg[0]} ${leaderSeg[1]}L${leaderSeg[2]} ${leaderSeg[3]}` : '';
  return <g className="pine-caption" fill={bgColor} style={{colorScheme: 'only dark', forcedColorAdjust: 'none'}}>
    {title && <title>{title}</title>}
    {style !== 'none' && <><rect x={left} y={top} width={width} height={height} rx={2} fill={bgColor}
      stroke={isFibo ? textColor : undefined} strokeOpacity={isFibo ? 0.65 : undefined} strokeWidth={isFibo ? 0.9 : undefined}/>
      {pointer && <polygon points={pointer} fill={bgColor}/>}
      {leader && <path d={leader} stroke={isFibo ? textColor : (bgColor || '#94a3b8')} strokeOpacity={isFibo ? 0.65 : undefined} strokeWidth={1} fill="none"/>}</>}
    <text x={textX} y={top+2+step/2} textAnchor={textAlign}
      dominantBaseline="central" fill={textColor} fontSize={size} fontWeight={isFibo ? fontWeight : undefined} fontFamily={PINE_FONT}>
      {lines.map((line,i)=><tspan key={i} x={textX} dy={i ? step : 0}>{line}</tspan>)}
    </text></g>;
}
