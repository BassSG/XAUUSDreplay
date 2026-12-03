import {useEffect, useRef, useState, type ChangeEvent, type FormEvent} from 'react';
import {
  appendDeskRecord,
  exportDeskRegister,
  importDeskRegister,
  listDeskRecords,
  recordDeskDecision,
  reviseDeskForecast,
  type DeskDecisionValue,
  type DeskForecast,
  type DeskRecord,
} from '../lib/desk-register';

const date = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'medium',
});
const dateShort = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short',
});
const modeName: Record<DeskRecord['mode'], string> = {
  replay: 'Replay', simulated: 'จำลอง', actual: 'Actual',
};
const decisionName: Record<DeskDecisionValue, string> = {
  PASS: 'ยืนยันแผนจำลอง', WAIT: 'WAIT', REJECT: 'REJECT', NO_TRADE: 'NO_TRADE',
};
const reasonOptions = [
  ['NT01', 'อคติ HTF ขัดกัน'], ['NT02', 'ตลาดอยู่ในช่วงสะสม'],
  ['NT03', 'M15 ยังไม่ยืนยัน'], ['NT04', 'M5 ยังไม่ยืนยัน'],
  ['NT05', 'RR ไม่พอ'], ['NT06', 'DXY ขัดแย้ง'],
  ['NT07', 'ATR ต่ำ'], ['NT08', 'RVOL ต่ำ'],
  ['NT09', 'ข่าวเสี่ยงสูง'], ['NT10', 'ไล่ราคา'],
  ['NT11', 'ระยะถึง TP1 ไม่พอ'], ['NT12', 'ถึง daily risk limit'],
  ['NT13', 'ข้อมูล stale/missing'], ['NT14', 'Scenario invalidated'],
  ['NT15', 'Session ปิด'], ['NT16', 'ผู้เทรดไม่พร้อม'],
] as const;

function withRecord(records: DeskRecord[], next: DeskRecord) {
  return [next, ...records.filter(record => record.setupId !== next.setupId)]
    .sort((left, right) => right.createdAt - left.createdAt);
}

function showDate(at: number) {
  return date.format(at * 1000);
}

function forecastSummary(forecast: DeskForecast) {
  return [forecast.plan.action, forecast.plan.trigger, forecast.plan.confirmation,
    forecast.plan.invalidation, forecast.plan.reason].filter(Boolean).join(' · ');
}

export function ChartAnalysisRegister({currentRecord, onCurrentRecordChange, onSaveFailure}: {
  currentRecord?: DeskRecord;
  onCurrentRecordChange: (record: DeskRecord) => void;
  onSaveFailure: (message: string) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [records, setRecords] = useState<DeskRecord[]>([]);
  const [selectedSetupId, setSelectedSetupId] = useState('');
  const [decision, setDecision] = useState<DeskDecisionValue>('WAIT');
  const [reason, setReason] = useState<string>('NT03');
  const [note, setNote] = useState('');
  const [revisionBias, setRevisionBias] = useState<DeskForecast['bias']>('wait');
  const [revisionAction, setRevisionAction] = useState('');
  const [revisionTrigger, setRevisionTrigger] = useState('');
  const [revisionConfirmation, setRevisionConfirmation] = useState('');
  const [revisionInvalidation, setRevisionInvalidation] = useState('');
  const [revisionReason, setRevisionReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    let active = true;
    listDeskRecords().then(rows => {
      if (!active) return;
      setRecords(currentRecord ? withRecord(rows, currentRecord) : rows);
      setSelectedSetupId(currentRecord?.setupId ?? rows[0]?.setupId ?? '');
    }).catch(() => {
      if (active) setError('อ่าน Register จากเบราว์เซอร์ไม่ได้');
    });
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 15_000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (!currentRecord) return;
    setRecords(rows => withRecord(rows, currentRecord));
    setSelectedSetupId(currentRecord.setupId);
  }, [currentRecord]);

  const selected = records.find(record => record.setupId === selectedSetupId);
  const latest = selected?.forecasts.at(-1);
  const eventAt = selected?.mode === 'replay' && latest ? latest.evidence.asOf : now;
  const late = Boolean(latest && eventAt > latest.cutoffAt);

  useEffect(() => {
    if (!latest) return;
    setRevisionBias(latest.bias);
    setRevisionAction(latest.plan.action ?? '');
    setRevisionTrigger(latest.plan.trigger ?? '');
    setRevisionConfirmation(latest.plan.confirmation ?? '');
    setRevisionInvalidation(latest.plan.invalidation ?? '');
    setRevisionReason(latest.plan.reason);
  }, [selectedSetupId, latest?.revision]);

  function acceptRecord(record: DeskRecord) {
    setRecords(rows => withRecord(rows, record));
    setSelectedSetupId(record.setupId);
    if (record.setupId === currentRecord?.setupId) onCurrentRecordChange(record);
  }

  async function saveDecision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !latest || selected.setupId !== currentRecord?.setupId) {
      setError('การตัดสินใจต้องผูกกับ Setup ปัจจุบันจากปุ่มวิเศษ');
      return;
    }
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const recordedAt = Math.floor(Date.now() / 1000);
      const at = selected.mode === 'replay' ? latest.evidence.asOf : recordedAt;
      const result = await recordDeskDecision(selected, {
        at,
        recordedAt,
        decision,
        reasons: decision === 'PASS' || !reason ? [] : [reason],
        note: note.trim() || undefined,
      });
      acceptRecord(result.record);
      setNow(recordedAt);
      onSaveFailure('');
      setNote('');
      setFeedback(result.afterCutoff
        ? 'บันทึกการตัดสินใจหลัง cutoff แล้ว โดยคงหลักฐานและ cutoff เดิม ไม่สร้าง fill'
        : 'บันทึกการตัดสินใจแล้ว โดยแยกเวลาเหตุการณ์กับเวลาบันทึกจริง');
    } catch {
      const message = 'บันทึก Register ไม่สำเร็จ ตรวจพื้นที่จัดเก็บของเบราว์เซอร์แล้วลองใหม่';
      setError(message);
      onSaveFailure(message);
    } finally {
      setBusy(false);
    }
  }

  async function saveRevision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !latest || selected.mode === 'actual') return;
    if (!revisionReason.trim()) {
      setError('ใส่เหตุผลของ Forecast revision ก่อนบันทึก');
      return;
    }
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const recordedAt = Math.floor(Date.now() / 1000);
      const at = selected.mode === 'replay' ? latest.evidence.asOf : recordedAt;
      const revised = await reviseDeskForecast(selected, {
        bias: revisionBias,
        direction: revisionBias === 'wait' ? undefined : revisionBias,
        triggerSide: revisionBias === 'wait' ? undefined : latest.triggerSide,
        plan: {
          action: revisionAction.trim() || undefined,
          trigger: revisionTrigger.trim() || undefined,
          confirmation: revisionConfirmation.trim() || undefined,
          invalidation: revisionInvalidation.trim() || undefined,
          reason: revisionReason.trim(),
        },
      }, {at, recordedAt, note: 'Forecast revised from Register panel'});
      const saved = await appendDeskRecord(revised);
      acceptRecord(saved);
      setNow(recordedAt);
      onSaveFailure('');
      setFeedback(at > latest.cutoffAt
        ? 'เพิ่ม Forecast revision หลัง cutoff แล้ว โดยคง cutoff และหลักฐานเดิม ประวัติยังอยู่ครบ'
        : 'เพิ่ม Forecast revision แล้ว โดยแยกเวลาเหตุการณ์กับเวลาบันทึกจริง ประวัติเดิมยังอยู่ครบ');
    } catch {
      const message = 'บันทึก Forecast revision ไม่สำเร็จ รายการเดิมยังคงอยู่';
      setError(message);
      onSaveFailure(message);
    } finally {
      setBusy(false);
    }
  }

  async function exportRecords() {
    setError('');
    setFeedback('');
    try {
      const json = await exportDeskRegister();
      const url = URL.createObjectURL(new Blob([json], {type: 'application/json'}));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'xau-desk-register-' + new Date().toISOString().slice(0, 10) + '.json';
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFeedback('ส่งออก Register JSON แล้ว');
    } catch {
      setError('ส่งออก Register ไม่สำเร็จ');
    }
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setError('');
    setFeedback('');
    try {
      const text = await file.text();
      const incoming = JSON.parse(text) as {records?: Array<{mode?: string}>};
      if (incoming.records?.some(record => record.mode === 'actual')) {
        throw new Error('Actual records require broker ingestion and cannot be created by import');
      }
      const result = await importDeskRegister(text);
      const rows = await listDeskRecords();
      setRecords(rows);
      setSelectedSetupId(rows[0]?.setupId ?? '');
      setFeedback(`นำเข้า ${result.imported} รายการ · ข้ามรายการเดิม ${result.skipped} รายการ`);
    } catch {
      setError('นำเข้าไม่สำเร็จ ไฟล์ไม่ถูกต้อง ขัดกับประวัติเดิม หรือมี Actual ที่ยังรอเชื่อม broker');
    } finally {
      input.value = '';
    }
  }

  return <section className="chart-analysis-register" aria-label="Forecast-to-Outcome Register">
    <header className="chart-analysis-register-head">
      <div>
        <h3>Register · Forecast to Outcome</h3>
        <p className="muted">เก็บ Setup และการตัดสินใจแบบจำลองไว้ในเบราว์เซอร์นี้</p>
      </div>
      <div className="chart-analysis-register-actions">
        <button type="button" className="text-button" onClick={() => void exportRecords()}>Export JSON</button>
        <button type="button" className="text-button" onClick={() => fileInput.current?.click()}>Import JSON</button>
        <input ref={fileInput} className="chart-analysis-register-file" type="file" accept="application/json,.json"
          aria-label="เลือกไฟล์ Register JSON" onChange={importFile}/>
      </div>
    </header>

    {feedback && <p className="positive" role="status" data-register-feedback>{feedback}</p>}
    {error && <p className="negative" role="alert" data-register-error>{error}</p>}

    {records.length > 0 && <label className="chart-analysis-register-select">รายการ Setup
      <select value={selectedSetupId} onChange={event => {setSelectedSetupId(event.target.value); setError(''); setFeedback('');}}>
        {records.map(record => <option key={record.setupId} value={record.setupId}>
          {record.setupId} · {dateShort.format(record.createdAt * 1000)} · {modeName[record.mode]}
        </option>)}
      </select>
    </label>}

    {selected && latest ? <>
      <div className="chart-analysis-register-identity" data-desk-register={selected.setupId}
        data-model-id={latest.model.modelId}>
        <div><span className="muted">Setup ID</span><strong>{selected.setupId}</strong></div>
        <div><span className="muted">Model ID</span><strong>{latest.model.modelId}</strong></div>
        <span className="chart-analysis-register-mode" data-mode={selected.mode}>{modeName[selected.mode]}</span>
      </div>
      <p className="muted chart-analysis-register-cutoff">
        Snapshot asOf {showDate(latest.evidence.asOf)} ICT · Forecast cutoff {showDate(latest.cutoffAt)} ICT · {latest.source} · revision {latest.revision}
      </p>

      {selected.setupId === currentRecord?.setupId ? <form className="chart-analysis-register-form" onSubmit={saveDecision}>
        <h4>บันทึกการตัดสินใจ</h4>
        <label>ผลการตัดสินใจ
          <select value={decision} onChange={event => {
            const next = event.target.value as DeskDecisionValue;
            setDecision(next);
            if (next === 'PASS') setReason('');
            else if (!reason) setReason('NT03');
          }} disabled={busy}>
            <option value="WAIT">WAIT · รอ</option>
            <option value="NO_TRADE">NO_TRADE · ไม่เทรด</option>
            <option value="PASS">ยืนยันแผนจำลอง</option>
          </select>
        </label>
        <label>Reason code · No-Trade (PROPOSED)
          <select value={reason} onChange={event => setReason(event.target.value)} disabled={busy || decision === 'PASS'}
            required={decision !== 'PASS'}>
            <option value="">ไม่ใช้รหัส No-Trade กับการยืนยันแผน</option>
            {reasonOptions.map(([code, label]) => <option key={code} value={code}>{code} · {label}</option>)}
          </select>
        </label>
        <p className="muted">NT01–NT16 เป็นรหัสข้อเสนอของ Desk; การยืนยันแผนจำลองไม่บันทึก No-Trade code</p>
        <label>หมายเหตุ <textarea value={note} maxLength={500} rows={2} disabled={busy}
          onChange={event => setNote(event.target.value)} placeholder="บันทึกเหตุผลเพิ่มเติม (ไม่เกิน 500 ตัวอักษร)"/></label>
        <p className="muted" data-register-event-time>
          เวลาเหตุการณ์{selected.mode === 'replay' ? ' (Replay cursor)' : ''} {showDate(eventAt)} ICT · เวลาบันทึกจริง {showDate(now)} ICT
        </p>
        {late && <p className="chart-analysis-register-cutoff-warning" role="status">
          เวลาเหตุการณ์เลย cutoff {showDate(latest.cutoffAt)} แล้ว การตัดสินใจจะผูกกับหลักฐานเดิมและไม่เลื่อน cutoff
        </p>}
        <button type="submit" disabled={busy}>{busy ? 'กำลังบันทึก…' : 'บันทึกการตัดสินใจ'}</button>
      </form> : <p className="muted">รายการย้อนหลังเป็นแบบอ่านอย่างเดียว การตัดสินใจใหม่ต้องมาจาก Setup ปัจจุบันบนกราฟ</p>}

      <details className="chart-analysis-register-revisions">
        <summary>แก้ Forecast แบบเพิ่ม revision · มี {selected.forecasts.length} revision</summary>
        {selected.mode !== 'actual' ? <form className="chart-analysis-register-form" onSubmit={saveRevision}>
          <label>Bias
            <select value={revisionBias} onChange={event => setRevisionBias(event.target.value as DeskForecast['bias'])} disabled={busy}>
              <option value="wait">WAIT</option><option value="long">Long</option><option value="short">Short</option>
            </select>
          </label>
          <label>แผน <textarea value={revisionAction} maxLength={220} rows={2} disabled={busy}
            onChange={event => setRevisionAction(event.target.value)}/></label>
          <label>Trigger <textarea value={revisionTrigger} maxLength={220} rows={2} disabled={busy}
            onChange={event => setRevisionTrigger(event.target.value)}/></label>
          <label>Confirmation <textarea value={revisionConfirmation} maxLength={650} rows={2} disabled={busy}
            onChange={event => setRevisionConfirmation(event.target.value)}/></label>
          <label>Invalidation <textarea value={revisionInvalidation} maxLength={650} rows={2} disabled={busy}
            onChange={event => setRevisionInvalidation(event.target.value)}/></label>
          <label>เหตุผลของ revision <textarea value={revisionReason} maxLength={650} rows={2} disabled={busy} required
            onChange={event => setRevisionReason(event.target.value)}/></label>
          <button type="submit" disabled={busy}>{busy ? 'กำลังบันทึก…' : 'เพิ่ม Forecast revision'}</button>
        </form> : <p className="muted">Actual แก้ได้เมื่อมีข้อมูลจาก broker เท่านั้น</p>}
        <ol className="chart-analysis-register-revision-list">
          {selected.forecasts.map(forecast => <li key={forecast.revision} data-forecast-revision={forecast.revision}>
            <strong>Revision {forecast.revision} · {forecast.bias.toUpperCase()} · เวลาเหตุการณ์ {showDate(forecast.eventAt ?? forecast.createdAt)} ICT</strong>
            <p>{forecastSummary(forecast)}</p>
            <small>บันทึกจริง {showDate(forecast.recordedAt)} ICT · Snapshot asOf {showDate(forecast.evidence.asOf)} ICT · cutoff {showDate(forecast.cutoffAt)} ICT · Model ID {forecast.model.modelId} · {forecast.snapshotId}</small>
          </li>)}
        </ol>
      </details>

      <details className="chart-analysis-register-history">
        <summary>ประวัติการตัดสินใจ · {selected.decisions.length}</summary>
        {selected.decisions.length ? <ol>
          {selected.decisions.map((item, index) => <li key={item.id} data-decision-id={item.id} data-append-order={index + 1}>
            <strong>#{index + 1} · {decisionName[item.decision]} · เวลาเหตุการณ์ {showDate(item.at)} ICT</strong>
            <span>{item.reasons.length ? item.reasons.join(', ') : 'ไม่มี reason code'}</span>
            {item.note && <p>{item.note}</p>}
            <small>บันทึกจริง {item.recordedAt === undefined ? 'ไม่มีใน record รุ่นเก่า' : `${showDate(item.recordedAt)} ICT`} · Forecast revision {item.forecastRevision} · {item.afterCutoff === undefined ? 'สถานะ cutoff ไม่ระบุใน record รุ่นเก่า' : item.afterCutoff ? 'หลัง cutoff' : 'ภายใน cutoff'}</small>
          </li>)}
        </ol> : <p className="muted">ยังไม่มีการตัดสินใจ</p>}
      </details>

      <fieldset className="chart-analysis-register-actual" disabled>
        <legend>Execution จริง</legend>
        <button type="button" disabled aria-disabled="true">รอเชื่อม broker</button>
        <p className="muted">ยังไม่มี broker ingestion; ระบบไม่สร้าง fill หรือผลจริงแทนข้อมูลจริง</p>
      </fieldset>
    </> : <p className="muted">{records.length ? 'เลือกรายการ Setup' : 'ยังไม่มี Setup ใน Register'}</p>}
  </section>;
}
