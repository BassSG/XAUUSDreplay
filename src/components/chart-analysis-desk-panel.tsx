import {analysisPeriodWindow, type ChartAnalysis, type ChartAnalysisResult, type DeskPlan} from '../lib/chart-analysis';
import {chartDeskSections, deskExecutionSections} from '../lib/chart-analysis-desk';
import {chartDeskChecklist, chartDeskExecutionWait, chartDeskLevels} from '../lib/desk-chart-levels';

const date = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short',
});
const number = new Intl.NumberFormat('th-TH');
const labels: Record<number, string> = {604800: 'W1', 86400: 'D1', 14400: 'H4', 3600: 'H1', 900: 'M15', 300: 'M5', 60: 'M1'};
const biasLabel = {long: 'ให้น้ำหนักขึ้น', short: 'ให้น้ำหนักลง', wait: 'รอดู'};

// Chart-only report sections are shared with the Worker prompt.

function planBlock(plan: DeskPlan | undefined, precision: number) {
  if (!plan) return <p className="muted">ยังไม่มี Entry / SL / TP1 ที่ตรวจจากกราฟได้ จึงยังคำนวณ RR ไม่ได้</p>;
  return <div className="desk-plan-metrics">
    <p><strong>{plan.direction === 'long' ? 'Long' : 'Short'}</strong>
      {' · Entry ' + plan.entry.toFixed(precision) + ' · SL ' + plan.stop.toFixed(precision) +
        ' · TP1 ' + plan.target.toFixed(precision)}</p>
    <p>Gross RR {plan.grossR.toFixed(2)} · Net RR <strong className={plan.pass ? 'positive' : 'negative'}>
      {plan.netR === undefined ? 'ยังคำนวณไม่ได้' : (plan.netQuality === 'simulated' ? 'จำลอง ' : '') + plan.netR.toFixed(2)}</strong>
      {plan.cost !== undefined ? ' · ต้นทุน ' + plan.cost.toFixed(2) + ' USD/oz' : ''}</p>
    <p className={plan.pass ? 'positive' : 'negative'}>{plan.pass ? 'ผ่านเกณฑ์ Net RR ≥ 1.10'
      : plan.netQuality === 'verified' && plan.netR !== undefined ? 'ไม่ผ่านเกณฑ์ Net RR 1.10'
        : plan.netQuality === 'simulated' ? 'ยังไม่ยืนยันต้นทุนจริง · WAIT' : 'รอ Bid/Ask และต้นทุนจริง · WAIT'}</p>
    {plan.notes.map(note => <p key={note} className="muted">{note}</p>)}
  </div>;
}

export function DeskAnalysisReport({chart, answer}: {chart: ChartAnalysis; answer: ChartAnalysisResult}) {
  const coverage = [{timeframeSeconds: chart.timeframeSeconds, history: chart.history}, ...(chart.contextFrames ?? [])]
    .sort((a, b) => b.timeframeSeconds - a.timeframeSeconds);
  const levels = chartDeskLevels(chart);
  const sessions = levels.sessions;
  const executionWait = chartDeskExecutionWait(chart, answer.deskPlan, answer.blocked);
  const checks = chartDeskChecklist(chart, answer.deskPlan);
  const precision = chart.pricePrecision ?? 2;

  function fallback(id: string) {
    if (id === '01') return answer.reason;
    if (id === '03') return answer.overview;
    if (id === '04') return 'แท่งปิด ' + chart.bars.length + ' แท่ง · TF ' + (labels[chart.timeframeSeconds] ?? chart.timeframeSeconds + 's');
    if (id === '05') return chart.indicators.length
      ? 'อินดิเคเตอร์ที่ส่งจริง: ' + chart.indicators.map(indicator => indicator.name).join(' · ')
      : 'ใช้โครงสร้างราคาจากแท่งปิด Eightcap';
    if (id === '10') return levels.dailySr?.summary;
    if (id === '11') return levels.carryOver?.summary;
    if (id === '12') return [answer.action, answer.trigger].filter(Boolean).join(' · ');
    if (id === '13') return answer.watch;
    if (id === '15') return answer.invalidation;
    if (id === '16') return [answer.onConfirm, answer.onFail].filter(Boolean).join(' · ');
    if (id === '19') return answer.onFail;
    if (id === '20') return answer.bias === 'wait' ? 'WAIT · รอเงื่อนไขยืนยันจากแท่งปิด'
      : 'Bias ' + biasLabel[answer.bias] + (executionWait ? ' · WAIT · ' + executionWait : '');
    return undefined;
  }

  return <section className="chart-analysis-desk-report">
    <h3>รายงานจากกราฟ XAU/USD</h3>
    <p className="muted">แท่งปิด Eightcap MT5 · TF {labels[chart.timeframeSeconds] ?? chart.timeframeSeconds + 's'}
      {chart.source && chart.source !== 'Eightcap MT5' ? ' · ' + chart.source : ''}</p>
    <ul className="chart-analysis-desk-list">
      {coverage.map(({timeframeSeconds, history}) => {
        if (!history) return null;
        const close = analysisPeriodWindow(history.blocks.at(-1)!.lastTime, timeframeSeconds, chart.calendar ?? 'eightcap').close;
        return <li key={timeframeSeconds}><strong>{labels[timeframeSeconds] ?? timeframeSeconds + 's'}</strong>
          {' · ' + number.format(history.barCount) + ' แท่ง · ' +
            date.format(history.blocks[0].firstTime * 1000) + ' ถึง ' + date.format(history.blocks.at(-1)!.lastTime * 1000)}
          {close && <small>{' · ปิดล่าสุด ' + date.format(close * 1000)}</small>}
        </li>;
      })}
    </ul>
    <dl className="chart-analysis-plan">
      <div><dt>Strategic · ภาพใหญ่</dt><dd>{answer.strategicBias ? biasLabel[answer.strategicBias] : 'ยังไม่สรุป'}</dd></div>
      <div><dt>Tactical · ระหว่างวัน</dt><dd>{answer.tacticalBias ? biasLabel[answer.tacticalBias] : 'ยังไม่สรุป'}</dd></div>
      <div><dt>Execution · การเข้า</dt><dd>{executionWait ? 'WAIT · ' + executionWait : 'รอตรวจเงื่อนไขและความเสี่ยงก่อนเข้า'}</dd></div>
    </dl>
    <div className="chart-analysis-desk-sections">
      {chartDeskSections.map(([id, label], index) => {
        const display = String(index + 1).padStart(2, '0');
        const modelText = executionWait && deskExecutionSections.has(id) ? executionWait : answer.deskSections?.[id];
        const computed = id === '10' ? levels.dailySr?.summary : id === '11' ? levels.carryOver?.summary : undefined;
        return <details key={id}>
          <summary>{display} · {label}</summary>
          {id === '14' ? planBlock(answer.deskPlan, precision)
            : id === '18' ? <ul className="chart-analysis-desk-list">
              {checks.map(check => <li key={check.label} className={check.pass ? 'positive' : 'negative'}>
                {check.pass ? '✓' : '✗'} {check.label} · <span className="muted">{check.detail}</span>
              </li>)}
            </ul>
            : <p>{computed ?? modelText ?? fallback(id) ?? 'ใช้โครงสร้างจากแท่งปิดและ indicator ที่ส่งจริง'}</p>}
          {id === '02' && sessions.length > 0 && <ul className="chart-analysis-desk-list">
            {sessions.map(row => <li key={row.firstTime}>
              {row.session === 'newyork' ? 'NY' : row.session === 'london' ? 'London' : 'Asia'}
              {' · ' + date.format(row.firstTime * 1000) + ' · ' + number.format(row.open) + ' → ' + number.format(row.close)}
              {' · ต่ำ–สูง ' + number.format(row.low) + '–' + number.format(row.high)}
            </li>)}
          </ul>}
          {id === '20' && executionWait && <p className="negative">ผลประเมิน: WAIT · {executionWait}</p>}
        </details>;
      })}
    </div>
  </section>;
}
