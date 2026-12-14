import {analysisPeriodWindow, type ChartAnalysis, type ChartAnalysisResult} from '../lib/chart-analysis';
import {deskSections, deskSourceLabels, type DeskSourceKey, type DeskSourceState, type DeskSourceStatus} from '../lib/chart-analysis-desk';
import {chartDeskFrameRows, chartDeskLevels, chartDeskVisibleText} from '../lib/desk-chart-levels';
import {deskStatus, type DeskEntryResult, type DeskGate} from '../lib/desk-entry-plan';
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

function planBlock(entry: DeskEntryResult, precision: number) {
  const {plan, setup, phase} = entry;
  if (!plan || !setup || phase === 'cancelled' || phase === 'unavailable') return null;
  const price = (value: number) => value.toFixed(precision);
  const range = plan.m15RangeAvg;
  return <section className="desk-entry-prices" aria-label="โซนประเมินเข้าและความเสี่ยง">
    <dl className="desk-decision-matrix">
      <div><dt>โซน {setup.direction === 'long' ? 'Long' : 'Short'} (Bid)</dt><dd>{price(plan.entryLow)}–{price(plan.entryHigh)}</dd></div>
      <div><dt>SL ตามโครงสร้าง M5</dt><dd>{price(plan.stop)}</dd></div>
      <div><dt>TP1 จากแนวกั้น</dt><dd>{price(plan.target)}<small className="desk-plan-source"> {plan.targetSource}</small></dd></div>
      <div><dt>Gross RR จากโครงสร้าง</dt><dd>{plan.grossR.toFixed(2)}</dd></div>
      <div><dt>Net RR สุทธิ · ขั้นต่ำ 1.10</dt><dd>{plan.netR?.toFixed(2) ?? 'ยังยืนยันไม่ได้'}</dd></div>
      <div><dt>ระยะถึง TP1 / SL</dt><dd>{price(plan.rewardDistance)} / {price(plan.riskDistance)}</dd></div>
      <div><dt>ความผันผวน M15 เฉลี่ย</dt><dd>{range > 0 ? price(range) + ' (' + (plan.riskDistance / range).toFixed(1) + '–' + (plan.rewardDistance / range).toFixed(1) + ' ช่วง)' : 'ยังวัดไม่ได้'}</dd></div>
    </dl>
    <p>ยกเลิกเมื่อ M15 หรือ M5 ปิดกลับถึงขอบ {price(setup.level.price)} หรือราคาแตะ SL / TP1 · การแตะเป้าหรือ SL ไม่ใช่หลักฐาน fill</p>
  </section>;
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

export function DeskAnalysisReport({chart, answer, outlook, entry, collection}: {
  chart: ChartAnalysis; answer?: ChartAnalysisResult; outlook: ReturnType<typeof chartDeskOutlook>;
  entry: DeskEntryResult; collection?: DeskCollection;
}) {
  const {strategic, tactical} = outlook;
  const {levels: watchLevels, setup, trigger, phase, quote, context, volatility} = entry;
  const status = deskStatus(phase);
  const terminal = phase === 'cancelled' || phase === 'rejected' || phase === 'completed';
  const activeSequence = phase === 'retest' || phase === 'price' || phase === 'costs' ||
    phase === 'structure' || phase === 'context' || phase === 'confirmed';
  const action = phase === 'confirmed' ? 'สัญญาณครบ · ทวนความเสี่ยงบัญชี' : phase === 'completed'
    ? 'จบแผนเดิม · รอ Setup ใหม่' : phase === 'cancelled' || phase === 'rejected'
    ? 'ยกเลิกแผนนี้' : phase === 'unavailable' ? 'พักแผน · ข้อมูลไม่พร้อม'
    : phase === 'context' ? 'รอเงื่อนไขเสริม · ยังไม่ผ่านแผน'
    : phase === 'retest' ? 'รอ M5 กลับทดสอบ' : phase === 'setup' ? 'รอ M15 ปิดพ้นขอบ'
    : phase === 'price' ? 'รอราคาเข้าโซน' : 'แท่งยืนยันครบ · รอตรวจแผน';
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
    const status = sourceStatus(key);
    const text = sourceText(key);
    const statusText = status ? stateLabel[status.state] + ' · ' + status.detail : undefined;
    return [text, statusText && statusText !== text ? statusText : undefined].filter(Boolean).join(' · ');
  };
  const stamp = (value: number | undefined) => {
    if (value === undefined) return 'ยังไม่พร้อม';
    const sameDay = day.format(value * 1000) === day.format(chart.asOf * 1000);
    return (sameDay ? '' : day.format(value * 1000) + ' ') + time.format(value * 1000);
  };
  const completedLabel = entry.outcome === 'invalidated' ? 'แผนเสียโครงสร้าง'
    : entry.outcome === 'ambiguous' ? 'ลำดับราคาไม่ชัด' : 'แผนจบแล้ว · ไม่ยืนยัน fill';

  function fallback(id: string) {
    if (id === '03') return chartDeskVisibleText(answer?.overview, costsVerified);
    if (id === '05') return chart.indicators.length
      ? 'อินดิเคเตอร์ที่ส่งจริง: ' + chart.indicators.map(indicator => indicator.name).join(' · ')
      : 'ใช้โครงสร้างราคาจากแท่งปิด Eightcap เป็นหลัก';
    if (id === '10') return levels.dailySr?.summary;
    if (id === '11') return levels.carryOver?.summary;
    if (id === '13') return entry.next;
    if (id === '15') return 'เมื่อมี Setup ให้ยกเลิกถ้า M15 หรือ M5 ปิดกลับถึงขอบที่เพิ่งผ่าน';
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

  return <section className="chart-analysis-desk-report">
    <div className="desk-executive" data-desk-phase={phase}>
      <div className="desk-executive-head"><h3>{action}</h3><strong className="desk-wait-chip" data-state={status}>{status}</strong></div>
      <p className="desk-next-action"><strong>{entry.next}</strong></p>
      <p className="desk-reason">{entry.reason}</p>
      <p className="desk-reference" data-desk-reference>{chart.source ?? 'ไม่ทราบแหล่งข้อมูล'} · {chart.mode === 'replay' ? 'Replay ย้อนหลัง' : 'Live'}
        {' · แท่งปิดล่าสุด M15 ' + stamp(entry.lastM15) + ' / M5 ' + stamp(entry.lastM5)}
        {' · อ้างอิง ' + day.format(chart.asOf * 1000) + ' ' + time.format(chart.asOf * 1000) + ' ICT'}
        {quote && ' · Bid/Ask ' + quote.bid.toFixed(precision) + '/' + quote.ask.toFixed(precision) + ' ณ ' + stamp(quote.time)}
      </p>
      <p className="desk-context-line" data-desk-context>
        ข้อมูลเสริม · DXY: {gateLabel(context.dxy)} · SPDR/ETF: {gateLabel(context.spdr)}
        {' · '}ข่าว/ปฏิทิน: {gateLabel(context.news)} · ยีลด์: {gateLabel(context.yields)}
      </p>
      <p className="desk-attribution">Entry / SL / TP1 / สถานะ คำนวณจากแท่ง OHLC · ข้อความ AI เป็นบทวิเคราะห์เสริมและไม่เปลี่ยนสถานะที่พิสูจน์แล้ว</p>
      {setup && (activeSequence ? <p className="desk-sequence">
        {setup.direction === 'long' ? 'Long' : 'Short'} · M15 ปิดยืนยัน {stamp(setup.closedAt)}
        {' → ' + (trigger ? 'M5 ทดสอบและปิดยืนยัน ' + stamp(trigger.closedAt) : 'รอ M5 ทดสอบและปิดยืนยัน')}
      </p> : <p className="desk-sequence desk-sequence-terminal">
        {setup.direction === 'long' ? 'Long' : 'Short'} · M15 ปิดยืนยัน {stamp(setup.closedAt)}
        {trigger ? ' → M5 ปิดยืนยัน ' + stamp(trigger.closedAt) : ''}
        {' · ' + (phase === 'completed' ? completedLabel : phase === 'rejected' ? 'แผนไม่ผ่าน RR' : 'แผนถูกยกเลิก')}
      </p>)}
      {planBlock(entry, precision)}
      {setup && !terminal && (outlook.conflict || (outlook.strategic.bias !== 'wait' && setup.direction !== outlook.strategic.bias)) &&
        <p className="desk-conflict" role="status" data-desk-conflict>
          {outlook.conflict && 'กรอบเวลาให้ทิศทางขัดกัน · คง Bias WAIT และไม่ใช้คะแนนโหวตเลื่อนสถานะ · '}
          {outlook.strategic.bias !== 'wait' && setup.direction !== outlook.strategic.bias &&
            'แผน ' + (setup.direction === 'long' ? 'Long' : 'Short') + ' สวน Bias ภาพใหญ่ (' +
            (outlook.strategic.bias === 'long' ? 'Long' : 'Short') + ') · ใช้เป็นแผนระยะสั้นและรอ confirmation'}
        </p>}
      <section className="desk-watch-levels" aria-label="แผนเฝ้ารอทั้งสองฝั่ง">
        <h4>ควรเฝ้าอะไรที่ขอบบนและขอบล่าง</h4>
        <ul>{(['upper', 'lower'] as const).map(side => {
          const level = watchLevels.find(item => item.side === side);
          const long = side === 'upper';
          const direction = long ? 'long' : 'short';
          const sideText = long ? 'ขอบบน · Long' : 'ขอบล่าง · Short';
          const priority = outlook.bias === direction ? 'ฝั่งที่ให้น้ำหนัก' : 'เงื่อนไขเฝ้าดู';
          const edge = level?.price.toFixed(precision);
          const closeSide = long ? 'เหนือ' : 'ใต้';
          return <li key={side} data-watch-level={side} data-timeframe={level?.timeframeSeconds}
            data-price={level?.price} data-close-time={level?.closedAt} data-source-ref={level?.sourceRef}>
            <div className="desk-level-title"><strong>{sideText}{edge && ' · ' + edge}</strong><span>{priority}</span></div>
            {level ? <>
              <p>{'M15 ปิด' + closeSide + ' ' + edge + ' → M5 กลับแตะขอบเดิมและปิด' + closeSide +
                'ขอบ → ประเมินโซน, SL, TP1 และ Net RR ≥ 1.10'}</p>
              <p>ถ้า M15 หรือ M5 ปิดกลับถึงขอบ ให้ยกเลิกฝั่งนี้</p>
              <small>แนวจาก {labels[level.timeframeSeconds]} ปิด {date.format(level.closedAt * 1000)} ICT</small>
            </> : <p>รอแนวจากแท่งปิด M15 หรือ H1</p>}
          </li>;
        })}</ul>
      </section>
      <dl className="desk-bias">
        {([[strategic, 'Bias ภาพใหญ่'], [tactical, 'Bias ระหว่างวัน']] as const).map(([reading, label]) => <div key={label}>
          <dt>{label} <strong data-bias={reading.bias}>{biasLabel[reading.bias]}</strong></dt>
          <dd>{reading.reason}</dd>
        </div>)}
      </dl>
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
          {id === '14' ? (planBlock(entry, precision) ?? <p>{entry.reason}</p>)
            : id === '18' ? <ul className="chart-analysis-desk-list" aria-label="ตรวจหลักฐานก่อนเข้า">
              <li>M15 Setup · {setup ? stamp(setup.closedAt) + (terminal ? ' (ตรวจแล้ว)' : '') : 'ยังไม่ยืนยัน'}</li>
              <li>M5 Trigger · {trigger ? stamp(trigger.closedAt) + (terminal ? ' (ตรวจแล้ว)' : '') : 'ยังไม่ยืนยัน'}</li>
              <li>Gross RR · {entry.plan?.grossR.toFixed(2) ?? 'ยังคำนวณไม่ได้'}</li>
              <li>Net RR · {entry.plan?.netR?.toFixed(2) ?? 'ยังยืนยันไม่ได้'}</li>
              <li>DXY · {gateLabel(context.dxy)} · {context.dxy.detail}</li>
              <li>SPDR/ETF · {gateLabel(context.spdr)} · {context.spdr.detail}</li>
              <li>ข่าว/ปฏิทิน · {gateLabel(context.news)} · {context.news.detail}</li>
              <li>ยีลด์ · {gateLabel(context.yields)} · {context.yields.detail}</li>
              <li>{status} · {entry.reason}</li>
            </ul>
            : id === '01' ? <>
              <p>{entry.reason} · {entry.next}</p>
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
            : id === '12' || id === '13' || id === '16' || id === '19' ? <p>{entry.next}</p>
            : id === '15' ? <p>{fallback(id)}</p>
            : id === '20' ? <p>{status} · {entry.reason}</p>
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
