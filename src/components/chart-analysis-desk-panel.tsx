import {deskEvidenceSchema, deskExecutionSections, deskSections, deskSectionMissing, deskSourceLabels,
  type DeskSourceKey, type DeskSourceState, type DeskSourceStatus} from '../lib/chart-analysis-desk';
import {analysisPeriodWindow, deskExecutionBlock, type ChartAnalysis, type ChartAnalysisResult,
  type DeskPlan} from '../lib/chart-analysis';
import {deskChecklist} from '../lib/desk-sources';

const date = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short',
});
const number = new Intl.NumberFormat('th-TH');
const labels: Record<number, string> = {604800: 'W1', 86400: 'D1', 14400: 'H4', 3600: 'H1', 900: 'M15', 300: 'M5', 60: 'M1'};
const biasLabel = {long: 'ให้น้ำหนักขึ้น', short: 'ให้น้ำหนักลง', wait: 'รอดู'};
const stateLabel: Record<DeskSourceState, string> = {
  verified: 'ตรวจแล้ว', partial: 'ข้อมูลบางส่วน', stale: 'ล้าสมัย', missing: 'ขาดหลักฐาน', blocked: 'ติดสิทธิ์/แหล่ง',
};

export function DeskSourceStatusList({statuses}: {statuses: readonly DeskSourceStatus[]}) {
  if (!statuses.length) return null;
  return <section className="chart-analysis-desk-sources" aria-label="สถานะแหล่งข้อมูล">
    <h3>แหล่งข้อมูลและเวลาที่ตรวจ</h3>
    <ul className="chart-analysis-desk-list">
      {statuses.map(status => <li key={status.key} data-source-state={status.state}>
        <strong>{deskSourceLabels[status.key]}</strong>
        <span className="desk-source-state"> · {stateLabel[status.state]}</span>
        {status.source ? <span className="muted"> · {status.source}</span> : null}
        {status.observedAt ? <span className="muted"> · {date.format(status.observedAt * 1000)}</span> : null}
        <small className="desk-source-detail">{status.detail}</small>
      </li>)}
    </ul>
  </section>;
}

function statusFor(chart: ChartAnalysis, key: DeskSourceKey) {
  return chart.deskStatus?.find(item => item.key === key);
}

function sourceText(chart: ChartAnalysis, key: DeskSourceKey) {
  return chart.deskEvidence?.[key]?.summary;
}

function planBlock(plan: DeskPlan | undefined, precision: number) {
  if (!plan) return <p className="muted">ยังไม่มี Entry / SL / TP1 ที่ตรวจได้ จึงยังคำนวณ Net RR ไม่ได้</p>;
  return <div className="desk-plan-metrics">
    <p><strong>{plan.direction === 'long' ? 'Long' : 'Short'}</strong>
      {' · Entry ' + plan.entry.toFixed(precision) + ' · SL ' + plan.stop.toFixed(precision) +
        ' · TP1 ' + plan.target.toFixed(precision)}</p>
    <p>Gross RR {plan.grossR.toFixed(2)} · Net RR <strong className={plan.pass ? 'positive' : 'negative'}>
      {plan.netR === undefined ? 'ยังคำนวณไม่ได้' : (plan.netQuality === 'simulated' ? 'จำลอง ' : '') + plan.netR.toFixed(2)}</strong>
      {plan.cost !== undefined ? ' · ต้นทุน ' + plan.cost.toFixed(2) + ' USD/oz' : ''}</p>
    <p className={plan.pass ? 'positive' : 'negative'}>{plan.pass ? 'ผ่านเกณฑ์ Net RR ≥ 1.10'
      : plan.netQuality === 'verified' && plan.netR !== undefined ? 'ไม่ผ่านเกณฑ์ Net RR 1.10'
        : plan.netQuality === 'simulated' ? 'ยังไม่ยืนยันต้นทุนจริง · WAIT' : 'หลักฐานต้นทุนไม่พอ · WAIT'}</p>
    {plan.notes.map(note => <p key={note} className="muted">{note}</p>)}
  </div>;
}

export function DeskAnalysisReport({chart, answer}: {chart: ChartAnalysis; answer: ChartAnalysisResult}) {
  const frameSeconds = new Set([chart.timeframeSeconds, ...(chart.contextFrames ?? []).map(frame => frame.timeframeSeconds)]);
  const coverage = [{timeframeSeconds: chart.timeframeSeconds, history: chart.history}, ...(chart.contextFrames ?? [])]
    .sort((a, b) => b.timeframeSeconds - a.timeframeSeconds);
  const evidence = deskEvidenceSchema.safeParse(chart.deskEvidence ?? {}).data ?? {};
  const sessions = chart.deskSessionRanges ?? [];
  const indicatorNames = new Set(chart.indicators.map(indicator => indicator.name));
  const executionWait = answer.blocked ?? deskExecutionBlock(chart) ??
    (answer.deskPlan && !answer.deskPlan.pass ? answer.deskPlan.netQuality === 'verified' && answer.deskPlan.netR !== undefined
      ? 'Net RR ' + answer.deskPlan.netR.toFixed(2) + ' ต่ำกว่า 1.10'
      : 'ยังยืนยัน Net RR จากต้นทุนจริงไม่ได้'
      : answer.bias === 'wait' ? 'Bias ยังเป็น WAIT' : undefined);
  const checks = deskChecklist(chart, {statuses: chart.deskStatus ?? []}, answer.deskPlan);
  const precision = chart.pricePrecision ?? 2;

  function statusDetail(key: DeskSourceKey) {
    const status = statusFor(chart, key);
    return status ? stateLabel[status.state] + ' · ' + status.detail : undefined;
  }

  function dataSection(id: string) {
    if (id === '06') return sourceText(chart, 'dxy') ?? statusDetail('dxy');
    if (id === '07') return sourceText(chart, 'spdr') ?? statusDetail('spdr');
    if (id === '08') return sourceText(chart, 'macro') ?? statusDetail('macro');
    if (id === '09') {
      return [sourceText(chart, 'macro') ?? statusDetail('macro'),
        statusFor(chart, 'macro') ? statusDetail('macro') : undefined].filter(Boolean).join(' · ');
    }
    if (id === '10') {
      const amm = statusFor(chart, 'amm');
      return [sourceText(chart, 'dailySr') ?? statusDetail('dailySr'),
        amm ? 'AMM: ' + amm.detail : undefined].filter(Boolean).join(' · ');
    }
    if (id === '11') return sourceText(chart, 'carryOver') ?? statusDetail('carryOver');
    if (id === '17') return sourceText(chart, 'audit') ?? statusDetail('audit');
    return undefined;
  }

  function sourceLinks(id: string) {
    const key = id === '06' ? 'dxy' : id === '07' ? 'spdr' : ['08', '09'].includes(id) ? 'macro' : undefined;
    return key ? evidence[key]?.links : undefined;
  }

  return <section className="chart-analysis-desk-report">
    <h3>รายงาน Trading Desk · TD-v2.0</h3>
    <p className="muted">ช่วงเวลาเปิดแท่งที่ใช้ (ไทย) · {chart.source ?? 'แหล่งข้อมูลไม่ระบุ'}</p>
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
    <DeskSourceStatusList statuses={chart.deskStatus ?? []}/>
    <div className="chart-analysis-desk-sections">
      {deskSections.map(([id, label]) => {
        const missing = deskSectionMissing(id, evidence, frameSeconds, indicatorNames, sessions.length > 0);
        const modelText = executionWait && deskExecutionSections.has(id) ? executionWait : answer.deskSections?.[id];
        const fallback = id === '01' ? answer.reason : id === '03' ? answer.overview : id === '15' ? answer.invalidation : undefined;
        const computed = dataSection(id);
        return <details key={id}>
          <summary>{id} · {label}{missing.length > 0 && <span className="muted"> · ข้อมูลไม่ครบ</span>}</summary>
          {id === '14' ? planBlock(answer.deskPlan, precision)
            : id === '18' ? <ul className="chart-analysis-desk-list">
              {checks.map(check => <li key={check.label} className={check.pass ? 'positive' : 'negative'}>
                {check.pass ? '✓' : '✗'} {check.label} · <span className="muted">{check.detail}</span>
              </li>)}
            </ul>
            : computed ? <p>{computed}</p>
              : missing.length ? <p className="muted">{'ขาดหลักฐาน ' + missing.join(' / ')}</p>
                : <p>{modelText ?? fallback ?? 'ยังไม่มีผลวิเคราะห์สำหรับส่วนนี้'}</p>}
          {computed && missing.length > 0 && <p className="muted">{'ยังขาด ' + missing.join(' / ')}</p>}
          {sourceLinks(id)?.length ? <ul className="chart-analysis-desk-list" aria-label="ลิงก์หลักฐานต้นทาง">
            {sourceLinks(id)!.map(link => <li key={link.url}><a href={link.url} target="_blank" rel="noreferrer">{link.label}</a></li>)}
          </ul> : null}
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
