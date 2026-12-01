import {useEffect, useState} from 'react';
import {Eye, EyeOff} from 'lucide-react';
import type {AnalysisSteps, ChartAnalysisMark, ChartAnalysisResult} from '../lib/chart-analysis';

export type ChartAnalysisLayerContent = {
  bias: ChartAnalysisResult['bias'];
  asOf: number;
  marks: ChartAnalysisMark[];
  steps: AnalysisSteps;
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
    {layer.marks.length > 0 && <button type="button" onClick={layer.toggle} aria-pressed={!layer.hidden}
      title={layer.hidden ? 'แสดงแผน AI' : 'ซ่อนแผน AI'}
      aria-label={layer.hidden ? 'แสดงแผน AI' : 'ซ่อนแผน AI'}>
      {layer.hidden ? <EyeOff size={14}/> : <Eye size={14}/>}
    </button>}
  </div>;
}

export function ChartAnalysisMarks({layer, width, height, rightInset, xAt, yAt}: {
  layer: ChartAnalysisLayer; width: number; height: number; rightInset: number;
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
