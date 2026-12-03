import {analysisPeriodWindow, deskExecutionBlock, type ChartAnalysis, type DeskPlan} from './chart-analysis.ts';
import {summarizeDeskSessions} from './chart-analysis-desk.ts';
import {deriveDeskStructure, type DeskStructureLevel} from './desk-chart-structure.ts';

const D1 = 86400;
const M15 = 900;

const price = (value: number, digits = 2) => new Intl.NumberFormat('en-US', {
  minimumFractionDigits: digits, maximumFractionDigits: digits,
}).format(value);
const day = new Intl.DateTimeFormat('th-TH', {timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: 'numeric'});
const dateTime = new Intl.DateTimeFormat('th-TH', {timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short'});
const sessionName = {asia: 'Asia', london: 'London', newyork: 'NY'} as const;

function frame(chart: ChartAnalysis, seconds: number) {
  if (chart.timeframeSeconds === seconds) return chart.bars;
  return chart.contextFrames?.find(item => item.timeframeSeconds === seconds)?.bars;
}

export type ChartDeskLevels = {
  structure?: {timeframeSeconds: number; barCount: number; firstTime: number; lastTime: number;
    levels: DeskStructureLevel[]};
  dailySr?: {summary: string; asOf: number; high: number; low: number; close: number;
    pivot: number; r1: number; s1: number; swingHigh: number; swingLow: number};
  carryOver?: {summary: string; asOf: number};
  sessions: ReturnType<typeof summarizeDeskSessions>;
};

/** Daily SR and prior-session levels derive only from the chart snapshot. */
export function chartDeskLevels(chart: ChartAnalysis): ChartDeskLevels {
  const out: ChartDeskLevels = {sessions: []};
  const structureBars = chart.structureBars;
  if (structureBars?.length) out.structure = {timeframeSeconds: chart.timeframeSeconds,
    barCount: structureBars.length, firstTime: structureBars[0].time, lastTime: structureBars.at(-1)!.time,
    levels: deriveDeskStructure(structureBars)};
  const d1 = frame(chart, D1);
  if (d1 && d1.length >= 3) {
    const recent = d1.slice(-5);
    const last = d1.at(-1)!;
    const swingHigh = Math.max(...recent.map(bar => bar.high));
    const swingLow = Math.min(...recent.map(bar => bar.low));
    const pivot = (last.high + last.low + last.close) / 3;
    out.dailySr = {asOf: chart.asOf, high: last.high, low: last.low, close: last.close,
      pivot, r1: 2 * pivot - last.low, s1: 2 * pivot - last.high, swingHigh, swingLow,
      summary: 'D1 ' + day.format(last.time * 1000) + ': H ' + price(last.high) + ' L ' + price(last.low) +
        ' C ' + price(last.close) + ' · Pivot ' + price(pivot) + ' · R1 ' + price(2 * pivot - last.low) +
        ' · S1 ' + price(2 * pivot - last.high) + ' · Swing5 ' + price(swingLow) + '–' + price(swingHigh)};
  }
  const ranges = chart.deskSessionRanges?.length ? chart.deskSessionRanges
    : (() => { const bars = frame(chart, M15); return bars?.length ? summarizeDeskSessions(bars) : []; })();
  out.sessions = ranges;
  if (ranges.length >= 2) {
    const previous = ranges.at(-2)!;
    const before = ranges.at(-3);
    out.carryOver = {asOf: chart.asOf,
      summary: sessionName[previous.session] + ' H ' + price(previous.high) + ' L ' + price(previous.low) +
        ' C ' + price(previous.close) + (before ? ' · ' + sessionName[before.session] + ' H ' +
          price(before.high) + ' L ' + price(before.low) : '') + ' · ระดับจากเซสชันก่อน'};
  } else if (ranges.length === 1) {
    const only = ranges[0];
    out.carryOver = {asOf: chart.asOf,
      summary: sessionName[only.session] + ' H ' + price(only.high) + ' L ' + price(only.low) +
        ' C ' + price(only.close) + ' · เซสชันล่าสุดบนกราฟ'};
  }
  return out;
}

export type ChartDeskCheck = {label: string; pass: boolean; detail: string};

function freshFrame(chart: ChartAnalysis, seconds: number, name: string) {
  const bars = frame(chart, seconds);
  const last = bars?.at(-1);
  const close = last ? analysisPeriodWindow(last.time, seconds, chart.calendar ?? 'eightcap').close : undefined;
  const fresh = close !== undefined && close <= chart.asOf && chart.asOf - close < seconds;
  return {label: name + ' ปิดล่าสุด', pass: fresh,
    detail: last ? (fresh ? 'ข้อมูลแท่งพร้อม · ไม่ใช่หลักฐานยืนยัน ' + (seconds === M15 ? 'Setup' : 'Trigger')
      : 'ไม่มีแท่งปิดล่าสุดที่ใช้ได้ ณ เวลา snapshot') : 'รอข้อมูล ' + name};
}

/** Entry checklist stays chart-only; no supplementary source gates. */
export function chartDeskChecklist(chart: ChartAnalysis, plan?: DeskPlan): ChartDeskCheck[] {
  const levels = chartDeskLevels(chart);
  return [
    freshFrame(chart, M15, 'M15'),
    freshFrame(chart, 300, 'M5'),
    {label: 'แนวรับ–แนวต้าน D1', pass: Boolean(levels.dailySr),
      detail: levels.dailySr?.summary ?? 'รอแท่ง D1 ปิด'},
    {label: 'Entry / SL / TP1', pass: Boolean(plan),
      detail: plan ? 'Entry ' + price(plan.entry) + ' · SL ' + price(plan.stop) + ' · TP1 ' + price(plan.target)
        : 'ยังไม่มีแผนที่ตรวจระดับได้'},
  ];
}

export function chartDeskReportPlanMetrics(plan: DeskPlan) {
  return {grossR: plan.grossR, netR: plan.netQuality === 'verified' ? plan.netR : undefined,
    pass: plan.netQuality === 'verified' && plan.pass};
}

/** Remove cost-only clauses from user-facing AI prose unless broker costs were verified. */
export function chartDeskVisibleText(text: string | undefined, costsVerified: boolean) {
  if (!text || costsVerified) return text;
  const visible = text.split(/(?<=[!?。;])\s*|(?<=\.)(?=\s|$)\s*/u)
    .filter(sentence => !/(?:bid\s*\/\s*ask|\bnet\s*rr\b|ต้นทุนจริง|ต้นทุน)/i.test(sentence))
    .join(' ').trim();
  return visible || 'WAIT';
}

export function chartDeskExecutionWait(chart: ChartAnalysis, plan?: DeskPlan, blocked?: string) {
  if (blocked) return blocked;
  const frameWait = deskExecutionBlock(chart);
  if (frameWait) return frameWait;
  if (!plan) return 'ยังไม่มี Entry / SL / TP1';
  if (plan.netQuality !== 'verified') return 'ยังไม่ยืนยันต้นทุนจริง';
  if (!plan.pass) return 'Net RR ' + (plan.netR ?? 0).toFixed(2) + ' ต่ำกว่า 1.10';
  return undefined;
}

/** Hide cost-source placeholders in the report while preserving the internal WAIT reason. */
export function chartDeskReportExecution(chart: ChartAnalysis, plan?: DeskPlan, blocked?: string):
  {state: 'WAIT' | 'CONDITIONAL'; reason?: string} {
  const reason = chartDeskExecutionWait(chart, plan, blocked);
  if (!reason) return {state: 'CONDITIONAL'};
  if (plan && plan.netQuality !== 'verified' && !blocked && !deskExecutionBlock(chart))
    return {state: 'WAIT'};
  return {state: 'WAIT', reason};
}

/** The current Worker supplies commentary and chart references, not structured, verified setup/trigger events. */
export function chartDeskDecision(chart: ChartAnalysis, plan?: DeskPlan, blocked?: string) {
  const bars = [freshFrame(chart, M15, 'M15'), freshFrame(chart, 300, 'M5')];
  const rr = !plan || plan.netQuality !== 'verified' || plan.netR === undefined ? 'UNKNOWN'
    : plan.pass && plan.netR >= 1.10 ? 'PASS' : 'FAIL';
  const pending = !bars[0].pass ? 'รอข้อมูลแท่ง M15' : !bars[1].pass ? 'รอข้อมูลแท่ง M5'
    : 'รอ M15 ยืนยัน Setup แล้วจึงตรวจ M5 ปิดยืนยัน Trigger';
  const reason = blocked || (!bars.every(row => row.pass) ? pending
    : rr === 'FAIL' ? 'Net RR ต่ำกว่า 1.10'
    : !plan ? 'ยังไม่มี Entry / SL / TP1 ที่ตรวจได้'
    : rr === 'UNKNOWN' ? 'ยังยืนยัน Net RR หลังต้นทุนไม่ได้' : pending);
  return {decision: 'WAIT', execution: 'BLOCKED', rr, reason, next: pending, bars,
    setup: bars[0].pass ? 'PENDING' : 'UNKNOWN',
    trigger: bars[1].pass ? 'PENDING' : 'UNKNOWN'} as const;
}

export function chartDeskFrameRows(chart: ChartAnalysis) {
  return [604800, 86400, 14400, 3600, 900, 300, 60].map(seconds => {
    const window = (frame(chart, seconds) ?? []).flatMap(bar => {
      const closedAt = analysisPeriodWindow(bar.time, seconds, chart.calendar ?? 'eightcap').close;
      return closedAt !== undefined && closedAt <= chart.asOf ? [{bar, closedAt}] : [];
    });
    const latest = window.at(-1);
    const previous = window.at(-2);
    return {seconds, close: latest?.bar.close, closedAt: latest?.closedAt,
      delta: latest && previous ? latest.bar.close - previous.bar.close : undefined};
  });
}
