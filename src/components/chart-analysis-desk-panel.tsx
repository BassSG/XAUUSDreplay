import {analysisPeriodWindow, type ChartAnalysis, type ChartAnalysisResult, type DeskPlan} from '../lib/chart-analysis';
import {deskSections, deskExecutionSections} from '../lib/chart-analysis-desk';
import {chartDeskDecision, chartDeskFrameRows, chartDeskLevels, chartDeskReportPlanMetrics,
  chartDeskVisibleText} from '../lib/desk-chart-levels';

const date = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short',
});
const number = new Intl.NumberFormat('th-TH');
const labels: Record<number, string> = {604800: 'W1', 86400: 'D1', 14400: 'H4', 3600: 'H1', 900: 'M15', 300: 'M5', 60: 'M1'};
const external: Record<string, string> = {
  '06': 'DXY ไม่ได้ส่งในรอบวิเคราะห์นี้ · ยังยืนยันแรงสนับสนุนหรือแรงค้านไม่ได้',
  '07': 'SPDR ไม่ได้ส่งในรอบนี้ · ใช้เป็นข้อมูลภาพกลางเมื่อมีหลักฐาน ไม่ใช่ Trigger',
  '08': 'ไม่มีข่าวหรือปฏิทินที่ยืนยันในคำขอนี้ · ยังประเมินความเสี่ยงจากข่าวไม่ได้',
  '09': 'ไม่มีแหล่งข่าวพร้อมเวลาอ้างอิงในคำขอนี้ · ยังไม่ตรวจสอบ',
  '17': 'ยังไม่มีผลตลาดที่จับคู่กับ Forecast นี้ · เปิด Register ด้านล่างเพื่อตรวจย้อนหลัง ไม่ถือว่ารายการจำลองเป็นผลจริง',
};
const biasLabel = {long: 'ให้น้ำหนักขึ้น', short: 'ให้น้ำหนักลง', wait: 'รอดู'};

// Chart-only report sections are shared with the Worker prompt.

function planBlock(plan: DeskPlan | undefined, precision: number) {
  if (!plan) return <p className="muted">ยังไม่มี Entry / SL / TP1 ที่ตรวจจากกราฟได้ จึงยังคำนวณ RR ไม่ได้</p>;
  const metrics = chartDeskReportPlanMetrics(plan);
  return <div className="desk-plan-metrics">
    <p><strong>{plan.direction === 'long' ? 'Long' : 'Short'}</strong>
      {' · Entry ' + plan.entry.toFixed(precision) + ' · SL ' + plan.stop.toFixed(precision) +
        ' · TP1 ' + plan.target.toFixed(precision)}</p>
    <p>Gross RR <strong>{metrics.grossR.toFixed(2)}</strong></p>
    {metrics.netR !== undefined && <p>Net RR <strong className={metrics.pass ? 'positive' : 'negative'}>
      {metrics.netR.toFixed(2)}</strong>{plan.cost !== undefined ? ' · ต้นทุน ' + plan.cost.toFixed(2) + ' USD/oz' : ''}</p>}
    <p className={metrics.pass ? 'positive' : 'negative'}>{metrics.pass ? 'ผ่านเกณฑ์ Net RR ≥ 1.10'
      : metrics.netR !== undefined ? 'WAIT · Net RR ต่ำกว่า 1.10' : 'WAIT'}</p>
    {plan.netQuality === 'verified' && plan.notes.map(note => <p key={note} className="muted">{note}</p>)}
  </div>;
}

export function DeskAnalysisReport({chart, answer, registerError}: {
  chart: ChartAnalysis; answer: ChartAnalysisResult; registerError?: string;
}) {
  const coverage = [{timeframeSeconds: chart.timeframeSeconds, history: chart.history}, ...(chart.contextFrames ?? [])]
    .sort((a, b) => b.timeframeSeconds - a.timeframeSeconds);
  const levels = chartDeskLevels(chart);
  const sessions = levels.sessions;
  const sessionMaxDelta = Math.max(0.01, ...sessions.map(row => Math.abs(row.close - row.open)));
  const decision = chartDeskDecision(chart, answer.deskPlan, answer.blocked);
  const frames = chartDeskFrameRows(chart);
  const precision = chart.pricePrecision ?? 2;
  const costsVerified = answer.deskPlan?.netQuality === 'verified' && answer.deskPlan.netR !== undefined;

  function fallback(id: string) {
    if (id === '03') return chartDeskVisibleText(answer.overview, costsVerified);
    if (id === '04') return 'ยังไม่มีคำอธิบาย Market Phase ที่ส่งกลับมา';
    if (id === '05') return chart.indicators.length
      ? 'อินดิเคเตอร์ที่ส่งจริง: ' + chart.indicators.map(indicator => indicator.name).join(' · ')
      : 'ใช้โครงสร้างราคาจากแท่งปิด Eightcap';
    if (id === '10') return levels.dailySr?.summary;
    if (id === '11') return levels.carryOver?.summary;
    if (id === '12') return [answer.action, answer.trigger].map(text => chartDeskVisibleText(text, costsVerified)).filter(Boolean).join(' · ');
    if (id === '13') return chartDeskVisibleText(answer.watch, costsVerified);
    if (id === '15') return chartDeskVisibleText(answer.invalidation, costsVerified);
    if (id === '16') return [answer.onConfirm, answer.onFail].map(text => chartDeskVisibleText(text, costsVerified)).filter(Boolean).join(' · ');
    if (id === '19') return chartDeskVisibleText(answer.onFail, costsVerified);
    if (id === '20') return 'WAIT · ' + decision.reason;
    return undefined;
  }

  return <section className="chart-analysis-desk-report">
    <div className="desk-executive" aria-live="polite">
      <div className="desk-executive-head"><h3>Trading Desk · TD-v2.0</h3><strong className="desk-wait-chip">WAIT</strong></div>
      <p className="desk-executive-context muted">
        {chart.symbol ?? 'XAUUSD'} · {chart.mode === 'replay' ? 'Replay' : 'Live'} · {labels[chart.timeframeSeconds] ?? chart.timeframeSeconds + 's'} · {date.format(chart.asOf * 1000)} ICT
      </p>
      <div className="desk-executive-action">
        <p><strong>ทำไมยังเข้าไม่ได้:</strong> {decision.reason}</p>
        {decision.reason !== decision.next && <p><strong>รออะไรต่อ:</strong> {decision.next}</p>}
      </div>
      <dl className="desk-decision-matrix">
        <div><dt>Bias ภาพใหญ่</dt><dd>{answer.strategicBias ? biasLabel[answer.strategicBias] : 'ยังไม่สรุป'}</dd></div>
        <div><dt>Bias ระหว่างวัน</dt><dd>{answer.tacticalBias ? biasLabel[answer.tacticalBias] : 'ยังไม่สรุป'}</dd></div>
        <div><dt>Net RR Gate</dt><dd>{decision.rr}</dd></div>
        <div><dt>Execution</dt><dd>{decision.execution}</dd></div>
      </dl>
      <p className="desk-executive-context muted">PARTIAL · วิเคราะห์จากกราฟ · ชุดข้อมูลเสริมยังไม่ครบ</p>
    </div>
    {registerError && <p className="negative" data-desk-register-error role="alert">{registerError}</p>}
    <details className="desk-diagnostics desk-full-report">
      <summary>รายงานฉบับเต็ม · 20 หัวข้อ</summary>
    <p className="muted">แท่งปิด Eightcap MT5 · TF {labels[chart.timeframeSeconds] ?? chart.timeframeSeconds + 's'}
      {chart.source && chart.source !== 'Eightcap MT5' ? ' · ' + chart.source : ''}</p>
    <details className="desk-diagnostics"><summary>หลักฐานราคา · เวลาและจำนวนแท่ง</summary>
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
    </details>
    <div className="chart-analysis-desk-sections">
      {deskSections.map(([id, label]) => {
        const modelText = chartDeskVisibleText(answer.deskSections?.[id], costsVerified);
        const computed = id === '10' ? 'SR ภายในจาก D1: ' + (levels.dailySr?.summary ?? 'ยังไม่มีแท่ง D1 พอ')
          + ' · Daily SR ภายนอก / AMM: ยังไม่ได้ยืนยัน' : id === '11' ? levels.carryOver?.summary : undefined;
        return <details key={id}>
          <summary>{id} · {label}</summary>
          {id === '14' ? planBlock(answer.deskPlan, precision)
            : id === '18' ? <ul className="chart-analysis-desk-list" aria-label="ตรวจหลักฐานก่อนเข้า ไม่ใช่คะแนน">
              {decision.bars.map(row => <li key={row.label}>{row.label} · {row.pass ? 'ข้อมูลแท่งพร้อม' : 'ยังไม่พร้อม'}</li>)}
              <li>M15 Setup · {decision.setup === 'PENDING' ? 'ยังไม่ยืนยัน' : 'ไม่มีหลักฐานแท่งที่ใช้ได้'}</li>
              <li>M5 Trigger · {decision.trigger === 'PENDING' ? 'ยังไม่ยืนยัน' : 'ไม่มีหลักฐานแท่งที่ใช้ได้'}</li>
              <li>Net RR Gate · {decision.rr} · ไม่ใช้ชดเชยเงื่อนไขเข้า</li>
              <li>Execution · {decision.execution} · {decision.reason}</li>
            </ul>
            : id === '01' || id === '19' ? <p>{decision.reason} · {decision.next}</p>
            : id === '20' ? <p>{fallback(id)}</p>
            : <p>{external[id] ?? computed ?? (answer.blocked && deskExecutionSections.has(id)
              ? decision.reason : modelText ?? fallback(id)) ?? 'ยังไม่มีหลักฐานเพียงพอ'}</p>}
    {id === '11' && levels.structure && <div className="chart-analysis-structure" data-structure-bars={levels.structure.barCount}>
      <strong>โครงสร้าง {labels[levels.structure.timeframeSeconds] ?? levels.structure.timeframeSeconds + 's'} ·
        {' ' + number.format(levels.structure.barCount) + ' แท่งปิด'}</strong>
      <p className="muted">{date.format(levels.structure.firstTime * 1000)} ถึง {date.format(levels.structure.lastTime * 1000)}
        {' · ระดับอ้างอิงจาก OHLC ของแท่งด้านล่าง'}</p>
      <ul className="chart-analysis-desk-list">
        {levels.structure.levels.map(level => <li key={level.ref} data-structure-level={level.ref}
          data-source-ref={level.sourceRef} data-price={level.price} data-time={level.time}>
          <strong>{level.ref} · {level.kind === 'swing-high' ? 'Swing high' : level.kind === 'swing-low' ? 'Swing low'
            : level.kind === 'range-high' ? 'Range high' : 'Range low'}</strong>
          {' · ' + (level.zoneLow === level.zoneHigh ? number.format(level.price)
            : number.format(level.zoneLow) + '–' + number.format(level.zoneHigh))}
          {' · ' + date.format(level.time * 1000) + ' · ' + level.sourceRef}
        </li>)}
      </ul>
    </div>}
          {id === '02' && sessions.length > 0 && <div className="desk-table-scroll"><table>
            <caption>เปรียบเทียบเซสชันจากแท่งที่มีถึงเวลา snapshot · ไม่สมมติว่าทุกช่วงปิดแล้ว</caption>
            <thead><tr><th scope="col">รอบ · ICT</th><th scope="col">เปิด → ล่าสุด</th><th scope="col">การเปลี่ยนแปลง</th><th scope="col">ต่ำ–สูง</th></tr></thead>
            <tbody>{sessions.map(row => <tr key={row.firstTime}>
              <th scope="row">{row.session === 'newyork' ? 'NY' : row.session === 'london' ? 'London' : 'Asia'} · {date.format(row.firstTime * 1000)}</th>
              <td>{number.format(row.open)} → {number.format(row.close)}</td>
              <td className={row.close > row.open ? 'positive' : row.close < row.open ? 'negative' : undefined}>
                {row.close > row.open ? '+' : ''}{(row.close - row.open).toFixed(precision)}
                <svg className="desk-session-bar" viewBox="0 0 100 10" aria-hidden="true">
                  <path d="M50 0 V10" stroke="currentColor" opacity=".5"/>
                  <line x1={50} x2={50 + 46 * (row.close - row.open) / sessionMaxDelta}
                    y1={5} y2={5} stroke="currentColor" strokeWidth={5}/>
                </svg></td>
              <td>{number.format(row.low)}–{number.format(row.high)}</td>
            </tr>)}</tbody></table></div>}
          {id === '03' && <div className="desk-table-scroll"><table>
            <caption>Momentum จากส่วนต่างราคาปิดเทียบแท่งก่อน · ไม่ใช่คะแนนความมั่นใจ</caption>
            <thead><tr><th scope="col">TF</th><th scope="col">ปิดล่าสุด</th><th scope="col">Δ ก่อนหน้า</th><th scope="col">เวลาปิด ICT</th></tr></thead>
            <tbody>{frames.map(row => <tr key={row.seconds}><th scope="row">{labels[row.seconds]}{row.seconds === 60 ? ' · จับจังหวะ' : ''}</th>
              <td>{row.close?.toFixed(precision) ?? 'ไม่มีข้อมูล'}</td>
              <td className={row.delta && row.delta > 0 ? 'positive' : row.delta && row.delta < 0 ? 'negative' : undefined}>
                {row.delta === undefined ? '—' : (row.delta > 0 ? '+' : '') + row.delta.toFixed(precision)}</td>
              <td>{row.closedAt === undefined ? '—' : date.format(row.closedAt * 1000)}</td></tr>)}</tbody>
          </table></div>}
        </details>;
      })}
    </div>
    </details>
  </section>;
}
