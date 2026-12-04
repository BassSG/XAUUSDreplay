import {analysisPeriodWindow, type ChartAnalysis, type ChartAnalysisResult} from '../lib/chart-analysis';
import {deskSections} from '../lib/chart-analysis-desk';
import {chartDeskFrameRows, chartDeskLevels, chartDeskVisibleText} from '../lib/desk-chart-levels';
import type {DeskEntryResult} from '../lib/desk-entry-plan';
import type {chartDeskOutlook} from '../lib/desk-chart-outlook';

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
  '06': 'DXY ไม่ได้ส่งในรอบวิเคราะห์นี้ · ยังยืนยันแรงสนับสนุนหรือแรงค้านไม่ได้',
  '07': 'SPDR ไม่ได้ส่งในรอบนี้ · ใช้เป็นข้อมูลภาพกลางเมื่อมีหลักฐาน ไม่ใช่ Trigger',
  '08': 'ไม่มีข่าวหรือปฏิทินที่ยืนยันในคำขอนี้ · ยังประเมินความเสี่ยงจากข่าวไม่ได้',
  '09': 'ไม่มีแหล่งข่าวพร้อมเวลาอ้างอิงในคำขอนี้ · ยังไม่ตรวจสอบ',
  '17': 'ยังไม่มีผลตลาดที่จับคู่กับ Forecast นี้ · เปิด Register ด้านล่างเพื่อตรวจย้อนหลัง ไม่ถือว่ารายการจำลองเป็นผลจริง',
};
const biasLabel = {long: 'ให้น้ำหนักฝั่ง Long', short: 'ให้น้ำหนักฝั่ง Short', wait: 'ยังไม่ชี้ฝั่ง'};

function planBlock(entry: DeskEntryResult, precision: number) {
  const {plan, setup, phase} = entry;
  if (!plan || !setup || phase === 'cancelled' || phase === 'unavailable') return null;
  const price = (value: number) => value.toFixed(precision);
  return <section className="desk-entry-prices" aria-label="โซนประเมินเข้าและความเสี่ยง">
    <dl className="desk-decision-matrix">
      <div><dt>โซน {setup.direction === 'long' ? 'Long' : 'Short'} (Bid)</dt><dd>{price(plan.entryLow)}–{price(plan.entryHigh)}</dd></div>
      <div><dt>SL ตามโครงสร้าง M5</dt><dd>{price(plan.stop)}</dd></div>
      <div><dt>TP1 จากโครงสร้าง</dt><dd>{price(plan.target)}</dd></div>
      <div><dt>Net RR สุทธิ · ขั้นต่ำ 1.10</dt><dd>{plan.netR?.toFixed(2) ?? 'ยังยืนยันไม่ได้'}</dd></div>
    </dl>
    <p>ยกเลิกเมื่อ M15 หรือ M5 ปิดกลับถึงขอบ {price(setup.level.price)} หรือราคาแตะ SL / TP1 ไปแล้ว</p>
  </section>;
}

export function DeskAnalysisReport({chart, answer, outlook, entry}: {
  chart: ChartAnalysis; answer?: ChartAnalysisResult; outlook: ReturnType<typeof chartDeskOutlook>; entry: DeskEntryResult;
}) {
  const {strategic, tactical} = outlook;
  const {levels: watchLevels, setup, trigger, phase, quote} = entry;
  const status = phase === 'cancelled' || phase === 'rejected' ? 'REJECT' : 'WAIT';
  const action = phase === 'confirmed' ? 'สัญญาณครบ · ทวนความเสี่ยงบัญชี' : phase === 'cancelled' || phase === 'rejected'
    ? 'ยกเลิกแผนนี้' : phase === 'unavailable' ? 'พักแผน · ข้อมูลไม่พร้อม'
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
  const stamp = (value: number | undefined) => value === undefined ? 'ยังไม่พร้อม' : time.format(value * 1000);

  function fallback(id: string) {
    if (id === '03') return chartDeskVisibleText(answer?.overview, costsVerified);
    if (id === '04') return 'ยังไม่มีคำอธิบาย Market Phase ที่ส่งกลับมา';
    if (id === '05') return chart.indicators.length
      ? 'อินดิเคเตอร์ที่ส่งจริง: ' + chart.indicators.map(indicator => indicator.name).join(' · ')
      : 'ใช้โครงสร้างราคาจากแท่งปิด Eightcap';
    if (id === '10') return levels.dailySr?.summary;
    if (id === '11') return levels.carryOver?.summary;
    if (id === '13') return entry.next;
    if (id === '15') return 'เมื่อมี Setup ให้ยกเลิกถ้า M15 หรือ M5 ปิดกลับถึงขอบที่เพิ่งผ่าน';
    return undefined;
  }

  return <section className="chart-analysis-desk-report">
    <div className="desk-executive" data-desk-phase={phase}>
      <div className="desk-executive-head"><h3>{action}</h3><strong className="desk-wait-chip" data-state={status}>{status}</strong></div>
      <p className="desk-next-action"><strong>{entry.next}</strong></p>
      <p className="desk-reason">{entry.reason}</p>
      <p className="desk-reference">{chart.source ?? 'ไม่ทราบแหล่งข้อมูล'} · {chart.mode === 'replay' ? 'Replay ย้อนหลัง' : 'Live'}
        {' · อ้างอิง ' + day.format(chart.asOf * 1000) + ' ' + stamp(chart.asOf) + ' ICT'}
        {' · แท่งปิด M15 ' + stamp(entry.lastM15) + ' / M5 ' + stamp(entry.lastM5)}
        {quote && ' · Bid/Ask ' + quote.bid.toFixed(precision) + '/' + quote.ask.toFixed(precision) + ' ณ ' + stamp(quote.time)}
      </p>
      {setup && <p className="desk-sequence">
        {setup.direction === 'long' ? 'Long' : 'Short'} · M15 ปิดยืนยัน {stamp(setup.closedAt)}
        {' → ' + (trigger ? 'M5 ทดสอบและปิดยืนยัน ' + stamp(trigger.closedAt) : 'รอ M5 ทดสอบและปิดยืนยัน')}
      </p>}
      {planBlock(entry, precision)}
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
          + ' · Daily SR ภายนอก / AMM: ยังไม่ได้ยืนยัน' : id === '11' ? levels.carryOver?.summary : undefined;
        return <details key={id}>
          <summary>{id} · {label}</summary>
          {id === '14' ? (planBlock(entry, precision) ?? <p>{entry.reason}</p>)
            : id === '18' ? <ul className="chart-analysis-desk-list" aria-label="ตรวจหลักฐานก่อนเข้า">
              <li>M15 Setup · {setup ? stamp(setup.closedAt) : 'ยังไม่ยืนยัน'}</li>
              <li>M5 Trigger · {trigger ? stamp(trigger.closedAt) : 'ยังไม่ยืนยัน'}</li>
              <li>Net RR · {entry.plan?.netR?.toFixed(2) ?? 'ยังยืนยันไม่ได้'}</li>
              <li>{status} · {entry.reason}</li>
            </ul>
            : id === '01' ? <>
              <p>{entry.reason} · {entry.next}</p>
              {!answer?.blocked && forecastReason && forecastReason !== 'WAIT' && forecastReason !== entry.reason &&
                <p><strong>เหตุผลจากการวิเคราะห์</strong> · {forecastReason}</p>}
            </>
            : id === '12' || id === '13' || id === '16' || id === '19' ? <p>{entry.next}</p>
            : id === '15' ? <p>{fallback(id)}</p>
            : id === '20' ? <p>{status} · {entry.reason}</p>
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
