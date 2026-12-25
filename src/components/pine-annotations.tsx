import type {PineDrawing} from './replay-chart';
import {
  PINE_FONT,
  computePineLabelLayout,
  drawPineLabelsCanvas,
  fitPineLine,
  isEbwFiboDrawing,
  pineFontSize,
  pineLabelMetricsFrom,
  type PineLabelLayout,
} from '../lib/pine-label-canvas';

export {computePineLabelLayout, drawPineLabelsCanvas, isEbwFiboDrawing, type PineLabelLayout};

export function pineStroke(style: unknown) {
  return String(style ?? '').split('_').at(-1);
}
export function pineDash(style: unknown) {
  const pattern = pineStroke(style);
  return pattern === 'dashed' || pattern === 'd' ? '6 4' : pattern === 'dotted' || pattern === 'o' ? '1 3' : undefined;
}

export function PineBox({d,left,right,top,bottom,paneWidth,showText,compact=false}: {
  d: PineDrawing; left: number; right: number; top: number; bottom: number; paneWidth: number; showText: boolean; compact?: boolean;
}) {
  const x = Math.min(left,right), y = Math.min(top,bottom), x2 = Math.max(left,right), y2 = Math.max(top,bottom);
  const extend = String(d.extend), start = ['left','both','l','b'].includes(extend) ? Math.min(0,x) : x;
  const end = ['right','both','r','b'].includes(extend) ? Math.max(paneWidth,x2) : x2;
  const align = d.text_halign, valign = d.text_valign;
  const size = compact ? Math.min(11,pineFontSize(d.text_size)) : pineFontSize(d.text_size), lineHeight = size * 1.2;
  const caption = String(d.text ?? '');
  const captionLeft = compact ? Math.max(0,x) : x;
  const captionRight = compact ? Math.min(paneWidth,x2) : x2;
  const available = captionRight - captionLeft - 6;
  const lines = compact ? [fitPineLine(caption.replace(/\s*\n\s*/g,' · '),available,size)] : caption.split('\n');
  const tx = align === 'right' ? captionRight-3 : align === 'left' ? captionLeft+3 : (captionLeft+captionRight)/2;
  const ty = valign === 'top' ? y+2+size/2 : valign === 'bottom' ? y2-2-size/2-(lines.length-1)*lineHeight : (y+y2-(lines.length-1)*lineHeight)/2;
  return <g className="pine-zone"><rect x={start} y={y} width={Math.max(0,end-start)} height={y2-y}
    fill={d.bgcolor || 'transparent'} stroke={d.border_color || 'transparent'}
    strokeWidth={d.border_width ?? 1} strokeDasharray={pineDash(d.border_style)}/>
    {showText && compact && caption && <title>{caption}</title>}
    {showText && lines.some(Boolean) && <text x={tx} y={ty} textAnchor={align === 'right' ? 'end' : align === 'left' ? 'start' : 'middle'}
      dominantBaseline="central" fontSize={size} fontFamily={PINE_FONT} fill={d.text_color || '#dbe4ef'}>
      {lines.map((line,i)=><tspan key={i} x={tx} dy={i ? lineHeight : 0}>{line}</tspan>)}</text>}</g>;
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
