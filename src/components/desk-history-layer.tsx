import {deskHistoryStatusText, type DeskHistoryOverlayData, type DeskHistoryPinData} from '../lib/desk-history';
import {groupHistoryPins} from '../lib/history-pin-groups';
import type {DeskChartLine} from '../lib/desk-watch-brief';

const clock = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const statusColor: Record<string, string> = {
  PASS: '#86efac', WAIT: '#f3d082', REJECT: '#ffa8af', 'NO-TRADE': '#cbd5e1', PRACTICE: '#a8b3c2',
};
/** Outline of a badge that stands for presses with different statuses, so no single status colours it. */
const mixedColor = '#94a3b8';
const lineStyle: Record<DeskChartLine['kind'], {stroke: string; dash?: string}> = {
  watch: {stroke: '#e5c688', dash: '6 4'},
  barrier: {stroke: '#7fd4c8', dash: '2 4'},
  frame: {stroke: '#d6b36a', dash: '3 4'},
  target: {stroke: '#7fd4c8', dash: '5 4'},
  stop: {stroke: '#ff9aa2', dash: '5 4'},
  'entry-zone': {stroke: '#86b9ff', dash: '4 3'},
  reference: {stroke: '#94a3b8', dash: '1 4'},
};
function lineColor(line: DeskChartLine) {
  if (line.kind === 'watch') return line.tone === 'long' ? '#86d8c4' : line.tone === 'short' ? '#ffa8af' : '#e5c688';
  return lineStyle[line.kind].stroke;
}

/**
 * Numbered pins bound to saved bar times, in one row: presses on one bar or close
 * enough to collide share a badge. A shared badge names every status behind it and opens the
 * list of its own presses; every press also stays listed in the history panel.
 */
export function ChartHistoryPins({pins, selectedId, width, height, rightInset, keepClear, xAt, onSelect}: {
  pins: readonly DeskHistoryPinData[];
  selectedId?: string | null;
  width: number; height: number; rightInset: number;
  /** How far the controls at the top left of the chart reach, in chart pixels. */
  keepClear?: {right: number; bottom: number} | null;
  xAt: (time: number) => number | null;
  /** Every press behind the badge, newest first. */
  onSelect?: (ids: string[]) => void;
}) {
  if (!pins.length || width < 120) return null;
  const compact = width < 520;
  const badgeH = 20;
  // The row sits in the chart's top margin, above the candles. Compact screens start lower,
  // under the top badge and the mobile error toast.
  const rowY = compact ? 50 : 32;
  // Controls that reach the row keep the badges to their right. The row never moves down onto the
  // candles: in a small chart it moves up beside the controls, where the top margin is still free.
  const covered = keepClear && keepClear.bottom > rowY ? keepClear : null;
  const badgeY = covered && compact ? 8 : rowY;
  if (badgeY + badgeH > Math.max(40, height - 4)) return null;
  const points = pins.flatMap(pin => {
    const x = xAt(pin.anchorTime);
    return x !== null && Number.isFinite(x) && x >= 0 && x <= width ? [{pin, x}] : [];
  });
  const left = covered ? covered.right + 4 : 4;
  const groups = groupHistoryPins(points, {compact, left, right: width - rightInset - 4, selectedId});
  return <g className="chart-history-pins" data-history-pins>
    {groups.map(({latest, anchor, anchorX, ids, count, tally, label, selected, badgeX, badgeW}) => {
      const color = tally.length > 1 ? mixedColor : statusColor[latest.status] ?? '#f3d082';
      const fullLabel = '#' + latest.ordinal + ' ' + deskHistoryStatusText(latest.status) + ' ' + clock.format(latest.anchorTime * 1000);
      const statuses = tally.map(item => deskHistoryStatusText(item.status) + ' ' + item.count).join(' · ');
      const groupLabel = count + ' ครั้ง · ' + statuses + ' · ล่าสุด ' + fullLabel;
      const centerX = badgeX + badgeW / 2;
      const stemX = Math.max(6, Math.min(width - rightInset - 6, anchorX));
      // A bar beside its badge gets a connector below the row, clear of neighbours and of the corner controls.
      const elbowY = covered && stemX < covered.right ? covered.bottom + 3
        : badgeY + badgeH + (Math.abs(centerX - stemX) > badgeW / 2 ? 4 : 0);
      const dotY = Math.max(badgeY + badgeH + (badgeY < rowY ? 8 : 16), elbowY + 5);
      return <g key={latest.id} data-history-pin data-history-pin-id={latest.id} data-history-status={latest.status}
        data-history-ordinal={latest.ordinal} data-history-count={count} data-history-tally={statuses} data-anchor-time={anchor.anchorTime}
        data-anchor-x={anchorX.toFixed(1)} data-pin-row={0} data-history-selected={selected ? 'true' : undefined}
        role="button" tabIndex={0}
        aria-label={count > 1 ? 'เปิดรายการประวัติปุ่มวิเศษ ' + groupLabel : 'เปิดประวัติปุ่มวิเศษ ' + fullLabel}
        style={{cursor: 'pointer', pointerEvents: 'all'}}
        onClick={event => {event.stopPropagation(); onSelect?.(ids);}}
        onPointerDown={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault(); event.stopPropagation(); onSelect?.(ids);
          }
        }}>
        <title>{count > 1 ? groupLabel + ' · กดเพื่อเลือกดูทีละครั้ง' : fullLabel + ' · เปิดผลเดิม'}</title>
        <line x1={stemX} x2={stemX} y1={elbowY} y2={dotY - 1}
          stroke={color} strokeOpacity={selected ? 0.95 : 0.65} strokeWidth={selected ? 2 : 1.2} strokeDasharray="2 3"/>
        {Math.abs(centerX - stemX) > 1 && <path d={'M' + centerX + ' ' + (badgeY + badgeH) + 'V' + elbowY + 'H' + stemX}
          fill="none" stroke={color} strokeOpacity={0.55} strokeWidth={1}/>}
        <circle cx={stemX} cy={dotY} r={selected ? 3.2 : 2.3} fill={color}/>
        <rect x={badgeX} y={badgeY} width={badgeW} height={badgeH} rx={5}
          fill={selected ? '#203047f2' : '#101924f2'} stroke={color}
          strokeWidth={selected ? 2 : 1.2} strokeOpacity={selected ? 1 : 0.82}/>
        <text x={centerX} y={badgeY + badgeH / 2 + 0.5} textAnchor="middle" dominantBaseline="central"
          fill="#e2e8f0" fontSize={compact ? 9.5 : 10.5} fontWeight={700} style={{pointerEvents: 'none'}}>
          {label.map((part, index) => <tspan key={index} fill={part.status && statusColor[part.status]}>{part.text}</tspan>)}</text>
      </g>;
    })}
  </g>;
}

/** Read-only snapshot lines behind the history detail dialog; never mixed into the live plan layer. */
export function ChartHistoryOverlayMarks({overlay, width, height, rightInset, yAt}: {
  overlay: DeskHistoryOverlayData;
  width: number; height: number; rightInset: number;
  yAt: (price: number) => number | null;
}) {
  const right = Math.max(40, width - rightInset - 6);
  const placed: {line: DeskChartLine; top: number; bottom: number; zone: boolean}[] = [];
  for (const line of overlay.lines) {
    const high = yAt(line.high), low = yAt(line.low);
    if (high === null || low === null) continue;
    const top = Math.min(high, low), bottom = Math.max(high, low);
    if (bottom < 0 || top > height) continue;
    placed.push({line, top, bottom, zone: line.high > line.low});
  }
  placed.sort((left, right) => left.top - right.top);
  let lastLabelY = -Infinity;
  const labels = placed.map(({line, top, zone}) => {
    const desired = top - (zone ? 3 : 4);
    const labelY = Math.max(10, desired, lastLabelY + 11);
    lastLabelY = labelY;
    return {line, labelY: Math.min(height - 2, labelY)};
  });
  return <g className="chart-history-overlay" data-history-overlay data-history-overlay-id={overlay.id}
    data-history-overlay-status={overlay.status} data-history-overlay-anchor={overlay.anchorTime}
    pointerEvents="none" aria-label="เส้นและระดับจากประวัติ ปุ่มวิเศษ ณ ตอนกด">
    <title>{'ประวัติ ณ ตอนกด · ' + overlay.title}</title>
    {placed.map(({line, top, bottom, zone}, index) => {
      const color = lineColor(line);
      const style = lineStyle[line.kind];
      if (zone) {
        const y = Math.max(0, top), end = Math.min(height, bottom);
        return <rect key={'history-zone-' + index} data-history-overlay-line={line.kind}
          data-low={line.low} data-high={line.high}
          x={8} y={y} width={Math.max(8, right - 8)} height={Math.max(1, end - y)}
          fill={color} fillOpacity={0.08} stroke={color} strokeOpacity={0.55}
          strokeDasharray={style.dash} strokeWidth={1.1}/>;
      }
      return <line key={'history-line-' + index} data-history-overlay-line={line.kind}
        data-low={line.low} data-high={line.high}
        x1={8} x2={right} y1={top} y2={top} stroke={color} strokeOpacity={0.68}
        strokeDasharray={style.dash} strokeWidth={1.15}/>;
    })}
    {labels.map(({line, labelY}, index) => <text key={'history-label-' + index}
      data-history-overlay-label={line.kind} x={10} y={labelY} fill={lineColor(line)} fontSize={9.5} fontWeight={600}
      paintOrder="stroke" stroke="#10151d" strokeWidth={3}>{'ประวัติ · ' + line.label}</text>)}
    <text x={right} y={Math.max(14, height - 6)} textAnchor="end" fill="#cbd5e1" fontSize={9.5} fontWeight={600}
      paintOrder="stroke" stroke="#10151d" strokeWidth={3}>
      {'ประวัติ ณ ตอนกด · ' + deskHistoryStatusText(overlay.status) + ' · ' + clock.format(overlay.anchorTime * 1000) + ' ICT'}
    </text>
  </g>;
}
