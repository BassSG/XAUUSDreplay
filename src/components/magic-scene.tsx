// The drawing itself: plan boxes, the gold gate, the route and the labels. Positions come from layoutScene.
import {useId, useLayoutEffect, useRef, useState} from 'react';
import type {Layout, Pill, Rect, Scene, SceneStatus, Tone} from '../lib/magic-chart-layout.ts';

const gold = '#f3d082', teal = '#80dfd5', rose = '#ff9aa2', ink = '#0f1722', dark = '#14181f';
const colors: Record<Tone, string> = {entry: gold, target: teal, stop: rose};
const statusColors: Record<SceneStatus['tone'], string> = {wait: gold, go: teal, stop: rose, muted: '#b6c3d4'};

export type Overlay = {keepClear: Rect[]; bottomInset: number};

/** Whatever lies over the plot (card, phone bar, legend, order handles), measured after the page is laid out. */
export function useOverlay() {
  const ref = useRef<SVGSVGElement>(null);
  const [overlay, setOverlay] = useState<Overlay>({keepClear: [], bottomInset: 0});
  useLayoutEffect(() => {
    const svg = ref.current, stage = svg?.closest('.chart-stage');
    if (!svg || !stage) return;
    const plot = svg.getBoundingClientRect();
    const keepClear: Rect[] = [];
    let bottomInset = 0;
    // The expand button sits beside the stage, over its corner: plan labels keep clear of it too.
    const expand = stage.closest('.live-chart')?.querySelector(':scope > .live-chart-expand');
    for (const item of [...(expand ? [expand] : []), ...stage.querySelectorAll('.magic-card, .magic-dock, .live-ohlc, .live-study-legend > *, .chart-analysis-badge, .chart-price-handle')]) {
      const box = item.getBoundingClientRect();
      const x = Math.round(box.left - plot.left), y = Math.round(box.top - plot.top);
      const w = Math.round(box.width), h = Math.round(box.height);
      if (!w || !h || y >= plot.height || x >= plot.width || y + h <= 0) continue;
      // A bar along the bottom ends the usable chart there. A tall sheet the trader opened is simply on top.
      if (item.matches('.magic-dock, .magic-card') && w > plot.width * .6) {
        if (h < plot.height * .4) bottomInset = Math.max(bottomInset, Math.round(plot.height) - y);
        continue;
      }
      keepClear.push({x, y, w, h});
    }
    setOverlay(old => JSON.stringify(old) === JSON.stringify({keepClear, bottomInset}) ? old : {keepClear, bottomInset});
  });
  return [ref, overlay] as const;
}

function PriceLabel({pill}: {pill: Pill}) {
  const color = colors[pill.tone];
  return <g className="magic-pill" data-level={pill.key} data-solid={pill.solid || undefined}>
    {pill.leader && <line x1={pill.leader.x} x2={pill.leader.x} y1={pill.leader.from} y2={pill.leader.to} stroke={color} strokeOpacity=".6" strokeDasharray="2 3"/>}
    <rect x={pill.x} y={pill.y} width={pill.w} height={pill.h} rx={pill.h / 2} fill={pill.solid ? color : ink} fillOpacity={pill.solid ? 1 : .94}
      stroke={color} strokeOpacity={pill.solid ? 1 : .75} strokeDasharray={pill.edge ? '4 3' : undefined}/>
    <text className="magic-pill-text" x={pill.x + pill.w / 2} y={pill.y + pill.h / 2 + pill.fontSize * .36} fontSize={pill.fontSize}
      fill={pill.solid ? dark : color}>{pill.text}</text>
  </g>;
}

function Status({status, tone}: {status: Layout['status']; tone: SceneStatus['tone']}) {
  const {x, y, w, h, dots} = status, color = statusColors[tone], tall = h > 40;
  const dotY = dots?.y ?? 0;
  return <g className="magic-status" data-tone={tone}>
    <rect x={x} y={y} width={w} height={h} rx="10" fill={ink} fillOpacity=".95" stroke={color} strokeOpacity=".55"/>
    <rect x={x + 1} y={y + 9} width="3" height={h - 18} rx="1.5" fill={color}/>
    <text className="magic-status-title" x={x + 14} y={y + (tall ? 19 : 17)} fontSize={status.titleSize} fill={color}>{status.title}</text>
    <text x={x + 14} y={y + (tall ? 35 : 32)} fontSize={status.detailSize} fill="#c4d0df">{status.detail}</text>
    {dots && Array.from({length: dots.total}, (_, i) => <g key={i}>
      {i > 0 && <line x1={dots.x + (i - 1) * 18 + 4} x2={dots.x + i * 18 - 4} y1={dotY} y2={dotY} stroke={i <= dots.done ? color : '#4a5669'} strokeWidth="1.5"/>}
      <circle cx={dots.x + i * 18} cy={dotY} r="4" fill={i < dots.done ? color : i === dots.done ? ink : '#2a3546'} stroke={i <= dots.done ? color : '#4a5669'} strokeWidth="1.5"/>
    </g>)}
  </g>;
}

/** A phone draws only the lines, price labels and soft boxes: the words live in the bar below, so the candles stay readable. */
export function MagicScene({scene, layout, width, height, narrow}: {scene: Scene; layout: Layout; width: number; height: number; narrow?: boolean}) {
  // Two charts can show plans at once, so every gradient, mask and filter carries this chart's own name.
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const url = (name: string) => 'url(#' + id + name + ')';
  const {x0, x1, boxes, lines, pills, route, now, ring, dots, ruler} = layout;
  const waiting = scene.strength === 'faint', faded = scene.strength === 'faded';
  const near = boxes.find(box => box.key === 'target' && !box.band), farBox = boxes.find(box => box.far && !box.band);
  const stopBox = boxes.find(box => box.tone === 'stop' && !box.band);
  // Both target boxes deepen as one, all the way to the furthest target.
  const targetFrom = near?.yFrom ?? farBox?.yFrom ?? 0, targetTo = farBox?.yTo ?? near?.yTo ?? 0;
  const gradient = (name: string, x1v: number, y1: number, x2v: number, y2: number, stops: [number, string, number][]) =>
    <linearGradient id={id + name} gradientUnits="userSpaceOnUse" x1={x1v} y1={y1} x2={x2v} y2={y2}>
      {stops.map(([at, color, opacity], i) => <stop key={i} offset={at} stopColor={color} stopOpacity={opacity}/>)}</linearGradient>;

  const railTop = stopBox && (near || farBox) ? {from: stopBox.yTo, mid: stopBox.yFrom, to: targetTo} : null;
  const path = route.map((part, i) => (i ? '' : 'M' + part[0].x.toFixed(1) + ' ' + part[0].y.toFixed(1))
    + 'C' + part.slice(1).map(point => point.x.toFixed(1) + ' ' + point.y.toFixed(1)).join(' ')).join('');
  const end = route.at(-1)?.[3];
  const two = lines.some(line => line.key === 'tp2') || boxes.some(box => box.far);

  return <g className="magic-scene" data-strength={scene.strength}>
    <defs>
      {near || farBox ? gradient('target', 0, targetFrom, 0, targetTo || targetFrom + 1, [[0, '#26c6a4', .04], [1, '#26c6a4', .42]]) : null}
      {stopBox && gradient('stop', 0, stopBox.yFrom, 0, stopBox.yTo === stopBox.yFrom ? stopBox.yFrom + 1 : stopBox.yTo, [[0, '#ef5b6b', .04], [1, '#ef5b6b', .36]])}
      {boxes.filter(box => box.band).map(box => <linearGradient key={box.key} id={id + 'edge-' + box.key} gradientUnits="userSpaceOnUse"
        x1="0" x2="0" y1={box.band === 'up' ? box.y : box.y + box.h} y2={box.band === 'up' ? box.y + box.h : box.y}>
        <stop offset="0" stopColor={box.tone === 'stop' ? '#ef5b6b' : '#26c6a4'} stopOpacity=".26"/>
        <stop offset="1" stopColor={box.tone === 'stop' ? '#ef5b6b' : '#26c6a4'} stopOpacity="0"/></linearGradient>)}
      <pattern id={id + 'hatch'} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="7" stroke={rose} strokeOpacity=".2" strokeWidth="1.5"/></pattern>
      {railTop && Math.abs(railTop.to - railTop.from) > 1 && gradient('rail', 0, railTop.from, 0, railTop.to,
        [[0, rose, 1], [Math.min(1, Math.max(0, (railTop.mid - railTop.from) / (railTop.to - railTop.from))), gold, 1], [1, teal, 1]])}
      {gradient('tail', layout.tailFrom, 0, Math.max(x0, layout.tailFrom + 1), 0, [[0, gold, 0], [1, gold, .9]])}
      {now && end && gradient('route', now.x, now.y, end.x, end.y === now.y && end.x === now.x ? end.y + 1 : end.y,
        scene.ring ? [[0, '#fff', 1], [.45, gold, 1], [1, teal, 1]] : [[0, '#fff', 1], [1, gold, 1]])}
      <filter id={id + 'glow'} filterUnits="userSpaceOnUse" x="0" y="0" width={width} height={height}>
        <feGaussianBlur stdDeviation="4"/></filter>
      <mask id={id + 'draw'} maskUnits="userSpaceOnUse" x="0" y="0" width={width} height={height}>
        {/* Drawn once for each set of prices: a tick or a moved chart only reshapes it. */}
        {path && <path key={scene.route.join()} className="magic-route-reveal" d={path} pathLength={1}/>}</mask>
    </defs>

    <g opacity={faded ? .42 : undefined}>
      <g opacity={waiting ? .55 : undefined}>
        {boxes.map(box => box.band
          ? <rect key={box.key} data-box={box.key} data-edge={box.band} x={box.x} y={box.y} width={box.w} height={box.h} fill={url('edge-' + box.key)}/>
          : box.tone === 'band'
            ? <rect key={box.key} data-box={box.key} x={box.x} y={box.y} width={box.w} height={box.h} fill={gold} fillOpacity=".2" stroke={gold} strokeOpacity=".5"/>
            : <g key={box.key} data-box={box.key}>
              <rect x={box.x} y={box.y} width={box.w} height={box.h} fill={url(box.tone === 'stop' ? 'stop' : 'target')}/>
              {box.tone === 'stop' && !narrow && <rect x={box.x} y={box.y} width={box.w} height={box.h} fill={url('hatch')}/>}
            </g>)}
      </g>
      {railTop && !narrow && Math.abs(railTop.to - railTop.from) > 1
        && <line x1={x0} x2={x0} y1={railTop.from} y2={railTop.to} stroke={url('rail')} strokeWidth="2" strokeDasharray={waiting ? '3 5' : undefined}/>}
      {lines.map(line => line.gate
        ? <g key={line.key} data-gate={line.key} data-passed={line.passed || undefined}>
          {x0 > layout.tailFrom + 1 && <line x1={layout.tailFrom} x2={x0} y1={line.y} y2={line.y} stroke={url('tail')} strokeWidth="1.5"/>}
          <line x1={x0} x2={x1} y1={line.y} y2={line.y} stroke={gold} strokeWidth="6" strokeOpacity=".55" filter={url('glow')}/>
          <line x1={x0} x2={x1} y1={line.y} y2={line.y} stroke={gold} strokeWidth="2.5" strokeDasharray={line.passed ? undefined : '9 5'}/>
          <rect x={x0 - 2} y={line.y - 8} width="4" height="16" rx="2" fill={gold}/>
          <rect x={x1 - 2} y={line.y - 8} width="4" height="16" rx="2" fill={gold}/>
        </g>
        : <line key={line.key} data-line={line.key} x1={x0} x2={x1} y1={line.y} y2={line.y} stroke={colors[line.tone]} strokeWidth="1.5"
          strokeOpacity={two && line.key === 'tp1' ? .6 : .9} strokeDasharray={two && line.key === 'tp1' ? '2 4' : waiting ? '6 5' : undefined}/>)}
    </g>

    {path && !narrow && <g mask={url('draw')} data-route={scene.routeSolid ? 'solid' : 'dotted'}>
      <path d={path} fill="none" stroke={url('route')} strokeWidth="9" strokeOpacity=".16" strokeLinecap="round"/>
      <path d={path} fill="none" stroke={url('route')} strokeWidth={scene.routeSolid ? 2.5 : 3} strokeLinecap="round"
        strokeDasharray={scene.routeSolid ? undefined : '1 7'}/>
    </g>}
    {now && !faded && !narrow && <g data-now=""><circle cx={now.x} cy={now.y} r="9" fill="#fff" fillOpacity=".14"/><circle cx={now.x} cy={now.y} r="4" fill="#fff"/></g>}
    {!narrow && dots.map(dot => <g key={dot.n} className="magic-dot"><circle cx={dot.x} cy={dot.y} r="10" fill={gold}/>
      <text x={dot.x} y={dot.y + 4.3} fill={dark}>{dot.n}</text></g>)}
    {ring && !narrow && <g className="magic-ring"><circle cx={ring.x} cy={ring.y} r="9" fill={ink} stroke={teal} strokeWidth="2"/><circle cx={ring.x} cy={ring.y} r="3.5" fill={teal}/></g>}
    {ruler && !narrow && <g className="magic-ruler">
      <path d={'M' + (ruler.x - 4) + ' ' + ruler.y1 + 'h8M' + ruler.x + ' ' + ruler.y1 + 'V' + ruler.y2 + 'M' + (ruler.x - 4) + ' ' + ruler.y2 + 'h8'}
        fill="none" stroke="#dfe7f2" strokeOpacity=".75"/>
      {ruler.label && <><rect x={ruler.label.x} y={ruler.label.y} width={ruler.label.w} height={ruler.label.h} rx="10" fill={ink} fillOpacity=".94" stroke="#dfe7f2" strokeOpacity=".4"/>
        <text x={ruler.label.x + ruler.label.w / 2} y={ruler.label.y + 14} fontSize={ruler.label.fontSize} fill="#eef3fa">{ruler.label.text}</text></>}
    </g>}
    <g opacity={faded ? .72 : undefined}>{pills.map(pill => <PriceLabel key={pill.key} pill={pill}/>)}</g>
    {!narrow && <Status status={layout.status} tone={scene.status.tone}/>}
  </g>;
}
