import {useEffect, useRef, useState, type FormEvent} from 'react';
import {Link2, Loader2, RotateCcw, TriangleAlert, Unlink, X} from 'lucide-react';
import {CodexError, codexName, getPairedVps, pairVps, unpairVps} from '../lib/codex-helper';
import {ignoreClickEvent} from '../lib/codex-pairing-ui';

export const codexWaitingText = 'Codex บน VPS กำลังอ่าน…', codexSettlingText = 'รอราคาล่าสุดก่อนถาม Codex…';
export function CodexWaiting() {
  return <div className="magic-codex" data-phase="asking" role="status">
    <p className="magic-codex-wait"><Loader2 size={16} aria-hidden="true"/><span>{codexWaitingText}<small>ปกติใช้เวลาไม่เกิน 90 วินาที</small></span></p>
  </div>;
}

/** Says so wherever the answer shows while this device could not store the pairing: it then lasts only as long as the page. */
export function CodexUnsaved() {
  return getPairedVps()?.persistence === 'memory' ? <p className="magic-codex-unsaved" role="status">
    <TriangleAlert size={14} aria-hidden="true"/><span>บันทึกคู่ในเครื่องไม่ได้ ใช้ได้ตอนนี้ แต่ถ้ารีโหลดหรือปิดหน้านี้ต้องจับคู่ใหม่</span></p> : null;
}

/** The VPS did not confirm that the replaced pairing was revoked. The answer of the new pairing stays, so this is only a strip. */
export function CodexUnrevoked({message, onClose}: {message?: string; onClose: () => void}) {
  return message ? <p className="magic-codex-unrevoked" role="status"><TriangleAlert size={14} aria-hidden="true"/><span>{message}</span>
    <button type="button" aria-label="ปิดข้อความเพิกถอน" title="ปิดข้อความ" onClick={onClose}><X size={14} aria-hidden="true"/></button></p> : null;
}

const bangkokClock = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

/** Thai wall-clock time when Codex answered. In Replay, labels it distinctly from the chart clock. */
export function codexAnalyzedLabel(answeredAt?: number, mode?: 'live' | 'replay'): string | undefined {
  if (typeof answeredAt !== 'number' || !Number.isFinite(answeredAt) || answeredAt <= 0) return undefined;
  const hhmm = bangkokClock.format(new Date(answeredAt));
  return mode === 'replay' ? `วิเคราะห์เมื่อ ${hhmm} (เวลาจริง)` : `วิเคราะห์เมื่อ ${hhmm}`;
}

/** Filled into the pairing form of a new device. Only a starting value: it can be edited, and a stored pairing keeps its own address. */
const defaultVpsUrl = 'https://win-q8884bo9dqs.tail70c5e1.ts.net:8444';

/** The way back to pairing on the phone bar, where the full failure notice does not fit. */
export function CodexPairAgain({onPairMode}: {onPairMode: () => void}) {
  return <button type="button" aria-label="จับคู่อุปกรณ์ใหม่" title="จับคู่อุปกรณ์ใหม่" onClick={ignoreClickEvent(onPairMode)}>จับคู่ใหม่</button>;
}

/** Private VPS pairing form or failure notice. The rule plan stays one tap away. */
export function CodexProblem({pair, message, requestId, onAsk, onPairMode, onRules, fold}: {
  pair: boolean; message?: string; requestId?: string; onAsk: () => void; onPairMode?: () => void; onRules?: () => void;
  /** Keeps the pairing form in one row until it is pressed. A form that was asked for, or has something to say, starts open. */
  fold?: {opened: boolean};
}) {
  const existing = getPairedVps();
  const [vpsUrl, setVpsUrl] = useState(existing?.url ?? defaultVpsUrl);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [pairError, setPairError] = useState('');
  const pairForm = useRef<HTMLFormElement>(null);
  const wanted = !fold || fold.opened || Boolean(message);
  const [open, setOpen] = useState(wanted);
  useEffect(() => { if (pair && wanted) setOpen(true); }, [pair, wanted, message]);

  useEffect(() => {
    // A folded form must not move the card: its tabs, state and prices stay where they are.
    if (!pair || (fold && !open)) return;
    const form = pairForm.current;
    // The button that opened the form left with the old view. Keep the keyboard here, without opening a phone keyboard.
    if (form && document.activeElement === document.body) form.focus({preventScroll: true});
    const card = form?.closest<HTMLElement>('.magic-card');
    if (!form || !card) return;
    const top = form.getBoundingClientRect().top - card.getBoundingClientRect().top + card.scrollTop - 8;
    card.scrollTop = Math.max(0, Math.min(top, card.scrollHeight - card.clientHeight));
  }, [pair, message, open]);

  async function submitPair(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setPairError('');
    setBusy(true);
    try {
      await pairVps(vpsUrl, code, /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? 'Mobile' : 'Browser');
      setCode('');
      onAsk();
    } catch (error) {
      setPairError(error instanceof CodexError ? error.message : 'จับคู่อุปกรณ์ไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  }

  if (pair) {
    const form = <form ref={pairForm} tabIndex={-1} className="magic-codex magic-codex-pair" data-phase="pair" role="region" aria-label="จับคู่อุปกรณ์กับตัวช่วย VPS" onSubmit={submitPair}>
      <p className="magic-codex-title">จับคู่กับตัวช่วย Codex บน VPS</p>
      <p>{message || 'เชื่อมต่อผ่าน HTTPS ส่วนตัว (Tailscale) เท่านั้น ไม่เรียกเครื่องบ้านหรือ AI ตัวอื่น'}</p>
      <label className="magic-codex-field">
        <span>ที่อยู่ HTTPS ส่วนตัวของ VPS (*.ts.net)</span>
        <input type="url" inputMode="url" autoComplete="off" spellCheck={false} required
          placeholder="https://win-vps.tailnet.ts.net:8444" value={vpsUrl} onChange={e => setVpsUrl(e.target.value)}/>
      </label>
      <label className="magic-codex-field">
        <span>รหัสจับคู่ครั้งเดียวจาก EBot</span>
        <input type="text" autoComplete="one-time-code" spellCheck={false} required
          placeholder="XXXXX-XXXXX" value={code} onChange={e => setCode(e.target.value)}/>
      </label>
      {pairError && <p className="magic-codex-caution" role="alert"><TriangleAlert size={14} aria-label="คำเตือน"/><span>{pairError}</span></p>}
      <div className="magic-codex-buttons">
        <button type="submit" className="magic-pin" disabled={busy}>
          {busy ? <Loader2 size={14} className="magic-edge-spin"/> : <Link2 size={14}/>}{busy ? 'กำลังจับคู่…' : 'จับคู่และถาม Codex'}
        </button>
        {onRules && <button type="button" className="magic-link" onClick={onRules}>ดูแผนจากกฎ</button>}
      </div>
    </form>;
    return fold ? <details className="magic-pair-row" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary><Link2 size={15} aria-hidden="true"/><span>เชื่อม Codex ให้ช่วยอ่าน <small>ไม่บังคับ</small></span></summary>
      {form}
    </details> : form;
  }

  return <div className="magic-codex" data-phase="failed" role="alert">
    <p className="magic-codex-title">ยังไม่ได้คำตอบจาก Codex บน VPS</p>
    <p>{message}</p>
    {requestId && <small className="magic-codex-req">รหัสคำขอ: {requestId}</small>}
    <div className="magic-codex-buttons">
      <button type="button" className="magic-pin" onClick={onAsk}><RotateCcw size={14}/>ลองใหม่</button>
      {onPairMode && <button type="button" className="magic-link" onClick={ignoreClickEvent(onPairMode)}>จับคู่อุปกรณ์ใหม่</button>}
      {onRules && <button type="button" className="magic-link" onClick={onRules}>ดูแผนจากกฎ</button>}
    </div>
  </div>;
}

export function CodexAnswerView({headline, summary, reasons, stance, choiceLabel, watchTitle, watch, caution, model, seconds, requestId, answeredAt, mode, stale, onAsk, onUnpaired, onUnrevoked, playAs}: {
  headline: string; summary: string; reasons?: string[]; stance?: 'play' | 'wait' | 'avoid'; choiceLabel?: string; watchTitle: string; watch: string[]; caution: string;
  model?: string; seconds?: number; requestId?: string; answeredAt?: number; mode?: 'live' | 'replay'; stale: boolean; onAsk: () => void; onUnpaired?: (note?: string) => void;
  onUnrevoked?: (message: string) => void;
  /** A "play" opinion on a practice plan, or beside a card that does not say go, is not shown as a go-ahead. */
  playAs?: 'practice' | 'blocked';
}) {
  const [unpairing, setUnpairing] = useState(false);
  const stanceLabel = stance === 'play' ? playAs === 'practice' ? 'ซ้อมได้' : playAs === 'blocked' ? 'ดูคำตอบบนการ์ดก่อน' : 'เล่นได้' : stance === 'avoid' ? 'ยังไม่เล่น' : stance === 'wait' ? 'รอเงื่อนไข' : undefined;
  const analyzed = codexAnalyzedLabel(answeredAt, mode);
  async function handleUnpair() {
    if (unpairing) return;
    setUnpairing(true);
    try {
      const res = await unpairVps();
      // A pairing made while the VPS was answering replaced this one, so what is on screen stays.
      if (!getPairedVps()) onUnpaired?.(res.message);
      else if (!res.vpsRevoked) onUnrevoked?.(res.message);
    } finally { setUnpairing(false); }
  }
  return <div className="magic-codex" data-phase="done" data-stale={stale || undefined} data-stance={stance === 'play' && playAs ? playAs === 'practice' ? 'practice' : 'wait' : stance}>
    {stale && <p className="magic-codex-stale" role="status"><b>คำตอบเก่า</b><span>แผนหรือเวลาเปลี่ยนแล้ว</span>
      <button type="button" onClick={onAsk}><RotateCcw size={14}/>ถาม Codex ใหม่</button></p>}
    {stanceLabel ? <p className="magic-codex-stance"><b>{stanceLabel}</b>{analyzed && <small className="magic-codex-time">{analyzed}</small>}{choiceLabel && <span className="magic-codex-choice">{choiceLabel}</span>}</p>
      : analyzed && <p className="magic-codex-stance"><small className="magic-codex-time">{analyzed}</small></p>}
    <p className="magic-codex-title">{headline}</p>
    {summary && <p>{summary}</p>}
    {reasons && reasons.length > 0 && <div><h3>เหตุผล</h3><ul>{reasons.map(item => <li key={item}>{item}</li>)}</ul></div>}
    {watch.length > 0 && <div><h3>{watchTitle}</h3><ul>{watch.map(item => <li key={item}>{item}</li>)}</ul></div>}
    {caution && <p className="magic-codex-caution"><TriangleAlert size={14} aria-label="คำเตือน"/><span>{caution}</span></p>}
    <div className="magic-codex-meta">
      <small>Codex · {codexName(model)}{seconds ? ' · ตอบใน ' + seconds + ' วิ' : ''}{requestId ? ' · รหัส ' + requestId : ''}</small>
      {onUnpaired && <button type="button" className="magic-link magic-codex-unpair" disabled={unpairing} onClick={handleUnpair} title="ยกเลิกการจับคู่อุปกรณ์นี้">
        <Unlink size={12} aria-hidden="true"/>ยกเลิกจับคู่
      </button>}
    </div>
  </div>;
}
