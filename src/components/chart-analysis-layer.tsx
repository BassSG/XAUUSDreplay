import {useEffect, useState} from 'react';
import {Eye, EyeOff} from 'lucide-react';
import type {AnalysisPathPoint, AnalysisSteps, ChartAnalysisMark, ChartAnalysisResult} from '../lib/chart-analysis';
import {analysisPathPointText, analysisPathPresentation, buildMiniDiagram, placeMiniDiagram} from '../lib/chart-analysis-diagram';

export type ChartAnalysisLayerContent = {
  bias: ChartAnalysisResult['bias'];
  asOf: number;
  marks: ChartAnalysisMark[];
  steps: AnalysisSteps;
  path: AnalysisPathPoint[];
  lastBarTime: number;
  pricePrecision: number;
  openDetails: () => void;
};

export function useChartAnalysisLayer(scope: string) {
  const [published, setPublished] = useState<{scope: string; layer: ChartAnalysisLayerContent; hidden: boolean}>();
  useEffect(() => {
    setPublished(previous => previous?.scope === scope ? previous : undefined);
  }, [scope]);
  const current = published?.scope === scope ? published : undefined;
  function publish(layer: ChartAnalysisLayerContent) {
    setPublished({scope, layer, hidden: false});
  }
  return {
    publish,
    clear: () => setPublished(undefined),
    layer: current && {...current.layer, hidden: current.hidden,
      toggle: () => setPublished(previous => previous?.scope === scope
        ? {...previous, hidden: !previous.hidden} : previous)},
  };
}
export type ChartAnalysisLayer = NonNullable<ReturnType<typeof useChartAnalysisLayer>['layer']>;

const roles = {
  watch: {label: 'โซนเฝ้ารอ', color: '#f3d082', fill: '#31281a'},
  confirmation: {label: 'รอยืนยัน', color: '#80dfd5', fill: '#17353a'},
  invalidation: {label: 'ยกเลิกแผน', color: '#ffa8af', fill: '#47242e'},
} as const;
const biasLabels = {long: 'Long', short: 'Short', wait: 'รอดู'};
const clock = new Intl.DateTimeFormat('th-TH', {timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit'});
const prices = new Intl.NumberFormat('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});

export function ChartAnalysisSummary({layer}: {layer: ChartAnalysisLayer}) {
  if (layer.hidden) return null;
  const {steps} = layer;
  const wait = steps.insufficient ? 'ข้อมูลไม่พอ: ' + steps.insufficient : 'รอ: ' + steps.wait;
  const passPath = steps.pathText || steps.pass;
  const pass = passPath ? 'ผ่าน: ' + passPath
    : steps.insufficient ? 'ยังไม่สร้างแผนจนมีข้อมูล'
      : steps.legacy ? 'แผนแบบเดิม: แตะดูรายละเอียด' : '';
  return <button type="button" className="chart-analysis-summary" data-bias={layer.bias}
    onClick={layer.openDetails} title="เปิดรายละเอียดแผน AI" aria-label={'สรุปแผน AI · ' + wait + (pass ? ' · ' + pass : '')}>
    <span className="chart-analysis-summary-wait">{wait}</span>
    {pass && <span className="chart-analysis-summary-pass">{pass}</span>}
  </button>;
}

export function ChartAnalysisBadge({layer, right}: {layer: ChartAnalysisLayer; right: number}) {
  return <div className="chart-analysis-badge" data-bias={layer.bias} style={{right}}>
    <button type="button" onClick={layer.openDetails} title="ดูรายละเอียดการวิเคราะห์"
      aria-label="ดูรายละเอียดการวิเคราะห์">AI · {biasLabels[layer.bias]} <time>{clock.format(layer.asOf * 1000)}</time></button>
    {layer.marks.length > 0 || layer.path.length > 0 ? <button type="button" onClick={layer.toggle} aria-pressed={!layer.hidden}
      title={layer.hidden ? 'แสดงแผน AI' : 'ซ่อนแผน AI'}
      aria-label={layer.hidden ? 'แสดงแผน AI' : 'ซ่อนแผน AI'}>
      {layer.hidden ? <EyeOff size={14}/> : <Eye size={14}/>}
    </button> : null}
  </div>;
}

function arrowHead(x1: number, y1: number, x2: number, y2: number) {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const size = 6;
  const left = angle - 0.45, right = angle + 0.45;
  return `${x2},${y2} ${x2 - size * Math.cos(left)},${y2 - size * Math.sin(left)} ${x2 - size * Math.cos(right)},${y2 - size * Math.sin(right)}`;
}

function ChartAnalysisMini({layer, width, height, rightInset, lastBarX, lastBarY}: {
  layer: ChartAnalysisLayer; width: number; height: number; rightInset: number;
  lastBarX?: number | null; lastBarY?: number | null;
}) {
  const invalidation = layer.marks.find(mark => mark.kind === 'invalidation');
  const hasTarget = layer.path.some(point => point.kind === 'target');
  const retest = layer.path.find(point => point.kind === 'retest');
  const hasZone = retest?.low !== undefined && retest.high !== undefined && retest.low < retest.high;
  const diagram = buildMiniDiagram(layer.path, layer.pricePrecision);
  const boxW = Math.min(276, Math.max(180, width - rightInset - 80));
  const narrow = width < 500;
  if (diagram) {
    const innerW = boxW - 20;
    const scale = innerW / 200;
    const diagramH = 82 * scale;
    const boxH = 32 + diagramH + (invalidation ? 20 : 0) + 6;
    const {x: boxX, y: boxY} = placeMiniDiagram({width, height, rightInset, lastBarX, lastBarY,
      boxW, boxH, narrow});
    const invalidY = boxY + 32 + diagramH + 12;
    return <g className="chart-analysis-mini" data-analysis-mini="true" data-analysis-diagram="true"
      pointerEvents="none" aria-label="เส้นทางสมมติแบบย่อ">
      <rect x={boxX} y={boxY} width={boxW} height={boxH} rx={6}
        fill="#10151de8" stroke="#e8c15a" strokeOpacity={0.55}/>
      <text x={boxX + 10} y={boxY + 16} fill="#e8c15a" fontSize={11} fontWeight={700}>เส้นทางสมมติ</text>
      <text x={boxX + 10} y={boxY + 29} fill="#b8c3d2" fontSize={9}>
        {hasTarget ? 'อ้างอิงราคาจริง' : hasZone ? 'ลำดับตามเงื่อนไข · โซนจริง' : 'ลำดับตามเงื่อนไข · ระดับเดียว'}
      </text>
      <g transform={`translate(${boxX + 10},${boxY + 32}) scale(${scale})`}>
        <polyline data-analysis-zigzag="true" points={diagram.polyline} fill="none"
          stroke="#e8c15a" strokeWidth={2.4} strokeLinejoin="round" strokeLinecap="round"/>
        <polygon data-analysis-arrow="true" points={diagram.arrowPolygon} fill="#e8c15a"/>
        {diagram.points.filter(point => point.kind === 'confirm' || point.kind === 'retest').map(point =>
          <circle key={point.kind} cx={point.x} cy={point.y} r={2.8} fill="#f3d082"
            stroke="#10151d" strokeWidth={1}/>)}
        {diagram.labels.map(label => <text key={label.kind} x={label.x} y={label.y} textAnchor={label.anchor}
          fill={label.kind === 'end' ? '#f3d082' : '#e8c15a'} fontSize={9} fontWeight={650}
          paintOrder="stroke" stroke="#10151d" strokeWidth={3}>
          {label.text}
        </text>)}
      </g>
      {invalidation && <g>
        <line x1={boxX + 10} x2={boxX + boxW - 10} y1={invalidY} y2={invalidY}
          stroke="#ffa8af" strokeOpacity={0.6} strokeDasharray="3 4"/>
        <text x={boxX + 10} y={invalidY + 10} fill="#ffa8af" fontSize={9}>
          เลิก {new Intl.NumberFormat('en-US', {minimumFractionDigits: layer.pricePrecision,
            maximumFractionDigits: layer.pricePrecision}).format(invalidation.low)}
        </text>
      </g>}
    </g>;
  }
  const rows = [...layer.path.map(point => ({point, boundary: false})),
    ...(invalidation ? [{point: {kind: 'zone' as const, price: invalidation.low, label: 'เลิกถ้า'}, boundary: true}] : [])];
  const boxH = 44 + rows.length * 18;
  const {x: boxX, y: boxY} = placeMiniDiagram({width, height, rightInset, lastBarX, lastBarY,
    boxW, boxH, narrow});
  return <g className="chart-analysis-mini" data-analysis-mini="true" pointerEvents="none"
    aria-label="เส้นทางสมมติแบบย่อ">
    <rect x={boxX} y={boxY} width={boxW} height={boxH} rx={6}
      fill="#10151de8" stroke="#e8c15a" strokeOpacity={0.55}/>
    <text x={boxX + 10} y={boxY + 16} fill="#e8c15a" fontSize={11} fontWeight={700}>เส้นทางสมมติ</text>
    <text x={boxX + 10} y={boxY + 29} fill="#b8c3d2" fontSize={9}>
      {hasTarget ? 'อ้างอิงราคาจริง' : hasZone ? 'ลำดับตามเงื่อนไข · โซนจริง' : 'ลำดับตามเงื่อนไข · ระดับเดียว'}
    </text>
    <line x1={boxX + 8} x2={boxX + 8} y1={boxY + 38} y2={boxY + boxH - 8}
      stroke="#e8c15a" strokeOpacity={0.55} strokeDasharray="3 4"/>
    {rows.map(({point, boundary}, index) => {
      const y = boxY + 46 + index * 18;
      const arrow = boundary ? '×' : point.arrow === 'up' ? '↑' : point.arrow === 'down' ? '↓' : '•';
      return <g key={'mini-' + index}>
        <text x={boxX + 5} y={y} fill={boundary ? '#ffa8af' : '#e8c15a'} fontSize={10} textAnchor="middle">{arrow}</text>
        <text x={boxX + 15} y={y} fill={boundary ? '#ffa8af' : '#f3d082'} fontSize={10}>
          {analysisPathPointText(point, layer.pricePrecision).slice(0, 40)}
        </text>
      </g>;
    })}
  </g>;
}

function ChartAnalysisPath({layer, width, height, rightInset, lastBarX, lastBarY, xAt, yAt}: {
  layer: ChartAnalysisLayer; width: number; height: number; rightInset: number;
  lastBarX: number | null; lastBarY: number | null;
  xAt: (time: number) => number | null; yAt: (price: number) => number | null;
}) {
  if (layer.hidden || layer.path.length < 2 || width < 140 || height < 100) return null;
  // A targetless route is a schematic, not a price/time projection. Keep it
  // off the axis even on a wide, zoomed-out chart so the arrow can never look
  // like a real target level or stretch across the empty right side.
  if (analysisPathPresentation(layer.path) !== 'axis')
    return <ChartAnalysisMini layer={layer} width={width} height={height} rightInset={rightInset}
      lastBarX={lastBarX} lastBarY={lastBarY}/>;
  const rightLimit = Math.max(24, width - rightInset - 9);
  const anchor = lastBarX;
  if (anchor === null || !Number.isFinite(anchor)) return null;
  const start = anchor + 14;
  const available = rightLimit - start;
  const needed = Math.max(70, (layer.path.length - 0.7) * 34);
  // Never slide the route back over the bars. When the right side is narrow,
  // draw the same verified sequence as a compact card inside the chart.
  if (available < needed) return <ChartAnalysisMini layer={layer} width={width} height={height}
    rightInset={rightInset} lastBarX={lastBarX} lastBarY={lastBarY}/>;
  // Keep a target route tied to the price axis but do not stretch its steps
  // across a wide, empty right side. The line stays close to the latest bar.
  const step = Math.min(available / Math.max(2, layer.path.length - 0.35), 72);
  const right = Math.min(rightLimit, Math.ceil(start + step * Math.max(2, layer.path.length - 0.35)));
  const points: (AnalysisPathPoint & {x: number; y: number})[] = [];
  for (let index = 0; index < layer.path.length; index += 1) {
    const point = layer.path[index];
    let y: number | null | undefined;
    if (point.kind === 'continue') y = null;
    else if (point.low !== undefined && point.high !== undefined) y = yAt((point.low + point.high) / 2);
    else y = yAt(point.price);
    if (point.kind === 'continue') {
      const previous = points.at(-1);
      y = previous ? previous.y + (point.arrow === 'down' ? 46 : -46) : null;
    }
    if (y === null || y === undefined || y < 4 || y > height - 4)
      return <ChartAnalysisMini layer={layer} width={width} height={height} rightInset={rightInset}/>;
    points.push({...point, x: Math.min(right, start + step * (index + 0.7)), y});
  }
  const precision = layer.pricePrecision;
  const invalidation = layer.marks.find(mark => mark.kind === 'invalidation');
  const invalidationY = invalidation ? yAt(invalidation.low) : null;
  const labels = points.map(point => {
    const arrow = point.arrow;
    let y = point.y;
    if (point.kind === 'retest' && point.low !== undefined && point.high !== undefined) {
      const a = yAt(point.low), b = yAt(point.high);
      const bottom = a === null || b === null ? null : Math.max(a, b);
      y = bottom === null ? point.y + 16 : Math.min(height - 7, bottom + 16);
    } else if (point.kind === 'continue') {
      y = point.y + (arrow === 'down' ? 16 : -12);
    } else {
      y = point.y < 38 ? point.y + 16 : point.y - 12;
    }
    return {point, y: Math.max(10, Math.min(height - 5, y)), text: analysisPathPointText(point, precision), color: '#e8c15a'};
  });
  if (invalidation && invalidationY !== null) labels.push({
    point: {kind: 'zone', price: invalidation.low, label: 'เลิกถ้า', x: 0, y: invalidationY},
    y: Math.max(10, Math.min(height - 5, invalidationY)), text: 'เลิกถ้า ' +
      new Intl.NumberFormat('en-US', {minimumFractionDigits: precision, maximumFractionDigits: precision}).format(invalidation.low),
    color: '#ffa8af',
  });
  const sorted = [...labels].sort((a, b) => a.y - b.y);
  let lastLabelY = -Infinity;
  for (const label of sorted) {
    label.y = Math.max(label.y, lastLabelY + 16);
    lastLabelY = label.y;
  }
  const labelX = right - 4;
  return <g className="chart-analysis-path" data-analysis-path="true" pointerEvents="none" aria-label="เส้นทางสมมติจากการวิเคราะห์ AI">
    {points.filter(point => point.kind === 'target').map((point, index) => <line key={'level-' + index}
      x1={point.x} x2={right} y1={point.y} y2={point.y}
      stroke="#e8c15a" strokeOpacity={0.38} strokeWidth={1} strokeDasharray="3 6"/>)}
    {points.filter(point => point.kind === 'retest' && point.low !== undefined && point.high !== undefined).map((point, index) => {
      const top = yAt(point.high!), bottom = yAt(point.low!);
      if (top === null || bottom === null) return null;
      return <rect key={'retest-' + index} x={point.x} y={Math.min(top, bottom)}
        width={Math.min(104, Math.max(0, right - point.x))} height={Math.max(1, Math.abs(bottom - top))}
        fill="#e8c15a" fillOpacity={0.08} stroke="#e8c15a" strokeOpacity={0.4} strokeDasharray="3 4"/>;
    })}
    <polyline points={points.map(point => point.x.toFixed(1) + ',' + point.y.toFixed(1)).join(' ')}
      fill="none" stroke="#e8c15a" strokeWidth={1.6} strokeDasharray="6 5" strokeOpacity={0.95}/>
    {points.slice(1).map((point, index) => <polygon key={'arrow-' + index} points={arrowHead(points[index].x, points[index].y, point.x, point.y)}
      fill="#e8c15a" fillOpacity={0.95}/>)}
    {points.map((point, index) => <circle key={'dot-' + index} cx={point.x} cy={point.y} r={2.2} fill="#e8c15a"/>)}
    <text x={Math.min(right - 40, Math.max(start + 20, points[0].x + 22))} y={Math.max(16, points[0].y - 14)} textAnchor="middle"
      fill="#e8c15a" fontSize={10} fontWeight={650} paintOrder="stroke" stroke="#10151d" strokeWidth={3}>เส้นทางสมมติ</text>
    {labels.map((label, index) => {
      const point = label.point as {x?: number; y?: number};
      const pointX = point.x ?? 0;
      const pointY = point.y ?? label.y;
      return <g key={'path-label-' + index}>
        {label.color === '#e8c15a' && Math.abs(label.y - pointY) > 11 &&
          <line x1={pointX} x2={pointX} y1={pointY} y2={label.y} stroke="#e8c15a" strokeOpacity={0.4}/>}
        <text x={labelX} y={label.y} textAnchor="end" fill={label.color} fontSize={10}
          paintOrder="stroke" stroke="#10151d" strokeWidth={3}>{label.text}</text>
      </g>;
    })}
  </g>;
}

export function ChartAnalysisMarks({layer, width, height, rightInset, lastBarX, lastBarY, xAt, yAt}: {
  layer: ChartAnalysisLayer; width: number; height: number; rightInset: number; lastBarX?: number | null;
  lastBarY?: number | null;
  xAt: (time: number) => number | null; yAt: (price: number) => number | null;
}) {
  if (layer.hidden || width < 110 || height < 90) return null;
  const visible = layer.marks.flatMap(mark => {
    const x = xAt(mark.time), top = yAt(mark.high), bottom = yAt(mark.low);
    if (x === null || top === null || bottom === null || x < 0 || x > width || bottom < 0 || top > height) return [];
    const y = Math.max(4, Math.min(height - 4, (top + bottom) / 2));
    return [{...mark, x, top, bottom, y}];
  }).sort((a, b) => a.y - b.y);

  const compact = width < 500;
  const room = Math.max(0, width - rightInset - 11);
  const labelWidth = Math.min(compact ? 134 : 166, width - 12, room);
  const labelX = Math.max(4, width - rightInset - labelWidth - 7);
  const showLabels = labelWidth >= 64;
  // The verified path already carries the confirmation/retest labels and the
  // invalidation; hiding the duplicate marker labels keeps the right edge
  // readable and avoids collisions with the arrows.
  const pathShown = !layer.hidden && layer.path.length >= 2;
  let lastLabelY = 0;
  const positioned = visible.map((mark, index) => {
    const labelY = Math.max(lastLabelY + 25, Math.min(mark.y, height - 13 - (visible.length - index - 1) * 25));
    lastLabelY = labelY;
    return {...mark, labelY};
  });

  return <g aria-label="เส้นและโซนจากการวิเคราะห์ AI">
    <ChartAnalysisPath layer={layer} width={width} height={height} rightInset={rightInset} lastBarX={lastBarX ?? null} lastBarY={lastBarY ?? null} xAt={xAt} yAt={yAt}/>
    {positioned.map((mark, index) => {
      const role = roles[mark.kind];
      const from = Math.min(mark.x, labelX);
      const zone = mark.low < mark.high;
      const sameLevel = positioned.slice(0, index).some(prior => prior.low === mark.low && prior.high === mark.high && prior.x === mark.x);
      return <g key={mark.kind}>
        {!sameLevel && (zone
          ? <rect x={from} y={Math.max(0, mark.top)} width={width - from} height={Math.max(1, Math.min(height, mark.bottom) - Math.max(0, mark.top))}
            fill={role.color} fillOpacity={0.16} stroke={role.color} strokeOpacity={0.68} strokeDasharray="5 4"/>
          : <line x1={from} x2={width} y1={mark.y} y2={mark.y} stroke={role.color} strokeWidth={1.5} strokeDasharray="6 5"/>)}
        {!sameLevel && <circle cx={mark.x} cy={mark.y} r={3} fill={role.color}/>}
        {mark.labelY !== mark.y && <line x1={labelX} x2={labelX} y1={mark.y} y2={mark.labelY}
          stroke={role.color} strokeOpacity={0.75}/>}
      </g>;
    })}
    {showLabels && !pathShown && positioned.map(mark => {
      const role = roles[mark.kind];
      const zone = mark.low < mark.high;
      const value = zone ? prices.format(mark.low) + '–' + prices.format(mark.high) : prices.format(mark.low);
      const verb = mark.kind === 'confirmation'
        ? layer.steps.triggerSide === 'above' ? 'รอปิดเหนือ' : layer.steps.triggerSide === 'below' ? 'รอปิดใต้' : 'รอยืนยัน'
        : mark.kind === 'invalidation' ? 'เลิกถ้า' : role.label;
      return <g key={mark.kind} className="chart-analysis-mark" data-mark={mark.kind}>
        <g role="button" tabIndex={0} aria-label={verb + ' ' + value + ' · ดูรายละเอียด AI'}
          cursor="pointer" pointerEvents="all" onClick={layer.openDetails}
          onPointerDown={event => event.stopPropagation()}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault(); event.stopPropagation(); layer.openDetails();
          } }}>
          <rect x={labelX} y={mark.labelY - 11} width={labelWidth} height={22} rx={4} fill={role.fill} stroke={role.color} strokeOpacity={0.8}/>
          <text x={labelX + 6} y={mark.labelY} dominantBaseline="central" fill={role.color} fontSize={11} fontWeight={650}>
            {compact ? (zone ? verb : verb + ' ' + value) : verb + ' ' + value}
          </text>
          <title>{verb} {value}</title>
        </g>
      </g>;
    })}
  </g>;
}
