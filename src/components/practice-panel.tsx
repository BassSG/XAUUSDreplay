import {useState} from 'react';
import {ArrowLeft, BookOpen, CalendarDays, FlaskConical, History, Target} from 'lucide-react';
import './practice-panel.css';

const paperShownKey = 'xau-practice-paper';

/** Paper Trade stays off the chart until it is chosen. Hiding it keeps its results. */
export function usePaperShown() {
  const [shown, setShown] = useState(() => { try { return localStorage.getItem(paperShownKey) === '1'; } catch { return false; } });
  return [shown, (next: boolean) => {
    setShown(next);
    try { localStorage.setItem(paperShownKey, next ? '1' : '0'); } catch { /* The choice still holds for this visit. */ }
  }] as const;
}

const paperNotes = {
  off: 'ระบบเข้าไม้จำลองให้ แล้วเทียบผลไม้เดียวกับเติมไม้ · H4',
  shown: 'เปิดอยู่ใต้กราฟ · ปิดแล้วผลไม่หาย',
  running: 'ซ่อนอยู่ · ผลที่จำลองไว้ยังครบ',
  unavailable: 'ใช้ได้กับ XAUUSD เท่านั้น',
};

/** One place to choose how to practise on this chart. */
export default function PracticePanel({replay, paper, onReplay, onLive, onPaper, onHistory, onJournal}: {
  replay: 'off' | 'picking' | 'playing'; paper: keyof typeof paperNotes;
  onReplay: () => void; onLive: () => void; onPaper: () => void; onHistory: () => void; onJournal: () => void;
}) {
  const playing = replay === 'playing';
  return <div className="practice">
    <p>เลือกแบบที่อยากใช้ เปิดพร้อมกันได้</p>
    <button type="button" className="practice-card" data-on={replay !== 'off'} onClick={playing ? onLive : onReplay}>
      {playing ? <ArrowLeft aria-hidden="true"/> : <History aria-hidden="true"/>}
      <span><strong>Replay</strong><small>{playing ? 'กำลังเล่นอยู่ · กดเพื่อกลับกราฟ Live'
        : replay === 'picking' ? 'กำลังเลือกจุดเริ่ม · กดเพื่อยกเลิก' : 'เล่นกราฟย้อนหลังทีละแท่งด้วยตัวเอง'}</small></span>
      <em>{playing ? 'กลับ Live' : replay === 'picking' ? 'ยกเลิก' : 'เริ่ม'}</em>
    </button>
    <button type="button" className="practice-card" data-on={paper === 'shown'} aria-pressed={paper === 'shown'}
      disabled={paper === 'unavailable'} onClick={onPaper}>
      <FlaskConical aria-hidden="true"/>
      <span><strong>Paper Trade</strong><small>{paperNotes[paper]}</small></span>
      {paper !== 'unavailable' && <em>{paper === 'shown' ? 'ปิด' : 'เปิด'}</em>}
    </button>
    <div className="practice-more">
      {playing
        ? <button type="button" onClick={onReplay}><Target size={18}/><span>เลือกจุดเริ่มใหม่</span></button>
        : <button type="button" disabled={replay === 'picking'} onClick={onHistory}><CalendarDays size={18}/><span>ดูแท่งย้อนหลัง</span></button>}
      <button type="button" onClick={onJournal}><BookOpen size={18}/><span>สมุดฝึกวางออเดอร์</span></button>
    </div>
  </div>;
}
