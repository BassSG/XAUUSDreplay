import type {PineDrawing} from './replay-chart';
import {
  PINE_FONT,
  computePineLabelLayout,
  drawPineLabelsCanvas,
  fitPineLine,
  isEbwFiboDrawing,
  labelPriority,
  pineFontSize,
  pineLabelMetricsFrom,
  pineTextWidth,
  resolveRightLaneLabels,
  resolveZoneLabelCollisions,
  type PineLabelLayout,
  type ZoneLabelCandidate,
} from '../lib/pine-label-canvas';

export {
  computePineLabelLayout,
  drawPineLabelsCanvas,
  isEbwFiboDrawing,
  labelPriority,
  resolveRightLaneLabels,
  resolveZoneLabelCollisions,
  type PineLabelLayout,
  type ZoneLabelCandidate,
};

export function pineStroke(style: unknown) {
  return String(style ?? '').split('_').at(-1);
}
export function pineDash(style: unknown) {
  const pattern = pineStroke(style);
  return pattern === 'dashed' || pattern === 'd' ? '6 4' : pattern === 'dotted' || pattern === 'o' ? '1 3' : undefined;
}

export function computePineBoxText(d: PineDrawing, left: number, right: number, top: number, bottom: number, paneWidth: number, compact = false) {
  const x = Math.min(left, right), y = Math.min(top, bottom), x2 = Math.max(left, right), y2 = Math.max(top, bottom);
  const boxHeight = y2 - y;
  const visibleLeft = Math.max(0, x);
  const visibleRight = Math.min(paneWidth, x2);
  const visibleWidth = Math.max(0, visibleRight - visibleLeft);
  const caption = String(d.text ?? '');
  if (!caption.trim() || boxHeight < 13 || visibleWidth < 28) return null;
  const align = d.text_halign, valign = d.text_valign;
  const size = compact ? Math.min(11, pineFontSize(d.text_size)) : pineFontSize(d.text_size);
  const lineHeight = size * 1.2;
  const captionLeft = visibleLeft;
  const captionRight = compact ? visibleRight : x2;
  const available = captionRight - captionLeft - 6;
  const lines = compact
    ? [fitPineLine(caption.replace(/\s*\n\s*/g, ' · '), available, size)].filter(Boolean)
    : caption.split('\n').filter(Boolean);
  if (!lines.length || lines.every(l => !l || l === '…')) return null;
  const textW = pineTextWidth(lines, size);
  const textH = lines.length * lineHeight;
  const tx = align === 'right' ? captionRight - 3 : align === 'left' ? captionLeft + 3 : (captionLeft + captionRight) / 2;
  const ty = valign === 'top' ? y + 2 + size / 2 : valign === 'bottom' ? y2 - 2 - size / 2 - (lines.length - 1) * lineHeight : (y + y2 - (lines.length - 1) * lineHeight) / 2;
  const rectLeft = align === 'right' ? tx - textW - 3 : align === 'left' ? tx - 3 : tx - textW / 2 - 3;
  const rectTop = ty - size / 2 - 2;
  const isStar = caption.includes('★');
  const isIntersect = caption.includes('SS∩S') || caption.includes('SB∩D');
  const priority = (isStar ? 100 : 0) + (isIntersect ? 80 : 0) + ((d.border_width ?? 1) >= 2 ? 40 : 0) + Math.min(20, Math.round(boxHeight));
  return {
    lines, size, lineHeight, tx, ty, caption, align,
    fill: d.text_color || '#dbe4ef',
    rectLeft, rectTop, rectWidth: textW + 6, rectHeight: textH + 2,
    boxHeight, visibleWidth, priority,
  };
}

export function PineBoxText({info}: {info: NonNullable<ReturnType<typeof computePineBoxText>>}) {
  return <g className="pine-zone-label">
    <title>{info.caption}</title>
    <rect x={info.rectLeft} y={info.rectTop} width={info.rectWidth} height={info.rectHeight} rx={2} fill="rgba(11,18,28,0.82)"/>
    <text x={info.tx} y={info.ty} textAnchor={info.align === 'right' ? 'end' : info.align === 'left' ? 'start' : 'middle'}
      dominantBaseline="central" fontSize={info.size} fontFamily={PINE_FONT} fill={info.fill}>
      {info.lines.map((line, i) => <tspan key={i} x={info.tx} dy={i ? info.lineHeight : 0}>{line}</tspan>)}
    </text>
  </g>;
}

export function PineBox({d,left,right,top,bottom,paneWidth,showText,compact=false}: {
  d: PineDrawing; left: number; right: number; top: number; bottom: number; paneWidth: number; showText: boolean; compact?: boolean;
}) {
  const x = Math.min(left,right), y = Math.min(top,bottom), x2 = Math.max(left,right), y2 = Math.max(top,bottom);
  const extend = String(d.extend), start = ['left','both','l','b'].includes(extend) ? Math.min(0,x) : x;
  const end = ['right','both','r','b'].includes(extend) ? Math.max(paneWidth,x2) : x2;
  const caption = String(d.text ?? '');
  const info = showText ? computePineBoxText(d, left, right, top, bottom, paneWidth, compact) : null;
  return <g className="pine-zone"><rect x={start} y={y} width={Math.max(0,end-start)} height={y2-y}
    fill={d.bgcolor || 'transparent'} stroke={d.border_color || 'transparent'}
    strokeWidth={d.border_width ?? 1} strokeDasharray={pineDash(d.border_style)}/>
    {caption && <title>{caption}</title>}
    {info && <PineBoxText info={info}/>}</g>;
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
