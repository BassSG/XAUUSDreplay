import {useId, useState} from 'react';
import {Check, ChevronDown, FlaskConical, Loader2, Play, RotateCcw, X} from 'lucide-react';
import {isDualPaperState, PAPER_SHORT_SWAP_RATE, paperRoundR, paperTicketTotals, paperTotals, type AnyPaperState, type PaperBook} from '../lib/paper-trade';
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
  const open = book.rounds.at(-1)?.tickets.filter(ticket => ticket.closedAt === undefined) ?? [];
  if (book.stale) return {tone: 'bad', label: 'ข้อมูลขาด'};
  if (paused) return {tone: 'paused', label: 'พักไว้'};
  if (book.pending) {
    if (book.previewOutcome) {
      if (book.previewOutcome.kind === 'stop') return {tone: 'bad', label: 'ชน SL แล้ว'};
      if (book.previewOutcome.kind === 'tp') return {tone: 'live', label: 'ถึง TP แล้ว'};
      return {tone: 'wait', label: 'ข้ามไม้นี้'};
    }
    const side = book.pending.side === 'short' ? 'Sell' : book.pending.side === 'long' ? 'Buy' : '';
    return {tone: 'ready', label: book.pending.add ? 'รอเติมไม้' : side ? `รอเข้า ${side}` : 'รอเข้าไม้'};
  }
  if (open.length) {
    const side = open[0].side === 'short' ? 'Sell' : open[0].side === 'long' ? 'Buy' : '';
    return {tone: 'live', label: side ? `ถือ ${side}` : `ถือ ${open.length} ไม้`};
  }
  return {tone: 'wait', label: 'รอสัญญาณ'};
}

function Round({name, book, status, paper, mark, now}: {name: string; book: PaperBook; status: ReturnType<typeof bookStatus>; paper: AnyPaperState; mark?: number; now: number}) {
  const last = book.rounds.at(-1), {pending, preview, previewOutcome} = book;
  const dual = isDualPaperState(paper);
  const shortSwap = dual ? paper.shortSwapRate : PAPER_SHORT_SWAP_RATE;
  return <section className="paper-dock-round">
    <h4>{name}<span className="paper-dock-status" data-tone={status.tone}>{status.label}</span>
      {last && <span className="paper-dock-roundr">รอบล่าสุด <R value={paperRoundR(last, mark, now, paper.costPerOz, paper.swapRate, shortSwap)}/></span>}</h4>
    {pending && <p className="paper-dock-next">{previewOutcome
      ? previewOutcome.kind === 'stop'
        ? <><strong>ชน SL ระหว่างแท่งเข้า</strong> ({previewOutcome.stop !== undefined ? price(previewOutcome.stop) : '—'}) · ไม่ใช่ไม้ที่ยังเข้าได้ · รอแท่ง H4 ปิดเพื่อบันทึกผล</>
        : previewOutcome.kind === 'tp'
          ? <><strong>ถึงเป้า TP 2R ระหว่างแท่งเข้า</strong> ({previewOutcome.exitPrice !== undefined ? price(previewOutcome.exitPrice) : '—'}) · ไม่ใช่ไม้ที่ยังเข้าได้ · รอแท่ง H4 ปิดเพื่อบันทึกผล</>
          : <><strong>ข้ามไม้นี้</strong> · แท่งเข้าเปิดชิด SL เกิน 0.15 ATR</>
      : preview
        ? <><strong>{preview.add ? 'ไม้เติม' : preview.side === 'short' ? `Sell ${preview.weight ?? 0.25}R` : preview.side === 'long' ? `Buy ${preview.weight ?? 0.5}R` : 'ไม้ใหม่'}</strong> เข้า {price(preview.entry)} · SL {price(preview.stop)} · {preview.target !== undefined ? `TP 2R ${price(preview.target)}` : preview.trailAtr ? `Trail ${preview.trailAtr} ATR` : `+1R ${price(preview.entry + preview.risk)}`}</>
        : <><strong>{pending.add ? 'รอเติม' : pending.side === 'short' ? `รอ Sell ${pending.weight ?? 0.25}R` : pending.side === 'long' ? `รอ Buy ${pending.weight ?? 0.5}R` : 'รอเข้า'}</strong> ที่ราคาเปิด H4 ถัดไป · SL {price(pending.stop)}</>}</p>}
    {!last && !pending && <p className="paper-dock-empty">ยังไม่มีไม้ตั้งแต่เริ่มจำลอง</p>}
    {last && <ol>{last.tickets.map((ticket, index) => {
      const closed = ticket.closedAt !== undefined;
      const side = ticket.side === 'short' ? 'Sell' : ticket.side === 'long' ? 'Buy' : '';
      return <li key={ticket.id} data-closed={closed}>
        <div><strong>{side ? `${side} ${ticket.weight ?? 0.5}R` : `ไม้ ${index + 1}`}</strong><i>{closed ? 'ปิดแล้ว' : 'เปิดอยู่'}</i>
          <R value={paperTicketTotals(ticket, mark, now, paper.costPerOz, paper.swapRate, shortSwap).totalR}/></div>
        <p>เข้า {price(ticket.entry)} · {closed && ticket.closePrice !== undefined ? `ออก ${price(ticket.closePrice)}` : `SL ${price(ticket.stop)}`}</p>
        <p className="paper-dock-time">{thaiTime(ticket.openedAt)}{ticket.closedAt !== undefined && ' → ' + thaiTime(ticket.closedAt)}</p>
        {dual ? <p className="paper-dock-steps">
          {ticket.exitKind === 'tp' && ticket.target !== undefined
            ? <span data-done={ticket.hit2R}>{ticket.hit2R && <Check size={12} aria-hidden="true"/>}TP 2R ที่ {price(ticket.target)}</span>
            : <span>Trail {ticket.trailAtr ?? 5} ATR · SL ปัจจุบัน {price(ticket.stop)}</span>}
        </p> : <p className="paper-dock-steps">
          <span data-done={ticket.halfClosed}>{ticket.halfClosed && <Check size={12} aria-hidden="true"/>}ปิดครึ่ง +1R ที่ {price(ticket.entry + ticket.risk)}</span>
          <span data-done={ticket.hit2R}>{ticket.hit2R && <Check size={12} aria-hidden="true"/>}+2R ที่ {price(ticket.entry + 2 * ticket.risk)}</span>
        </p>}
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
        : <p className="paper-dock-note">{h4 ? 'จำลอง H4 สองแผนคู่ (เบรก + ย่อ · Buy Trail 5 ATR / Sell TP 2R) · ไม่ส่งคำสั่งจริง' : 'ใช้กับกราฟ H4 · เปลี่ยนกรอบเวลาก่อนเริ่ม'}</p>}
      {h4 || !onSelectH4
        ? <button type="button" className="paper-dock-start" disabled={disabled || starting || plan.busy || !h4} onClick={() => void start()}>
          {starting ? <Loader2 className="paper-dock-spin" size={15} aria-hidden="true"/> : <Play size={14} aria-hidden="true"/>}{starting ? 'กำลังเตรียม' : 'เริ่มจำลอง'}</button>
        : <button type="button" className="paper-dock-start" disabled={disabled} onClick={onSelectH4}>ไปกราฟ H4</button>}
      {hide}
    </div>
  </section>;

  const now = paper.cursor;
  const dual = isDualPaperState(paper);
  const shortSwap = dual ? paper.shortSwapRate : PAPER_SHORT_SWAP_RATE;
  const [firstBook, secondBook] = dual ? [paper.books.breakout, paper.books.pullback] : [paper.books.single, paper.books.add2R];
  const [firstLabel, secondLabel] = dual ? ['ช่องเบรก', 'ช่องย่อ'] : ['ไม้เดียว', 'เติม +2R'];
  const [first, second] = [firstBook, secondBook].map(book => paperTotals(book, mark, now, paper.costPerOz, paper.swapRate, shortSwap));
  const [firstStatus, secondStatus] = [firstBook, secondBook].map(book => bookStatus(book, Boolean(paperPaused)));
  const sameReason = firstBook.reason === secondBook.reason;
  const rows: [string, (totals: typeof first) => React.ReactNode, string?][] = [
    ['สุทธิรวม', totals => <R value={totals.totalR}/>, 'total'],
    ['ปิดแล้ว', totals => <R value={totals.realizedR}/>],
    ['ลอยตัว', totals => <R value={totals.floatingR}/>],
    ['ไม้เปิด / ทั้งหมด', totals => `${totals.openTickets} / ${totals.tickets}`],
    ['รอบที่จบแล้ว', totals => totals.rounds],
    ['ถอยลึกสุด (DD)', totals => price(totals.drawdownR) + 'R'],
    ['แพ้ติดกัน / สูงสุด', totals => `${totals.losingStreak} / ${totals.maxLosingStreak}`],
  ];
  const barStatus = dual
    ? (firstBook.stale || secondBook.stale ? {tone: 'bad', label: 'ข้อมูลขาด'}
      : paperPaused ? {tone: 'paused', label: 'พักไว้'}
      : firstStatus.tone === 'ready' || secondStatus.tone === 'ready' ? {tone: 'ready', label: 'รอเข้าไม้'}
      : first.openTickets + second.openTickets > 0 ? {tone: 'live', label: `ถือ ${first.openTickets + second.openTickets} ไม้`}
      : firstBook.previewOutcome?.kind === 'stop' || secondBook.previewOutcome?.kind === 'stop' ? {tone: 'bad', label: 'ชน SL แล้ว'}
      : firstBook.previewOutcome?.kind === 'tp' || secondBook.previewOutcome?.kind === 'tp' ? {tone: 'live', label: 'ถึง TP แล้ว'}
      : {tone: 'wait', label: 'รอสัญญาณ'})
    : secondStatus;

  return <section className="paper-dock" aria-label="Paper Trade จำลองคู่" data-state="running" data-open={open} data-mode={paper.mode}>
    <div className="paper-dock-head"><button type="button" className="paper-dock-bar" aria-expanded={open} aria-controls={panelId} onClick={toggle}>
      <span className="paper-dock-title">{title}</span>
      <span className="paper-dock-status" data-tone={barStatus.tone}>{barStatus.label}</span>
      <span className="paper-dock-scores">
        <span><small>{firstLabel}</small><R value={first.totalR}/></span>
        <span><small>{secondLabel}</small><R value={second.totalR}/></span>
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
            <thead><tr><th scope="col">ผลเป็น R หลังหักต้นทุน</th><th scope="col">{firstLabel}</th><th scope="col">{secondLabel}</th></tr></thead>
            <tbody>{rows.map(([label, value, kind]) => <tr key={label} data-kind={kind}>
              <th scope="row">{label}</th><td>{value(first)}</td><td>{value(second)}</td></tr>)}
            </tbody>
          </table>
        </div>
        <details className="paper-dock-rounds" open={wide}>
          <summary>สถานะและไม้ในรอบล่าสุด</summary>
          <p className="paper-dock-reason">{sameReason ? firstBook.reason
            : <><span>{firstLabel}: {firstBook.reason}</span><span>{secondLabel}: {secondBook.reason}</span></>}</p>
          <div><Round name={firstLabel} book={firstBook} status={firstStatus} paper={paper} mark={mark} now={now}/>
            <Round name={secondLabel} book={secondBook} status={secondStatus} paper={paper} mark={mark} now={now}/></div>
        </details>
      </div>
      <footer>
        <p>{paper.mode === 'live' ? 'Live' : 'Replay'} · {dual ? 'H4 สองแผนคู่' : 'สูตรเดิม (v2)'} · เริ่ม {thaiTime(paper.startedAt)} · H4 ปิดล่าสุด {thaiTime(paper.lastBarTime + 14400)}
          <small>ไม่ส่งคำสั่งจริง ไม่บันทึกลง Journal · ต้นทุนสมมติ $0.50/oz หรือ 0.015% (ใช้ค่าที่สูงกว่า) + Swap Buy 6%/ปี{dual ? ', Sell 1%/ปี' : ''} ยังไม่ยืนยันกับ Eightcap</small></p>
        {confirming
          ? <span className="paper-dock-confirm" role="group" aria-label="ยืนยันล้างผลจำลอง">ล้างผลทั้งหมด?
            <button type="button" data-danger="true" onClick={() => { setConfirming(false); plan.stopPaper(); }}>ล้างผล</button>
            <button type="button" onClick={() => setConfirming(false)}>เก็บไว้</button></span>
          : <button type="button" onClick={() => setConfirming(true)}><RotateCcw size={14} aria-hidden="true"/>ล้างผล</button>}
      </footer>
    </div>}
  </section>;
}
