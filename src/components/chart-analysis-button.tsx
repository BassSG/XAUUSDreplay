import {useEffect, useRef, useState} from 'react';
import {Loader2, Sparkles, X} from 'lucide-react';
import type {ChartAnalysisLayerContent} from './chart-analysis-layer';
import {chartAnalysisResultSchema, analysisSteps, resolveChartAnalysisMarks, resolveAnalysisPath, reviewAnalysisPlan, CHART_ANALYSIS_TIMEOUTS, type ChartAnalysis, type ChartAnalysisResult} from '../lib/chart-analysis';
import {chartEvidence, type DeskChartEvidence} from '../lib/desk-chart-evidence';
import {registerAnalysisForecast, type DeskRecord} from '../lib/desk-register';
import './chart-analysis.css';

const formatDate = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short',
});
const clock = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const clockSeconds = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const day = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Bangkok'});
const priceText = (value: number, precision: number) => new Intl.NumberFormat('en-US',
  {minimumFractionDigits: precision, maximumFractionDigits: precision}).format(value);
const priceStatus = {live: 'live', stale: 'ล่าช้า', closed: 'ตลาดปิด'} as const;
const timeframeLabel = (seconds: number) => seconds >= 86400 ? seconds / 86400 + 'D'
  : seconds >= 3600 ? seconds / 3600 + 'H' : seconds / 60 + 'm';

function marketReference(snapshot: ChartAnalysis) {
  const precision = snapshot.pricePrecision ?? 2;
  const parts: string[] = [];
  if (snapshot.lastClosedTime !== undefined && snapshot.lastClosedAt !== undefined) {
    const sameDay = day.format(snapshot.lastClosedTime * 1000) === day.format(snapshot.lastClosedAt * 1000);
    parts.push('แท่งปิดล่าสุด ' + (sameDay
      ? clock.format(snapshot.lastClosedTime * 1000) + '–' + clock.format(snapshot.lastClosedAt * 1000)
      : clock.format(snapshot.lastClosedTime * 1000) + ' ' + formatDate.format(snapshot.lastClosedTime * 1000) +
        ' – ' + formatDate.format(snapshot.lastClosedAt * 1000)));
  } else {
    parts.push('อ้างอิงตลาด ' + formatDate.format(snapshot.asOf * 1000));
  }
  if (snapshot.livePrice) parts.push('ราคา ' + (snapshot.livePrice.kind === 'bid' ? 'Bid ' : '') +
    priceText(snapshot.livePrice.value, precision) + ' (' + clockSeconds.format(snapshot.livePrice.time * 1000) +
    ', ' + priceStatus[snapshot.livePrice.status] + ')');
  return parts.join(' · ');
}
const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
const production = location.origin === 'https://basssg.github.io';
const endpoint = local ? import.meta.env.BASE_URL + 'api/chart-analysis'
  : 'https://xauusd-replay-analysis.bass1135.workers.dev/api/chart-analysis';
const biasNames = {long: 'ให้น้ำหนักฝั่ง Long', short: 'ให้น้ำหนักฝั่ง Short', wait: 'รอดู'};

export default function ChartAnalysisButton({capture, disabled, beforeRun, onBegin, onPublish}: {
  capture: () => ChartAnalysis | null; disabled?: boolean; beforeRun?: () => void;
  onBegin: () => void;
  onPublish: (layer: ChartAnalysisLayerContent) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const running = useRef(false);
  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => activeRequest.current?.abort(), []);
  const [snapshot, setSnapshot] = useState<ChartAnalysis>();
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState<ChartAnalysisResult>();
  const [error, setError] = useState('');
  const [readiness, setReadiness] = useState<DeskChartEvidence>();
  const [register, setRegister] = useState<DeskRecord>();
  const [registerError, setRegisterError] = useState('');

  useEffect(() => {
    let current = true;
    if (!snapshot) { setReadiness(undefined); return () => { current = false; }; }
    chartEvidence(snapshot).then(evidence => {
      if (current) setReadiness(evidence);
    }).catch(() => {
      if (current) setReadiness(undefined);
    });
    return () => { current = false; };
  }, [snapshot]);

  async function request(chart: ChartAnalysis) {
    if (running.current) return;
    running.current = true;
    const controller = new AbortController();
    activeRequest.current = controller;
    setLoading(true);
    setError('');
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(chart),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(CHART_ANALYSIS_TIMEOUTS.clientMs)]), redirect: 'error',
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setError(typeof data?.error === 'string' ? data.error : 'บริการวิเคราะห์ไม่พร้อมใช้งาน');
        return;
      }
      const result = chartAnalysisResultSchema.safeParse(data);
      if (!result.success) {
        setError('อ่านผลวิเคราะห์ไม่ได้');
      } else {
        // Verify again on the client: the chart must never draw a branch that
        // the plan itself contradicts, even with an older Worker response.
        const review = reviewAnalysisPlan(chart, result.data);
        const verified: ChartAnalysisResult = {...result.data, ...review.plan,
          blocked: review.blocked ?? result.data.blocked,
          notes: review.notes.length ? review.notes : result.data.notes,
          rules: review.blocked ? [] : result.data.rules};
        setAnswer(verified);
        const marks = resolveChartAnalysisMarks(chart, verified.markerRefs);
        const path = resolveAnalysisPath(chart, verified);
        const steps = analysisSteps(verified, marks, chart.pricePrecision ?? 2, path);
        onPublish({bias: verified.bias, asOf: chart.asOf, marks, steps, path,
          lastBarTime: chart.bars.at(-1)?.time ?? chart.asOf,
          pricePrecision: chart.pricePrecision ?? 2,
          openDetails: () => dialog.current?.showModal()});
        try {
          const evidence = await chartEvidence(chart);
          const record = await registerAnalysisForecast({chart, result: verified, marks, path, evidence});
          if (!controller.signal.aborted) {
            setRegister(record);
            setRegisterError('');
          }
        } catch {
          if (!controller.signal.aborted) setRegisterError('บันทึก Register ในเครื่องไม่ได้');
        }
        // The chart stays open after loading; the plan label/summary is the way
        // back into the details instead of an automatic dialog.
      }
    } catch {
      if (!controller.signal.aborted) setError('ติดต่อบริการวิเคราะห์ไม่ได้ กรุณาลองใหม่');
    } finally {
      activeRequest.current = null;
      running.current = false;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  function open() {
    if (running.current || loading) return;
    beforeRun?.();
    const chart = capture();
    if (!chart) { setError('ข้อมูลกราฟยังไม่พร้อม กรุณาลองใหม่'); return; }
    onBegin();
    setSnapshot(chart);
    setAnswer(undefined);
    setError('');
    setRegister(undefined);
    setRegisterError('');
    void request(chart);
  }

  if (!local && !production) return null;

  return <>
    <span className="chart-analysis-trigger" data-loading={loading || undefined}>
      <button type="button" className="chart-analysis-icon" aria-label={loading ? 'กำลังวิเคราะห์กราฟ' : 'ปุ่มวิเศษ · วิเคราะห์กราฟ'}
        aria-busy={loading} title={loading ? 'กำลังวิเคราะห์' : 'ปุ่มวิเศษ · วิเคราะห์กราฟ'}
        disabled={disabled || loading} onClick={open}>
        {loading ? <Loader2 className="chart-analysis-spinner" size={18} aria-hidden="true"/> : <Sparkles size={18} aria-hidden="true"/>}
      </button>
      {loading && <span className="chart-analysis-loading" role="status" aria-live="polite">กำลังวิเคราะห์</span>}
      {error && !loading && <span className="chart-analysis-load-error" role="alert">{error}</span>}
    </span>
    <dialog ref={dialog} className="modal chart-analysis-dialog" aria-label="ปุ่มวิเศษ · วิเคราะห์กราฟ" aria-modal="true">
      <header className="modal-head">
        <h2>ปุ่มวิเศษ</h2>
        <form method="dialog"><button type="submit" className="icon-button" aria-label="ปิด"><X size={20}/></button></form>
      </header>
      {snapshot && <p className="muted">{snapshot.label ?? snapshot.symbol ?? 'สินทรัพย์'} · {snapshot.mode === 'live' ? 'Live' : 'Replay'} · TF&nbsp;
        {snapshot.timeframeSeconds >= 86400 ? snapshot.timeframeSeconds / 86400 + 'D' :
          snapshot.timeframeSeconds >= 3600 ? snapshot.timeframeSeconds / 3600 + 'H' : snapshot.timeframeSeconds / 60 + 'm'}
        {' · '}วิเคราะห์ {formatDate.format(snapshot.asOf * 1000)} น.</p>}
      {snapshot && <p className="muted">{marketReference(snapshot)}</p>}
      {snapshot && <p className="muted">{snapshot.indicators.length
        ? snapshot.indicators.map(indicator => indicator.name).join(' · ')
        : 'ข้อมูลแท่งราคา'}</p>}
      {snapshot && readiness && <p className="muted" data-desk-readiness={readiness.readinessSummary.core}>
        ข้อมูลส่งจริง · {readiness.sourceAvailable ? readiness.source : 'ไม่ระบุ source'} · TF {timeframeLabel(snapshot.timeframeSeconds)}
        {' · '}แท่งปิด {readiness.barCount} · {readiness.freshness === 'fresh' ? 'สด'
          : readiness.freshness === 'aging' ? 'ใกล้เก่า' : readiness.freshness === 'stale' ? 'เก่า' : 'ไม่ระบุเวลา'}
        {' · '}ส่ง: แท่งราคา{readiness.indicatorNames.length ? ' + ' + readiness.indicatorNames.join(' + ') : ' (ไม่มี indicator)'}
        {' · '}พร้อม {readiness.readinessSummary.ready} · รอ {readiness.readinessSummary.pending}
        {' · '}ขาด {readiness.readinessSummary.missing}
      </p>}
      {register && <p className="muted" data-desk-register={register.setupId}>
        Register · {register.setupId} · {register.decisions.at(-1)?.decision ?? 'WAIT'}
        {register.decisions.at(-1)?.reasons.length
          ? ' · ' + (register.decisions.at(-1)?.reasons ?? []).join(', ') : ''}
      </p>}
      {registerError && <p className="muted" data-desk-register-error>{registerError}</p>}
      {loading && <p role="status">กำลังวิเคราะห์…</p>}
      {error && <p className="negative" role="alert">{error}</p>}
      {answer && snapshot && (() => {
        const marks = resolveChartAnalysisMarks(snapshot, answer.markerRefs);
        const path = resolveAnalysisPath(snapshot, answer);
        const steps = analysisSteps(answer, marks, snapshot.pricePrecision ?? 2, path);
        return <section aria-live="polite">
          <p className="chart-analysis-model">{answer.provider === 'free' ? 'DeepSeek V4.1 Flash Free' : 'DeepSeek V4.1 Flash · Go'}</p>
          <strong className="chart-analysis-bias" data-bias={answer.bias}>Bias · {biasNames[answer.bias]}</strong>
          {answer.blocked ? <>
            <p className="negative" role="status">หยุดแผน: {answer.blocked}</p>
            <p className="chart-analysis-blocked-wait">รอประเมินใหม่เมื่อแท่งปิด</p>
          </> : <>
            <dl className="chart-analysis-plan">
              <div><dt>1 · ตอนนี้</dt><dd>{steps.now}</dd></div>
              <div><dt>2 · รอให้เกิด</dt><dd>{steps.wait}</dd></div>
              <div><dt>3 · ถ้าผ่านแล้ว</dt><dd>{steps.pathText || steps.pass || 'รอประเมินใหม่หลังแท่งปิด'}</dd></div>
              <div><dt>4 · ถ้าไม่ผ่าน</dt><dd>{steps.fail || 'ยังไม่มีจุดยกเลิกที่ตรวจได้'}</dd></div>
              <div><dt>เหตุผล</dt><dd>{answer.reason}</dd></div>
            </dl>
            {answer.notes?.map(note => <p key={note} className="muted">{note}</p>)}
            {steps.insufficient && <p className="negative">ข้อมูลไม่พอ: {steps.insufficient}</p>}
            {steps.legacy && <p className="muted">ผลรูปแบบเดิม ไม่มีขั้นตอนหลังยืนยันแยกมาให้</p>}
            {answer.rules?.length ? <p className="muted">หลักที่ใช้: {answer.rules.map(rule =>
              rule.id + ' · ' + rule.source + ' p.' + rule.page).join(' | ')}</p> : null}
          </>}
        </section>;
      })()}
    </dialog>
  </>;
}
