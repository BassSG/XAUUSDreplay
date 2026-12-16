import {analysisPeriodWindow, type ChartAnalysis, type ChartAnalysisResult} from '../lib/chart-analysis';
import {deskSections, deskSourceLabels, type DeskSourceKey, type DeskSourceState, type DeskSourceStatus} from '../lib/chart-analysis-desk';
import {chartDeskFrameRows, chartDeskLevels, chartDeskVisibleText} from '../lib/desk-chart-levels';
import {deskPlanSelectionRule, type DeskEntryResult, type DeskGate} from '../lib/desk-entry-plan';
import type {DeskActivePlan, DeskOldPlan, DeskWatchBrief, DeskWatchZone} from '../lib/desk-watch-brief';
import type {chartDeskOutlook} from '../lib/desk-chart-outlook';
import type {DeskCollection} from '../lib/desk-sources';

const date = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short',
});
const day = new Intl.DateTimeFormat('th-TH', {timeZone: 'Asia/Bangkok', dateStyle: 'short'});
const number = new Intl.NumberFormat('th-TH');
const time = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const shortTime = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const labels: Record<number, string> = {604800: 'W1', 86400: 'D1', 14400: 'H4', 3600: 'H1', 900: 'M15', 300: 'M5', 60: 'M1'};
const external: Record<string, string> = {
  '06': 'ยังไม่ประเมิน DXY · ไม่มีแหล่ง DXY ที่มีสิทธิ์และเวลาตรงรอบนี้',
  '07': 'ยังไม่ประเมิน SPDR/ETF · ยังไม่มีข้อมูล holdings/flow ที่ยืนยันเวลาได้',
  '08': 'ยังไม่ประเมินความเสี่ยงจากข่าว/ปฏิทิน · การขาดปฏิทินไม่แปลว่าไม่มีข่าว',
  '09': 'ยังไม่ตรวจคุณภาพแหล่งข่าวในรอบนี้',
  '17': 'ยังไม่มีผลตลาดที่จับคู่กับ Forecast นี้ · เปิด Register ด้านล่างเพื่อตรวจย้อนหลัง ไม่ถือว่ารายการจำลองเป็นผลจริง',
};
const biasLabel = {long: 'ให้น้ำหนักฝั่ง Long', short: 'ให้น้ำหนักฝั่ง Short', wait: 'ยังไม่ชี้ฝั่ง'};
const stateLabel: Record<DeskSourceState | 'pending', string> = {
  verified: 'ตรวจแล้ว', partial: 'ข้อมูลบางส่วน', stale: 'ล้าสมัย',
  missing: 'ไม่ประเมิน (ขาดหลักฐาน)', blocked: 'ติดสิทธิ์/แหล่ง', pending: 'กำลังตรวจ',
};
const gateLabel = (gate: DeskGate | undefined) => !gate || gate.state === 'pending' ? 'กำลังตรวจ'
  : gate.state === 'verified' ? 'ตรวจแล้ว' : gate.state === 'partial' ? 'ข้อมูลบางส่วน · ยังไม่ประเมินเต็ม' : 'ไม่ประเมิน';
const stampShort = (value: number) => shortTime.format(value * 1000);

export function PlanMatrix({candidate}: {candidate: NonNullable<DeskActivePlan['candidate']>}) {
  return <dl className="desk-decision-matrix" data-desk-plan-matrix data-direction={candidate.direction}>
    <div><dt>โซน {candidate.direction === 'long' ? 'Long' : 'Short'} (Bid)</dt><dd data-plan-field="entry">{candidate.entryLowText}–{candidate.entryHighText}</dd></div>
    <div><dt>SL ตามโครงสร้าง M5</dt><dd data-plan-field="sl">{candidate.stopText}</dd></div>
    <div><dt>TP1 จากแนวกั้น</dt><dd data-plan-field="tp1">{candidate.targetText}<small className="desk-plan-source"> {candidate.targetSource}</small></dd></div>
    <div><dt>Gross RR จากโครงสร้าง</dt><dd data-plan-field="gross">{candidate.grossRText}</dd></div>
    <div><dt>Net RR สุทธิ · ขั้นต่ำ 1.10</dt><dd data-plan-field="net">{candidate.netRText ?? 'ยังยืนยันไม่ได้'}</dd></div>
    <div><dt>ระยะถึง TP1 / SL</dt><dd data-plan-field="distances">{candidate.rewardDistanceText} / {candidate.riskDistanceText}</dd></div>
    <div><dt>ความผันผวน M15 เฉลี่ย</dt><dd>{candidate.volatilityText}</dd></div>
  </dl>;
}

function OldPlanBlock({plan}: {plan: DeskOldPlan}) {
  return <section className="desk-old-plan" data-desk-old-plan data-phase={plan.phase ?? 'old'}>
    <h4>แผนเดิม · จบแล้ว</h4>
    <p className="desk-old-plan-summary"><strong>{plan.summary}</strong></p>
    <p className="desk-old-plan-reason">{plan.reason}</p>
    <p className="muted">Entry / SL / TP1 / RR และคำชวนทำแผนเดิมถูกซ่อนจากรายการปัจจุบันและกราฟแล้ว · การแตะแนวหรือเป้าหมายหลังแผนจบไม่ใช่สัญญาณเข้าและไม่ใช่หลักฐาน fill</p>
    {plan.history && <details className="desk-diagnostics desk-old-plan-history" data-desk-old-plan-history>
      <summary>ประวัติแผนเดิม (Entry/SL/TP1/RR) · ไม่ใช่แผนปัจจุบัน</summary>
      <dl className="desk-decision-matrix">
        <div><dt>โซนเข้าเดิม</dt><dd>{plan.history.entryText}</dd></div>
        <div><dt>SL เดิม</dt><dd>{plan.history.slText}</dd></div>
        <div><dt>TP1 เดิม</dt><dd>{plan.history.tp1Text}</dd></div>
        <div><dt>Gross RR เดิม</dt><dd>{plan.history.grossR}</dd></div>
        <div><dt>Net RR เดิม</dt><dd>{plan.history.netR ?? 'ยังยืนยันไม่ได้'}</dd></div>
      </dl>
      {plan.history.targetSource && <p className="muted">แนวกั้นเดิม: {plan.history.targetSource}</p>}
      <p className="muted">{plan.history.note}</p>
    </details>}
  </section>;
}

function ActivePlanBlock({plan, showMatrix = true}: {plan: DeskActivePlan; showMatrix?: boolean}) {
  const long = plan.direction === 'long';
  const heading = plan.stage === 'confirmed' ? 'แผนที่ยืนยันครบ · พร้อมพิจารณา'
    : plan.stage === 'retest' ? 'แผนหลักที่กำลังรอจังหวะ · ยังไม่เข้า'
    : plan.stage === 'evidence' ? 'Setup ที่รอหลักฐานเพิ่ม · ยังไม่เข้า'
    : 'แผนที่รอเงื่อนไข · ยังไม่ผ่าน';
  return <section className="desk-active-plan" data-desk-active-plan data-stage={plan.stage}
    data-direction={plan.direction} data-plan-kind={plan.kind}>
    <h4>{heading} · {plan.kindLabel}</h4>
    <p className="desk-sequence">
      {long ? 'Long' : 'Short'} · {plan.kindLabel} · M15 ปิดยืนยัน {stampShort(plan.setupClosedAt)} · ขอบ {plan.edgeText} ({plan.edgeSourceRef})
      {' → ' + (plan.triggerClosedAt ? 'M5 ทดสอบและปิดยืนยัน ' + stampShort(plan.triggerClosedAt) : 'รอ M5 ทดสอบและปิดยืนยัน')}
    </p>
    <p className="desk-plan-condition" data-plan-field="m5-event"><strong>เหตุการณ์ M5 ที่ต้องเห็น:</strong> {plan.m5Event}</p>
    <p className="desk-plan-invalidation" data-plan-field="invalidation"><strong>จุดยกเลิก:</strong> {plan.invalidation}</p>
    <p className="desk-plan-invalidation" data-plan-field="review"><strong>ทบทวน/หมดอายุ:</strong> {plan.reviewAtText}</p>
    {showMatrix && (plan.candidate ? <PlanMatrix candidate={plan.candidate}/> : <dl className="desk-decision-matrix" data-desk-plan-matrix>
      <div><dt>ขอบ Setup</dt><dd data-plan-field="edge">{plan.edgeText}</dd></div>
      <div><dt>แนวกั้นแรก / TP1 ที่ตรวจไว้</dt><dd data-plan-field="tp1">{plan.barrier ? plan.barrier.priceText : 'ยังไม่มี'}
        {plan.barrier && <small className="desk-plan-source"> {plan.barrier.label}</small>}</dd></div>
      <div><dt>ระยะถึงแนวกั้นแรก</dt><dd data-plan-field="distance">{plan.barrier
        ? plan.barrier.distanceText + (plan.barrier.volatilityText ? ' (' + plan.barrier.volatilityText + ')' : '')
        : 'ยังคำนวณไม่ได้'}</dd></div>
      <div><dt>Entry / SL / RR</dt><dd data-plan-field="pending">ยังไม่คำนวณจนมี M5 ยืนยัน</dd></div>
    </dl>)}
    <p className="desk-plan-condition"><strong>ขั้นถัดไป:</strong> {plan.condition}</p>
    <p className="desk-plan-invalidation">{plan.invalidation}</p>
    {plan.waitingFor.length > 0 && <p className="desk-pending-gates" data-desk-pending-gates>
      <strong>ยังไม่ผ่านเงื่อนไข:</strong> {plan.waitingFor.join(' · ')}</p>}
  </section>;
}

function ZoneCard({zone, precision}: {zone: DeskWatchZone; precision: number}) {
  const long = zone.side === 'upper';
  const title = (long ? 'ฝั่งบน · Long' : 'ฝั่งล่าง · Short') + ' · เฝ้า ' + zone.priceText;
  const tag = zone.origin === 'active'
    ? zone.stage === 'retest' ? 'รอ M5 ยืนยัน' : zone.stage === 'confirmed' ? 'แผนยืนยันแล้ว' : 'แผนกำลังรอเงื่อนไข'
    : 'แนวจากแท่งปิด';
  const text = (value: number) => value.toFixed(precision);
  return <li data-watch-zone={zone.side} data-origin={zone.origin} data-stage={zone.stage} data-price={zone.price}
    data-timeframe={zone.timeframeSeconds} data-close-time={zone.closedAt} data-source-ref={zone.sourceRef}
    data-barrier-price={zone.barrier?.price ?? ''}>
    <div className="desk-level-title"><strong>{title}</strong><span>{tag}</span></div>
    <p>{zone.why}</p>
    <p><strong>รออะไร:</strong> {zone.condition}</p>
    {zone.barrier
      ? <p data-zone-barrier><strong>แนวกั้นแรก:</strong> {text(zone.barrier.price)} · {zone.barrier.label} · ห่างจากแนว {text(zone.barrier.distance)}
          {zone.volatilityMultiple !== undefined && ' (' + zone.volatilityMultiple.toFixed(2) + ' × ช่วง M15 เฉลี่ย)'}</p>
      : <p className="negative" data-zone-barrier="missing"><strong>ขาดระยะ/แนวกั้นแรก:</strong> {zone.missing ?? 'ยังคำนวณแนวกั้นแรกไม่ได้'} · ยังไม่มีแผนที่ผ่าน</p>}
    {zone.origin === 'fresh' && <p><strong>ยกเลิกฝั่งนี้เมื่อ:</strong> {zone.invalidation}</p>}
    <small>ที่มา: {zone.bar ? 'OHLC เปิด ' + text(zone.bar.open) + ' / สูง ' + text(zone.bar.high) + ' / ต่ำ ' + text(zone.bar.low) + ' / ปิด ' + text(zone.bar.close) + ' · ' : ''}{zone.kindLabel} · {zone.sourceRef} · ปิด {date.format(zone.closedAt * 1000)} ICT</small>
  </li>;
}

export function DeskSourceStatusList({statuses, pending}: {statuses?: readonly DeskSourceStatus[]; pending?: boolean}) {
  if (pending) return <p className="muted desk-source-pending" data-desk-sources="pending" role="status">
    กำลังตรวจแหล่งข้อมูลเสริม DXY / SPDR / ข่าว / ยีลด์ · ระหว่างนี้ยังไม่ประเมินส่วนที่ยังไม่ยืนยัน
  </p>;
  if (!statuses?.length) return null;
  return <section className="chart-analysis-desk-sources desk-source-panel" aria-label="สถานะแหล่งข้อมูล">
    <h3>แหล่งข้อมูลและเวลาที่ตรวจ</h3>
    <ul className="chart-analysis-desk-list">
      {statuses.map(status => <li key={status.key} data-source-key={status.key} data-source-state={status.state}>
        <strong>{deskSourceLabels[status.key]}</strong>
        <span className="desk-source-state"> · {stateLabel[status.state]}</span>
        {status.source ? <span className="muted"> · {status.source}</span> : null}
        {status.observedAt ? <span className="muted"> · {date.format(status.observedAt * 1000)} ICT</span> : null}
        <small className="desk-source-detail"> {status.detail}</small>
      </li>)}
    </ul>
  </section>;
}

export function DeskAnalysisReport({chart, answer, outlook, entry, brief, collection}: {
  chart: ChartAnalysis; answer?: ChartAnalysisResult; outlook: ReturnType<typeof chartDeskOutlook>;
  entry: DeskEntryResult; brief: DeskWatchBrief; collection?: DeskCollection;
}) {
  const {strategic, tactical} = outlook;
  const {setup, trigger, phase, quote, context, volatility} = entry;
  const status = brief.status;
  const coverage = [{timeframeSeconds: chart.timeframeSeconds, history: chart.history}, ...(chart.contextFrames ?? [])]
    .sort((a, b) => b.timeframeSeconds - a.timeframeSeconds);
  const levels = chartDeskLevels(chart);
  const sessions = levels.sessions;
  const sessionMaxDelta = Math.max(0.01, ...sessions.map(row => Math.abs(row.close - row.open)));
  const frames = chartDeskFrameRows(chart);
  const precision = chart.pricePrecision ?? 2;
  const costsVerified = entry.plan?.netR !== undefined;
  const forecastReason = chartDeskVisibleText(answer?.reason, costsVerified);
  const statuses = collection?.statuses ?? chart.deskStatus ?? [];
  const evidence = collection?.evidence ?? chart.deskEvidence ?? {};
  const sourceStatus = (key: DeskSourceKey) => statuses.find(item => item.key === key);
  const sourceText = (key: DeskSourceKey) => evidence[key]?.summary;
  const sourceDetail = (key: DeskSourceKey) => {
    const statusItem = sourceStatus(key);
    const text = sourceText(key);
    const statusText = statusItem ? stateLabel[statusItem.state] + ' · ' + statusItem.detail : undefined;
    return [text, statusText && statusText !== text ? statusText : undefined].filter(Boolean).join(' · ');
  };
  const stamp = (value: number | undefined) => {
    if (value === undefined) return 'ยังไม่พร้อม';
    const sameDay = day.format(value * 1000) === day.format(chart.asOf * 1000);
    return (sameDay ? '' : day.format(value * 1000) + ' ') + time.format(value * 1000);
  };

  function fallback(id: string) {
    if (id === '03') return chartDeskVisibleText(answer?.overview, costsVerified);
    if (id === '05') return chart.indicators.length
      ? 'อินดิเตอร์ที่ส่งจริง: ' + chart.indicators.map(indicator => indicator.name).join(' · ')
      : 'ใช้โครงสร้างราคาจากแท่งปิด Eightcap เป็นหลัก';
    if (id === '10') return levels.dailySr?.summary;
    if (id === '11') return levels.carryOver?.summary;
    if (id === '13') return brief.noZoneReason ?? brief.nextStep;
    if (id === '15') return brief.activePlan?.invalidation ?? 'เมื่อมี Setup ใหม่ ให้ยกเลิกถ้า M15 หรือ M5 ปิดกลับถึงขอบที่เพิ่งผ่าน';
    return undefined;
  }

  function sourceSection(id: string) {
    if (id === '06') {
      const dxy = sourceDetail('dxy') || external['06'];
      const yields = context.yields.state === 'verified' ? '' : ' · ยีลด์: ไม่ประเมิน · ' + context.yields.detail;
      return <><p>{dxy}{yields}</p><p className="muted">DXY และยีลด์เป็นคนละชั้นกับราคาทอง; ยังไม่ประเมินเมื่อแหล่งหรือเวลาไม่ตรงรอบ</p></>;
    }
    if (id === '07') return <>
      <p>{sourceDetail('spdr') || external['07']}</p>
      <p className="muted">SPDR GLD official holdings ใช้เป็นภาพกลาง ไม่ใช่ Trigger และไม่ใช่กระแส ETF ทั้งตลาด</p>
    </>;
    if (id === '08') {
      const macro = sourceDetail('macro') || external['08'];
      const partial = sourceStatus('macro')?.state !== 'verified';
      return <><p>{macro}</p>
        {partial && <p className="muted">ยังไม่ประเมินความเสี่ยงข่าวเต็มรูปแบบ · การขาดปฏิทินข่าวไม่แปลว่าไม่มีข่าว</p>}</>;
    }
    if (id === '09') return <p>{sourceDetail('macro') || external['09']}</p>;
    if (id === '17') return <p>{sourceDetail('audit') || external['17']}</p>;
    return undefined;
  }

  function sourceLinks() {
    const links = new Map<string, string>();
    for (const item of Object.values(evidence)) {
      for (const link of item?.links ?? []) links.set(link.url, link.label);
    }
    if (!links.size) return null;
    return <ul className="desk-source-links" aria-label="ลิงก์แหล่งข้อมูล">
      {[...links].slice(0, 8).map(([url, label]) => <li key={url}>
        <a href={url} target="_blank" rel="noreferrer">{label}</a>
      </li>)}
    </ul>;
  }

  const activeDirection = brief.activePlan?.direction;
  const conflictNote = brief.activePlan && (outlook.conflict || (outlook.strategic.bias !== 'wait' && activeDirection !== outlook.strategic.bias));

  const focus = brief.focus;
  return <section className="chart-analysis-desk-report" data-desk-brief-status={brief.status}
    data-desk-brief-phase={phase} data-desk-brief-expired={brief.expired ? 'true' : undefined}>
    <div className="desk-executive" data-desk-phase={phase} data-desk-status={brief.status} data-desk-focus-kind={focus.kind}>
      <div className="desk-executive-head"><h3>{brief.headline}</h3><strong className="desk-wait-chip" data-state={status}>{status}</strong></div>
      <p className="desk-short-reason" data-desk-reason>{brief.shortReason}</p>
      <section className="desk-focus" data-desk-focus data-focus-kind={focus.kind}
        data-observation-side={focus.observation?.side}
        data-frame-low={brief.frame ? brief.frame.bar.low : undefined}
        data-frame-high={brief.frame ? brief.frame.bar.high : undefined}
        aria-label="สิ่งที่ต้องเฝ้าหรือเหตุผลที่ยังไม่มีจุดเข้า">
        <h4 data-desk-next>{focus.title}</h4>
        {focus.note && !focus.observation && <p className="desk-focus-note">{focus.note}</p>}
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
          {focus.levels.map(level => <li key={level.side + level.label + level.priceText}
            data-focus-side={level.side} data-focus-price={level.priceText} data-focus-tone={level.tone}>
            <div className="desk-focus-level-title">
              <span>{level.label}</span>
              <strong>{level.priceText}</strong>
            </div>
            {level.barrier
              ? <p className="desk-focus-barrier" data-focus-barrier>
                <span>แนวกั้นแรก <strong>{level.barrier.priceText}</strong></span>
                <span>ห่าง <strong>{level.barrier.distanceText}</strong></span>
                {level.barrier.volatilityText && <small>{level.barrier.volatilityText}</small>}
                {level.barrier.label && level.barrier.label !== 'แนวกั้นแรก' && <small>{level.barrier.label}</small>}
              </p>
              : <p className="negative desk-focus-missing" data-focus-barrier="missing">
                <strong>ขาดแนวกั้นแรก:</strong> {level.missing}
              </p>}
            {level.detail && <small className="desk-focus-detail">{level.detail}</small>}
          </li>)}
        </ul>}
        {focus.plan && <div className="desk-focus-plan" data-focus-plan>
          <p className="desk-focus-plan-label">
            {focus.kind === 'confirmed' ? 'แผนที่ยืนยันครบ · ตัวเลขชุดเดียวกับกราฟ' : 'แผนที่ยังไม่ผ่านทุกเงื่อนไข · ยังไม่ใช่จุดเข้า'}
          </p>
          <PlanMatrix candidate={focus.plan}/>
        </div>}
      </section>
      {brief.m1 && (brief.m1.status === 'missing' || brief.m1.status === 'gap') &&
        <p className="desk-m1-limitation" data-desk-m1-limitation data-m1-status={brief.m1.status}>
          <strong>ประเมินด้วย M15/M5 ตามกฎเดิม · ข้อจำกัด M1:</strong> {brief.m1.detail}
        </p>}
      {brief.parkedPlans.length > 0 && <section className="desk-parked" data-desk-parked aria-label="แผนที่ถูกพักจากหลักฐาน M1">
        <p data-desk-parked-summary><strong>พักแผนจากแผนหลัก ({brief.parkedPlans.length}):</strong>{' '}
          {brief.parkedPlans.map(plan => plan.kind === 'reversal' ? 'กลับตัวที่ขอบ' : 'ทะลุแล้วย่อ').join(' · ')}
          {' '}· M1 ระงับก่อน M5 ยืนยัน · ไม่มี trigger หรือ fill · รอ M5 ปิดยืนยันการยกเลิก</p>
        <details className="desk-diagnostics" data-desk-parked-details>
          <summary>หลักฐาน M1 ของแผนที่พัก · ไม่ใช่แผนหลัก</summary>
          {brief.parkedPlans.map((plan, index) => <div key={index} className="desk-parked-item" data-parked-kind={plan.kind}
            data-parked-direction={plan.direction} data-parked-edge={plan.edge} data-parked-m1-close={plan.barClosedAt}>
            <p>{plan.reason}</p>
            <small>M1 แท่ง {stamp(plan.barTime)} ICT · High {plan.barHigh.toFixed(precision)} / Low {plan.barLow.toFixed(precision)}
              {' '}· ขอบ {plan.edge.toFixed(precision)} · TP1 {plan.target.toFixed(precision)} · ไม่ใช่กำไรหรือ fill</small>
          </div>)}
        </details>
      </section>}
      <p className="desk-reference" data-desk-reference>
        {chart.source ?? 'ไม่ทราบแหล่งข้อมูล'} · {chart.mode === 'replay' ? 'Replay ย้อนหลัง · เวลาจำลอง' : 'Live'}
        {' · แท่งปิดล่าสุด M15 ' + stamp(brief.reference.lastM15) + ' / M5 ' + stamp(brief.reference.lastM5)}
        {' · อ้างอิง ' + day.format(chart.asOf * 1000) + ' ' + time.format(chart.asOf * 1000) + ' ICT'}
        {quote && ' · Bid/Ask ' + quote.bid.toFixed(precision) + '/' + quote.ask.toFixed(precision) + ' ณ ' + stamp(quote.time)}
        {' · '}<span className="desk-expiry" data-desk-expiry={brief.expired ? 'expired' : brief.usable ? 'fresh' : 'unavailable'}
          data-expires-at={brief.reference.expiresAt}>{brief.reference.expiryLabel}</span>
      </p>
      {conflictNote && <p className="desk-conflict" role="status" data-desk-conflict>
        {outlook.conflict && 'กรอบเวลาให้ทิศทางขัดกัน · คง Bias WAIT และไม่ใช้คะแนนโหวตเลื่อนสถานะ · '}
        {outlook.strategic.bias !== 'wait' && activeDirection && activeDirection !== outlook.strategic.bias &&
          'แผน ' + (activeDirection === 'long' ? 'Long' : 'Short') + ' สวน Bias ภาพใหญ่ (' +
          (outlook.strategic.bias === 'long' ? 'Long' : 'Short') + ') · ใช้เป็นแผนระยะสั้นและรอ confirmation'}
      </p>}
      {brief.oldPlan && <details className="desk-diagnostics desk-old-plan-details" data-desk-old-plan-details>
        <summary>แผนเดิมที่จบแล้ว · {brief.oldPlan.summary} · ดูเหตุผล/ประวัติ</summary>
        <OldPlanBlock plan={brief.oldPlan}/>
      </details>}
      {brief.activePlan && <details className="desk-diagnostics desk-active-plan-details" data-desk-active-plan-details>
        <summary>รายละเอียดแผนที่กำลังติดตาม · {brief.activePlan.stage === 'confirmed' ? 'ยืนยันครบแล้ว' : 'ยังไม่เข้า'}</summary>
        <ActivePlanBlock plan={brief.activePlan} showMatrix={false}/>
      </details>}
      {entry.candidates && entry.candidates.length > 0 && <details className="desk-diagnostics desk-plan-audit" data-desk-plan-audit>
        <summary>แผนที่ค้นพบ · เหตุผลคัดออก/จัดอันดับ ({entry.candidates.length})</summary>
        <ul className="chart-analysis-desk-list">
          {entry.candidates.map((candidate, index) => <li key={index} data-candidate-status={candidate.status}
            data-candidate-selected={candidate.selected ? 'true' : 'false'} data-candidate-kind={candidate.kind}
            data-candidate-direction={candidate.direction} data-candidate-edge={candidate.edge}>
            <strong>{candidate.kind === 'reversal' ? 'กลับตัวที่ขอบ' : 'ทะลุแล้วย่อ'} {candidate.direction === 'long' ? 'Long' : 'Short'}
              {' '}{candidate.edge.toFixed(precision)}</strong>
            {' · '}{candidate.phase}{' · '}{candidate.status === 'eligible' ? 'ใช้ได้' : candidate.status === 'parked' ? 'พักแผน'
              : candidate.status === 'unavailable' ? 'ประเมินไม่ได้' : 'จบแล้ว'}{candidate.selected ? ' · แผนหลัก' : ''}
            <small className="desk-plan-source">{candidate.rankReason}{candidate.excludedReason ? ' · ' + candidate.excludedReason : ''}</small>
          </li>)}
        </ul>
        <p className="muted">กติกาคงที่: {deskPlanSelectionRule}</p>
      </details>}
      {brief.watchZones.length > 0 && <details className="desk-diagnostics desk-watch-details" data-desk-watch-details>
        <summary>รายละเอียดโซนเฝ้า · ที่มา เงื่อนไข และจุดยกเลิก ({brief.watchZones.length})</summary>
        <section className="desk-watch-levels" aria-label="โซนเฝ้าถัดไป" data-desk-watch-zones>
          <ul>{brief.watchZones.map(zone => <ZoneCard key={zone.side + zone.origin + zone.price} zone={zone} precision={precision}/>)}</ul>
        </section>
      </details>}
      <details className="desk-diagnostics desk-reference-details" data-desk-reference-details>
        <summary>แนวอ้างอิงและกรอบในรายละเอียด · คู่แคบ/เซสชัน/ข้อมูลที่ขาด{brief.references.length ? ' (' + brief.references.length + ')' : ''}</summary>
        <section className="desk-references" aria-label="แนวอ้างอิง" data-desk-references>
          {brief.frame && <p className="desk-frame" data-desk-frame>{brief.frame.text} · ใช้เป็นกรอบอ้างอิงเท่านั้น ไม่สร้างจุดเข้าอัตโนมัติจาก High/Low แท่งเดียว</p>}
          {brief.references.length > 0 && <ul>{brief.references.map((item, index) => <li key={index}
            data-reference-price={item.price} data-draw={item.draw ? 'true' : 'false'}
            className={item.draw ? 'desk-reference-item' : 'desk-reference-item is-muted'}>
            <strong>{item.label} {item.priceText}</strong><span> · {item.detail}</span>
          </li>)}</ul>}
          {!brief.watchZones.length && <p className="desk-no-zone" data-desk-no-zone>{brief.noZoneReason
            ?? (brief.expired ? 'ข้อมูลหมดอายุ · ไม่แสดงโซนจนกว่าจะกดวิเคราะห์ใหม่'
              : brief.usable ? 'ยังไม่มีโซนเฝ้าที่ตรวจได้ · ยังไม่มีแผนที่ผ่าน'
                : 'ข้อมูลไม่พร้อม · ไม่แสดงโซนจนกว่าจะกดวิเคราะห์ใหม่')}</p>}
          {brief.sessionReferences.length > 0 && <details className="desk-diagnostics desk-session-references">
            <summary>แนวเซสชันล่าสุด ({brief.sessionReferences.length} รายการ)</summary>
            <ul>{brief.sessionReferences.map((item, index) => <li key={index}><strong>{item.label} {item.priceText}</strong> · {item.detail}</li>)}</ul>
          </details>}
          {brief.missing.length > 0 && <div className="desk-missing" data-desk-missing>
            <strong>ข้อมูล/หลักฐานที่ยังขาด:</strong>
            <ul>{[...new Set(brief.missing)].map((item, index) => <li key={index}>{item}</li>)}</ul>
          </div>}
        </section>
      </details>
      <details className="desk-diagnostics desk-extras" data-desk-extras>
        <summary>ข้อมูลเสริม · DXY / SPDR / ข่าว / ยีลด์ / อินดิเตอร์ overlay / สมมติฐานวิจัย</summary>
        <p className="desk-context-line" data-desk-context>
          ข้อมูลเสริม · DXY: {gateLabel(context.dxy)} · SPDR/ETF: {gateLabel(context.spdr)}
          {' · '}ข่าว/ปฏิทิน: {gateLabel(context.news)} · ยีลด์: {gateLabel(context.yields)}
        </p>
        <section className="desk-indicator-overlay" aria-label="อินดิเตอร์ overlay" data-desk-indicator-overlay>
          <h4>อินดิเตอร์ overlay · แยกจากแนวปุ่มวิเศษ</h4>
          {brief.indicatorOverlays.length
            ? <><ul>{brief.indicatorOverlays.map((item, index) => <li key={index}>
              <strong>{item.name}</strong> · {item.label} · {item.text}
              {' '}<span className="muted">· เวลายืนยันไม่มีในข้อมูลที่ส่ง · ใช้เป็นบริบท ไม่ใช่โซนเข้า</span>
            </li>)}</ul>
              <p className="muted">เส้น/กล่องอินดิเตอร์บนกราฟเป็นของอินดิเตอร์เอง แยกจากโซนเฝ้าที่คำนวณจากแท่งปิด</p></>
            : <p className="muted" data-desk-indicator-empty>ไม่มีข้อมูลกล่องอินดิเตอร์ที่ยืนยันขอบและเวลาในรอบนี้ · ไม่วาดหรือกะราคาจากภาพ</p>}
        </section>
        <p className="desk-research-note" data-desk-research-note>
          <strong>สมมติฐานวิจัย · ยังไม่เปิดเป็นกลยุทธ์:</strong> การเข้าฝั่งรับ Demand หรือกลับตัวที่ Supply ยังไม่มีเกณฑ์ผ่านที่ตรวจรับ จึงไม่ใช้สร้างจุดเข้าอัตโนมัติ ·
          กรณีที่ควรทดสอบแยก: (1) M15 ปิดพ้นแนว Supply/Demand แล้ว M5 กลับมาทดสอบและปิดยืนยัน โดยมีแนวกั้นแรกและ Net RR ≥ 1.10 หลังต้นทุน
          (2) ราคาแตะ Demand/Supply แล้วกลับตัวโดยไม่ปิดพ้นกรอบ วัดเทียบ SL จากแท่ง M5
          (3) บันทึกเวลายืนยันของกล่องอินดิเตอร์ก่อนใช้เป็นหลักฐาน
        </p>
        <dl className="desk-bias">
          {([[strategic, 'Bias ภาพใหญ่'], [tactical, 'Bias ระหว่างวัน']] as const).map(([reading, label]) => <div key={label}>
            <dt>{label} <strong data-bias={reading.bias}>{biasLabel[reading.bias]}</strong></dt>
            <dd>{reading.reason}</dd>
          </div>)}
        </dl>
      </details>
      <p className="desk-attribution">Entry / SL / TP1 / สถานะ / โซนเฝ้า คำนวณจากแท่ง OHLC และเวลาอ้างอิงชุดเดียวกับกราฟ · ข้อความ AI เป็นบทวิเคราะห์เสริมและไม่เปลี่ยนสถานะที่พิสูจน์แล้ว</p>
    </div>
    <details className="desk-diagnostics desk-full-report">
      <summary>รายงานฉบับเต็ม · 20 หัวข้อ</summary>
    <p className="muted">แท่งปิด Eightcap MT5 · TF {labels[chart.timeframeSeconds] ?? chart.timeframeSeconds + 's'}
      {chart.source && chart.source !== 'Eightcap MT5' ? ' · ' + chart.source : ''}</p>
    <p className="muted">Entry / SL / TP1 และสถานะหลักคำนวณจากแท่ง OHLC · ข้อความ AI เป็นบทวิเคราะห์เสริม</p>
    <DeskSourceStatusList statuses={statuses} pending={!collection && !chart.deskStatus}/>
    {sourceLinks()}
    <details className="desk-diagnostics"><summary>หลักฐานราคา · เวลาและจำนวนแท่ง</summary>
    <ul className="chart-analysis-desk-list">
      {coverage.map(({timeframeSeconds, history}) => {
        if (!history) return null;
        const close = analysisPeriodWindow(history.blocks.at(-1)!.lastTime, timeframeSeconds, chart.calendar ?? 'eightcap').close;
        return <li key={timeframeSeconds}><strong>{labels[timeframeSeconds] ?? timeframeSeconds + 's'}</strong>
          {' · ' + number.format(history.barCount) + ' แท่ง · ' +
            date.format(history.blocks[0].firstTime * 1000) + ' ถึง ' + date.format(history.blocks.at(-1)!.lastTime * 1000)}
          {close && <small>{' · ปิดล่าสุด ' + date.format(close * 1000)}</small>}
        </li>;
      })}
    </ul>
    </details>
    <div className="chart-analysis-desk-sections">
      {deskSections.map(([id, label]) => {
        const modelText = chartDeskVisibleText(answer?.deskSections?.[id], costsVerified);
        const computed = id === '10' ? 'SR ภายในจาก D1: ' + (levels.dailySr?.summary ?? 'ยังไม่มีแท่ง D1 พอ')
          + ' · Daily SR ภายนอก / AMM: ' + (sourceStatus('amm')?.detail ?? 'ยังไม่ได้ตรวจ') : id === '11' ? levels.carryOver?.summary : undefined;
        return <details key={id}>
          <summary>{id} · {label}</summary>
          {id === '14' ? (brief.activePlan?.candidate
            ? <PlanMatrix candidate={brief.activePlan.candidate}/>
            : brief.oldPlan
              ? <div className="desk-history-plan" data-desk-history-plan>
                <p><strong>แผนเดิม · ไม่ใช่แผนปัจจุบัน:</strong> {brief.oldPlan.summary}</p>
                <p>{brief.oldPlan.reason}</p>
                {brief.oldPlan.history && <dl className="desk-decision-matrix">
                  <div><dt>โซนเข้าเดิม</dt><dd>{brief.oldPlan.history.entryText}</dd></div>
                  <div><dt>SL เดิม</dt><dd>{brief.oldPlan.history.slText}</dd></div>
                  <div><dt>TP1 เดิม</dt><dd>{brief.oldPlan.history.tp1Text}</dd></div>
                  <div><dt>Gross RR เดิม</dt><dd>{brief.oldPlan.history.grossR}</dd></div>
                  <div><dt>Net RR เดิม</dt><dd>{brief.oldPlan.history.netR ?? 'ยังยืนยันไม่ได้'}</dd></div>
                </dl>}
                <p className="muted">Entry/SL/TP1/RR ของแผนเดิมถูกซ่อนจากการ์ดปัจจุบันและกราฟแล้ว</p>
              </div>
              : <p>{brief.reason} · ยังไม่มีแผนที่ผ่าน</p>)
            : id === '18' ? <ul className="chart-analysis-desk-list" aria-label="ตรวจหลักฐานก่อนเข้า">
              <li>M15 Setup · {setup ? stamp(setup.closedAt) + (phase === 'cancelled' || phase === 'rejected' || phase === 'completed' ? ' (ตรวจแล้ว)' : '') : 'ยังไม่ยืนยัน'}</li>
              <li>M5 Trigger · {trigger ? stamp(trigger.closedAt) + (phase === 'cancelled' || phase === 'rejected' || phase === 'completed' ? ' (ตรวจแล้ว)' : '') : 'ยังไม่ยืนยัน'}</li>
              <li>Gross RR · {entry.plan?.grossR.toFixed(2) ?? (brief.oldPlan?.history?.grossR ? brief.oldPlan.history.grossR + ' (แผนเดิม)' : 'ยังคำนวณไม่ได้')}</li>
              <li>Net RR · {entry.plan?.netR?.toFixed(2) ?? (brief.oldPlan?.history?.netR ? brief.oldPlan.history.netR + ' (แผนเดิม)' : 'ยังยืนยันไม่ได้')}</li>
              <li>โซนเฝ้าถัดไป · {brief.watchZones.length
                ? brief.watchZones.map(zone => zone.priceText + (zone.barrier
                  ? ' → แนวกั้นแรก ' + zone.barrier.price.toFixed(precision) + ' ห่าง ' + zone.barrier.distance.toFixed(precision)
                  : ' → ขาดแนวกั้นแรก')).join(' · ')
                : brief.noZoneReason ?? 'ยังไม่มีโซนเฝ้าหลัก'}</li>
              <li>สถานะเวลา · {brief.reference.expiryLabel}</li>
              <li data-desk-m1-detail>M1 (ตัวระงับก่อน M5 เท่านั้น) · {brief.m1
                ? (brief.m1.status === 'suppressed' ? 'พักแผน: ' : brief.m1.status === 'clear' ? 'ตรวจแล้ว: ' : 'ขาด/ไม่ใช้: ') + brief.m1.detail
                : 'ไม่ได้ตรวจ M1 ในจังหวะนี้'}</li>
              <li>DXY · {gateLabel(context.dxy)} · {context.dxy.detail}</li>
              <li>SPDR/ETF · {gateLabel(context.spdr)} · {context.spdr.detail}</li>
              <li>ข่าว/ปฏิทิน · {gateLabel(context.news)} · {context.news.detail}</li>
              <li>ยีลด์ · {gateLabel(context.yields)} · {context.yields.detail}</li>
              <li>{status} · {brief.reason}</li>
            </ul>
            : id === '01' ? <>
              <p>{brief.headline} · {brief.nextStep}</p>
              <p>{brief.reason}</p>
              {!answer?.blocked && forecastReason && forecastReason !== 'WAIT' && forecastReason !== entry.reason &&
                <p><strong>AI เสริม</strong> · {forecastReason}</p>}
            </>
            : id === '04' ? <>
              <p>ช่วงแท่งปิด M15 เฉลี่ย {volatility ? volatility.m15RangeAvg.toFixed(precision) + ' (' + volatility.m15Bars + ' แท่งล่าสุด)' : 'ยังวัดไม่ได้'}
                {sessions.length > 0 && ' · เซสชันล่าสุด ' + (sessions.at(-1)!.session === 'newyork' ? 'NY' : sessions.at(-1)!.session === 'london' ? 'London' : 'Asia') +
                  ' สูง–ต่ำ ' + sessions.at(-1)!.low.toFixed(precision) + '–' + sessions.at(-1)!.high.toFixed(precision)}</p>
              <p className="muted">คำนวณจากช่วง High–Low ของแท่งปิด · ยังไม่ใช้ ATR/RVOL เป็นเกณฑ์ตัดสินเพราะยังไม่อยู่ในค่าที่ตรวจรับ</p>
              {modelText && <p><strong>AI เสริม</strong> · {modelText}</p>}
            </>
            : id === '06' || id === '07' || id === '08' || id === '09' || id === '17' ? sourceSection(id)
            : id === '12' ? (brief.activePlan
              ? <><p>{brief.activePlan.condition}</p><p className="muted">{brief.activePlan.invalidation}</p></>
              : brief.watchZones.length
                ? <ul className="chart-analysis-desk-list">{brief.watchZones.map(zone => <li key={zone.side + zone.origin}>
                  {zone.side === 'upper' ? 'ฝั่งบน · Long' : 'ฝั่งล่าง · Short'} เฝ้า {zone.priceText}: {zone.condition}{zone.barrier
                    ? ' · แนวกั้นแรก ' + zone.barrier.price.toFixed(precision) + ' ห่าง ' + zone.barrier.distance.toFixed(precision)
                    : ' · ขาดแนวกั้นแรก'}</li>)}</ul>
                : <p>{brief.noZoneReason ?? brief.reason} · ยังไม่มีแผนที่ผ่าน</p>)
            : id === '13' ? <>
              <p>{brief.noZoneReason ?? (brief.watchZones.length ? 'โซนเฝ้าถัดไปอยู่ด้านบน · ยังไม่มีแผนที่ผ่านจนกว่าจะครบเงื่อนไข' : 'ยังไม่มีโซนเฝ้าหลัก')}</p>
              {brief.references.length > 0 && <ul className="chart-analysis-desk-list">{brief.references.map((item, index) =>
                <li key={index}><strong>{item.label} {item.priceText}</strong> · {item.detail}</li>)}</ul>}
              {brief.frame && <p className="muted">{brief.frame.text}</p>}
            </>
            : id === '15' ? <p>{fallback(id)}</p>
            : id === '16' || id === '19' ? <>
              <p>{brief.nextStep}</p>
              {brief.missing.length > 0 && <ul className="chart-analysis-desk-list">{brief.missing.map((item, index) => <li key={index}>{item}</li>)}</ul>}
            </>
            : id === '20' ? <p>{status} · {brief.headline} · {brief.reason}</p>
            : id === '02' && sessions.length > 0 ? null
            : id === '03' && frames.length > 0 ? null
            : <p>{external[id] ?? computed ?? modelText ?? fallback(id) ?? 'ยังไม่มีหลักฐานเพียงพอ'}</p>}
    {id === '11' && levels.structure && <div className="chart-analysis-structure" data-structure-bars={levels.structure.barCount}>
      <strong>โครงสร้าง {labels[levels.structure.timeframeSeconds] ?? levels.structure.timeframeSeconds + 's'} ·
        {' ' + number.format(levels.structure.barCount) + ' แท่งปิด'}</strong>
      <p className="muted">{date.format(levels.structure.firstTime * 1000)} ถึง {date.format(levels.structure.lastTime * 1000)}
        {' · ระดับอ้างอิงจาก OHLC ของแท่งด้านล่าง'}</p>
      <ul className="chart-analysis-desk-list">
        {levels.structure.levels.map(level => <li key={level.ref} data-structure-level={level.ref}
          data-source-ref={level.sourceRef} data-price={level.price} data-time={level.time}>
          <strong>{level.ref} · {level.kind === 'swing-high' ? 'Swing high' : level.kind === 'swing-low' ? 'Swing low'
            : level.kind === 'range-high' ? 'Range high' : 'Range low'}</strong>
          {' · ' + (level.zoneLow === level.zoneHigh ? number.format(level.price)
            : number.format(level.zoneLow) + '–' + number.format(level.zoneHigh))}
          {' · ' + date.format(level.time * 1000) + ' · ' + level.sourceRef}
        </li>)}
      </ul>
    </div>}
          {id === '02' && sessions.length > 0 && <div className="desk-table-scroll"><table>
            <caption>เปรียบเทียบเซสชันจากแท่งที่มีถึงเวลา snapshot · ไม่สมมติว่าทุกช่วงปิดแล้ว</caption>
            <thead><tr><th scope="col">รอบ · ICT</th><th scope="col">เปิด → ล่าสุด</th><th scope="col">การเปลี่ยนแปลง</th><th scope="col">ต่ำ–สูง</th></tr></thead>
            <tbody>{sessions.map(row => <tr key={row.firstTime}>
              <th scope="row">{row.session === 'newyork' ? 'NY' : row.session === 'london' ? 'London' : 'Asia'} · {date.format(row.firstTime * 1000)}</th>
              <td>{number.format(row.open)} → {number.format(row.close)}</td>
              <td className={row.close > row.open ? 'positive' : row.close < row.open ? 'negative' : undefined}>
                {row.close > row.open ? '+' : ''}{(row.close - row.open).toFixed(precision)}
                <svg className="desk-session-bar" viewBox="0 0 100 10" aria-hidden="true">
                  <path d="M50 0 V10" stroke="currentColor" opacity=".5"/>
                  <line x1={50} x2={50 + 46 * (row.close - row.open) / sessionMaxDelta}
                    y1={5} y2={5} stroke="currentColor" strokeWidth={5}/>
                </svg></td>
              <td>{number.format(row.low)}–{number.format(row.high)}</td>
            </tr>)}</tbody></table></div>}
          {id === '03' && <div className="desk-table-scroll"><table>
            <caption>Momentum จากส่วนต่างราคาปิดเทียบแท่งก่อน · ไม่ใช่คะแนนความมั่นใจ</caption>
            <thead><tr><th scope="col">TF</th><th scope="col">ปิดล่าสุด</th><th scope="col">Δ ก่อนหน้า</th><th scope="col">เวลาปิด ICT</th></tr></thead>
            <tbody>{frames.map(row => <tr key={row.seconds}><th scope="row">{labels[row.seconds]}{row.seconds === 60 ? ' · จับจังหวะ' : ''}</th>
              <td>{row.close?.toFixed(precision) ?? 'ไม่มีข้อมูล'}</td>
              <td className={row.delta && row.delta > 0 ? 'positive' : row.delta && row.delta < 0 ? 'negative' : undefined}>
                {row.delta === undefined ? '—' : (row.delta > 0 ? '+' : '') + row.delta.toFixed(precision)}</td>
              <td>{row.closedAt === undefined ? '—' : date.format(row.closedAt * 1000)}</td></tr>)}</tbody>
          </table></div>}
        </details>;
      })}
    </div>
    </details>
  </section>;
}
