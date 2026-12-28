import {useEffect, useRef, type CSSProperties, type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {ChevronLeft, Eye, EyeOff, FileText, History, X} from 'lucide-react';
import {PlanMatrix} from './chart-analysis-desk-panel';
import type {DeskHistoryController, DeskHistoryEntry} from '../lib/use-desk-history';
import type {DeskHistoryGoldOption, DeskHistoryRecord} from '../lib/desk-history';
import {tallyHistoryStatuses} from '../lib/history-pin-groups';
import {goldHistoryDisplay, goldHistoryAnswered} from '../lib/gold-card-display';
import {goldLegSideTag, goldPracticeStatusLabel, isGoldPractice} from '../lib/magic-real-use';
import {deskHistoryStatusText} from '../lib/desk-history';

const clock = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const dateTime = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'medium',
});
const day = new Intl.DateTimeFormat('th-TH', {timeZone: 'Asia/Bangkok', dateStyle: 'short'});
const tfLabel = (seconds: number) => seconds >= 86400 ? seconds / 86400 + 'D'
  : seconds >= 3600 ? seconds / 3600 + 'H' : seconds / 60 + 'm';
const modeLabel = (mode: 'live' | 'replay') => mode === 'live' ? 'Live' : 'Replay';
const statusLabel: Record<DeskHistoryRecord['snapshot']['status'], string> = {
  PASS: 'PASS · ผ่านเงื่อนไข', WAIT: 'WAIT · รอ', REJECT: 'REJECT · ยกเลิก/ไม่ผ่าน', 'NO-TRADE': 'NO-TRADE · แผนจบ',
};
const followLabels: Record<string, string> = {
  none: 'ยังไม่พบเหตุการณ์', unconfirmed: 'ยังยืนยันไม่ได้', touched: 'แตะแนว/โซน',
  confirmed: 'ยืนยันเงื่อนไข', target: 'แตะเป้า', stop: 'แตะ SL', ambiguous: 'ลำดับราคาไม่ชัด',
  invalidated: 'แผนเสียโครงสร้าง', cancelled: 'ยกเลิกแผน', observed: 'เข้าเงื่อนไขเฝ้าต่อ',
  terminal: 'จบแล้ว ณ ตอนกด', unavailable: 'ไม่มีแผนให้ติดตาม',
};
const ict = (epochSeconds: number) => dateTime.format(epochSeconds * 1000) + ' ICT';
const ictMs = (epochMs: number) => dateTime.format(epochMs) + ' ICT';
const price = (value: number, precision: number) => new Intl.NumberFormat('en-US', {
  minimumFractionDigits: precision, maximumFractionDigits: precision,
}).format(value);

const practiceLabel = 'ซ้อม · ไม่ใช้เงินจริง';

function goldOptionSummary(opt: DeskHistoryGoldOption, record: DeskHistoryRecord) {
  const precision = record.basis.pricePrecision, {mode} = record.context;
  const side = goldLegSideTag(opt, mode);
  // A press whose saved result is not a pass must not read "enter" on a plan line.
  const status = isGoldPractice(opt, mode) ? goldPracticeStatusLabel(opt, opt.status, mode)
    : opt.status !== 'ready' ? 'รอ' : record.snapshot.status === 'PASS' ? 'เข้าได้' : 'มีสัญญาณ ดูผลด้านบน';
  const about = opt.estimate ? '≈' : '';
  const exit = opt.exitKind === 'tp' && opt.target !== undefined
    ? 'ออกที่เป้า' + about + ' ' + price(opt.target, precision)
    : 'ออก เลื่อน SL ตาม (' + (opt.trailAtr ?? 5) + ' ATR · ไม่มีเป้า)';
  return side + ' (' + status + ') เข้า' + about + ' ' + price(opt.entry, precision) + ' · SL' + about + ' ' + price(opt.stop, precision) + ' · ' + exit;
}

export function historyLevelSummary(record: DeskHistoryRecord) {
  const basis = record.basis;
  const precision = basis.pricePrecision;
  const gold = record.snapshot.goldPlan;
  if (gold) {
    if (gold.main) {
      return 'หลัก: ' + goldOptionSummary(gold.main, record) +
        (gold.alt ? ' | สำรอง: ' + goldOptionSummary(gold.alt, record) : '');
    }
    if (gold.state === 'open') {
      return 'ไม้จำลองของระบบเปิดครบ ' + gold.systemPositions.length + ' ช่อง' +
        (goldHistoryAnswered(record.snapshot.headline) ? '' : ' · ยังไม่เปิดไม้ใหม่');
    }
    return gold.reason ?? 'พัก · ข้อมูล H4/D1 ไม่ครบ';
  }
  const plan = record.snapshot.focus.plan ?? record.snapshot.activePlan?.candidate;
  if (plan) return 'Entry ' + plan.entryLowText + '–' + plan.entryHighText + ' · SL ' + plan.stopText +
    ' · TP1 ' + plan.targetText + (plan.netRText ? ' · Net RR ' + plan.netRText : ' · Gross RR ' + plan.grossRText);
  if (basis.stage === 'retest' && basis.edge !== undefined)
    return 'ขอบ Setup ' + price(basis.edge, precision) +
      (basis.target !== undefined ? ' · TP1 ' + price(basis.target, precision) : '') +
      (basis.kind === 'reversal' ? ' · กลับตัวที่ขอบ' : ' · ทะลุแล้วย่อ') +
      (basis.direction ? (basis.direction === 'long' ? ' Long' : ' Short') : '');
  if (record.snapshot.oldPlan)
    return 'แผนเดิม ' + (record.snapshot.oldPlan.direction === 'long' ? 'Long ' : 'Short ') +
      record.snapshot.oldPlan.edgeText + ' · ' + record.snapshot.oldPlan.endLabel;
  if (basis.stage === 'observation' && basis.edge !== undefined && basis.barrier !== undefined) {
    const low = Math.min(basis.edge, basis.barrier), high = Math.max(basis.edge, basis.barrier);
    return 'โซนสังเกต ' + price(low, precision) + '–' + price(high, precision) + ' · ยังไม่เลือกฝั่ง';
  }
  return undefined;
}

function HistoryItem({view, selected, onSelect}: {view: DeskHistoryEntry; selected: boolean; onSelect: () => void}) {
  const {record, followUp, anchorLoaded, expiredSinceClick} = view;
  const snapshot = record.snapshot;
  const levels = historyLevelSummary(record);
  const shown = goldHistoryDisplay(record);
  const context = record.context;
  const anchorText = (day.format(record.anchorBarTime * 1000) === day.format(record.asOf * 1000)
    ? '' : day.format(record.anchorBarTime * 1000) + ' ') + clock.format(record.anchorBarTime * 1000);
  return <li>
    <button type="button" className={'desk-history-item' + (selected ? ' is-selected' : '')}
      data-history-record data-history-id={record.id} data-history-status={snapshot.status}
      data-history-ordinal={record.ordinal} data-history-anchor-time={record.anchorBarTime}
      data-anchor-loaded={anchorLoaded ? 'true' : 'false'} data-follow-up-state={followUp.state}
      onClick={onSelect} aria-label={'เปิดผลเดิม #' + record.ordinal + ' · ' +
        (shown.status === 'PRACTICE' ? practiceLabel : statusLabel[shown.status]) +
        ' · ' + ictMs(record.clickedAt)}>
      <span className="desk-history-item-head">
        <span className="desk-history-ordinal">#{record.ordinal}</span>
        <strong className="desk-history-status" data-state={shown.status}>{deskHistoryStatusText(shown.status)}</strong>
        <time>{ictMs(record.clickedAt)}</time>
      </span>
      <strong className="desk-history-headline">{shown.headline}</strong>
      <span className="desk-history-reason">{shown.text(snapshot.shortReason)}</span>
      {levels && <span className="desk-history-levels" data-history-levels>{levels}</span>}
      <span className="desk-history-anchor">แท่งอ้างอิง {anchorText} ICT · {tfLabel(context.timeframeSeconds)} · {modeLabel(context.mode)}
        {anchorLoaded ? '' : ' · อยู่นอกช่วงแท่งที่โหลด'}{expiredSinceClick ? ' · หมดอายุแล้ว (อ่านประวัติได้)' : ''}</span>
      <span className="desk-history-followup" data-history-follow-up data-follow-up-state={followUp.state}>
        <b>ภายหลัง · {followLabels[followUp.state] ?? followUp.state}:</b> {followUp.summary}
      </span>
    </button>
  </li>;
}

export function DeskHistoryPanel({history, style, panelRef, onClose, contextLabel, onReport, reportDisabled}: {
  history: DeskHistoryController;
  onReport: () => void;
  reportDisabled?: boolean;
  style: CSSProperties;
  panelRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  contextLabel: string;
}) {
  const {storage, views} = history;
  return createPortal(
    <aside ref={panelRef} className="chart-analysis-history-panel" style={style} role="region"
      aria-label="ประวัติปุ่มวิเศษในเครื่อง" data-desk-history-panel data-history-context={history.contextKey}>
      <header className="desk-history-panel-head">
        <div>
          <h3><History size={16} aria-hidden="true"/> ประวัติปุ่มวิเศษ</h3>
          <p className="muted" data-history-panel-context>{contextLabel}</p>
        </div>
        <button type="button" className="desk-history-close" onClick={onClose} aria-label="ปิดประวัติปุ่มวิเศษ">
          <X size={18}/></button>
      </header>
      <button type="button" className="desk-history-report" data-old-report disabled={reportDisabled} onClick={onReport}>
        <FileText size={17} aria-hidden="true"/><span>เปิดรายงานแบบเดิม<small>ใช้ AI ตัวอื่น ไม่ใช่ Codex</small></span></button>
      <div className="desk-history-pins-control" data-history-pins-control
        data-pins-visible={history.pinsVisible ? 'true' : 'false'}>
        <button type="button" className="desk-history-pins-toggle" data-history-pins-toggle
          aria-pressed={!history.pinsVisible}
          aria-label={history.pinsVisible ? 'ซ่อนหมุดกราฟ' : 'แสดงหมุดกราฟ'}
          title={history.pinsVisible
            ? 'ซ่อนป้ายและเส้นหมุดประวัติบนกราฟชั่วคราว · ผลเดิมยังเปิดจากรายการได้'
            : 'แสดงป้ายและเส้นหมุดประวัติบนกราฟอีกครั้ง'}
          onClick={history.togglePinsVisible}>
          {history.pinsVisible ? <EyeOff size={17} aria-hidden="true"/> : <Eye size={17} aria-hidden="true"/>}
          <span>{history.pinsVisible ? 'ซ่อนหมุดกราฟ' : 'แสดงหมุดกราฟ'}</span>
        </button>
        <span className="desk-history-pins-state" role="status" data-history-pins-state>
          {history.pinsVisible
            ? 'สถานะ: กำลังแสดงหมุดบนกราฟ'
            : 'สถานะ: ซ่อนหมุดบนกราฟอยู่ · ผลเดิมยังเปิดจากรายการได้'}
        </span>
      </div>
      <p className="desk-history-policy" data-history-policy>
        เก็บในเบราว์เซอร์เครื่องนี้ · ล่าสุด {history.limit} รายการต่อบริบท (Live/Replay · symbol · TF · ชุดข้อมูล) · แยกจาก Journal · ไม่ซิงก์คลาวด์
      </p>
      {storage.phase === 'loading' && <p className="muted" role="status" data-history-loading>กำลังอ่านประวัติในเครื่อง…</p>}
      {storage.readError && <p className="negative" role="alert" data-history-read-error>{storage.readError} · ปุ่มวิเศษยังทำงานปกติ</p>}
      {storage.notice && <p className="desk-history-notice" role="status" data-history-notice>{storage.notice}</p>}
      {storage.write.state === 'error' &&
        <p className="negative" role="alert" data-history-write-error>บันทึกประวัติไม่สำเร็จ: {storage.write.message}
          {' '}· ปุ่มวิเศษยังทำงานปกติ</p>}
      {storage.write.state === 'saving' &&
        <p className="muted" role="status" data-history-save-state="saving">กำลังบันทึกประวัติในเครื่อง…</p>}
      {storage.write.state === 'saved' &&
        <p className="positive" role="status" data-history-save-state="saved">บันทึกประวัติในเครื่องแล้ว
          {storage.write.at ? ' · ' + ictMs(storage.write.at) : ''}</p>}
      {storage.write.state === 'idle' && storage.phase !== 'loading' &&
        <p className="muted" data-history-save-state="idle">บันทึกอัตโนมัติในเครื่องทุกครั้งที่ปุ่มวิเศษให้ผล</p>}
      {storage.phase !== 'loading' && !storage.readError && views.length === 0 &&
        <p className="desk-history-empty" data-history-empty>ยังไม่มีประวัติในบริบทนี้ · กดปุ่มวิเศษเพื่อบันทึกผลครั้งแรก</p>}
      {views.length > 0 && <ol className="desk-history-list" data-history-list>
        {views.map(view => <HistoryItem key={view.record.id} view={view} selected={history.selectedId === view.record.id}
          onSelect={() => history.select(view.record.id)}/>)}
      </ol>}
      <footer className="desk-history-panel-foot">
        <span>อ่านผลเดิมได้โดยไม่เรียก AI · หมุดยึดแท่งที่กด ไม่เลื่อนตามแท่งล่าสุด · ซ่อน/แสดงหมุดได้โดยไม่ลบประวัติ</span>
      </footer>
    </aside>, document.body);
}

function HistorySnapshotView({view}: {view: DeskHistoryEntry}) {
  const {record, followUp, anchorLoaded, expiredSinceClick} = view;
  const s = record.snapshot;
  const focus = s.focus;
  const context = record.context;
  const shown = goldHistoryDisplay(record);
  const reference = s.reference;
  const lines = s.chart.lines;
  return <section className="chart-analysis-history-detail" data-history-detail data-history-id={record.id}
    data-history-status={s.status} data-history-ordinal={record.ordinal} data-history-anchor-time={record.anchorBarTime}
    data-anchor-loaded={anchorLoaded ? 'true' : 'false'}>
    <div className="desk-history-snapshot-meta" data-history-meta>
      <span><b>ผล ณ ตอนกด:</b> {ict(record.asOf)} · แท่งอ้างอิง {ict(record.anchorBarTime)}</span>
      <span><b>แสดง/กดเมื่อ:</b> {ictMs(record.clickedAt)} · บันทึกในเครื่อง {ictMs(record.savedAt)}</span>
      <span><b>บริบท:</b> {context.symbol} · {tfLabel(context.timeframeSeconds)} · {modeLabel(context.mode)} · {context.datasetLabel ?? context.datasetKey}</span>
      {!anchorLoaded && <span className="negative" data-history-anchor-out-of-range>แท่งอ้างอิงอยู่นอกช่วงข้อมูลที่กราฟโหลดอยู่ · เปิดดู snapshot ได้ แต่ไม่มีหมุดบนกราฟช่วงนี้</span>}
      {expiredSinceClick && <span className="desk-history-expired-note" data-history-expired>ผลนี้หมดอายุตามเวลาปัจจุบันแล้ว · อ่านจากประวัติได้แต่ไม่ใช่แผนสด</span>}
    </div>
    <div className="desk-executive" data-desk-phase={s.phase} data-desk-status={s.status} data-desk-focus-kind={shown.practice ? 'practice' : focus.kind}>
      <div className="desk-executive-head">
        <h3>{shown.headline}</h3>
        <strong className="desk-wait-chip" data-state={shown.status}>{deskHistoryStatusText(shown.status)}</strong>
      </div>
      <p className="desk-short-reason" data-desk-reason>{shown.text(s.shortReason)}</p>
      <p className="muted" data-history-next-step><strong>ขั้นถัดไป ณ ตอนกด:</strong> {shown.text(s.nextStep)}</p>
      <section className="desk-focus" data-desk-focus data-focus-kind={shown.practice ? 'practice' : focus.kind}
        data-observation-side={focus.observation?.side} aria-label="ภาพแผน ณ ตอนกด">
        <h4 data-desk-next>{s.goldPlan ? shown.headline : focus.title}</h4>
        {focus.note && !focus.observation && <p className="desk-focus-note">{shown.text(focus.note)}</p>}
        {focus.observation && <div className="desk-observation" data-desk-observation
          data-zone-low={focus.observation.side === 'upper' ? focus.observation.edgeText : focus.observation.barrierText}
          data-zone-high={focus.observation.side === 'upper' ? focus.observation.barrierText : focus.observation.edgeText}>
          <p data-observation-zone><strong>โซนสังเกต:</strong> {focus.observation.zoneText} · {focus.observation.noSideText}</p>
          <p data-observation-next><strong>แท่งที่ต้องดู:</strong> {focus.observation.nextEvent}</p>
          <p data-observation-invalidation><strong>จุดยกเลิก:</strong> {focus.observation.invalidation}</p>
          <p data-observation-review><strong>เวลาทบทวน:</strong> {focus.observation.reviewText}</p>
        </div>}
        {!focus.observation && focus.m5Event && <dl className="desk-plan-meta" data-desk-plan-meta>
          <div><dt>เหตุการณ์ M5 ที่ต้องเห็น</dt><dd data-desk-m5-event>{focus.m5Event}</dd></div>
          {focus.invalidation && <div><dt>จุดยกเลิก</dt><dd data-desk-invalidation>{focus.invalidation}</dd></div>}
          {focus.reviewText && <div><dt>ทบทวน/หมดอายุ</dt><dd data-desk-review>{focus.reviewText}</dd></div>}
        </dl>}
        {focus.levels.length > 0 && <ul className="desk-focus-levels">
          {focus.levels.map((level, index) => <li key={index} data-focus-side={level.side} data-focus-price={level.priceText}
            data-focus-tone={level.tone}>
            <div className="desk-focus-level-title">
              <span>{level.label}</span><strong>{level.priceText}</strong>
            </div>
            {level.barrier
              ? <p className="desk-focus-barrier" data-focus-barrier>
                <span>แนวกั้นแรก <strong>{level.barrier.priceText}</strong></span>
                <span>ห่าง <strong>{level.barrier.distanceText}</strong></span>
                {level.barrier.volatilityText && <small>{level.barrier.volatilityText}</small>}
              </p>
              : level.missing && <p className="negative desk-focus-missing" data-focus-barrier="missing">
                <strong>ขาดแนวกั้นแรก:</strong> {level.missing}
              </p>}
            {level.detail && <small className="desk-focus-detail">{level.detail}</small>}
          </li>)}
        </ul>}
        {focus.plan && <div className="desk-focus-plan" data-focus-plan>
          <p className="desk-focus-plan-label">
            {focus.kind === 'confirmed' ? 'แผนที่ยืนยันครบ ณ ตอนกด · ตัวเลขชุดเดียวกับกราฟ' : 'แผน ณ ตอนกด · ยังไม่ใช่จุดเข้า'}
          </p>
          <PlanMatrix candidate={focus.plan}/>
        </div>}
      </section>
      {s.goldPlan && <section className="desk-active-plan" data-history-gold-plan data-gold-state={s.goldPlan.state}>
        <h4>แผนทอง H4 สองแผนคู่ ณ ตอนกด</h4>
        {([['แผนหลัก', s.goldPlan.main], ['แผนสำรอง', s.goldPlan.alt]] as const).map(([title, opt]) => opt && <div key={opt.id} data-history-gold-option={opt.role}>
          <p><strong>{title}:</strong> {opt.label} · {goldOptionSummary(opt, record)} · เสี่ยง {opt.riskR}R</p>
          <p className="muted"><strong>เงื่อนไข:</strong> {shown.text(opt.condition)}</p>
          <p className="muted"><strong>จุดยกเลิก:</strong> {shown.text(opt.invalidation)}</p>
          {opt.sellNote && <p className="muted"><strong>ข้อควรระวัง:</strong> {opt.sellNote}</p>}
        </div>)}
        {s.goldPlan.state === 'data' && <p className="muted">{s.goldPlan.reason ?? 'โหลดแท่ง H4/D1 ไม่ครบ · ยังไม่ตัดสิน'}</p>}
        {s.goldPlan.systemPositions.length > 0 && <div data-history-gold-system>
          <p><strong>ไม้จำลองของระบบ ({s.goldPlan.systemPositions.length} ช่อง · ไม่ใช่ไม้ที่คุณถือ):</strong></p>
          <ul>{s.goldPlan.systemPositions.map(pos => <li key={pos.id}>
            {pos.slot === 'breakout' ? 'ช่องเบรก' : 'ช่องย่อ'} · {pos.label} ({pos.riskR}R) · เข้า {price(pos.entry, record.basis.pricePrecision)} · SL {price(pos.stop, record.basis.pricePrecision)} · {pos.exitKind === 'tp' && pos.target !== undefined ? 'เป้า ' + price(pos.target, record.basis.pricePrecision) : 'ออกโดยเลื่อน SL ตาม (ไม่มีเป้า)'}
          </li>)}</ul>
        </div>}
      </section>}
      {s.activePlan && <section className="desk-active-plan" data-desk-active-plan data-stage={s.activePlan.stage}
        data-direction={s.activePlan.direction} data-plan-kind={s.activePlan.kind}>
        <h4>รายละเอียดแผน ณ ตอนกด · {s.activePlan.kindLabel} {s.activePlan.direction === 'long' ? 'Long' : 'Short'}</h4>
        <p className="desk-sequence">
          {s.activePlan.direction === 'long' ? 'Long' : 'Short'} · {s.activePlan.kindLabel} · M15 ปิดยืนยัน {clock.format(s.activePlan.setupClosedAt * 1000)} ICT
          {s.activePlan.edgeSourceRef ? ' · ขอบ ' + s.activePlan.edgeText + ' (' + s.activePlan.edgeSourceRef + ')' : ''}
          {' → ' + (s.activePlan.triggerClosedAt ? 'M5 ปิดยืนยัน ' + clock.format(s.activePlan.triggerClosedAt * 1000) + ' ICT' : 'ยังไม่ยืนยัน M5')}
        </p>
        <p className="desk-plan-condition"><strong>เงื่อนไข:</strong> {s.activePlan.condition}</p>
        <p className="desk-plan-condition"><strong>เหตุการณ์ M5:</strong> {s.activePlan.m5Event}</p>
        <p className="desk-plan-invalidation"><strong>จุดยกเลิก:</strong> {s.activePlan.invalidation}</p>
        <p className="desk-plan-invalidation"><strong>ทบทวน/หมดอายุ:</strong> {s.activePlan.reviewAtText}</p>
        {s.activePlan.waitingFor.length > 0 && <p className="desk-pending-gates"><strong>ยังไม่ผ่านเงื่อนไข:</strong> {s.activePlan.waitingFor.join(' · ')}</p>}
      </section>}
      {s.oldPlan && <section className="desk-old-plan" data-desk-old-plan data-phase={s.oldPlan.phase}>
        <h4>แผนเดิม · จบแล้ว</h4>
        <p className="desk-old-plan-summary"><strong>{s.oldPlan.summary}</strong></p>
        <p className="desk-old-plan-reason">{s.oldPlan.reason}</p>
        {s.oldPlan.history && <dl className="desk-decision-matrix" data-desk-old-plan-history>
          <div><dt>โซนเข้าเดิม</dt><dd>{s.oldPlan.history.entryText}</dd></div>
          <div><dt>SL เดิม</dt><dd>{s.oldPlan.history.slText}</dd></div>
          <div><dt>TP1 เดิม</dt><dd>{s.oldPlan.history.tp1Text}</dd></div>
          <div><dt>Gross RR เดิม</dt><dd>{s.oldPlan.history.grossR}</dd></div>
          <div><dt>Net RR เดิม</dt><dd>{s.oldPlan.history.netR ?? 'ยังยืนยันไม่ได้'}</dd></div>
        </dl>}
        {s.oldPlan.history?.note && <p className="muted">{s.oldPlan.history.note}</p>}
      </section>}
      {s.parkedPlans.length > 0 && <section className="desk-parked" data-history-parked>
        <p><strong>พักแผนจากหลักฐาน M1 ({s.parkedPlans.length}):</strong> {s.parkedPlans.map(plan => plan.reason).join(' · ')}</p>
      </section>}
      {s.m1 && (s.m1.status === 'missing' || s.m1.status === 'gap') && <p className="desk-m1-limitation" data-history-m1>
        <strong>ข้อจำกัด M1:</strong> {s.m1.detail}
      </p>}
      <p className="desk-reference" data-desk-reference>
        {context.datasetLabel ?? context.datasetKey} · {modeLabel(context.mode)} · แท่งปิดล่าสุด M15 {reference.lastM15 !== undefined ? ict(reference.lastM15) : '—'}
        {' / M5 '}{reference.lastM5 !== undefined ? ict(reference.lastM5) : '—'} · อ้างอิง {ict(reference.asOf)}
        {reference.quote && ' · Bid/Ask ' + price(reference.quote.bid, record.basis.pricePrecision) + '/' +
          price(reference.quote.ask, record.basis.pricePrecision) + ' ณ ' + ict(reference.quote.time)}
        {' · '}<span className="desk-expiry" data-desk-expiry={s.expired ? 'expired' : s.usable ? 'fresh' : 'unavailable'}
          data-expires-at={reference.expiresAt}>{reference.expiryLabel}</span>
      </p>
      {lines.length > 0 && <details className="desk-diagnostics desk-history-lines" data-history-lines>
        <summary>เส้นและระดับที่แสดงบนกราฟ ณ ตอนกด ({lines.length})</summary>
        <ul className="chart-analysis-desk-list">{lines.map((line, index) => <li key={index}
          data-history-line={line.kind} data-low={line.low} data-high={line.high}>
          {shown.practice ? 'ซ้อม ' : ''}{line.label} · {line.low === line.high ? line.low : line.low + '–' + line.high} ({line.kind})</li>)}</ul>
      </details>}
      <p className="desk-attribution"><strong>เหตุผล ณ ตอนกด:</strong> {shown.text(s.reason)}</p>
    </div>
    <section className="desk-history-followup-block" data-history-detail-followup data-follow-up-state={followUp.state}
      aria-label="เหตุการณ์ภายหลังแยกจากผล ณ ตอนกด">
      <h4>เหตุการณ์ภายหลัง · แยกจากผล ณ ตอนกด</h4>
      <p className="desk-history-followup-summary" data-follow-up-summary>{followUp.summary}</p>
      <p className="muted">ประเมินจากแท่งปิดที่โหลดได้หลังเวลากดถึง {followUp.cutoff > 0 ? ict(followUp.cutoff) : '—'}
        {' '}· ระบบไม่ได้เฝ้าตลาดขณะปิดเว็บ · ไม่สรุป fill กำไร หรือขาดทุน · สถานะด้านบนคือ snapshot เดิมไม่ถูกเขียนทับ</p>
    </section>
  </section>;
}

/** The presses behind one chart badge, so each of them is one tap away. */
function HistoryGroupList({group, onSelect}: {group: readonly DeskHistoryEntry[]; onSelect: (id: string) => void}) {
  return <section className="desk-history-group" data-history-group>
    <p className="desk-history-group-tally" data-history-group-tally>
      {tallyHistoryStatuses(group.map(view => goldHistoryDisplay(view.record).status)).map(({status, count}) =>
        <strong key={status} className="desk-history-status" data-state={status}>{deskHistoryStatusText(status)} {count} ครั้ง</strong>)}
    </p>
    <ol className="desk-history-list" data-history-group-list>
      {group.map(view => <HistoryItem key={view.record.id} view={view} selected={false} onSelect={() => onSelect(view.record.id)}/>)}
    </ol>
  </section>;
}

/** Lives beside the magic button, not inside it: the button starts over on every Replay bar, an open history must not. */
export function DeskHistoryDialog({history}: {
  history: Pick<DeskHistoryController, 'selected' | 'group' | 'select' | 'backToGroup'>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const {selected, group} = history;
  const listed = group.length > 0;
  const title = !selected && listed ? 'ประวัติที่ป้ายนี้ · ' + group.length + ' ครั้ง' : 'ประวัติปุ่มวิเศษ · ภาพ ณ ตอนกด';
  const selectedId = selected?.record.id;
  const lastOpened = useRef<string | undefined>(undefined);
  // The list and a press share one dialog: a press starts at its top, and going back returns to the same row.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!selectedId && !listed) {
      lastOpened.current = undefined;
      if (dialog.open) dialog.close();
    } else if (!dialog.open) {
      lastOpened.current = selectedId;
      dialog.showModal();
      dialog.scrollTop = 0;
    } else if (selectedId) {
      lastOpened.current = selectedId;
      dialog.scrollTop = 0;
      dialog.querySelector<HTMLElement>('[data-history-back]')?.focus({preventScroll: true});
    } else if (lastOpened.current) {
      const row = dialog.querySelector<HTMLElement>('[data-history-record][data-history-id="' + CSS.escape(lastOpened.current) + '"]');
      row?.focus({preventScroll: true});
      row?.scrollIntoView({block: 'center'});
    }
  }, [selectedId, listed]);
  return <dialog ref={dialogRef} className="modal chart-analysis-dialog chart-analysis-dialog-desk chart-history-dialog"
    aria-label={title} aria-modal="true" onClose={() => history.select(null)}>
    <header className="modal-head">
      <h2>{title}</h2>
      <div className="desk-dialog-actions">
        <form method="dialog"><button type="submit" className="icon-button" aria-label="ปิดประวัติ"><X size={20}/></button></form>
      </div>
    </header>
    {selected && listed && <button type="button" className="desk-history-back" data-history-back onClick={history.backToGroup}>
      <ChevronLeft size={17} aria-hidden="true"/><span>กลับไปรายการ {group.length} ครั้ง</span></button>}
    <p className="desk-history-readonly-note" data-history-readonly-note>
      {!selected && listed ? 'กดรายการเพื่อดูภาพ ณ ตอนนั้น · ไม่เรียก AI และไม่เปลี่ยนแผนสด'
        : 'อ่าน snapshot ที่บันทึกไว้ในเครื่อง · ไม่เรียก AI และไม่เปลี่ยนแผนสด · สถานะที่เห็นคือ ณ เวลาที่กด'}
    </p>
    {selected ? <HistorySnapshotView view={selected}/>
      : listed ? <HistoryGroupList group={group} onSelect={history.select}/>
      : <p className="muted">ไม่พบรายการประวัติในบริบทนี้</p>}
  </dialog>;
}

export function HistoryTrigger({history, onToggle, buttonRef, open}: {
  history: DeskHistoryController; onToggle: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>; open: boolean;
}) {
  const count = history.views.length;
  return <button ref={buttonRef} type="button" className={'chart-analysis-history-button' + (open ? ' is-open' : '')}
    onClick={onToggle} aria-label={'ประวัติปุ่มวิเศษ · ' + count + ' รายการในบริบทนี้'}
    aria-expanded={open} aria-haspopup="dialog"
    title={'ประวัติปุ่มวิเศษในเครื่อง · เปิดดูผลเดิมโดยไม่เรียก AI' + (history.pinsVisible ? '' : ' · หมุดกราฟซ่อนอยู่')}
    data-history-trigger data-history-count={count} data-save-state={history.storage.write.state}
    data-pins-visible={history.pinsVisible ? 'true' : 'false'}>
    <History size={18} aria-hidden="true"/>
    {count > 0 && <span className="chart-analysis-history-count" aria-hidden="true">{count > 99 ? '99+' : count}</span>}
  </button>;
}
