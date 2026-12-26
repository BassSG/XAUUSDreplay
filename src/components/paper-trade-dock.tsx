import {useId, useState} from 'react';
import {Check, ChevronDown, FlaskConical, Loader2, Play, RotateCcw, X} from 'lucide-react';
import {paperRoundR, paperTicketTotals, paperTotals, type PaperBook, type PaperState} from '../lib/paper-trade';
import type {MagicPlan} from '../lib/use-magic-plan';
import './paper-trade-dock.css';

const openKey = 'xau-paper-dock-open';
const priceFormat = new Intl.NumberFormat('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const timeFormat = new Intl.DateTimeFormat('th-TH', {timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short'});
const price = (value: number) => priceFormat.format(value);
const thaiTime = (seconds: number) => timeFormat.format(new Date(seconds * 1000));
/** Rounds first, so a tiny loss never reads as "−0.00". */
const cents = (value: number) => Math.round(value * 100) / 100;
const signedR = (value: number) => (cents(value) > 0 ? '+' : cents(value) < 0 ? '−' : '') + price(Math.abs(cents(value))) + 'R';
const tone = (value: number) => cents(value) > 0 ? 'up' : cents(value) < 0 ? 'down' : 'flat';

function R({value}: {value: number}) {
  return <b data-tone={tone(value)}>{signedR(value)}</b>;
}

function bookStatus(book: PaperBook, paused: boolean): {tone: string; label: string} {
  const open = book.rounds.at(-1)?.tickets.filter(ticket => ticket.closedAt === undefined).length ?? 0;
  if (book.stale) return {tone: 'bad', label: 'ข้อมูลขาด'};
  if (paused) return {tone: 'paused', label: 'พักไว้'};
  if (book.pending) return {tone: 'ready', label: book.pending.add ? 'รอเติมไม้' : 'รอเข้าไม้'};
  if (open) return {tone: 'live', label: `ถือ ${open} ไม้`};
  return {tone: 'wait', label: 'รอสัญญาณ'};
}

function Round({name, book, status, paper, mark, now}: {name: string; book: PaperBook; status: ReturnType<typeof bookStatus>; paper: PaperState; mark?: number; now: number}) {
  const last = book.rounds.at(-1), {pending, preview} = book;
  return <section className="paper-dock-round">
    <h4>{name}<span className="paper-dock-status" data-tone={status.tone}>{status.label}</span>
      {last && <span className="paper-dock-roundr">รอบล่าสุด <R value={paperRoundR(last, mark, now, paper.costPerOz, paper.swapRate)}/></span>}</h4>
    {pending && <p className="paper-dock-next">{preview
      ? <><strong>{preview.add ? 'ไม้เติม' : 'ไม้ใหม่'}</strong> เข้า {price(preview.entry)} · SL {price(preview.stop)} · +1R {price(preview.entry + preview.risk)}</>
      : <><strong>{pending.add ? 'รอเติม' : 'รอเข้า'}</strong> ที่ราคาเปิด H4 ถัดไป · SL {price(pending.stop)}</>}</p>}
    {!last && !pending && <p className="paper-dock-empty">ยังไม่มีไม้ตั้งแต่เริ่มจำลอง</p>}
    {last && <ol>{last.tickets.map((ticket, index) => {
      const closed = ticket.closedAt !== undefined;
      return <li key={ticket.id} data-closed={closed}>
        <div><strong>ไม้ {index + 1}</strong><i>{closed ? 'ปิดแล้ว' : 'เปิดอยู่'}</i>
          <R value={paperTicketTotals(ticket, mark, now, paper.costPerOz, paper.swapRate).totalR}/></div>
        <p>เข้า {price(ticket.entry)} · {closed && ticket.closePrice !== undefined ? `ออก ${price(ticket.closePrice)}` : `SL ${price(ticket.stop)}`}</p>
        <p className="paper-dock-time">{thaiTime(ticket.openedAt)}{ticket.closedAt !== undefined && ' → ' + thaiTime(ticket.closedAt)}</p>
        <p className="paper-dock-steps">
          <span data-done={ticket.halfClosed}>{ticket.halfClosed && <Check size={12} aria-hidden="true"/>}ปิดครึ่ง +1R ที่ {price(ticket.entry + ticket.risk)}</span>
          <span data-done={ticket.hit2R}>{ticket.hit2R && <Check size={12} aria-hidden="true"/>}+2R ที่ {price(ticket.entry + 2 * ticket.risk)}</span>
        </p>
      </li>;
    })}</ol>}
  </section>;
}

/** Paper Trade lives under the chart: one bar with the result, and a panel that opens to compare both books. */
export default function PaperTradeDock({plan, mark, h4, disabled, onStart, onSelectH4, onHide}: {
  plan: MagicPlan; mark?: number; h4: boolean; disabled?: boolean;
  onStart: () => void | Promise<void>; onSelectH4?: () => void; onHide: () => void;
}) {
  const panelId = useId();
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(openKey) === '1'; } catch { return false; } });
  const [starting, setStarting] = useState(false), [confirming, setConfirming] = useState(false);
  const [wide] = useState(() => matchMedia('(min-width: 1001px)').matches);
  const {paper, paperError, paperPaused} = plan;

  function toggle() {
    setConfirming(false);
    setOpen(!open);
    try { localStorage.setItem(openKey, open ? '0' : '1'); } catch { /* The panel still opens for this visit. */ }
  }
  async function start() {
    setStarting(true);
    try { await onStart(); } finally { setStarting(false); }
  }

  const title = <><FlaskConical size={17} aria-hidden="true"/><span className="paper-dock-name">Paper Trade</span><span className="paper-dock-tag">จำลอง</span></>;
  const hide = <button type="button" className="paper-dock-hide" aria-label="ซ่อน Paper Trade" title="ซ่อน · เปิดใหม่ได้จากเมนูฝึกเทรด" onClick={onHide}><X size={17} aria-hidden="true"/></button>;
  if (!paper) return <section className="paper-dock" aria-label="Paper Trade จำลอง" data-state="idle">
    <div className="paper-dock-bar">
      <div className="paper-dock-title">{title}</div>
      {paperError ? <p className="paper-dock-note" data-tone="bad" role="alert">{paperError}</p>
        : <p className="paper-dock-note">{h4 ? 'เทียบเข้าไม้เดียว กับเติมไม้เมื่อถึง +2R · ไม่ส่งคำสั่งจริง' : 'ใช้กับกราฟ H4 · เปลี่ยนกรอบเวลาก่อนเริ่ม'}</p>}
      {h4 || !onSelectH4
        ? <button type="button" className="paper-dock-start" disabled={disabled || starting || plan.busy || !h4} onClick={() => void start()}>
          {starting ? <Loader2 className="paper-dock-spin" size={15} aria-hidden="true"/> : <Play size={14} aria-hidden="true"/>}{starting ? 'กำลังเตรียม' : 'เริ่มจำลอง'}</button>
        : <button type="button" className="paper-dock-start" disabled={disabled} onClick={onSelectH4}>ไปกราฟ H4</button>}
      {hide}
    </div>
  </section>;

  const now = paper.cursor;
  const books = [paper.books.single, paper.books.add2R] as const;
  const [single, add] = books.map(book => paperTotals(book, mark, now, paper.costPerOz, paper.swapRate));
  const [singleStatus, addStatus] = books.map(book => bookStatus(book, Boolean(paperPaused)));
  const sameReason = books[0].reason === books[1].reason;
  const rows: [string, (totals: typeof single) => React.ReactNode, string?][] = [
    ['สุทธิรวม', totals => <R value={totals.totalR}/>, 'total'],
    ['ปิดแล้ว', totals => <R value={totals.realizedR}/>],
    ['ลอยตัว', totals => <R value={totals.floatingR}/>],
    ['ไม้เปิด / ทั้งหมด', totals => `${totals.openTickets} / ${totals.tickets}`],
    ['รอบที่จบแล้ว', totals => totals.rounds],
    ['ถอยลึกสุด (DD)', totals => price(totals.drawdownR) + 'R'],
    ['แพ้ติดกัน / สูงสุด', totals => `${totals.losingStreak} / ${totals.maxLosingStreak}`],
  ];

  return <section className="paper-dock" aria-label="Paper Trade จำลองคู่" data-state="running" data-open={open} data-mode={paper.mode}>
    <div className="paper-dock-head"><button type="button" className="paper-dock-bar" aria-expanded={open} aria-controls={panelId} onClick={toggle}>
      <span className="paper-dock-title">{title}</span>
      <span className="paper-dock-status" data-tone={addStatus.tone}>{addStatus.label}</span>
      <span className="paper-dock-scores">
        <span><small>ไม้เดียว</small><R value={single.totalR}/></span>
        <span><small>เติม +2R</small><R value={add.totalR}/></span>
      </span>
      <ChevronDown className="paper-dock-chevron" size={18} aria-hidden="true"/>
      <span className="paper-dock-sr">{open ? 'ย่อ Paper Trade' : 'ดูรายละเอียด Paper Trade'}</span>
    </button>{hide}</div>
    {open && <div className="paper-dock-panel" id={panelId}>
      {(paperPaused || paperError) && <p className="paper-dock-alert" role="status">{[paperPaused, paperError].filter(Boolean).join(' · ')}
        {!h4 && onSelectH4 && <button type="button" onClick={onSelectH4}>ไปกราฟ H4</button>}</p>}
      <div className="paper-dock-body">
        <div className="paper-dock-compare">
          <table>
            <thead><tr><th scope="col">ผลเป็น R หลังหักต้นทุน</th><th scope="col">ไม้เดียว</th><th scope="col">เติม +2R</th></tr></thead>
            <tbody>{rows.map(([label, value, kind]) => <tr key={label} data-kind={kind}>
              <th scope="row">{label}</th><td>{value(single)}</td><td>{value(add)}</td></tr>)}
            </tbody>
          </table>
        </div>
        <details className="paper-dock-rounds" open={wide}>
          <summary>สถานะและไม้ในรอบล่าสุด</summary>
          <p className="paper-dock-reason">{sameReason ? books[0].reason
            : <><span>ไม้เดียว: {books[0].reason}</span><span>เติม +2R: {books[1].reason}</span></>}</p>
          <div><Round name="ไม้เดียว" book={books[0]} status={singleStatus} paper={paper} mark={mark} now={now}/>
            <Round name="เติม +2R" book={books[1]} status={addStatus} paper={paper} mark={mark} now={now}/></div>
        </details>
      </div>
      <footer>
        <p>{paper.mode === 'live' ? 'Live' : 'Replay'} · เริ่ม {thaiTime(paper.startedAt)} · H4 ปิดล่าสุด {thaiTime(paper.lastBarTime + 14400)}
          <small>ไม่ส่งคำสั่งจริง ไม่บันทึกลง Journal · ต้นทุนสมมติ $0.50/oz หรือ 0.015% (ใช้ค่าที่สูงกว่า) + Swap 6%/ปี ยังไม่ยืนยันกับ Eightcap</small></p>
        {confirming
          ? <span className="paper-dock-confirm" role="group" aria-label="ยืนยันล้างผลจำลอง">ล้างผลทั้งหมด?
            <button type="button" data-danger="true" onClick={() => { setConfirming(false); plan.stopPaper(); }}>ล้างผล</button>
            <button type="button" onClick={() => setConfirming(false)}>เก็บไว้</button></span>
          : <button type="button" onClick={() => setConfirming(true)}><RotateCcw size={14} aria-hidden="true"/>ล้างผล</button>}
      </footer>
    </div>}
  </section>;
}
