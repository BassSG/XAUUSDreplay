import {useEffect, useState} from 'react';
import {Eye, EyeOff} from 'lucide-react';
import type {AnalysisPathPoint, AnalysisSteps, ChartAnalysisMark, ChartAnalysisResult} from '../lib/chart-analysis';
import type {DeskWatchLevel} from '../lib/desk-chart-levels';
import type {DeskChartLine, DeskChartOverlay} from '../lib/desk-watch-brief';
import {analysisPathPointText, analysisPathPresentation, buildAnalysisGuidance, buildMiniDiagram, estimateTextWidth, fitGuidanceText, placeMiniDiagram, splitGuidanceText} from '../lib/chart-analysis-diagram';

export type ChartAnalysisLayerContent = {
  bias: ChartAnalysisResult['bias'];
  asOf: number;
  marks: ChartAnalysisMark[];
  steps: AnalysisSteps;
  path: AnalysisPathPoint[];
  lastBarTime: number;
  pricePrecision: number;
  executionWait?: string;
  watchLevels?: DeskWatchLevel[];
  // Trading Desk overlay: one result set shared with the panel (zones, plan, status, expiry).
  desk?: DeskChartOverlay;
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
  if (layer.desk) {
    const desk = layer.desk;
    return <button type="button" className="chart-analysis-summary chart-analysis-summary-desk" data-desk-summary
      data-status={desk.status} data-reference-time={desk.referenceAt} data-expired={desk.expired ? 'true' : undefined}
      onClick={layer.openDetails} title={desk.title + ' · ' + desk.detail + ' · ' + desk.reference}
      aria-label={'สรุปแผนจากแท่งปิด · ' + desk.title + ' · ' + desk.detail + ' · ' + desk.reference}>
      <span className="chart-analysis-summary-wait">{desk.title}</span>
      {desk.detail && <span className="chart-analysis-summary-pass">{desk.detail}</span>}
      <span className="chart-analysis-summary-ref">{desk.reference}</span>
    </button>;
  }
  if (layer.hidden && !layer.watchLevels) return null;
  const {steps, executionWait} = layer;
  const waitText = executionWait ?? (steps.insufficient ? 'ข้อมูลไม่พอ: ' + steps.insufficient : steps.wait);
  const wait = /^รอ/.test(waitText) ? waitText : 'รอ: ' + waitText;
  const guidance = buildAnalysisGuidance({marks: layer.marks, path: layer.path, side: steps.direction,
    triggerSide: steps.triggerSide, timeframe: steps.timeframe, pricePrecision: layer.pricePrecision});
  const passPath = guidance?.retest.text ?? steps.pathText ?? steps.pass;
  const pass = executionWait ? '' : passPath ? (guidance
    ? (/^ถ้าผ่าน/.test(passPath) ? passPath : 'ถ้าผ่าน: ' + passPath)
    : 'ผ่าน: ' + passPath)
    : steps.insufficient ? 'ยังไม่สร้างแผนจนมีข้อมูล'
      : steps.legacy ? 'แผนแบบเดิม: แตะดูรายละเอียด' : '';
  return <button type="button" className="chart-analysis-summary" data-bias={layer.bias}
    onClick={layer.openDetails} title="เปิดรายละเอียดแผน AI" aria-label={'สรุปแผน AI · ' + wait + (pass ? ' · ' + pass : '')}>
    <span className="chart-analysis-summary-wait">{wait}</span>
    {' '}
    {pass && <span className="chart-analysis-summary-pass">{pass}</span>}
  </button>;
}

export function ChartAnalysisBadge({layer, asOf, right}: {layer: ChartAnalysisLayer; asOf: number; right: number}) {
  const hasLines = Boolean(layer.desk ? layer.desk.lines.length
    : (layer.watchLevels?.length || layer.marks.length || layer.path.length));
  const toggleTitle = layer.desk
    ? layer.hidden ? 'แสดงโซนและแผนจากแท่งปิด' : 'ซ่อนโซนและแผนจากแท่งปิด'
    : layer.watchLevels
      ? layer.hidden ? 'แสดงแนวเฝ้ารอ' : 'ซ่อนแนวเฝ้ารอ'
      : layer.hidden ? 'แสดงแผน AI' : 'ซ่อนแผน AI';
  return <div className="chart-analysis-badge" data-bias={layer.bias} data-status={layer.desk?.status} style={{right}}>
    <button type="button" onClick={layer.openDetails} title="ดูรายละเอียดการวิเคราะห์"
      aria-label="ดูรายละเอียดการวิเคราะห์">AI · {biasLabels[layer.bias]} <time>{clock.format(asOf * 1000)}</time></button>
    {hasLines ? <button type="button"
      onClick={layer.toggle} aria-pressed={!layer.hidden} title={toggleTitle} aria-label={toggleTitle}>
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

// Diagram captions live in a fixed 200-unit-wide card. Split a long caption
// before its price and shrink it a little instead of letting it leave the card.
function diagramLabel(text: string, maxUnits: number) {
  let fontSize = 9;
  let rows = estimateTextWidth(text, fontSize) <= maxUnits ? [text] : splitGuidanceText(text);
  while (Math.max(...rows.map(row => estimateTextWidth(row, fontSize))) > maxUnits && fontSize > 7.5)
    fontSize = Math.round((fontSize - 0.5) * 10) / 10;
  return {rows, fontSize};
}

function ChartAnalysisMini({layer, width, height, rightInset, lastBarX, lastBarY}: {
  layer: ChartAnalysisLayer; width: number; height: number; rightInset: number;
  lastBarX?: number | null; lastBarY?: number | null;
}) {
  const invalidation = layer.marks.find(mark => mark.kind === 'invalidation');
  const hasTarget = layer.path.some(point => point.kind === 'target');
  const retest = layer.path.find(point => point.kind === 'retest');
  const hasZone = retest?.low !== undefined && retest.high !== undefined && retest.low < retest.high;
  // The card is a schematic and stays out of the price band: put it in the
  // upper-left corner instead of over the level lines that the guidance is
  // explaining on the right.
  const guidance = buildAnalysisGuidance({marks: layer.marks, path: layer.path,
    side: layer.steps.direction, triggerSide: layer.steps.triggerSide,
    timeframe: layer.steps.timeframe, pricePrecision: layer.pricePrecision});
  const cardBarX = guidance ? null : lastBarX;
  const diagram = buildMiniDiagram(layer.path, layer.pricePrecision);
  const boxW = Math.min(276, Math.max(180, width - rightInset - 80));
  const narrow = width < 500;
  if (diagram) {
    const innerW = boxW - 20;
    const scale = innerW / 200;
    const captions = diagram.labels.map(label => ({label,
      ...diagramLabel(label.text, label.kind === 'end' ? 168 : 110)}));
    const extra = captions.some(caption => caption.rows.length > 1) ? 10 * scale : 0;
    const diagramH = 82 * scale + extra;
    const boxH = 32 + diagramH + (invalidation ? 20 : 0) + 6;
    const {x: boxX, y: boxY} = placeMiniDiagram({width, height, rightInset, lastBarX: cardBarX,
      lastBarY: cardBarX === null ? null : lastBarY, boxW, boxH, narrow});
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
        {captions.map(({label, rows, fontSize}) => {
          const above = label.kind === 'confirm' ? diagram.side === 'long'
            : label.kind === 'retest' ? diagram.side === 'short' : diagram.side === 'long';
          const ys = rows.length === 1 ? [label.y] : above ? [label.y - 9, label.y] : [label.y, label.y + 9];
          return <g key={label.kind}>
            {rows.map((row, index) => <text key={index} x={Math.max(4, Math.min(196, label.x))}
              y={ys[index]} textAnchor={label.anchor}
              fill={label.kind === 'end' ? '#f3d082' : '#e8c15a'} fontSize={fontSize} fontWeight={650}
              paintOrder="stroke" stroke="#10151d" strokeWidth={3}>
              {row}
            </text>)}
          </g>;
        })}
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
  const {x: boxX, y: boxY} = placeMiniDiagram({width, height, rightInset, lastBarX: cardBarX,
    lastBarY: cardBarX === null ? null : lastBarY, boxW, boxH, narrow});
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
          {analysisPathPointText(point, layer.pricePrecision).slice(0, Math.max(12, Math.floor((boxW - 30) / 5.2)))}
        </text>
      </g>;
    })}
  </g>;
}

function axisPathGeometry(layer: ChartAnalysisLayer, width: number, rightInset: number,
  lastBarX: number | null) {
  if (analysisPathPresentation(layer.path) !== 'axis' || lastBarX === null ||
    !Number.isFinite(lastBarX)) return null;
  const rightLimit = Math.max(24, width - rightInset - 9);
  const start = lastBarX + 14;
  const available = rightLimit - start;
  const needed = Math.max(70, (layer.path.length - 0.7) * 34);
  if (available < needed) return null;
  const step = Math.min(available / Math.max(2, layer.path.length - 0.35), 72);
  const right = Math.min(rightLimit, Math.ceil(start + step * Math.max(2, layer.path.length - 0.35)));
  return {start, step, right, rightLimit};
}

type GuidanceRow = {text: string; fontSize: number; width: number; y: number; x0: number; x1: number};
type GuidanceBlock = {
  key: 'confirmation' | 'retest' | 'invalidation';
  color: string;
  anchorX: number;
  anchorY: number;
  side: 'left' | 'right';
  x: number;
  rows: GuidanceRow[];
};

// Short captions sit next to the level they explain. They never read prose
// from the model: every price here comes from a verified mark or path point.
// The card/arrow stays supplemental and the target keeps its real axis line.
function ChartAnalysisGuidance({layer, width, height, rightInset, lastBarX, yAt, xAt}: {
  layer: ChartAnalysisLayer; width: number; height: number; rightInset: number;
  lastBarX: number | null; yAt: (price: number) => number | null;
  xAt: (time: number) => number | null;
}) {
  if (layer.hidden || width < 110 || height < 90) return null;
  const guidance = buildAnalysisGuidance({marks: layer.marks, path: layer.path,
    side: layer.steps.direction, triggerSide: layer.steps.triggerSide,
    timeframe: layer.steps.timeframe, pricePrecision: layer.pricePrecision});
  if (!guidance) return null;
  const confirmation = layer.marks.find(mark => mark.kind === 'confirmation');
  const confirmationY = yAt(guidance.confirmation.price);
  if (confirmationY === null || !Number.isFinite(confirmationY) ||
    confirmationY < -20 || confirmationY > height + 20) return null;
  const barX = confirmation ? xAt(confirmation.time) : null;
  const lastX = lastBarX ?? width * 0.55;
  const anchorX = Math.max(10, Math.min(width - rightInset - 10,
    barX !== null && Number.isFinite(barX) ? barX : lastX));
  const compact = width < 600;
  const baseSize = compact ? 11.5 : 12.5;
  const rightLimit = width - rightInset - 8;
  const isPath = layer.path.length >= 2;
  const axis = isPath ? axisPathGeometry(layer, width, rightInset, lastBarX) : null;
  const retestIndex = layer.path.findIndex(point => point.kind === 'retest');
  const retestX = axis && retestIndex >= 0
    ? Math.min(axis.rightLimit, axis.start + axis.step * (retestIndex + 0.7)) : null;
  const retestY = guidance.retest.price !== undefined ? yAt(guidance.retest.price) : null;
  const retestLowY = guidance.retest.low !== undefined ? yAt(guidance.retest.low) : null;
  const retestAnchorY = retestLowY ?? (retestY === null ? null
    : guidance.retest.high !== undefined ? yAt(guidance.retest.high) : retestY);

  function makeBlock(key: GuidanceBlock['key'], texts: string[], x: number, y: number,
    preferLeft: boolean, color: string, forceBelow = false): GuidanceBlock {
    const wanted = Math.max(...texts.map(text => Math.max(...splitGuidanceText(text)
      .map(row => estimateTextWidth(row, baseSize)))));
    const roomRight = rightLimit - x - 8;
    const roomLeft = x - 16;
    let side: 'left' | 'right' = preferLeft ? 'left' : 'right';
    if ((side === 'right' ? roomRight : roomLeft) < Math.min(wanted, 96))
      side = side === 'right' ? 'left' : 'right';
    if ((side === 'right' ? roomRight : roomLeft) < 60) side = roomRight >= roomLeft ? 'right' : 'left';
    const available = Math.max(64, side === 'right' ? roomRight : roomLeft);
    const rows: GuidanceRow[] = texts.flatMap(text => {
      const fit = fitGuidanceText(text, available, baseSize);
      return fit.rows.map(row => ({text: row, fontSize: fit.fontSize,
        width: estimateTextWidth(row, fit.fontSize), y: 0, x0: 0, x1: 0}));
    });
    const widest = Math.max(...rows.map(row => row.width));
    const gap = Math.max(compact ? 19 : 20, Math.max(...rows.map(row => row.fontSize)) + 4);
    const firstTop = y - 7 - (rows.length - 1) * gap;
    const belowBottom = y + 15 + (rows.length - 1) * gap;
    if ((forceBelow && belowBottom < height - 4) || (!forceBelow && firstTop < 9))
      rows.forEach((row, index) => { row.y = y + 15 + index * gap; });
    else rows.forEach((row, index) => { row.y = y - 7 - (rows.length - 1 - index) * gap; });
    const startX = side === 'right'
      ? Math.max(8, Math.min(x + 8, rightLimit - widest))
      : Math.max(8 + widest, Math.min(rightLimit, x - 8));
    for (const row of rows) {
      row.x0 = side === 'right' ? startX : startX - row.width;
      row.x1 = row.x0 + row.width;
    }
    return {key, color, anchorX: x, anchorY: y, side, x: startX, rows};
  }

  const blocks: GuidanceBlock[] = [];
  const attachedRetest = guidance.retest.price === undefined ||
    retestY === null || !Number.isFinite(retestY);
  const confirmTexts = [guidance.confirmation.text];
  if (attachedRetest) confirmTexts.push(/^ถ้าผ่าน/.test(guidance.retest.text)
    ? guidance.retest.text : 'ถ้าผ่าน: ' + guidance.retest.text);
  blocks.push(makeBlock('confirmation', confirmTexts, anchorX, confirmationY,
    true, '#f2f5f8'));
  if (!attachedRetest && retestY !== null && retestAnchorY !== null && Number.isFinite(retestY) &&
    Number.isFinite(retestAnchorY) && retestAnchorY > -20 && retestAnchorY < height + 20) {
    blocks.push(makeBlock('retest', [guidance.retest.text], retestX ?? anchorX, retestAnchorY,
      false, '#f2f5f8', retestLowY !== null));
  }
  if (guidance.invalidation) {
    const invalidationY = yAt(guidance.invalidation.price);
    if (invalidationY !== null && Number.isFinite(invalidationY) &&
      invalidationY > -20 && invalidationY < height + 20)
      blocks.push(makeBlock('invalidation', [guidance.invalidation.text], anchorX,
        invalidationY, width < 600, '#ffa8af'));
  }

  const allRows = blocks.flatMap(block => block.rows).sort((a, b) => a.y - b.y);
  const gap = compact ? 19 : 20;
  // Only rows that share horizontal space need a vertical gap. Labels on
  // opposite sides of the same bar may stay level with their real lines.
  for (let index = 0; index < allRows.length; index += 1) {
    const row = allRows[index];
    for (let prior = 0; prior < index; prior += 1) {
      const other = allRows[prior];
      if (row.x0 < other.x1 - 2 && row.x1 > other.x0 + 2)
        row.y = Math.max(row.y, other.y + gap);
    }
  }
  const overflow = Math.max(0, (allRows.at(-1)?.y ?? 0) - (height - 5));
  if (overflow) for (const row of allRows) row.y -= overflow;
  const under = Math.max(0, 9 - (allRows[0]?.y ?? 9));
  if (under) for (const row of allRows) row.y += under;

  return <g className="chart-analysis-guidance" data-analysis-guidance="true"
    pointerEvents="none" aria-label="คำอธิบายแผน AI บนกราฟ">
    {blocks.map(block => {
      const leaderRow = block.rows.reduce((best, row) =>
        Math.abs(row.y - block.anchorY) < Math.abs(best.y - block.anchorY) ? row : best, block.rows[0]);
      const leaderY = leaderRow.y - 10;
      return <g key={block.key} data-guidance={block.key}>
        {block.rows.map((row, index) => {
          const xStart = block.side === 'right' ? block.x - 5 : block.x - row.width - 5;
          const overBars = xStart < lastX - 1 && xStart + row.width + 10 > 0;
          return <g key={index}>
            {overBars && <rect data-analysis-guidance-bg="true" x={xStart} y={row.y - 11}
              width={row.width + 10} height={gap + 1} rx={3} fill="#0b111ad9"/>}
            <text data-guidance={block.key} data-guidance-row={index} x={block.x} y={row.y}
              textAnchor={block.side === 'right' ? 'start' : 'end'} fill={block.color}
              fontSize={row.fontSize} fontWeight={700}
              paintOrder="stroke" stroke="#0d141e" strokeWidth={4} strokeLinejoin="round">
              {row.text}
            </text>
          </g>;
        })}
        {Math.abs(leaderRow.y - 10 - block.anchorY) > 3 &&
          <line data-guidance-leader={block.key} x1={block.anchorX} x2={block.anchorX}
            y1={block.anchorY} y2={leaderY} stroke={block.color} strokeOpacity={0.5}
            strokeDasharray="2 3"/>}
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
  const layout = axisPathGeometry(layer, width, rightInset, lastBarX);
  // Never slide the route back over the bars. When the right side is narrow,
  // draw the same verified sequence as a compact card inside the chart.
  if (!layout) return <ChartAnalysisMini layer={layer} width={width} height={height}
    rightInset={rightInset} lastBarX={lastBarX} lastBarY={lastBarY}/>;
  const {start, step, right} = layout;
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
  // The short guidance already explains confirmation, retest and invalidation
  // at their own levels. Keep only the target label here so the route reading
  // is not duplicated into a stack of right-edge captions.
  const guidance = buildAnalysisGuidance({marks: layer.marks, path: layer.path,
    side: layer.steps.direction, triggerSide: layer.steps.triggerSide,
    timeframe: layer.steps.timeframe, pricePrecision: layer.pricePrecision});
  const labels = points.filter(point => !guidance || point.kind === 'target').map(point => {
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
  if (invalidation && invalidationY !== null && !guidance?.invalidation) labels.push({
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
  const targetX = layout.rightLimit - 4;
  const routeTop = Math.max(14, Math.min(...points.map(point => point.y)) - 18);
  return <g className="chart-analysis-path" data-analysis-path="true" pointerEvents="none" aria-label="เส้นทางสมมติจากการวิเคราะห์ AI">
    {points.filter(point => point.kind === 'target').map((point, index) => <line key={'level-' + index}
      x1={point.x} x2={layout.rightLimit} y1={point.y} y2={point.y}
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
    <text x={start + 6} y={routeTop} textAnchor="start"
      fill="#e8c15a" fontSize={10} fontWeight={650} paintOrder="stroke" stroke="#10151d" strokeWidth={3}>เส้นทางสมมติ</text>
    {labels.map((label, index) => {
      const point = label.point as {x?: number; y?: number};
      const pointX = point.x ?? 0;
      const pointY = point.y ?? label.y;
      const endX = label.point.kind === 'target' ? targetX : labelX;
      return <g key={'path-label-' + index}>
        {label.color === '#e8c15a' && Math.abs(label.y - pointY) > 11 &&
          <line x1={pointX} x2={pointX} y1={pointY} y2={label.y} stroke="#e8c15a" strokeOpacity={0.4}/>}
        <text x={endX} y={label.y} textAnchor="end" fill={label.color} fontSize={10}
          paintOrder="stroke" stroke="#10151d" strokeWidth={3}>{label.text}</text>
      </g>;
    })}
  </g>;
}

const deskLineStyle: Record<DeskChartLine['kind'], {stroke: string; dash?: string; width: number}> = {
  watch: {stroke: '#e5c688', dash: '6 4', width: 1.4},
  barrier: {stroke: '#7fd4c8', dash: '2 4', width: 1.2},
  frame: {stroke: '#d6b36a', dash: '3 4', width: 1.2},
  target: {stroke: '#7fd4c8', dash: '5 4', width: 1.4},
  stop: {stroke: '#ff9aa2', dash: '5 4', width: 1.4},
  'entry-zone': {stroke: '#86b9ff', dash: '4 3', width: 1.1},
  reference: {stroke: '#94a3b8', dash: '1 4', width: 1},
};

function deskLineColor(line: DeskChartLine) {
  if (line.kind === 'watch') return line.tone === 'long' ? '#86d8c4' : line.tone === 'short' ? '#ffa8af' : '#e5c688';
  return deskLineStyle[line.kind].stroke;
}

function ChartDeskMarks({desk, width, height, rightInset, yAt}: {
  desk: DeskChartOverlay; width: number; height: number; rightInset: number; yAt: (price: number) => number | null;
}) {
  const right = Math.max(40, width - rightInset - 6);
  const placed: {line: DeskChartLine; top: number; bottom: number; zone: boolean}[] = [];
  for (const line of desk.lines) {
    const yHigh = yAt(line.high), yLow = yAt(line.low);
    if (yHigh === null || yLow === null) continue;
    const top = Math.min(yHigh, yLow), bottom = Math.max(yHigh, yLow);
    if (bottom < 0 || top > height) continue;
    placed.push({line, top, bottom, zone: line.high > line.low});
  }
  placed.sort((a, b) => a.top - b.top);
  let lastLabelY = -Infinity;
  const labels = placed.map(({line, top, bottom, zone}) => {
    const desired = top - (zone ? 3 : 4);
    const labelY = Math.max(10, desired, lastLabelY + 11);
    lastLabelY = labelY;
    return {line, labelY: Math.min(height - 2, labelY)};
  });
  return <g className="chart-desk-overlay" aria-label="โซนและแผนจากแท่งปิด (ปุ่มวิเศษ)" pointerEvents="none"
    data-desk-overlay-status={desk.status} data-desk-overlay-time={desk.referenceAt} data-desk-overlay-expired={desk.expired ? 'true' : undefined}>
    {placed.map(({line, top, bottom, zone}, index) => {
      const style = deskLineStyle[line.kind];
      const color = deskLineColor(line);
      if (zone) {
        const y = Math.max(0, top), end = Math.min(height, bottom);
        return <rect key={'desk-line-' + index} data-chart-desk-line={line.kind} data-low={line.low} data-high={line.high}
          data-tone={line.tone} x={8} y={y} width={Math.max(8, right - 8)} height={Math.max(1, end - y)}
          fill={color} fillOpacity={0.14} stroke={color} strokeOpacity={0.8} strokeWidth={style.width} strokeDasharray={style.dash}/>;
      }
      return <line key={'desk-line-' + index} data-chart-desk-line={line.kind} data-low={line.low} data-high={line.high}
        data-tone={line.tone} x1={8} x2={right} y1={top} y2={top} stroke={color}
        strokeOpacity={line.kind === 'reference' ? 0.62 : 0.9} strokeWidth={style.width} strokeDasharray={style.dash}/>;
    })}
    {labels.map(({line, labelY}, index) => {
      const reference = line.kind === 'reference';
      return <text key={'desk-label-' + index} data-chart-desk-label={line.kind} data-low={line.low} data-high={line.high}
        x={10} y={labelY} fill={deskLineColor(line)} fontSize={reference ? 9.5 : 10.5} fontWeight={reference ? 500 : 650}
        paintOrder="stroke" stroke="#10151d" strokeWidth={3}>{line.label}</text>;
    })}
  </g>;
}

export function ChartAnalysisMarks({layer, width, height, rightInset, lastBarX, lastBarY, xAt, yAt}: {
  layer: ChartAnalysisLayer; width: number; height: number; rightInset: number; lastBarX?: number | null;
  lastBarY?: number | null;
  xAt: (time: number) => number | null; yAt: (price: number) => number | null;
}) {
  if (layer.hidden || width < 110 || height < 90) return null;
  if (layer.desk) return <ChartDeskMarks desk={layer.desk} width={width} height={height} rightInset={rightInset} yAt={yAt}/>;
  if (layer.watchLevels) return <g aria-label="แนวเฝ้ารอจากแท่งปิด" pointerEvents="none">
    {layer.watchLevels.map(level => {
      const y = yAt(level.price);
      if (y === null || y < 0 || y > height) return null;
      const label = (level.side === 'upper' ? 'บน ' : 'ล่าง ') + level.price.toFixed(layer.pricePrecision);
      const labelY = Math.max(10, Math.min(height - 3, y + (level.side === 'upper' ? -4 : 12)));
      return <g key={level.side} data-chart-watch-level={level.side} data-price={level.price}
        data-source-ref={level.sourceRef}>
        <line x1={8} x2={74} y1={y} y2={y} stroke="#e5c688" strokeWidth={1} strokeDasharray="3 3"/>
        <text x={8} y={labelY} fill="#e5c688" fontSize={10} paintOrder="stroke" stroke="#10151d" strokeWidth={3}>{label}</text>
      </g>;
    })}
  </g>;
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
  const guidance = buildAnalysisGuidance({marks: layer.marks, path: layer.path,
    side: layer.steps.direction, triggerSide: layer.steps.triggerSide,
    timeframe: layer.steps.timeframe, pricePrecision: layer.pricePrecision});
  // The verified path already carries the confirmation/retest labels and the
  // invalidation; the guidance carries them when no route exists. Hiding the
  // duplicate marker labels keeps the right edge readable.
  const pathShown = !layer.hidden && layer.path.length >= 2;
  const labelsShown = showLabels && !pathShown && !guidance;
  let lastLabelY = 0;
  const positioned = visible.map((mark, index) => {
    const labelY = Math.max(lastLabelY + 25, Math.min(mark.y, height - 13 - (visible.length - index - 1) * 25));
    lastLabelY = labelY;
    return {...mark, labelY};
  });

  return <g aria-label="เส้นและโซนจากการวิเคราะห์ AI">
    <ChartAnalysisPath layer={layer} width={width} height={height} rightInset={rightInset} lastBarX={lastBarX ?? null} lastBarY={lastBarY ?? null} xAt={xAt} yAt={yAt}/>
    <ChartAnalysisGuidance layer={layer} width={width} height={height} rightInset={rightInset}
      lastBarX={lastBarX ?? null} yAt={yAt} xAt={xAt}/>
    {positioned.map((mark, index) => {
      const role = roles[mark.kind];
      const from = Math.min(mark.x, labelX);
      const zone = mark.low < mark.high;
      const sameLevel = positioned.slice(0, index).some(prior => prior.low === mark.low && prior.high === mark.high && prior.x === mark.x);
      return <g key={mark.kind} data-mark={mark.kind}>
        {!sameLevel && (zone
          ? <rect x={from} y={Math.max(0, mark.top)} width={width - from} height={Math.max(1, Math.min(height, mark.bottom) - Math.max(0, mark.top))}
            fill={role.color} fillOpacity={0.16} stroke={role.color} strokeOpacity={0.68} strokeDasharray="5 4"/>
          : <line x1={from} x2={width} y1={mark.y} y2={mark.y} stroke={role.color} strokeWidth={1.5} strokeDasharray="6 5"/>)}
        {!sameLevel && <circle cx={mark.x} cy={mark.y} r={3} fill={role.color}/>}
        {mark.labelY !== mark.y && <line x1={labelX} x2={labelX} y1={mark.y} y2={mark.labelY}
          stroke={role.color} strokeOpacity={0.75}/>}
      </g>;
    })}
    {labelsShown && positioned.map(mark => {
      const role = roles[mark.kind];
      const zone = mark.low < mark.high;
      const value = zone ? prices.format(mark.low) + '–' + prices.format(mark.high) : prices.format(mark.low);
      const verb = mark.kind === 'confirmation'
        ? layer.steps.triggerSide === 'above' ? 'รอปิดเหนือ' : layer.steps.triggerSide === 'below' ? 'รอปิดใต้' : 'รอยืนยัน'
        : mark.kind === 'invalidation' ? 'เลิกถ้า' : zone ? role.label : 'เฝ้ารอ';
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
