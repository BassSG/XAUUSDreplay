/** The parts of the gold card that show real-use facts. Every number comes from magic-real-use. */
import {useEffect, useId, useState} from 'react';
import {Check, Copy} from 'lucide-react';
import {GOLD_EXPIRED_TEXT, goldPracticeText, type GoldCardAnswer, type GoldCardEntry} from '../lib/gold-card-display';
import {
  formatUsd2,
  GOLD_BROKER_SPEC_NOTE,
  GOLD_LEG_STATS_ROWS,
  GOLD_LEG_STATS_SOURCE,
  GOLD_PRACTICE_HEADING,
  GOLD_TREND_BUY_REALITY_NOTE,
  type GoldLotSettings,
  type MagicRealUseView,
} from '../lib/magic-real-use';
import {resetGoldLotSettings, saveGoldLotSettings} from '../lib/use-gold-lot-settings';

const price = (value?: number) => typeof value === 'number' && Number.isFinite(value) ? formatUsd2(value) : '—';

const share = (riskR: number) => (riskR === .25 ? '¼' : riskR === .5 ? '½' : String(riskR)) + ' หน่วย';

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

function Ticket({entry, now, mode, onNeedMoney}: {entry: GoldCardEntry; now: number; mode: 'live' | 'replay'; onNeedMoney?: () => void}) {
  const expired = useExpired(entry, now, mode);
  const state = expired ? 'expired' : entry.lotState;
  const lot = !expired && entry.lot?.status === 'ok' ? entry.lot : undefined;
  return <article className="magic-gold-ticket" data-lot={state} aria-label={'ตั๋ว' + entry.slotLabel}>
    <p className="magic-gold-ticket-head"><b>{entry.slotLabel}</b><small>เสี่ยง {share(entry.riskR)} · {entry.show} · ถึง {entry.untilThai}</small></p>
    <dl className="magic-levels magic-edge-levels">
      <div data-kind="stop"><dt>ตั้ง SL (ไม่มี TP)</dt><dd>{price(entry.stop)}</dd></div>
      <div data-kind="lot"><dt>lot</dt><dd>{lot ? lot.lotText : state === 'skip' ? 'ข้าม' : '—'}</dd></div>
    </dl>
    {expired ? <p className="magic-gold-notice" data-tone="warn">{GOLD_EXPIRED_TEXT}</p>
      : state === 'skip' ? <p className="magic-gold-notice" data-tone="warn"><b>{entry.lotNotice}</b></p>
      : state === 'unset' ? (onNeedMoney
        ? <button type="button" className="magic-gold-money-link" onClick={onNeedMoney}>กรอกเงินต่อ 1 หน่วย เพื่อดู lot และคัดลอก</button>
        : <p className="magic-gold-notice">{entry.lotNotice}</p>)
      : lot ? <div className="magic-gold-actions"><p className="magic-gold-notice">เสี่ยงจริง ${formatUsd2(lot.risk)}</p>
        {entry.canCopyTicket && entry.ticketText && <CopyTicket text={entry.ticketText} slot={entry.slotLabel}/>}</div>
      : <p className="magic-gold-notice" data-tone="warn">{entry.lotNotice}</p>}
  </article>;
}

/** One ticket for each slot that can be entered now, then what waits for the next candle and what is too close to its stop. */
export function GoldTickets({answer, real, now, mode, onNeedMoney}: {
  answer: GoldCardAnswer; real: MagicRealUseView; now: number; mode: 'live' | 'replay'; onNeedMoney?: () => void;
}) {
  const {pendingOpenEntries, tooCloseSlots} = real.newTrade;
  if (!answer.entries.length && !pendingOpenEntries.length && !tooCloseSlots.length) return null;
  return <div className="magic-gold-tickets">
    {answer.entries.map(entry => <Ticket key={entry.id} entry={entry} now={now} mode={mode} onNeedMoney={onNeedMoney}/>)}
    {pendingOpenEntries.map(item => <article key={item.id} className="magic-gold-ticket" data-lot="pending">
      <p className="magic-gold-ticket-head"><b>{item.slotLabel}</b><small>เสี่ยง {share(item.riskR)} · {item.message}</small></p>
      <dl className="magic-levels magic-edge-levels">
        <div data-kind="stop"><dt>SL≈ (ไม่มี TP)</dt><dd>{price(item.stop)}</dd></div>
        <div data-kind="lot"><dt>lot</dt><dd>—</dd></div>
      </dl>
    </article>)}
    {tooCloseSlots.map(item => <p key={item.slot} className="magic-gold-notice" data-tone="warn">{item.reason}</p>)}
  </div>;
}

/** Trend Buy positions only, with the stop to keep now. Nothing is listed while the data is incomplete. */
export function GoldHeld({real}: {real: MagicRealUseView}) {
  if (real.newTrade.rule === 1) return null;
  const held = real.heldPositions;
  return <section className="magic-gold-held" aria-label="ไม้ที่ถืออยู่">
    <h4>ไม้ที่ถืออยู่{!held.length && <small> · ระบบไม่มีไม้ Buy เปิดอยู่</small>}</h4>
    {held.length > 0 && <ul>{held.map(position => <li key={position.id}>
      <b>ตั้ง SL ที่ <em>{price(position.stop)}</em></b>
      <span>{position.slotLabel} · เปิด {position.openedAtThai} ที่ {price(position.entry)}</span>
      {position.noChaseNote && <small>{position.noChaseNote}</small>}
    </li>)}</ul>}
    {real.closeMissingNote && <p className="magic-gold-close">{real.closeMissingNote}</p>}
  </section>;
}

const moneyFields = [
  ['contractSize', 'contract (ออนซ์ต่อ 1 lot)'],
  ['minLot', 'lot ขั้นต่ำ'],
  ['lotStep', 'lot step'],
] as const;

/** Kept in this browser only. A blank money field stays blank: no lot is guessed. */
export function GoldMoney({settings}: {settings: GoldLotSettings}) {
  const id = useId();
  const [unit, setUnit] = useState<string>();
  const [draft, setDraft] = useState<Partial<Record<typeof moneyFields[number][0], string>>>({});
  const [lost, setLost] = useState(false);
  const number = (text: string) => { const value = Number(text); return text.trim() && Number.isFinite(value) && value > 0 ? value : null; };
  return <section className="magic-gold-money" aria-label="เงินต่อ 1 หน่วย" data-unset={settings.unitUsd === null || undefined}>
    <label htmlFor={id}>เงินที่ยอมเสียต่อ 1 หน่วย ($)</label>
    <input id={id} inputMode="decimal" autoComplete="off" placeholder="ยังไม่กรอก"
      value={unit ?? (settings.unitUsd === null ? '' : String(settings.unitUsd))}
      onChange={event => {
        const text = event.target.value;
        setUnit(text);
        const value = number(text);
        if (value !== null || !text.trim()) setLost(!saveGoldLotSettings({unitUsd: value}));
      }} onBlur={() => setUnit(undefined)}/>
    <details>
      <summary>ค่าจากโบรก: 1 lot = {settings.contractSize} oz · ขั้นต่ำ {settings.minLot} · step {settings.lotStep}</summary>
      <p>{GOLD_BROKER_SPEC_NOTE}</p>
      {moneyFields.map(([key, label]) => <label key={key}>{label}
        <input inputMode="decimal" autoComplete="off" value={draft[key] ?? String(settings[key])}
          onChange={event => {
            const text = event.target.value;
            setDraft(old => ({...old, [key]: text}));
            const value = number(text);
            if (value !== null) setLost(!saveGoldLotSettings({[key]: value}));
          }} onBlur={() => setDraft(old => ({...old, [key]: undefined}))}/></label>)}
      <button type="button" onClick={() => { resetGoldLotSettings(); setUnit(undefined); setDraft({}); }}>ล้างค่าในเครื่องนี้</button>
    </details>
    <small>{lost ? 'เบราว์เซอร์นี้ไม่ยอมบันทึก ค่าจะหายเมื่อปิดหน้า' : 'เก็บในเครื่องนี้เท่านั้น ไม่ส่งออกไปไหน'}</small>
  </section>;
}

/** Sell and the reversal Buy: folded, never a ticket, never a green "enter". */
export function GoldPractice({real, sellNote}: {real: MagicRealUseView; sellNote?: string}) {
  const {practice} = real;
  if (!practice.hasAny) return null;
  return <details className="magic-gold-practice">
    <summary>{GOLD_PRACTICE_HEADING}</summary>
    <ul>
      {practice.options.map(option => <li key={option.id}>
        <b>{option.sideTag} · {option.statusLabel}</b>
        <span>เข้า{option.estimate && '≈'} {price(option.entry)} · SL{option.estimate && '≈'} {price(option.stop)} · {option.target !== undefined ? 'เป้า ' + price(option.target) : 'เลื่อน SL ตาม'}</span>
        <small>{goldPracticeText(option.condition)}</small>
      </li>)}
      {practice.positions.map(position => <li key={position.id}>
        <b>{position.sideTag} · {position.statusLabel}</b>
        <span>เปิด {position.openedAtThai} ที่ {price(position.entry)} · SL {price(position.stop)}{position.target !== undefined && ' · เป้า ' + price(position.target)}</span>
      </li>)}
    </ul>
    {sellNote && <p className="magic-sell-note" role="note">{sellNote}</p>}
  </details>;
}

const statRows = [
  ['ไม้', 'trades'], ['ชนะ %', 'winPct'], ['รวม (R)', 'netR'], ['PF', 'pf'], ['DD (R)', 'ddR'], ['แพ้ติดสูงสุด', 'losingRun'],
] as const;

/** One column per leg. The legs are never added into one figure. */
export function GoldLegStats() {
  return <section className="magic-gold-stats" aria-label="ผลย้อนหลังแยกขา">
    <table>
      <thead><tr><th scope="col">ผลย้อนหลัง</th>{GOLD_LEG_STATS_ROWS.map(row => <th key={row.key} scope="col" data-role={row.role}>
        {row.label.replace(/ \(.*\)$/, '')}<small>{row.roleLabel}</small></th>)}</tr></thead>
      <tbody>{statRows.map(([label, key]) => <tr key={key}><th scope="row">{label}</th>
        {GOLD_LEG_STATS_ROWS.map(row => <td key={row.key}>{key === 'netR' && row.netR > 0 ? '+' + row.netR : row[key]}</td>)}</tr>)}</tbody>
    </table>
    <p><b>Buy ตามเทรนด์:</b> {GOLD_TREND_BUY_REALITY_NOTE}</p>
    <small>{GOLD_LEG_STATS_SOURCE} · R = 1 หน่วยเสี่ยง · DD = ช่วงขาดทุนสะสมลึกสุด</small>
  </section>;
}
