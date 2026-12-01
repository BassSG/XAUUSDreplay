import {useEffect, useState} from 'react';
import {Eye, EyeOff} from 'lucide-react';
import type {AnalysisPathPoint, AnalysisSteps, ChartAnalysisMark, ChartAnalysisResult} from '../lib/chart-analysis';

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
  const pass = steps.pass ? 'ผ่าน: ' + steps.pass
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

function ChartAnalysisPath({layer, width, height, rightInset, lastBarX, xAt, yAt}: {
  layer: ChartAnalysisLayer; width: number; height: number; rightInset: number;
  lastBarX: number | null; xAt: (time: number) => number | null; yAt: (price: number) => number | null;
}) {
  if (layer.hidden || layer.path.length < 2 || width < 160 || height < 100) return null;
  const right = Math.max(24, width - rightInset - 9);
  const anchor = lastBarX;
  if (anchor === null || !Number.isFinite(anchor)) return null;
  const start = anchor + 14;
  const available = right - start;
  const needed = Math.max(70, (layer.path.length - 0.7) * 34);
  // Never slide the route back over the bars: without real space after the
  // last bar the chart hides the drawing and keeps it in the details instead.
  if (available < needed) return null;
  const step = available / Math.max(2, layer.path.length - 0.35);
  const points = layer.path.map((point, index) => ({
    ...point, x: Math.min(right, start + step * (index + 0.7)), y: yAt(point.price),
  })).filter(point => point.y !== null && point.y >= 4 && point.y <= height - 4) as (AnalysisPathPoint & {x: number; y: number})[];
  if (points.length !== layer.path.length) return null;
  const fmt = new Intl.NumberFormat('en-US', {minimumFractionDigits: layer.pricePrecision, maximumFractionDigits: layer.pricePrecision});
  const labelYs: number[] = [];
  for (const point of points) {
    let y = point.y < 70 ? point.y + 17 : point.y - 12;
    if (labelYs.length) y = Math.max(y, labelYs[labelYs.length - 1] + 13);
    labelYs.push(Math.min(height - 5, Math.max(10, y)));
  }
  return <g className="chart-analysis-path" data-analysis-path="true" pointerEvents="none" aria-label="เส้นทางสมมติจากการวิเคราะห์ AI">
    {points.filter(point => point.kind === 'target').map((point, index) => <line key={'level-' + index}
      x1={point.x} x2={right} y1={point.y} y2={point.y}
      stroke="#e8c15a" strokeOpacity={0.38} strokeWidth={1} strokeDasharray="3 6"/>)}
    <polyline points={points.map(point => point.x.toFixed(1) + ',' + point.y.toFixed(1)).join(' ')}
      fill="none" stroke="#e8c15a" strokeWidth={1.6} strokeDasharray="6 5" strokeOpacity={0.95}/>
    {points.slice(1).map((point, index) => <polygon key={'arrow-' + index} points={arrowHead(points[index].x, points[index].y, point.x, point.y)}
      fill="#e8c15a" fillOpacity={0.95}/>)}
    <text x={Math.max(36, Math.min(right - 30, points[0].x))} y={Math.max(10, labelYs[0] - 14)} textAnchor="middle"
      fill="#e8c15a" fontSize={10} fontWeight={650} paintOrder="stroke" stroke="#10151d" strokeWidth={3}>เส้นทางสมมติ</text>
    {points.map((point, index) => {
      const labelY = labelYs[index];
      return <g key={'path-label-' + index}>
        {Math.abs(labelY - point.y) > 11 && <line x1={point.x} x2={point.x} y1={point.y} y2={labelY}
          stroke="#e8c15a" strokeOpacity={0.4}/>}
        <text x={Math.max(34, Math.min(right - 24, point.x))} y={labelY}
          textAnchor={index === points.length - 1 ? 'end' : 'middle'} fill="#e8c15a" fontSize={10}
          paintOrder="stroke" stroke="#10151d" strokeWidth={3}>
          {point.label.slice(0, 24)} {fmt.format(point.price)}
        </text>
      </g>;
    })}
  </g>;
}

export function ChartAnalysisMarks({layer, width, height, rightInset, lastBarX, xAt, yAt}: {
  layer: ChartAnalysisLayer; width: number; height: number; rightInset: number; lastBarX?: number | null;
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
  let lastLabelY = 0;
  const positioned = visible.map((mark, index) => {
    const labelY = Math.max(lastLabelY + 25, Math.min(mark.y, height - 13 - (visible.length - index - 1) * 25));
    lastLabelY = labelY;
    return {...mark, labelY};
  });

  return <g aria-label="เส้นและโซนจากการวิเคราะห์ AI">
    <ChartAnalysisPath layer={layer} width={width} height={height} rightInset={rightInset} lastBarX={lastBarX ?? null} xAt={xAt} yAt={yAt}/>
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
    {showLabels && positioned.map(mark => {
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
