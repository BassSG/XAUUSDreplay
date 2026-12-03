import {useState, type FormEvent} from 'react';
import {deskEvidenceSchema, deskExecutionSections, deskSections, deskSectionMissing, deskSourceLabels,
  type DeskEvidence, type DeskSourceKey} from '../lib/chart-analysis-desk';
import {analysisPeriodWindow, deskExecutionBlock, type ChartAnalysis, type ChartAnalysisResult} from '../lib/chart-analysis';

const date = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short',
});
const number = new Intl.NumberFormat('th-TH');
const labels: Record<number, string> = {604800: 'W1', 86400: 'D1', 14400: 'H4', 3600: 'H1', 900: 'M15', 300: 'M5', 60: 'M1'};
const biasLabel = {long: 'ให้น้ำหนักขึ้น', short: 'ให้น้ำหนักลง', wait: 'รอดู'};

export function DeskEvidenceEditor({evidence, onChange}: {evidence: DeskEvidence; onChange: (value: DeskEvidence) => void}) {
  const [key, setKey] = useState<DeskSourceKey>('dxy');
  const [error, setError] = useState('');
  const [editVersion, setEditVersion] = useState(0);
  const current = evidence[key];

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const observedAt = Date.parse(String(data.get('observedAt')) + ':00+07:00') / 1000;
    const parsed = deskEvidenceSchema.safeParse({...evidence, [key]: {
      source: data.get('source'), observedAt, summary: data.get('summary'),
    }});
    if (!parsed.success) {setError('กรอกแหล่งข้อมูล เวลาประเทศไทย และรายละเอียดให้ครบ'); return;}
    onChange(parsed.data);
    setError('');
    setEditVersion(version => version + 1);
  }

  const timeValue = current ? new Date((current.observedAt + 7 * 3600) * 1000).toISOString().slice(0, 16) : '';
  return <section className="chart-analysis-desk-sources">
    <h3>หลักฐานประกอบ</h3>
    <p className="muted">เมื่อกดวิเคราะห์ ระบบส่งข้อความที่กรอกพร้อมแหล่งและเวลาให้โมเดล ใช้เฉพาะข้อมูลที่มีอยู่ ณ เวลาบนกราฟ กรุณาเว้นข้อมูลบัญชีและรายละเอียดออเดอร์ส่วนตัว</p>
    <label>ประเภทข้อมูล <select value={key} onChange={event => setKey(event.target.value as DeskSourceKey)}>
      {Object.entries(deskSourceLabels).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </select></label>
    <form key={key + ':' + editVersion} onSubmit={save}>
      <label>แหล่งข้อมูล <input name="source" type="text" maxLength={100} defaultValue={current?.source} required/></label>
      <label>เวลาอ้างอิง (ไทย) <input name="observedAt" type="datetime-local" defaultValue={timeValue} required/></label>
      <label>ข้อมูลที่ตรวจได้ <textarea name="summary" maxLength={600} rows={3} defaultValue={current?.summary} required/></label>
      <div className="chart-analysis-desk-actions">
        <button type="submit" className="text-button">เก็บในแท็บนี้</button>
        {current && <button type="button" className="text-button" onClick={() => {
          const next = {...evidence};
          delete next[key];
          onChange(next);
          setError('');
          setEditVersion(version => version + 1);
        }}>ลบหลักฐานนี้</button>}
      </div>
    </form>
    {error && <p className="negative" role="alert">{error}</p>}
    {Object.entries(evidence).length > 0 && <ul className="chart-analysis-desk-list">
      {Object.entries(evidence).map(([name, item]) =>
        <li key={name}>{deskSourceLabels[name as DeskSourceKey]} · {item.source} · {date.format(item.observedAt * 1000)}</li>)}
    </ul>}
  </section>;
}

export function DeskAnalysisReport({chart, answer}: {chart: ChartAnalysis; answer: ChartAnalysisResult}) {
  const frameSeconds = new Set([chart.timeframeSeconds, ...(chart.contextFrames ?? []).map(frame => frame.timeframeSeconds)]);
  const coverage = [{timeframeSeconds: chart.timeframeSeconds, history: chart.history}, ...(chart.contextFrames ?? [])]
    .sort((a, b) => b.timeframeSeconds - a.timeframeSeconds);
  const evidence = chart.deskEvidence ?? {};
  const sessions = chart.deskSessionRanges ?? [];
  const indicatorNames = new Set(chart.indicators.map(indicator => indicator.name));
  const executionWait = answer.blocked ?? deskExecutionBlock(chart);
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
      <div><dt>Execution · การเข้า</dt><dd>WAIT · {executionWait ?? 'รอตรวจเงื่อนไขและความเสี่ยงก่อนเข้า'}</dd></div>
    </dl>
    {Object.keys(evidence).length > 0 && <ul className="chart-analysis-desk-list" aria-label="หลักฐานที่ส่งพร้อมรายงาน">
      {Object.entries(evidence).map(([key, item]) => <li key={key}>
        {deskSourceLabels[key as DeskSourceKey]} · {item.source} · {date.format(item.observedAt * 1000)} · ผู้ใช้ระบุ
      </li>)}
    </ul>}
    <div className="chart-analysis-desk-sections">
      {deskSections.map(([id, label]) => {
        const missing = deskSectionMissing(id, evidence, frameSeconds, indicatorNames, sessions.length > 0);
        const modelText = executionWait && deskExecutionSections.has(id) ? executionWait : answer.deskSections?.[id];
        const fallback = id === '01' ? answer.reason : id === '03' ? answer.overview : id === '15' ? answer.invalidation : undefined;
        return <details key={id}>
          <summary>{id} · {label}{missing.length > 0 && <span className="muted"> · ข้อมูลไม่ครบ</span>}</summary>
          {missing.length ? <p className="muted">{'ขาดหลักฐาน ' + missing.join(' / ')}</p>
            : <p>{modelText ?? fallback ?? 'ยังไม่มีผลวิเคราะห์สำหรับส่วนนี้'}</p>}
          {id === '02' && sessions.length > 0 && <ul className="chart-analysis-desk-list">
            {sessions.map(row => <li key={row.firstTime}>
              {row.session === 'newyork' ? 'NY' : row.session === 'london' ? 'London' : 'Asia'}
              {' · ' + date.format(row.firstTime * 1000) + ' · ' + number.format(row.open) + ' → ' + number.format(row.close)}
              {' · ต่ำ–สูง ' + number.format(row.low) + '–' + number.format(row.high)}
            </li>)}
          </ul>}
        </details>;
      })}
    </div>
  </section>;
}

