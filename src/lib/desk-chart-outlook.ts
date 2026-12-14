import {analysisPeriodWindow, closedCandleWindow, type ChartAnalysis, type ChartAnalysisResult} from './chart-analysis.ts';
import {utcToBrokerTime} from './engine.ts';
import {chartDeskWatchLevels} from './desk-chart-levels.ts';

type Bias = ChartAnalysisResult['bias'];
type Reading = {bias: Bias; reason: string; conflict?: true};

// A Friday daily bar is the latest closed session on Saturday, Sunday and
// Monday until a new daily bar closes. The weekend gap is not missing D1 data.
function dailyFreshThroughWeekend(chart: ChartAnalysis, close: number) {
  const day = 86400;
  const calendar = chart.calendar ?? 'eightcap';
  const broker = (value: number) => calendar === 'eightcap' ? utcToBrokerTime(value) : value;
  const closedDay = Math.floor(broker(close - day) / day);
  const currentDay = Math.floor(broker(chart.asOf) / day);
  for (let index = closedDay + 1; index < currentDay; index++) {
    const weekday = new Date(index * day * 1000).getUTCDay();
    if (weekday !== 0 && weekday !== 6) return false;
  }
  return true;
}

function closedFrame(chart: ChartAnalysis, timeframeSeconds: number) {
  const bars = chart.timeframeSeconds === timeframeSeconds ? chart.bars
    : chart.contextFrames?.find(frame => frame.timeframeSeconds === timeframeSeconds)?.bars ?? [];
  const cutoff = {timeframeSeconds, asOf: chart.asOf, calendar: chart.calendar};
  const closed = bars.filter(bar => closedCandleWindow(cutoff, bar)).slice(-4);
  const closeTime = (time: number) => analysisPeriodWindow(time, timeframeSeconds, chart.calendar ?? 'eightcap').close;
  const latest = closed.at(-1);
  const latestClose = latest === undefined ? undefined : closeTime(latest.time);
  const fresh = latestClose !== undefined && (chart.asOf - latestClose < timeframeSeconds ||
    (timeframeSeconds === 86400 && dailyFreshThroughWeekend(chart, latestClose)));
  const recent = closed.length === 4 && chart.asOf - closeTime(closed[0].time) < 6 * timeframeSeconds;
  return {closed, latest, fresh, recent};
}

function frameBias(chart: ChartAnalysis, seconds: number, tf: string) {
  const {closed, fresh, recent} = closedFrame(chart, seconds);
  if (!fresh || !recent) return {tf, bias: 'wait', missing: true} as const;
  const [a, b, c, d] = closed;
  const high = Math.max(c.high, d.high) - Math.max(a.high, b.high);
  const low = Math.min(c.low, d.low) - Math.min(a.low, b.low);
  const bias: Bias = high > 0 && low > 0 && d.close > b.close ? 'long'
    : high < 0 && low < 0 && d.close < b.close ? 'short' : 'wait';
  return {tf, bias, missing: false};
}

function biasReading(frames: ReturnType<typeof frameBias>[], modelBias?: Bias): Reading {
  const long = frames.filter(frame => frame.bias === 'long').map(frame => frame.tf).join('/');
  const short = frames.filter(frame => frame.bias === 'short').map(frame => frame.tf).join('/');
  if (long && short) return {bias: 'wait', reason: long + ' หนุน Long แต่ ' + short + ' หนุน Short', conflict: true};
  const missing = frames.filter(frame => frame.missing).map(frame => frame.tf).join('/');
  const mixed = frames.filter(frame => !frame.missing && frame.bias === 'wait').map(frame => frame.tf).join('/');
  const unresolved = [missing && missing + ' ขาดแท่งปิดล่าสุดหรือช่วงก่อนหน้า',
    mixed && mixed + ' จุดสูง–ต่ำหรือราคาปิดยังไม่ชี้ทิศเดียวกัน'].filter(Boolean).join(' · ');
  if (!long && !short) return {bias: 'wait', reason: unresolved};
  const bias = long ? 'long' : 'short';
  const reason = (long || short) + ' จุดสูง–ต่ำและราคาปิดขยับ' + (long ? 'ขึ้น' : 'ลง');
  if (modelBias && modelBias !== 'wait' && modelBias !== bias)
    return {bias: 'wait', reason: reason + ' แต่สวนมุมมองโมเดล', conflict: true};
  return {bias, reason: reason + (unresolved ? ' · ' + unresolved : '')};
}

/** The outlook describes price evidence only. It does not authorize execution or revise a saved forecast. */
export function chartDeskOutlook(chart: ChartAnalysis, answer: Pick<ChartAnalysisResult, 'strategicBias' | 'tacticalBias'>) {
  const strategic = biasReading([frameBias(chart, 86400, 'D1'), frameBias(chart, 14400, 'H4')], answer.strategicBias);
  const tactical = biasReading([frameBias(chart, 3600, 'H1'), frameBias(chart, 900, 'M15')], answer.tacticalBias);
  const conflict = Boolean(strategic.conflict || tactical.conflict ||
    (strategic.bias !== 'wait' && tactical.bias !== 'wait' && strategic.bias !== tactical.bias));
  const bias = conflict ? 'wait' : tactical.bias !== 'wait' ? tactical.bias : strategic.bias;
  const m15 = closedFrame(chart, 900);
  // A level used to check the latest M15 close must already exist at its open.
  const priorLevels = m15.fresh && m15.latest ? chartDeskWatchLevels(chart, m15.latest.time) : [];
  const watchLevels = priorLevels.length ? priorLevels : chartDeskWatchLevels(chart);
  const triggerSide = bias === 'long' ? 'upper' : 'lower';
  const trigger = bias !== 'wait' ? watchLevels.find(level => level.side === triggerSide) : undefined;
  const opposing = trigger && watchLevels.find(level => level.side !== trigger.side);
  const precision = chart.pricePrecision ?? 2;
  const textPrice = (value: number) => value.toFixed(precision);
  const condition = (level: (typeof watchLevels)[number]) =>
    (level.side === 'upper' ? 'ปิดเหนือ ' : 'ปิดใต้ ') + textPrice(level.price);
  const settled = m15.fresh && m15.latest ? Number(textPrice(m15.latest.close)) : undefined;
  const crossed = trigger && settled !== undefined && priorLevels.includes(trigger) &&
    (trigger.side === 'upper' ? settled > Number(textPrice(trigger.price)) : settled < Number(textPrice(trigger.price)));
  const watch = trigger ? [trigger] : bias === 'wait' ? watchLevels : [];
  const when = crossed ? 'M15 ' + condition(trigger) + ' แล้ว (รอให้ยืนได้)'
    : watch.length ? 'M15 ' + watch.map(condition).join(' หรือ ') +
      (bias === 'wait' ? ' (ทวน Bias ทั้งสองกรอบ)' : ' (รอแท่งปิดยืนยัน)')
    : 'รอข้อมูล M15/H1 เพิ่ม (ยังไม่มีแนวยืนยันสำหรับแผน)';
  const pass = trigger ? 'หลัง M15 ยืนยัน ให้รอ M5 ปิดยืนยัน (ค่อยประเมินใหม่)'
    : watch.length ? 'ทวน Bias และ M15 Setup ก่อนตรวจ M5 (ยังไม่เข้า)'
    : 'รอแนวจากแท่งปิดเพื่อทวน Setup (ยังไม่เข้า)';
  const fail = opposing
    ? 'รอต่อ ถ้า M15 ' + condition(opposing) + ' ให้พักฝั่ง ' + (bias === 'long' ? 'Long' : 'Short') + ' (ประเมินใหม่)'
    : 'รอแท่งปิดรอบถัดไป (ประเมินใหม่)';
  return {strategic, tactical, conflict, bias, watchLevels, when, pass, fail};
}
