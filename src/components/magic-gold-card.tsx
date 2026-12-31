/** The parts of the gold card that show entry facts. Every number comes from magic-real-use. */
import {useEffect, useState} from 'react';
import type {MagicEdgeSystemPosition} from '../lib/magic-edge';
import {Check, Copy} from 'lucide-react';
import {GOLD_EXPIRED_TEXT, type GoldCardAnswer, type GoldCardEntry} from '../lib/gold-card-display';
import {
  formatThaiShortDateTime,
  formatUsd2,
  goldLegSideTag,
  isGoldPracticeLeg,
  GOLD_LEG_STATS_ROWS,
  GOLD_LEG_STATS_SOURCE,
  GOLD_TREND_BUY_REALITY_NOTE,
  type MagicRealUseView,
} from '../lib/magic-real-use';

const price = (value?: number) => typeof value === 'number' && Number.isFinite(value) ? formatUsd2(value) : '—';

/** Clipboard needs HTTPS or localhost. The hidden field covers a phone that opens the web by plain address. */
async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);
  field.select();
  let done = false;
  try { done = document.execCommand('copy'); } catch { /* the text is shown for a manual copy */ }
  field.remove();
  return done;
}

function CopyTicket({text, slot}: {text: string; slot: string}) {
  const [result, setResult] = useState<'done' | 'failed'>();
  useEffect(() => {
    if (result !== 'done') return;
    const timer = setTimeout(() => setResult(undefined), 3000);
    return () => clearTimeout(timer);
  }, [result]);
  return <>
    <button type="button" className="magic-gold-copy" aria-label={'คัดลอกแผน ' + slot}
      onClick={() => void copyText(text).then(done => setResult(done ? 'done' : 'failed'))}>
      {result === 'done' ? <Check size={15} aria-hidden="true"/> : <Copy size={15} aria-hidden="true"/>}
      <span role="status">{result === 'done' ? 'คัดลอกแล้ว' : 'คัดลอกแผน'}</span></button>
    {result === 'failed' && <div className="magic-gold-manual"><p>คัดลอกอัตโนมัติไม่ได้ กดค้างที่ข้อความเพื่อคัดลอก</p><pre>{text}</pre></div>}
  </>;
}

/** The window can pass while the feed is silent and nothing redraws, so the ticket watches the time itself. */
function useExpired(entry: GoldCardEntry, now: number, mode: 'live' | 'replay') {
  const [passed, setPassed] = useState<string>();
  const key = entry.id + ':' + entry.until;
  const left = entry.until - now;
  useEffect(() => {
    if (mode !== 'live' || left <= 0 || left > 2e6) return;
    const timer = setTimeout(() => setPassed(key), left * 1000);
    return () => clearTimeout(timer);
  }, [key, left, mode]);
  return entry.expired || passed === key;
}

function Ticket({entry, now, mode}: {entry: GoldCardEntry; now: number; mode: 'live' | 'replay'}) {
  const expired = useExpired(entry, now, mode);
  const canEnter = !expired && entry.ticketState === 'ready';
  return <article className="magic-gold-ticket" data-state={expired ? 'expired' : entry.ticketState} aria-label={entry.slotLabel}>
    <p className="magic-gold-ticket-head"><b>{entry.slotLabel}</b><small>{canEnter ? entry.show : 'ระดับอ้างอิง'} · ถึง {entry.untilThai}</small></p>
    <dl className="magic-levels magic-edge-levels">
      <div data-kind="stop"><dt>{canEnter ? 'ตั้ง SL (ไม่มี TP)' : 'SL อ้างอิง (ไม่มี TP)'}</dt><dd>{price(entry.stop)}</dd></div>
    </dl>
    {expired ? <p className="magic-gold-notice" data-tone="warn">{GOLD_EXPIRED_TEXT}</p>
      : entry.canCopyTicket && entry.ticketText ? <div className="magic-gold-actions"><CopyTicket text={entry.ticketText} slot={entry.slotLabel}/></div>
      : <p className="magic-gold-notice" data-tone="warn">{entry.notice}</p>}
  </article>;
}

/** One ticket for each slot that can be entered now, then what waits for the next candle and what is too close to its stop. */
export function GoldTickets({answer, real, now, mode}: {
  answer: GoldCardAnswer; real: MagicRealUseView; now: number; mode: 'live' | 'replay';
}) {
  const {pendingOpenEntries, tooCloseSlots} = real.newTrade;
  if (!answer.entries.length && !pendingOpenEntries.length && !tooCloseSlots.length) return null;
  return <div className="magic-gold-tickets">
    {answer.entries.map(entry => <Ticket key={entry.id} entry={entry} now={now} mode={mode}/>)}
    {pendingOpenEntries.map(item => <article key={item.id} className="magic-gold-ticket" data-state="pending">
      <p className="magic-gold-ticket-head"><b>{item.slotLabel}</b><small>{mode === 'live' && real.quoteBlockReason ? real.quoteBlockReason : 'รอแท่ง 4 ชม. ถัดไปเปิด'}</small></p>
      <dl className="magic-levels magic-edge-levels">
        <div data-kind="stop"><dt>SL≈ (ไม่มี TP)</dt><dd>{price(item.stop)}</dd></div>
      </dl>
    </article>)}
    {tooCloseSlots.map(item => <p key={item.slot} className="magic-gold-notice" data-tone="warn">{item.reason}</p>)}
  </div>;
}

/** The system's open trend Buy, with the stop to keep now. Nothing is shown when there is none. */
export function GoldHeld({real}: {real: MagicRealUseView}) {
  const held = real.heldPositions;
  if (real.newTrade.rule === 1 || !held.length) return null;
  return <section className="magic-gold-held" aria-label="แผน Buy ที่ระบบเปิดแล้ว">
    <h4>แผน Buy ที่ระบบเปิดแล้ว</h4>
    <ul>{held.map(position => <li key={position.id}>
      <b>SL ล่าสุด <em>{price(position.stop)}</em></b>
      <span>{position.slotLabel} · เปิด {position.openedAtThai} ที่ {price(position.entry)}</span>
      {position.noChaseNote && <small>{position.noChaseNote}</small>}
    </li>)}</ul>
  </section>;
}

/** These positions are engine records. The card displays their levels as returned. */
export function GoldSystemPositions({positions}: {positions?: readonly MagicEdgeSystemPosition[]}) {
  const shown = positions?.filter(isGoldPracticeLeg);
  if (!shown?.length) return null;
  return <details className="magic-gold-held magic-system-positions" data-gold-system-positions>
    <summary>แผน Sell / Buy กลับตัวที่ระบบเปิดแล้ว ({shown.length})</summary>
    <ul>{shown.map(position => <li key={position.id} data-system-position={position.id}>
      <b>{goldLegSideTag(position)} · {position.slot === 'breakout' ? 'ช่องเบรก' : 'ช่องย่อ'}</b>
      <small>เปิด {formatThaiShortDateTime(position.openedAt)} · ราคาเข้า {price(position.entry)}</small>
      <small>SL {price(position.stop)} · {position.exit.kind === 'tp' ? 'TP ' + price(position.exit.target) : 'เลื่อน SL ตาม · ไม่มี TP'}</small>
      <small>แท่ง H4 ที่ปิดหลังเปิดแผน {position.barsSinceOpen}</small>
    </li>)}</ul>
  </details>;
}

const statRows = [
  ['ไม้', 'trades'], ['ชนะ %', 'winPct'], ['รวม (R)', 'netR'], ['PF', 'pf'], ['DD (R)', 'ddR'], ['แพ้ติดสูงสุด', 'losingRun'],
] as const;

/** One column per leg. The legs are never added into one figure. */
export function GoldLegStats() {
  return <section className="magic-gold-stats" aria-label="ผลย้อนหลังแยกขา">
    <table>
      <thead><tr><th scope="col">ผลย้อนหลัง</th>{GOLD_LEG_STATS_ROWS.map(row => <th key={row.key} scope="col">
        {row.label.replace(/ \(.*\)$/, '')}</th>)}</tr></thead>
      <tbody>{statRows.map(([label, key]) => <tr key={key}><th scope="row">{label}</th>
        {GOLD_LEG_STATS_ROWS.map(row => <td key={row.key}>{key === 'netR' && row.netR > 0 ? '+' + row.netR : row[key]}</td>)}</tr>)}</tbody>
    </table>
    <p><b>Buy ตามเทรนด์:</b> {GOLD_TREND_BUY_REALITY_NOTE}</p>
    <small>{GOLD_LEG_STATS_SOURCE} · R = ระยะจากจุดเข้าถึง SL · DD = ช่วงขาดทุนสะสมลึกสุด</small>
  </section>;
}
