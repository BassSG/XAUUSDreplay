import {useRef, useState, type FormEvent} from 'react';
import {Sparkles, X} from 'lucide-react';
import {chartAnalysisResultSchema, type ChartAnalysis, type ChartAnalysisResult} from '../lib/chart-analysis';
import './chart-analysis.css';

const formatDate = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short',
});
const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
const production = location.origin === 'https://basssg.github.io';
const endpoint = local ? import.meta.env.BASE_URL + 'api/chart-analysis'
  : 'https://xauusd-replay-analysis.bass1135.workers.dev/api/chart-analysis';
const storageKey = 'xauusd-replay.analysis-access';
const biasNames = {long: 'ให้น้ำหนักฝั่ง Long', short: 'ให้น้ำหนักฝั่ง Short', wait: 'รอดู'};
const planFields = [
  ['reason', 'เหตุผลของ Bias'], ['watch', 'โซนเฝ้ารอและจุดสังเกต'],
  ['confirmation', 'เงื่อนไขเข้า'], ['invalidation', 'จุดที่ทำให้แผนใช้ไม่ได้'],
] as const;

export default function ChartAnalysisButton({capture, disabled, beforeRun}: {
  capture: () => ChartAnalysis | null; disabled?: boolean; beforeRun?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const running = useRef(false);
  const access = useRef('');
  const [snapshot, setSnapshot] = useState<ChartAnalysis>();
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState<ChartAnalysisResult>();
  const [error, setError] = useState('');
  const [needsAccess, setNeedsAccess] = useState(false);

  async function request(chart: ChartAnalysis, passcode: string) {
    if (running.current) return;
    running.current = true;
    setLoading(true);
    setNeedsAccess(false);
    setError('');
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: {'Content-Type': 'application/json',
          ...(passcode ? {Authorization: 'Bearer ' + passcode} : {})}, body: JSON.stringify(chart),
        signal: AbortSignal.timeout(55000), redirect: 'error',
      });
      const data = await response.json();
      if (!response.ok) {
        if (production && response.status === 401) {
          access.current = '';
          try { sessionStorage.removeItem(storageKey); } catch { /* Browser storage is optional. */ }
          setNeedsAccess(true);
        }
        setError(typeof data?.error === 'string' ? data.error : 'บริการวิเคราะห์ไม่พร้อมใช้งาน');
        return;
      }
      const result = chartAnalysisResultSchema.safeParse(data);
      if (!result.success) {
        setError('อ่านผลวิเคราะห์ไม่ได้');
      } else {
        if (production && passcode) {
          access.current = passcode;
          try { sessionStorage.setItem(storageKey, passcode); } catch { /* Keep authorization in memory. */ }
        }
        setAnswer(result.data);
      }
    } catch {
      setError('ติดต่อบริการวิเคราะห์ไม่ได้ กรุณาลองใหม่');
    } finally {
      running.current = false;
      setLoading(false);
    }
  }

  function open() {
    if (running.current) return;
    beforeRun?.();
    const chart = capture();
    setSnapshot(chart ?? undefined);
    setAnswer(undefined);
    setError('');
    setNeedsAccess(false);
    dialog.current?.showModal();
    if (!chart) { setError('ข้อมูลกราฟยังไม่พร้อม กรุณาลองใหม่'); return; }
    let passcode = access.current;
    if (production && !passcode) {
      try { passcode = sessionStorage.getItem(storageKey) ?? ''; } catch { /* Ask in this dialog. */ }
    }
    if (production && !passcode) { setNeedsAccess(true); return; }
    void request(chart, passcode);
  }

  function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const passcode = String(new FormData(event.currentTarget).get('passcode') ?? '').trim();
    event.currentTarget.reset();
    if (snapshot && /^[!-~]{16,128}$/.test(passcode)) void request(snapshot, passcode);
    else setError('รหัสเปิดใช้ต้องมีอย่างน้อย 16 ตัวอักษรภาษาอังกฤษ ตัวเลข หรือสัญลักษณ์ โดยไม่มีช่องว่าง');
  }

  if (!local && !production) return null;

  return <>
    <button type="button" className="chart-analysis-icon" aria-label="วิเคราะห์กราฟ" title="วิเคราะห์กราฟ"
      aria-haspopup="dialog" disabled={disabled || loading} onClick={open}><Sparkles size={18} aria-hidden="true"/></button>
    <dialog ref={dialog} className="modal chart-analysis-dialog" aria-label="วิเคราะห์กราฟ" aria-modal="true">
      <header className="modal-head">
        <h2>วิเคราะห์กราฟ</h2>
        <form method="dialog"><button type="submit" className="icon-button" aria-label="ปิด"><X size={20}/></button></form>
      </header>
      {snapshot && <p className="muted">XAU/USD · {snapshot.mode === 'live' ? 'Live' : 'Replay'} · TF&nbsp;
        {snapshot.timeframeSeconds >= 86400 ? snapshot.timeframeSeconds / 86400 + 'D' :
          snapshot.timeframeSeconds >= 3600 ? snapshot.timeframeSeconds / 3600 + 'H' : snapshot.timeframeSeconds / 60 + 'm'}
        {' · '}{formatDate.format(snapshot.asOf * 1000)} น.</p>}
      {snapshot && <p className="muted">{snapshot.indicators.length
        ? snapshot.indicators.map(indicator => indicator.name).join(' · ')
        : 'ข้อมูลแท่งราคา'}</p>}
      {needsAccess && <form onSubmit={unlock}>
        <label className="field">รหัสเปิดใช้ AI
          <input type="password" name="passcode" autoComplete="current-password" required minLength={16} maxLength={128}/>
        </label>
        <button className="primary" type="submit">เปิดใช้และวิเคราะห์</button>
      </form>}
      {loading && <p role="status">กำลังวิเคราะห์…</p>}
      {error && <p className="negative" role="alert">{error}</p>}
      {answer && <section aria-live="polite">
        <p className="chart-analysis-model">{answer.provider === 'free' ? 'DeepSeek V4.1 Flash Free' : 'DeepSeek V4.1 Flash · Go'}</p>
        <strong className="chart-analysis-bias" data-bias={answer.bias}>Bias · {biasNames[answer.bias]}</strong>
        <dl className="chart-analysis-plan">
          {planFields.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{answer[key]}</dd></div>)}
        </dl>
      </section>}
    </dialog>
  </>;
}
