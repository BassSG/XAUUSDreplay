import {useEffect, useRef, useState} from 'react';
import {Loader2, Sparkles, X} from 'lucide-react';
import type {ChartAnalysisLayerContent} from './chart-analysis-layer';
import {chartAnalysisResultSchema, analysisSteps, analysisPathText, resolveChartAnalysisMarks, resolveChartAnalysisPath, type ChartAnalysis, type ChartAnalysisResult} from '../lib/chart-analysis';
import './chart-analysis.css';

const formatDate = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short',
});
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
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(55000)]), redirect: 'error',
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
        setAnswer(result.data);
        const marks = resolveChartAnalysisMarks(chart, result.data.markerRefs);
        const steps = analysisSteps(result.data, marks, chart.pricePrecision ?? 2);
        const path = resolveChartAnalysisPath(chart, result.data);
        onPublish({bias: result.data.bias, asOf: chart.asOf, marks, steps, path,
          lastBarTime: chart.bars.at(-1)?.time ?? chart.asOf,
          pricePrecision: chart.pricePrecision ?? 2,
          openDetails: () => dialog.current?.showModal()});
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
    void request(chart);
  }

  if (!local && !production) return null;

  return <>
    <span className="chart-analysis-trigger" data-loading={loading || undefined}>
      <button type="button" className="chart-analysis-icon" aria-label={loading ? 'กำลังวิเคราะห์กราฟ' : 'วิเคราะห์กราฟ'}
        aria-busy={loading} title={loading ? 'กำลังวิเคราะห์' : 'วิเคราะห์กราฟ'}
        disabled={disabled || loading} onClick={open}>
        {loading ? <Loader2 className="chart-analysis-spinner" size={18} aria-hidden="true"/> : <Sparkles size={18} aria-hidden="true"/>}
      </button>
      {loading && <span className="chart-analysis-loading" role="status" aria-live="polite">กำลังวิเคราะห์</span>}
      {error && !loading && <span className="chart-analysis-load-error" role="alert">{error}</span>}
    </span>
    <dialog ref={dialog} className="modal chart-analysis-dialog" aria-label="วิเคราะห์กราฟ" aria-modal="true">
      <header className="modal-head">
        <h2>วิเคราะห์กราฟ</h2>
        <form method="dialog"><button type="submit" className="icon-button" aria-label="ปิด"><X size={20}/></button></form>
      </header>
      {snapshot && <p className="muted">{snapshot.label ?? snapshot.symbol ?? 'สินทรัพย์'} · {snapshot.mode === 'live' ? 'Live' : 'Replay'} · TF&nbsp;
        {snapshot.timeframeSeconds >= 86400 ? snapshot.timeframeSeconds / 86400 + 'D' :
          snapshot.timeframeSeconds >= 3600 ? snapshot.timeframeSeconds / 3600 + 'H' : snapshot.timeframeSeconds / 60 + 'm'}
        {' · '}{formatDate.format(snapshot.asOf * 1000)} น.</p>}
      {snapshot && <p className="muted">{snapshot.indicators.length
        ? snapshot.indicators.map(indicator => indicator.name).join(' · ')
        : 'ข้อมูลแท่งราคา'}</p>}
      {loading && <p role="status">กำลังวิเคราะห์…</p>}
      {error && <p className="negative" role="alert">{error}</p>}
      {answer && snapshot && (() => {
        const steps = analysisSteps(answer, resolveChartAnalysisMarks(snapshot, answer.markerRefs),
          snapshot.pricePrecision ?? 2);
        const path = resolveChartAnalysisPath(snapshot, answer);
        return <section aria-live="polite">
          <p className="chart-analysis-model">{answer.provider === 'free' ? 'DeepSeek V4.1 Flash Free' : 'DeepSeek V4.1 Flash · Go'}</p>
          <strong className="chart-analysis-bias" data-bias={answer.bias}>Bias · {biasNames[answer.bias]}</strong>
          <dl className="chart-analysis-plan">
            <div><dt>1 · ตอนนี้</dt><dd>{steps.now}</dd></div>
            <div><dt>2 · รอให้เกิด</dt><dd>{steps.wait}</dd></div>
            <div><dt>3 · ถ้าผ่านแล้ว</dt><dd>{steps.pass || 'ไม่มีข้อมูลขั้นต่อไป'}</dd></div>
            <div><dt>4 · ถ้าไม่ผ่าน</dt><dd>{steps.fail}</dd></div>
            <div><dt>เหตุผล</dt><dd>{answer.reason}</dd></div>
          </dl>
          {path.length > 0 && <p className="muted">เส้นทางสมมติ: {analysisPathText(path, snapshot.pricePrecision ?? 2)}</p>}
          {steps.insufficient && <p className="negative">ข้อมูลไม่พอ: {steps.insufficient}</p>}
          {steps.legacy && <p className="muted">ผลรูปแบบเดิม ไม่มีขั้นตอนหลังยืนยันแยกมาให้</p>}
          {answer.rules?.length ? <p className="muted">หลักที่ใช้: {answer.rules.map(rule =>
            rule.id + ' · ' + rule.source + ' p.' + rule.page).join(' | ')}</p> : null}
        </section>;
      })()}
    </dialog>
  </>;
}
