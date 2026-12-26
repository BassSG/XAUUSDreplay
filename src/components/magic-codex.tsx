import {Loader2, RotateCcw, TriangleAlert} from 'lucide-react';
import {codexName} from '../lib/codex-helper';

export const codexWaitingText = 'Codex กำลังอ่าน…';
export function CodexWaiting() {
  return <div className="magic-codex" data-phase="asking" role="status">
    <p className="magic-codex-wait"><Loader2 size={16} aria-hidden="true"/><span>{codexWaitingText}<small>ปกติไม่เกินครึ่งนาที</small></span></p>
  </div>;
}

/** Why there is no answer, or what the browser is about to ask. The rule plan stays one tap away. */
export function CodexProblem({intro, message, onAsk, onRules}: {intro: boolean; message?: string; onAsk: () => void; onRules?: () => void}) {
  return <div className="magic-codex" data-phase={intro ? 'intro' : 'failed'} role={intro ? 'status' : 'alert'}>
    <p className="magic-codex-title">{intro ? 'ต่อกับ Codex บนเครื่องคุณ' : 'ยังไม่ได้คำตอบจาก Codex'}</p>
    <p>{intro ? 'ปุ่มวิเศษถาม Codex ผ่านตัวช่วยที่เปิดในเครื่องนี้ เบราว์เซอร์อาจถามสิทธิ์เข้าเครือข่ายในเครื่อง ให้กดอนุญาต' : message}</p>
    <div className="magic-codex-buttons">
      <button type="button" className="magic-pin" onClick={onAsk}>{!intro && <RotateCcw size={14}/>}{intro ? 'ต่อกับตัวช่วย' : 'ลองใหม่'}</button>
      {onRules && <button type="button" className="magic-link" onClick={onRules}>ดูแผนจากกฎ</button>}
    </div>
  </div>;
}

export function CodexAnswerView({headline, summary, watchTitle, watch, caution, model, seconds, stale, onAsk}: {
  headline: string; summary: string; watchTitle: string; watch: string[]; caution: string; model?: string; seconds?: number; stale: boolean; onAsk: () => void;
}) {
  return <div className="magic-codex" data-phase="done" data-stale={stale || undefined}>
    {stale && <p className="magic-codex-stale" role="status"><b>คำตอบเก่า</b><span>แผนหรือเวลาเปลี่ยนแล้ว</span>
      <button type="button" onClick={onAsk}><RotateCcw size={14}/>ถาม Codex ใหม่</button></p>}
    <p className="magic-codex-title">{headline}</p>
    {summary && <p>{summary}</p>}
    {watch.length > 0 && <div><h3>{watchTitle}</h3><ul>{watch.map(item => <li key={item}>{item}</li>)}</ul></div>}
    {caution && <p className="magic-codex-caution"><TriangleAlert size={14} aria-label="คำเตือน"/><span>{caution}</span></p>}
    <small>Codex · {codexName(model)}{seconds ? ' · ตอบใน ' + seconds + ' วิ' : ''}</small>
  </div>;
}
