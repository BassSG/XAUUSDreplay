import type {DeskHistoryOverlayData, DeskHistoryPinData} from '../lib/desk-history';
import type {DeskChartLine} from '../lib/desk-watch-brief';

const clock = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const statusColor: Record<string, string> = {
  PASS: '#86efac', WAIT: '#f3d082', REJECT: '#ffa8af', 'NO-TRADE': '#cbd5e1',
};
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

/** Numbered pins bound to saved bar times. Repeated clicks on one bar stack instead of replacing one another. */
export function ChartHistoryPins({pins, selectedId, width, height, rightInset, xAt, onSelect}: {
  pins: readonly DeskHistoryPinData[];
  selectedId?: string | null;
  width: number; height: number; rightInset: number;
  xAt: (time: number) => number | null;
  onSelect?: (id: string) => void;
}) {
  if (!pins.length || width < 120) return null;
  const compact = width < 520;
  const badgeW = compact ? 68 : 80;
  const badgeH = 20;
  const leftLimit = 4;
  const right = Math.max(leftLimit + badgeW, width - rightInset - 4);
  // Sit below the top badge / mobile error toast so reference pins stay visible.
  const baseY = compact ? 50 : 32;
  const laneEnds: number[] = [];
  const candidates = [...pins].map(pin => {
    const rawX = xAt(pin.anchorTime);
    return rawX !== null && Number.isFinite(rawX) && rawX >= 0 && rawX <= width
      ? {pin, rawX, badgeX: Math.max(leftLimit, Math.min(rawX - badgeW / 2, right - badgeW))} : null;
  }).filter(Boolean) as {pin: DeskHistoryPinData; rawX: number; badgeX: number}[];
  candidates.sort((left, right) => left.rawX - right.rawX || left.pin.ordinal - right.pin.ordinal);
  const placed: {pin: DeskHistoryPinData; rawX: number; badgeX: number; badgeY: number; row: number}[] = [];
  for (const candidate of candidates) {
    // Lanes prevent badges on the same bar or nearby bars from hiding each other.
    let row = laneEnds.findIndex(end => end + 4 <= candidate.badgeX);
    if (row < 0) { row = laneEnds.length; laneEnds.push(0); }
    laneEnds[row] = candidate.badgeX + badgeW;
    const badgeY = baseY + row * (badgeH + 4);
    if (badgeY + badgeH > Math.max(40, height - 4)) continue;
    placed.push({...candidate, badgeY, row});
  }
  return <g className="chart-history-pins" data-history-pins>
    {placed.map(({pin, rawX, badgeX, badgeY, row}) => {
      const color = statusColor[pin.status] ?? '#f3d082';
      const selected = pin.id === selectedId;
      const fullLabel = '#' + pin.ordinal + ' ' + pin.status + ' ' + clock.format(pin.anchorTime * 1000);
      const badgeLabel = '#' + pin.ordinal + ' ' + pin.status;
      const centerX = badgeX + badgeW / 2;
      const stemX = Math.max(6, Math.min(width - rightInset - 6, rawX));
      return <g key={pin.id} data-history-pin data-history-pin-id={pin.id} data-history-status={pin.status}
        data-history-ordinal={pin.ordinal} data-anchor-time={pin.anchorTime}
        data-anchor-x={rawX.toFixed(1)} data-pin-row={row} data-history-selected={selected ? 'true' : undefined}
        role="button" tabIndex={0} aria-label={'เปิดประวัติปุ่มวิเศษ ' + fullLabel}
        style={{cursor: 'pointer', pointerEvents: 'all'}}
        onClick={event => {event.stopPropagation(); onSelect?.(pin.id);}}
        onPointerDown={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault(); event.stopPropagation(); onSelect?.(pin.id);
          }
        }}>
        <title>{fullLabel + ' · เปิดผลเดิม'}</title>
        <line x1={stemX} x2={stemX} y1={badgeY + badgeH} y2={badgeY + badgeH + 15}
          stroke={color} strokeOpacity={selected ? 0.95 : 0.65} strokeWidth={selected ? 2 : 1.2} strokeDasharray="2 3"/>
        {Math.abs(centerX - stemX) > 1 && <line x1={centerX} x2={stemX} y1={badgeY + badgeH} y2={badgeY + badgeH}
          stroke={color} strokeOpacity={0.55} strokeWidth={1}/>}
        <circle cx={stemX} cy={badgeY + badgeH + 16} r={selected ? 3.2 : 2.3} fill={color}/>
        <rect x={badgeX} y={badgeY} width={badgeW} height={badgeH} rx={5}
          fill={selected ? '#203047f2' : '#101924f2'} stroke={color}
          strokeWidth={selected ? 2 : 1.2} strokeOpacity={selected ? 1 : 0.82}/>
        <text x={centerX} y={badgeY + badgeH / 2 + 0.5} textAnchor="middle" dominantBaseline="central"
          fill={color} fontSize={compact ? 9.5 : 10.5} fontWeight={700} style={{pointerEvents: 'none'}}>{badgeLabel}</text>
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
      {'ประวัติ ณ ตอนกด · ' + overlay.status + ' · ' + clock.format(overlay.anchorTime * 1000) + ' ICT'}
    </text>
  </g>;
}
