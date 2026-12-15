import {analysisPeriodWindow, chartBrokerCost, closedCandleWindow, maxContextBars,
  type BidAsk, type ChartAnalysis} from './chart-analysis.ts';
import {summarizeDeskSessions} from './chart-analysis-desk.ts';
import {aggregateDeskBars, chartDeskLevels, chartDeskWatchLevels, mergeOlderDeskBars,
  type DeskWatchLevel} from './desk-chart-levels.ts';
import {deriveDeskStructure} from './desk-chart-structure.ts';
import type {CandleCalendar} from './engine.ts';

const M15 = 900;
const M5 = 300;
const M1 = 60;
const H1 = 3600;
const maxQuoteAge = 120; // Eightcap quote freshness policy, in seconds.
// A context frame carries at most 16 closed M15 bars. At the moment a setup
// candle closes, the 15 bars before it are the full pre-plan lookback.
const m15PlanLookback = maxContextBars - 1;
const h1PlanLookback = maxContextBars;
type Direction = 'long' | 'short';
export type DeskPlanKind = 'breakout-retest' | 'reversal';
export type DeskPhase = 'unavailable' | 'setup' | 'retest' | 'cancelled' | 'structure' | 'costs' |
  'rejected' | 'price' | 'context' | 'confirmed' | 'completed';
export type DeskOutcome = 'target' | 'stop' | 'ambiguous' | 'invalidated';
export type DeskGateState = 'verified' | 'partial' | 'pending' | 'missing' | 'stale' | 'blocked';
export type DeskGate = {state: DeskGateState; detail: string; source?: string; observedAt?: number};
export type DeskEntryContext = {dxy: DeskGate; news: DeskGate; spdr: DeskGate; yields: DeskGate};
type PriceBar = {time: number; open: number; high: number; low: number; close: number};
type SettledBar = PriceBar & {closedAt: number};
type SetupTarget = {price: number; source: string; kind: string};
type SetupEvidence = {
  signalBar: PriceBar;
  m15: PriceBar[];
  h1: PriceBar[];
  target?: SetupTarget;
  m15RangeAvg?: number;
};
type Setup = {direction: Direction; level: DeskWatchLevel; closedAt: number; kind: DeskPlanKind;
  range?: DeskWatchLevel[]; evidence?: SetupEvidence};
type Entry = {entryLow: number; entryHigh: number; stop: number; target: number; grossR: number; netR?: number;
  riskDistance: number; rewardDistance: number; targetSource: string; m15RangeAvg: number};
type FrozenTerminal = {phase: DeskPhase; reason: string; next: string; setup?: Setup; trigger?: {closedAt: number};
  plan?: Entry; outcome?: DeskOutcome; outcomeAt?: number};
export type DeskM1SuppressionKind = 'target-before-retest' | 'ambiguous-same-bar';
export type DeskSuppressedPlan = {
  kind: DeskPlanKind;
  direction: Direction;
  edge: number;
  setupClosedAt: number;
  target: number;
  barTime: number;
  barClosedAt: number;
  barHigh: number;
  barLow: number;
  suppression: DeskM1SuppressionKind;
  reason: string;
};
export type DeskM1Check = {
  status: 'clear' | 'missing' | 'gap' | 'suppressed';
  detail: string;
  bars: number;
  from?: number;
  to?: number;
  missingAt?: number;
};
export type DeskPlanChoice = {
  kind: DeskPlanKind;
  direction: Direction;
  edge: number;
  setupClosedAt: number;
  phase: DeskPhase;
  status: 'eligible' | 'parked' | 'terminal' | 'unavailable';
  target?: number;
  targetSource?: string;
  netR?: number;
  barrierRoomMultiple?: number;
  stopKnownBeforeM5: boolean;
  selected: boolean;
  outcome?: DeskOutcome;
  outcomeAt?: number;
  excludedReason?: string;
  rankReason: string;
};
export type DeskEntryResult = {
  phase: DeskPhase;
  reason: string;
  next: string;
  levels: DeskWatchLevel[];
  setup?: Setup;
  trigger?: {closedAt: number};
  plan?: Entry;
  outcome?: DeskOutcome;
  outcomeAt?: number;
  lastM15?: number;
  lastM5?: number;
  quote?: BidAsk;
  context: DeskEntryContext;
  volatility?: {m15Bars: number; m15RangeAvg: number};
  /** Present only when a newer M15 setup replaces an earlier, already finished plan. */
  previousPlan?: {closedAt: number; direction: Direction; level: number; phase?: DeskPhase;
    outcome?: DeskOutcome; outcomeAt?: number};
  /** M1 is a suppressor only: it can park a pre-confirmation plan, never create one. */
  m1?: DeskM1Check;
  suppressed?: DeskSuppressedPlan;
  parkedPlans?: DeskSuppressedPlan[];
  candidates?: DeskPlanChoice[];
  /** Frozen terminal history carried in this Live scope so ended setups cannot revive. */
  terminalPlans?: FrozenTerminal[];
};
type LiveReference = {now: number; quote?: BidAsk};
type FullSetup = Setup & {range: DeskWatchLevel[]; evidence: SetupEvidence};

const setupClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const setupLabel = (setup: Pick<Setup, 'direction' | 'level' | 'closedAt'>, precision: number) =>
  (setup.direction === 'long' ? 'Long' : 'Short') + ' ' + setup.level.price.toFixed(precision) +
  ' ปิด ' + setupClock.format(setup.closedAt * 1000);
const planKindLabel = (kind: DeskPlanKind) => kind === 'reversal' ? 'กลับตัวที่ขอบ' : 'ทะลุแล้วย่อ';
export const deskPlanSelectionRule = 'เรียงตามความพร้อม confirmed > context > price > costs > retest > structure · มีแนวกั้น TP1 ที่ตรวจได้ก่อน · เปรียบเทียบ Net RR เมื่อมีราคาเข้า/SL/TP1 จริงทั้งคู่ · พื้นที่ถึงแนวกั้นจริงมากกว่า (เทียบช่วง M15 เฉลี่ย) · จุดผิดทางที่ระบุราคาได้ก่อน M5 · Setup ใหม่กว่า · ชนิดแผน/ทิศทางตามลำดับคงที่ · ไม่ใช้ความใกล้ราคาหรือจำนวนข้อมูลที่ขาด';

/** A terminal plan keeps its evidence in the report, but the chip must not read WAIT. */
export function deskStatus(phase: DeskPhase): 'PASS' | 'WAIT' | 'REJECT' | 'NO-TRADE' {
  if (phase === 'confirmed') return 'PASS';
  if (phase === 'completed') return 'NO-TRADE';
  if (phase === 'cancelled' || phase === 'rejected') return 'REJECT';
  return 'WAIT';
}

/** Supplementary data that was not collected or verified stays explicitly unassessed. */
export function deskEntryContext(chart: ChartAnalysis): DeskEntryContext {
  const gate = (key: 'dxy' | 'macro' | 'spdr', label: string): DeskGate => {
    const status = chart.deskStatus?.find(item => item.key === key);
    const evidence = chart.deskEvidence?.[key];
    if (!status) return {state: 'pending', detail: 'ยังไม่ได้ตรวจ' + label + 'ในรอบนี้ จึงไม่ประเมินส่วนนี้'};
    const source = status.source ?? evidence?.source;
    const observedAt = status.observedAt ?? evidence?.observedAt;
    return {state: status.state, detail: status.detail, ...(source ? {source} : {}),
      ...(observedAt !== undefined ? {observedAt} : {})};
  };
  return {
    dxy: gate('dxy', ' DXY '),
    news: gate('macro', 'ข่าว/ปฏิทิน'),
    spdr: gate('spdr', ' SPDR '),
    yields: {state: 'missing', detail: 'ยังไม่มีแหล่งข้อมูลยีลด์ที่ยืนยันเวลาเผยแพร่/เวลาที่รู้ จึงไม่ประเมินส่วนนี้'},
  };
}

function settledFrame(chart: ChartAnalysis, seconds: number, asOf = chart.asOf): SettledBar[] {
  const rows = chart.timeframeSeconds === seconds ? chart.structureBars ?? chart.bars
    : chart.contextFrames?.find(frame => frame.timeframeSeconds === seconds)?.bars ?? [];
  const cutoff = {timeframeSeconds: seconds, asOf, calendar: chart.calendar};
  return rows.filter(bar => closedCandleWindow(cutoff, bar)).map(bar => ({...bar,
    closedAt: analysisPeriodWindow(bar.time, seconds, chart.calendar ?? 'eightcap').close}));
}

function averageRange(bars: readonly {high: number; low: number}[]) {
  if (!bars.length) return undefined;
  return bars.reduce((sum, bar) => sum + (bar.high - bar.low), 0) / bars.length;
}

function structureName(tf: string, kind: string) {
  const side = kind.endsWith('high') ? 'high' : 'low';
  const type = kind.startsWith('range') ? 'range' : 'swing';
  return tf + ' ' + type + ' ' + side;
}

function formatKind(kind: string) {
  return kind === 'swing-high' ? 'swing high' : kind === 'swing-low' ? 'swing low'
    : kind === 'range-high' ? 'range high' : 'range low';
}

const sessionName = {asia: 'Asia', london: 'London', newyork: 'NY'} as const;

function withClosed(bars: readonly PriceBar[], seconds: number, calendar: CandleCalendar): SettledBar[] {
  return bars.map(bar => ({...bar, closedAt: analysisPeriodWindow(bar.time, seconds, calendar).close}));
}

function sessionsBefore(chart: ChartAnalysis, canonicalM15: readonly SettledBar[], signalTime: number,
  calendar: CandleCalendar, contextMode: boolean) {
  const all = contextMode
    ? (chart.deskSessionRanges?.length ? chart.deskSessionRanges : summarizeDeskSessions(canonicalM15))
    : chartDeskLevels(chart).sessions;
  return all.filter(range => analysisPeriodWindow(range.lastTime, M15, calendar).close <= signalTime);
}

function findTarget(direction: Direction, reference: number, m15Bars: readonly PriceBar[],
  h1Bars: readonly PriceBar[], sessionRanges: ReturnType<typeof sessionsBefore>,
  fixed: (value: number) => number, crossed: (direction: Direction, price: number, edge: number) => boolean) {
  const long = direction === 'long';
  const structureTargets = [{tf: 'M15', bars: m15Bars}, {tf: 'H1', bars: h1Bars}].flatMap(({tf, bars}) =>
    deriveDeskStructure(bars)
      .filter(item => item.kind.endsWith(long ? '-high' : '-low'))
      .map(item => ({price: fixed(item.price), source: structureName(tf, item.kind), kind: formatKind(item.kind)})));
  const sessionTargets = sessionRanges.map(range => {
    const side = long ? 'high' as const : 'low' as const;
    return {price: fixed(range[side]), source: sessionName[range.session] + ' session ' + side,
      kind: 'session ' + side + ' (ปิดก่อน Setup)'};
  });
  return [...structureTargets, ...sessionTargets]
    .filter(item => crossed(direction, item.price, reference))
    .sort((a, b) => long ? a.price - b.price : b.price - a.price)[0];
}

/**
 * M1 is read only after the setup and before M5 confirmation. Every closed
 * minute from the setup close to the cutoff must be present; a gap never gets
 * silently bridged, and a future or still-forming bar is already excluded by
 * settledFrame. Touching TP1 only parks the pre-confirmation plan; it is never
 * a fill, profit, entry or trigger.
 */
function checkM1Suppression(chart: ChartAnalysis, setup: FullSetup, target: SetupTarget, edge: number,
  precision: number, calendar: CandleCalendar): {check: DeskM1Check; suppressed?: DeskSuppressedPlan} {
  const long = setup.direction === 'long';
  const text = (value: number) => value.toFixed(precision);
  const cutoff = chart.asOf;
  const raw = settledFrame(chart, M1).filter(bar => bar.time >= setup.closedAt).sort((a, b) => a.time - b.time);
  const byTime = new Map<number, SettledBar>();
  for (const bar of raw) if (!byTime.has(bar.time)) byTime.set(bar.time, bar);
  const lastExpectedOpen = Math.floor(cutoff / M1) * M1 - M1;
  if (!raw.length) {
    return {check: {status: 'missing', bars: 0,
      detail: 'ไม่พบแท่ง M1 ปิดหลัง Setup จากฟีดเดียวกัน ณ เวลาอ้างอิง · ประเมินด้วย M15/M5 ตามกฎเดิม'}};
  }
  if (lastExpectedOpen < setup.closedAt) {
    return {check: {status: 'missing', bars: 0,
      detail: 'ยังไม่มีแท่ง M1 ปิดหลัง Setup ณ เวลาอ้างอิง · ประเมินด้วย M15/M5 ตามกฎเดิม'}};
  }
  let checked = 0;
  const first = setup.closedAt;
  for (let expected = setup.closedAt; expected <= lastExpectedOpen; expected += M1) {
    const bar = byTime.get(expected);
    if (!bar) {
      const expectedClose = analysisPeriodWindow(expected, M1, calendar).close;
      return {check: {status: 'gap', bars: checked, ...(checked > 0 ? {from: first, to: expected - M1} : {}),
        missingAt: expected,
        detail: 'แท่ง M1 ปิดขาดช่วงที่ต้องใช้ (' + setupClock.format(expected * 1000) + '–' +
          setupClock.format(expectedClose * 1000) + ' ICT) · ประเมินด้วย M15/M5 ตามกฎเดิม'}};
    }
    checked++;
    const targetHit = long ? Number(bar.high.toFixed(precision)) >= target.price
      : Number(bar.low.toFixed(precision)) <= target.price;
    const touchedEdge = Number(bar.low.toFixed(precision)) <= edge && Number(bar.high.toFixed(precision)) >= edge;
    if (targetHit) {
      const barClosedAt = bar.closedAt;
      const ambiguous = touchedEdge;
      const kind: DeskM1SuppressionKind = ambiguous ? 'ambiguous-same-bar' : 'target-before-retest';
      const reason = ambiguous
        ? 'พักแผน ' + (long ? 'Long' : 'Short') + ' ' + text(edge) + ' · M1 ปิด ' + setupClock.format(barClosedAt * 1000) +
          ' แตะทั้ง TP1 ' + text(target.price) + ' และขอบ ' + text(edge) + ' ในแท่งเดียว · ลำดับไม่ชัด · ยังไม่มี trigger/fill'
        : 'พักแผน ' + (long ? 'Long' : 'Short') + ' ' + text(edge) + ' · M1 ปิด ' + setupClock.format(barClosedAt * 1000) +
          ' แตะ TP1 ' + text(target.price) + ' ก่อนกลับทดสอบขอบ ' + text(edge) + ' · ยังไม่มี trigger/fill';
      const suppressed: DeskSuppressedPlan = {
        kind: setup.kind, direction: setup.direction, edge, setupClosedAt: setup.closedAt,
        target: target.price, barTime: bar.time, barClosedAt, barHigh: bar.high, barLow: bar.low,
        suppression: kind, reason,
      };
      return {check: {status: 'suppressed', bars: checked,
        ...(checked > 0 ? {from: first, to: expected} : {}), detail: reason}, suppressed};
    }
    if (touchedEdge) {
      return {check: {status: 'clear', bars: checked,
        ...(checked > 0 ? {from: first, to: expected} : {}),
        detail: 'M1 ปิด ' + setupClock.format(bar.closedAt * 1000) + ' ICT แตะขอบ ' + text(edge) +
          ' ก่อนแตะ TP1 ' + text(target.price) + ' · ใช้การยืนยันด้วย M5 ตามกฎเดิม'}};
    }
  }
  return {check: {status: 'clear', bars: checked, from: first, to: lastExpectedOpen + M1,
    detail: 'M1 ปิดหลัง Setup ครบช่วงถึง ' + setupClock.format(cutoff * 1000) + ' ICT · ยังไม่แตะ TP1 ' +
      text(target.price) + ' หรือขอบ ' + text(edge) + ' · ใช้การยืนยันด้วย M5 ตามกฎเดิม'}};
}

/** Evaluate a frozen setup against settled bars. Only bars closed after setup and before the current cutoff are used. */
function evaluateSetup(chart: ChartAnalysis, setup: FullSetup,
  m5: readonly SettledBar[], m15Later: readonly SettledBar[], calendar: CandleCalendar, now: number,
  baseEvidence: Omit<DeskEntryResult, 'phase' | 'reason' | 'next'>,
  waitForSetup: string, nextSetup: string, refresh: string): DeskEntryResult {
  const long = setup.direction === 'long';
  const kind = setup.kind ?? 'breakout-retest';
  const {level, closedAt, evidence: setupEvidence} = setup;
  const precision = chart.pricePrecision ?? 2;
  const fixed = (value: number) => Number(value.toFixed(precision));
  const text = (value: number) => value.toFixed(precision);
  const crossed = (direction: Direction, price: number, edge: number) =>
    direction === 'long' ? fixed(price) > fixed(edge) : fixed(price) < fixed(edge);
  let activeEvidence = baseEvidence;
  const result = (phase: DeskPhase, reason: string, next: string,
    extra: {outcome?: DeskOutcome; outcomeAt?: number; m1?: DeskM1Check; suppressed?: DeskSuppressedPlan} = {}): DeskEntryResult =>
    ({...activeEvidence, phase, reason, next, ...extra});
  const edge = fixed(level.price);
  const shownEdge = text(edge);
  const afterSetup = m5.filter(bar => bar.time >= closedAt);
  if (afterSetup.some((bar, index) => bar.time !== closedAt + index * M5))
    return result('unavailable', 'แท่ง M5 หลัง Setup ขาดช่วง จึงตรวจลำดับไม่ได้', refresh);

  const target = setupEvidence.target;
  if (!target)
    return result('structure', 'แท่ง Setup ยังไม่มีแนวกั้น TP1 ที่ตรวจได้จากหลักฐานก่อนยืนยัน จึงยังไม่ยืนยันแผน', waitForSetup);
  const touched = (bar: PriceBar) => fixed(bar.low) <= edge && fixed(bar.high) >= edge;
  const trigger = afterSetup.find(touched);
  const reversalStop = kind === 'reversal' ? fixed(long ? setupEvidence.signalBar.low : setupEvidence.signalBar.high) : undefined;
  const stopPrice = trigger ? (kind === 'reversal' ? reversalStop : fixed(long ? trigger.low : trigger.high)) : reversalStop;
  const targetHit = (bar: PriceBar) => long ? fixed(bar.high) >= target.price : fixed(bar.low) <= target.price;
  const stopHit = (bar: PriceBar) => stopPrice !== undefined &&
    (long ? fixed(bar.low) <= stopPrice : fixed(bar.high) >= stopPrice);

  // The signal candle is evidence known before confirmation. A target already
  // touched there ends the setup without a trigger, SL or RR.
  if (targetHit(setupEvidence.signalBar))
    return result('cancelled', 'ราคาไปถึง TP1 ' + text(target.price) + ' ตอน M15 ยืนยัน จึงไม่มี retest ที่ได้เปรียบ',
      nextSetup, {outcomeAt: closedAt});

  // Collect every first-touch/validity event before M5 confirmation in time
  // order, so a later M5 candle cannot retroactively rewrite an earlier target
  // touch. Reversal plans also have a fixed structural invalidation wick from
  // the M15 setup candle.
  const preEvents: {at: number; priority: number; reason: string}[] = [];
  for (const bar of afterSetup) {
    if (trigger && bar.closedAt >= trigger.closedAt) continue;
    const hitTarget = targetHit(bar);
    const hitStop = kind === 'reversal' && stopHit(bar);
    if (!crossed(setup.direction, bar.close, edge)) {
      preEvents.push({at: bar.closedAt, priority: 0, reason: 'M5 ปิดกลับที่หรือผ่านขอบ ' + shownEdge});
    } else if (hitTarget && hitStop) {
      preEvents.push({at: bar.closedAt, priority: 2,
        reason: 'M5 แตะทั้ง TP1 ' + text(target.price) + ' และจุดผิดทาง ' + text(stopPrice!) +
          ' ในแท่งเดียวก่อนยืนยัน · ลำดับราคาไม่ชัด จึงไม่ได้เข้าแผน'});
    } else if (hitTarget) {
      preEvents.push({at: bar.closedAt, priority: 2,
        reason: 'ราคาไปถึง TP1 ' + text(target.price) + ' ก่อน M5 ยืนยัน จึงไม่ได้เข้าแผน'});
    } else if (hitStop) {
      preEvents.push({at: bar.closedAt, priority: 3,
        reason: 'ราคาแตะจุดผิดทาง ' + text(stopPrice!) + ' ก่อน M5 ยืนยัน จึงไม่ได้เข้าแผน'});
    }
  }
  if (trigger && !crossed(setup.direction, trigger.close, edge))
    preEvents.push({at: trigger.closedAt, priority: 0, reason: 'M5 ปิดกลับที่หรือผ่านขอบ ' + shownEdge});
  if (trigger && kind === 'reversal' && stopHit(trigger))
    preEvents.push({at: trigger.closedAt, priority: 1,
      reason: 'แท่ง M5 แตะจุดผิดทาง ' + text(reversalStop!) + ' ก่อนปิดยืนยัน · โครงสร้างกลับตัวเสียก่อน จึงไม่ได้เข้าแผน'});
  for (const bar of m15Later) {
    if (trigger && bar.closedAt > trigger.closedAt) continue;
    if (!crossed(setup.direction, bar.close, edge))
      preEvents.push({at: bar.closedAt, priority: 1, reason: 'M15 ปิดกลับผ่านขอบ ' + shownEdge});
  }
  preEvents.sort((a, b) => a.at - b.at || a.priority - b.priority);
  if (preEvents.length)
    return result('cancelled', preEvents[0].reason, nextSetup, {outcomeAt: preEvents[0].at});

  if (!trigger) {
    const m1 = checkM1Suppression(chart, setup, target, edge, precision, calendar);
    if (m1.suppressed)
      return result('retest', m1.suppressed.reason,
        'พักแผนจากแผนหลัก · รอ M5 ปิดยืนยันการยกเลิก หรือ Setup ใหม่', {m1: m1.check, suppressed: m1.suppressed});
    const reason = kind === 'reversal'
      ? 'M15 ปิดกลับที่ขอบ ' + shownEdge + ' (จุดผิดทาง ' + text(reversalStop!) + ') แล้ว ยังไม่มี M5 กลับทดสอบและปิดยืนยัน'
      : 'M15 ปิดพ้น ' + shownEdge + ' แล้ว ยังไม่มี M5 กลับทดสอบและปิดยืนยัน';
    return result('retest', reason,
      'รอ M5 แตะ ' + shownEdge + ' และปิด' + (long ? 'เหนือ' : 'ใต้') + 'ขอบเดิม' +
        (kind === 'reversal' ? ' โดยไม่หลุด ' + text(reversalStop!) : '') + ' ห้ามไล่ราคา',
      {m1: m1.check});
  }

  const settlement = fixed(trigger.close);
  const entryLow = Math.min(edge, settlement);
  const entryHigh = Math.max(edge, settlement);
  const stop = stopPrice!;
  const entry = long ? entryHigh : entryLow;
  if (long ? stop >= entryLow : stop <= entryHigh)
    return {...result('structure', 'แท่งยืนยันครบ แต่ยังไม่มี SL นอกโซนหรือ TP1 จากโครงสร้างเดิม', waitForSetup),
      trigger: {closedAt: trigger.closedAt}};
  const riskDistance = Math.abs(entry - stop);
  const rewardDistance = Math.abs(target.price - entry);
  const grossR = rewardDistance / riskDistance;
  const setupAverage = setupEvidence.m15RangeAvg ?? riskDistance;
  const planEvidence = {entryLow, entryHigh, stop, target: target.price, grossR, riskDistance, rewardDistance,
    targetSource: target.source + ' · ' + target.kind, m15RangeAvg: setupAverage};
  activeEvidence = {...activeEvidence, trigger: {closedAt: trigger.closedAt}, plan: planEvidence};

  // The trigger bar itself defines the structural stop; only a target inside
  // that same bar makes the intra-bar sequence ambiguous.
  if (targetHit(trigger))
    return result('completed', 'แท่งยืนยัน M5 แตะ TP1 ' + text(target.price) + ' ในแท่งเดียวกัน · ลำดับราคาไม่ชัด และไม่มีหลักฐาน fill',
      nextSetup, {outcome: 'ambiguous', outcomeAt: trigger.closedAt});

  // After the trigger, choose the earliest bar that touches either level.
  // Both levels in the same bar is ambiguous; a stop in an earlier bar is not
  // overridden by a target that happens later.
  let m5Event: {at: number; outcome: DeskOutcome; reason: string} | undefined;
  for (const bar of afterSetup.filter(bar => bar.closedAt > trigger.closedAt)) {
    const hitTarget = targetHit(bar);
    const hitStop = stopHit(bar);
    if (hitTarget && hitStop) {
      m5Event = {at: bar.closedAt, outcome: 'ambiguous',
        reason: 'หลัง M5 ยืนยันมีแท่งแตะทั้ง TP1 และ SL ในแท่งเดียวกัน · ลำดับราคาไม่ชัด จึงไม่สรุปผล'};
    } else if (hitTarget) {
      m5Event = {at: bar.closedAt, outcome: 'target',
        reason: 'ถึง TP1 ' + text(target.price) + ' หลัง M5 ยืนยันแล้ว · ไม่มีหลักฐาน fill'};
    } else if (hitStop) {
      m5Event = {at: bar.closedAt, outcome: 'stop',
        reason: 'แตะ SL ' + text(stop) + ' หลัง M5 ยืนยันแล้ว · ไม่มีหลักฐาน fill'};
    } else if (!crossed(setup.direction, bar.close, edge)) {
      m5Event = {at: bar.closedAt, outcome: 'invalidated',
        reason: 'M5 ปิดกลับผ่านขอบ ' + shownEdge + ' หลังยืนยันแล้ว · แผนเสียโครงสร้างและไม่มีหลักฐาน fill'};
    }
    if (m5Event) break;
  }
  const invalidM15 = m15Later.find(bar => !crossed(setup.direction, bar.close, edge));
  const m15Event = invalidM15 ? {at: invalidM15.closedAt, outcome: 'invalidated' as const,
    reason: 'M15 ปิดกลับผ่านขอบ ' + shownEdge + ' หลัง M5 ยืนยันแล้ว · แผนเสียโครงสร้างและไม่มีหลักฐาน fill'} : undefined;
  let barEvent = m5Event ?? m15Event;
  if (m5Event && m15Event && (m15Event.at < m5Event.at ||
      (m15Event.at === m5Event.at && m5Event.outcome === 'invalidated'))) barEvent = m15Event;
  // A live quote can only speak for a moment after the M5 close. A quote
  // stamped before (or at) the trigger close cannot prove an outcome after it.
  const quote = activeEvidence.quote;
  const targetNow = quote ? (long ? quote.bid >= target.price : quote.bid <= target.price) : false;
  const stopNow = quote ? (long ? quote.bid <= stop : quote.bid >= stop) : false;
  const quoteEvent = quote && quote.time > trigger.closedAt && (targetNow || stopNow) ? {
    at: quote.time, outcome: targetNow ? 'target' as const : 'stop' as const,
    reason: 'Bid หลังปิด M5 แตะ ' + (targetNow ? 'TP1 ' + text(target.price) : 'SL ' + text(stop)) +
      ' หลัง M5 ยืนยัน · ยังไม่มีแท่งปิดยืนยันและไม่มีหลักฐาน fill',
  } : undefined;
  if (barEvent && (!quoteEvent || barEvent.at <= quoteEvent.at))
    return result('completed', barEvent.reason, nextSetup, {outcome: barEvent.outcome, outcomeAt: barEvent.at});
  if (quoteEvent)
    return result('completed', quoteEvent.reason, nextSetup, {outcome: quoteEvent.outcome, outcomeAt: quoteEvent.at});
  // A quote strictly before the M5 close cannot confirm that price is still
  // inside the entry zone or that the verified cost is current after the trigger.
  if (quote && quote.time < trigger.closedAt)
    return result('price', 'Bid อ้างอิงก่อนแท่ง M5 ปิดยืนยัน จึงยังยืนยันราคาในโซนและต้นทุนหลังยืนยันไม่ได้',
      'รอ Bid หลังปิด M5 แล้วกดวิเคราะห์ใหม่');
  if (quote && (quote.bid < entryLow || quote.bid > entryHigh))
    return result('price', 'แท่งยืนยันครบ แต่ Bid อยู่นอกโซนประเมินเข้า', 'รอราคากลับเข้าโซนและทวนเงื่อนไขใหม่');

  const cost = quote && chartBrokerCost(chart.costs, quote, now);
  if (cost === undefined) return result('costs', 'แท่งยืนยันครบ แต่ยังไม่มีต้นทุน Eightcap ที่ตรวจยืนยันได้',
    'ทวน spread ค่าคอมมิชชัน และ slippage ก่อนประเมิน Net RR ขั้นต่ำ 1.10');
  const netR = (rewardDistance - cost) / (riskDistance + cost);
  activeEvidence = {...activeEvidence, plan: {...activeEvidence.plan!, netR}};
  if (netR < 1.1 - 1e-9) return result('rejected', 'Net RR หลังต้นทุนต่ำกว่า 1.10 ที่ขอบโซนฝั่งเสียเปรียบ', nextSetup);

  const context = activeEvidence.context;
  const missingContext = [
    context.dxy.state !== 'verified' ? 'DXY' : '',
    context.news.state !== 'verified' ? 'ข่าว/ปฏิทิน' : '',
  ].filter(Boolean);
  if (missingContext.length)
    return result('context', 'เงื่อนไขราคาและ Net RR ผ่าน แต่ยังยืนยัน ' + missingContext.join(' และ ') +
      ' ไม่ได้ จึงยังไม่ผ่านแผน', 'รอแหล่งข้อมูลเสริมที่ยืนยันเวลาได้ หรือกดวิเคราะห์ใหม่เมื่อแหล่งพร้อม');
  return result('confirmed', 'M15 / M5 และ Net RR ผ่านเงื่อนไขแผน ราคายังอยู่ในโซน',
    'ทวนสถานะความเสี่ยงบัญชีก่อนตัดสินใจด้วยตนเอง');
}

type RankInfo = {
  tier: number;
  hasTarget: boolean;
  netR?: number;
  room?: number;
  stopKnownBeforeM5: boolean;
  setupClosedAt: number;
  kind: DeskPlanKind;
  direction: Direction;
  edge: number;
};
const phaseTier: Partial<Record<DeskPhase, number>> = {
  confirmed: 5, context: 4, price: 3, costs: 2, retest: 1, structure: 0,
};
const activePhases = new Set<DeskPhase>(['retest', 'structure', 'costs', 'price', 'context', 'confirmed']);
const kindOrder: Record<DeskPlanKind, number> = {'breakout-retest': 0, reversal: 1};
const setupKey = (setup: Setup, fixed: (value: number) => number) =>
  setup.kind + ':' + setup.direction + ':' + fixed(setup.level.price) + ':' + setup.closedAt;
const isTerminalPhase = (phase: DeskPhase) =>
  phase === 'cancelled' || phase === 'completed' || phase === 'rejected';
const frozenTerminalOf = (result: DeskEntryResult): FrozenTerminal => ({
  phase: result.phase, reason: result.reason, next: result.next,
  ...(result.setup ? {setup: result.setup} : {}),
  ...(result.trigger ? {trigger: result.trigger} : {}),
  ...(result.plan ? {plan: result.plan} : {}),
  ...(result.outcome ? {outcome: result.outcome} : {}),
  ...(result.outcomeAt !== undefined ? {outcomeAt: result.outcomeAt} : {}),
});

function rankOf(setup: FullSetup, result: DeskEntryResult, fixed: (value: number) => number): RankInfo {
  const target = setup.evidence?.target;
  const edge = fixed(setup.level.price);
  const average = result.volatility?.m15RangeAvg ?? setup.evidence?.m15RangeAvg;
  const room = target && average && average > 0 ? Math.abs(fixed(target.price) - edge) / average : undefined;
  return {
    tier: result.suppressed ? -1 : phaseTier[result.phase] ?? -1,
    hasTarget: Boolean(target),
    ...(result.plan?.netR !== undefined ? {netR: result.plan.netR} : {}),
    ...(room !== undefined ? {room} : {}),
    stopKnownBeforeM5: setup.kind === 'reversal' || result.trigger !== undefined,
    setupClosedAt: setup.closedAt,
    kind: setup.kind,
    direction: setup.direction,
    edge,
  };
}

function compareRank(a: RankInfo, b: RankInfo) {
  if (a.tier !== b.tier) return b.tier - a.tier;
  if (a.hasTarget !== b.hasTarget) return a.hasTarget ? -1 : 1;
  if (a.netR !== undefined && b.netR !== undefined && a.netR !== b.netR) return b.netR - a.netR;
  if (a.room !== undefined && b.room !== undefined && a.room !== b.room) return b.room - a.room;
  if (a.stopKnownBeforeM5 !== b.stopKnownBeforeM5) return a.stopKnownBeforeM5 ? -1 : 1;
  if (a.setupClosedAt !== b.setupClosedAt) return b.setupClosedAt - a.setupClosedAt;
  if (a.kind !== b.kind) return kindOrder[a.kind] - kindOrder[b.kind];
  if (a.direction !== b.direction) return a.direction === 'long' ? -1 : 1;
  return a.edge - b.edge;
}

function rankComparison(candidate: RankInfo, winner: RankInfo, selected: boolean) {
  const kindText = planKindLabel(candidate.kind);
  if (selected) {
    return 'อันดับ 1 · ' + kindText + ' ' + (candidate.direction === 'long' ? 'Long' : 'Short') +
      ' · ระดับความพร้อม ' + candidate.tier +
      (candidate.netR !== undefined ? ' · Net RR ' + candidate.netR.toFixed(2) : '') +
      (candidate.room !== undefined ? ' · พื้นที่ถึงแนวกั้น ' + candidate.room.toFixed(2) + '× ช่วง M15 เฉลี่ย' : '') +
      (candidate.stopKnownBeforeM5 ? ' · มีจุดผิดทางราคาก่อน M5' : '') +
      ' · กติกา: ' + deskPlanSelectionRule;
  }
  if (candidate.tier !== winner.tier)
    return 'ตกอันดับที่ระดับความพร้อม (' + candidate.tier + ' < ' + winner.tier + ') · ' + kindText;
  if (candidate.hasTarget !== winner.hasTarget)
    return 'ตกอันดับที่แนวกั้น TP1 ที่ตรวจได้ (' + (candidate.hasTarget ? 'มี' : 'ขาดหลักฐาน') + ')';
  if (candidate.netR !== undefined && winner.netR !== undefined && candidate.netR !== winner.netR)
    return 'ตกอันดับที่ Net RR (' + candidate.netR.toFixed(2) + ' < ' + winner.netR.toFixed(2) + ') · ' + kindText;
  if (candidate.room !== undefined && winner.room !== undefined && candidate.room !== winner.room)
    return 'ตกอันดับที่พื้นที่ถึงแนวกั้น (' + candidate.room.toFixed(2) + '× < ' + winner.room.toFixed(2) + '×) · ' + kindText;
  if (candidate.stopKnownBeforeM5 !== winner.stopKnownBeforeM5)
    return 'ตกอันดับที่ความชัดของจุดผิดทางก่อน M5 · ' + kindText;
  if (candidate.setupClosedAt !== winner.setupClosedAt)
    return 'ตกอันดับที่ Setup เก่ากว่า (' + setupClock.format(candidate.setupClosedAt * 1000) + ' < ' +
      setupClock.format(winner.setupClosedAt * 1000) + ' ICT) · ' + kindText;
  if (candidate.kind !== winner.kind)
    return 'ตกอันดับที่ลำดับชนิดแผนคงที่ · ' + kindText;
  if (candidate.direction !== winner.direction)
    return 'ตกอันดับที่ลำดับทิศทางคงที่ · ' + kindText + ' ' + candidate.direction;
  return 'ตกอันดับที่ระดับคงที่ · ' + kindText + ' ' + candidate.edge.toFixed(2);
}

/** Evaluate the sequence from settled Eightcap bars. No inferred fills or model-generated price levels. */
export function deskEntryPlan(chart: ChartAnalysis, live: LiveReference = {now: chart.asOf, quote: chart.bidAsk},
  previous?: DeskEntryResult): DeskEntryResult {
  const calendar = chart.calendar ?? 'eightcap';
  const m15Raw = settledFrame(chart, M15);
  const m5 = settledFrame(chart, M5);
  const lastM15 = m15Raw.at(-1)?.closedAt;
  const lastM5 = m5.at(-1)?.closedAt;
  const levels = chartDeskWatchLevels(chart, lastM15 ?? chart.asOf);
  const context = deskEntryContext(chart);
  const recentM15 = m15Raw.slice(-8);
  const average = averageRange(recentM15);
  const volatility = average !== undefined ? {m15Bars: recentM15.length, m15RangeAvg: average} : undefined;
  const quote = chart.mode === 'live' ? live.quote : undefined;
  const evidence: Omit<DeskEntryResult, 'phase' | 'reason' | 'next'> = {
    levels, lastM15, lastM5, quote, context, ...(volatility ? {volatility} : {}),
  };
  const result = (phase: DeskPhase, reason: string, next: string,
    extra: {outcome?: DeskOutcome; outcomeAt?: number; m1?: DeskM1Check; suppressed?: DeskSuppressedPlan} = {}): DeskEntryResult =>
    ({...evidence, phase, reason, next, ...extra});
  const refresh = 'เมื่อฟีดพร้อม กดวิเคราะห์ใหม่เพื่อทวนแท่งปิดและราคา';
  const now = chart.mode === 'live' ? Math.max(chart.asOf, live.now) : chart.asOf;
  if (chart.symbol !== 'XAUUSD' || chart.source !== 'Eightcap MT5')
    return result('unavailable', 'ยังยืนยันแหล่ง XAUUSD Eightcap MT5 ไม่ได้', refresh);
  if (lastM15 === undefined || lastM5 === undefined) {
    const missing = [lastM15 === undefined ? 'M15' : '', lastM5 === undefined ? 'M5' : '']
      .filter(Boolean).join(' และ ');
    return result('unavailable', 'ยังไม่มีแท่งปิด ' + missing + ' ล่าสุดในรอบนี้', refresh);
  }
  if (now - lastM15 >= M15 || now - lastM5 >= M5) {
    const stale = [now - lastM15 >= M15 ? 'M15' : '', now - lastM5 >= M5 ? 'M5' : '']
      .filter(Boolean).join(' และ ');
    return result('unavailable', 'แท่งปิดล่าสุดเก่ากว่าหนึ่งช่วง: ' + stale + ' · กดวิเคราะห์ใหม่', refresh);
  }
  if (chart.mode === 'live') {
    const liveQuote = live.quote;
    if (liveQuote?.status === 'closed') return result('unavailable', 'ตลาด Eightcap ปิด', refresh);
    if (!liveQuote || !Number.isFinite(liveQuote.bid) || !Number.isFinite(liveQuote.ask) || liveQuote.bid <= 0 || liveQuote.ask < liveQuote.bid)
      return result('unavailable', 'Bid/Ask ของ Eightcap ยังไม่พร้อม', refresh);
    if (liveQuote.status !== 'live' || liveQuote.time > now || liveQuote.time > chart.asOf || now - liveQuote.time > maxQuoteAge)
      return result('unavailable', 'ราคา Eightcap ล่าช้า หรือเวลาอ้างอิงคลาดเคลื่อน', refresh);
    if (liveQuote.time < chart.asOf - maxQuoteAge) return result('unavailable', 'ราคา Eightcap มาก่อนช่วงแผน', refresh);
  }

  const precision = chart.pricePrecision ?? 2;
  const fixed = (value: number) => Number(value.toFixed(precision));
  const text = (value: number) => value.toFixed(precision);
  const crossed = (direction: Direction, price: number, edge: number) =>
    direction === 'long' ? fixed(price) > fixed(edge) : fixed(price) < fixed(edge);
  const contextMode = chart.timeframeSeconds !== M15;
  let canonicalM15: SettledBar[] = m15Raw;
  let canonicalH1: SettledBar[] = settledFrame(chart, H1);
  if (contextMode) {
    // M15 context is capped at 16 bars. Reconstruct older M15 bars from settled
    // M5 structure bars (when the chart is M5) so a rolling window cannot
    // re-invent the edge of an older setup from a shorter history.
    if (chart.timeframeSeconds === M5) {
      const baseM5 = settledFrame(chart, M5);
      const derivedM15 = withClosed(aggregateDeskBars(baseM5, M5, M15, chart.asOf, calendar), M15, calendar);
      canonicalM15 = mergeOlderDeskBars(m15Raw, derivedM15);
    }
    const derivedH1 = withClosed(aggregateDeskBars(canonicalM15, M15, H1, chart.asOf, calendar), H1, calendar);
    canonicalH1 = mergeOlderDeskBars(settledFrame(chart, H1), derivedH1);
  }
  const m15Basis = contextMode ? canonicalM15 : m15Raw;
  const candidateEvidenceAt = (bar: SettledBar) => {
    if (!contextMode) {
      const m15Pre = settledFrame(chart, M15, bar.time);
      const h1Pre = settledFrame(chart, H1, bar.time);
      return {m15Pre, h1Pre, range: chartDeskWatchLevels(chart, bar.time)};
    }
    const m15Pre = canonicalM15
      .filter(item => closedCandleWindow({timeframeSeconds: M15, asOf: bar.time, calendar}, item))
      .slice(-m15PlanLookback);
    if (m15Pre.length < m15PlanLookback) return undefined;
    const h1Pre = canonicalH1
      .filter(item => closedCandleWindow({timeframeSeconds: H1, asOf: bar.time, calendar}, item))
      .slice(-h1PlanLookback);
    const view: ChartAnalysis = {...chart, contextFrames: [
      {timeframeSeconds: H1, bars: h1Pre.map(({time, open, high, low, close}) => ({time, open, high, low, close}))},
      {timeframeSeconds: M15, bars: [...m15Pre, bar].map(({time, open, high, low, close}) => ({time, open, high, low, close}))},
    ]};
    return {m15Pre, h1Pre, range: chartDeskWatchLevels(view, bar.time)};
  };
  const oldestM5 = m5[0].time;
  const boundaries = levels.map(level => (level.side === 'upper' ? 'เหนือ ' : 'ใต้ ') + text(level.price));
  const waitForSetup = boundaries.length
    ? 'รอ M15 ปิด' + boundaries.join(' หรือ ') + ' แล้วรอ M5 กลับแตะขอบเดิม'
    : 'รอ M15 ปิดพ้นแนวที่ตรวจได้ แล้วรอ M5 กลับมาทดสอบขอบเดิม';
  const nextSetup = 'รอ M15 ปิดให้เกิด Setup ใหม่';

  function findSetups() {
    const found: FullSetup[] = [];
    let incomplete = 0;
    for (const bar of m15Raw.filter(item => item.closedAt >= oldestM5)) {
      const ready = candidateEvidenceAt(bar);
      if (!ready) { incomplete++; continue; }
      const {m15Pre, h1Pre, range} = ready;
      const sessions = sessionsBefore(chart, canonicalM15, bar.time, calendar, contextMode);
      const setupAverage = averageRange(m15Basis
        .filter(item => analysisPeriodWindow(item.time, M15, calendar).close <= bar.closedAt).slice(-8));
      const make = (direction: Direction, level: DeskWatchLevel, kind: DeskPlanKind): FullSetup => {
        const target = findTarget(direction, fixed(bar.close), m15Pre, h1Pre, sessions, fixed, crossed);
        return {direction, level, closedAt: bar.closedAt, kind, range,
          evidence: {signalBar: {time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close},
            m15: m15Pre, h1: h1Pre, ...(target ? {target} : {}),
            ...(setupAverage !== undefined ? {m15RangeAvg: setupAverage} : {})}};
      };
      const upper = range.find(item => item.side === 'upper');
      const lower = range.find(item => item.side === 'lower');
      const upperPrice = upper ? fixed(upper.price) : undefined;
      const lowerPrice = lower ? fixed(lower.price) : undefined;
      const close = fixed(bar.close);
      const open = fixed(bar.open);
      // Breakout-retest: existing rule, M15 closes beyond a verified watch level.
      if (upper && upperPrice !== undefined && close > upperPrice)
        found.push(make('long', upper, 'breakout-retest'));
      if (lower && lowerPrice !== undefined && close < lowerPrice)
        found.push(make('short', lower, 'breakout-retest'));
      // Reversal at an edge: the M15 candle wick penetrates the verified level
      // (so the structural stop sits outside the edge) and closes back on the
      // original side, in the rejection direction. A bar that closes beyond
      // the opposite edge is a breakout, not a reversal.
      if (lower && lowerPrice !== undefined && fixed(bar.low) < lowerPrice && close > lowerPrice &&
          (!upper || upperPrice === undefined || close <= upperPrice) && close > open)
        found.push(make('long', lower, 'reversal'));
      if (upper && upperPrice !== undefined && fixed(bar.high) > upperPrice && close < upperPrice &&
          (!lower || lowerPrice === undefined || close >= lowerPrice) && close < open)
        found.push(make('short', upper, 'reversal'));
    }
    return {found, incomplete};
  }

  const evaluate = (setupArg: FullSetup) => {
    const later = m15Basis.filter(bar => bar.closedAt > setupArg.closedAt);
    // Keep `levels` as the fresh next-bar watch levels from closed bars. The
    // active setup keeps its frozen edge/range inside `setup` for its history.
    return evaluateSetup(chart, setupArg, m5, later, calendar, now,
      {...evidence, setup: setupArg}, waitForSetup, nextSetup, refresh);
  };

  // Keep the prior setup's frozen evidence (level, range, target, signal bar)
  // and evaluate it as one more candidate against the current snapshot. A
  // rolling window may remove the bars that formed it, so it is never
  // re-derived from the shorter history; it also must not bypass current
  // candidates or ranking.
  const priorSetup = previous?.setup?.evidence && previous.setup.range
    ? {...previous.setup, kind: previous.setup.kind ?? 'breakout-retest'} as FullSetup : undefined;
  const priorTerminal = Boolean(previous && isTerminalPhase(previous.phase));
  // Only carry prior evidence forward when the snapshot covers its setup and
  // is at least as recent as every piece of evidence that produced it. This
  // keeps bars, quotes or outcomes from a later cutoff from leaking into a
  // rewound snapshot.
  const previousKnownAt = previous ? Math.max(previous.lastM15 ?? 0, previous.lastM5 ?? 0,
    previous.quote?.time ?? 0, previous.outcomeAt ?? 0) : 0;
  const priorUsable = Boolean(priorSetup && previous && lastM15 !== undefined && lastM5 !== undefined &&
    previous.lastM15 !== undefined && previous.lastM5 !== undefined && previousKnownAt <= chart.asOf &&
    lastM15 >= previous.lastM15 && lastM5 >= previous.lastM5 && priorSetup.closedAt <= chart.asOf);
  const priorKey = priorUsable ? setupKey(priorSetup!, fixed) : undefined;

  // Terminal results already known in this Live scope stay frozen history even
  // when a newer usable plan becomes primary and the older setup bar is still
  // in the search window. A returning quote or a fresh evaluation of that bar
  // must never turn it into an enterable plan again.
  const inheritedTerminals: FrozenTerminal[] = [];
  if (priorUsable && previous) {
    const inheritedKeys = new Set<string>();
    for (const plan of previous.terminalPlans ?? []) {
      if (!plan.setup) continue;
      const key = setupKey(plan.setup as FullSetup, fixed);
      if (inheritedKeys.has(key)) continue;
      inheritedKeys.add(key);
      inheritedTerminals.push(plan);
    }
    if (priorTerminal && priorSetup) {
      const key = setupKey(priorSetup, fixed);
      if (!inheritedKeys.has(key)) {
        inheritedKeys.add(key);
        inheritedTerminals.unshift(frozenTerminalOf(previous));
      }
    }
  }
  const terminalByKey = new Map<string, FrozenTerminal>();
  for (const plan of inheritedTerminals) if (plan.setup)
    terminalByKey.set(setupKey(plan.setup as FullSetup, fixed), plan);
  const terminalResult = (plan: FrozenTerminal): DeskEntryResult => ({
    ...evidence, phase: plan.phase, reason: plan.reason, next: plan.next,
    ...(plan.setup ? {setup: plan.setup} : {}),
    ...(plan.trigger ? {trigger: plan.trigger} : {}),
    ...(plan.plan ? {plan: plan.plan} : {}),
    ...(plan.outcome ? {outcome: plan.outcome} : {}),
    ...(plan.outcomeAt !== undefined ? {outcomeAt: plan.outcomeAt} : {}),
  });

  const {found: setups, incomplete} = findSetups();
  const evaluated: {setup: FullSetup; result: DeskEntryResult}[] = [];
  const seen = new Set<string>();
  let priorResult: DeskEntryResult | undefined;
  if (priorUsable && priorSetup && previous) {
    priorResult = priorTerminal
      ? terminalResult({...frozenTerminalOf(previous), setup: priorSetup})
      : evaluate(priorSetup);
    evaluated.push({setup: priorSetup, result: priorResult});
    seen.add(priorKey!);
  }
  for (const setup of setups) {
    const key = setupKey(setup, fixed);
    if (seen.has(key) || key === priorKey) continue;
    seen.add(key);
    const frozen = terminalByKey.get(key);
    if (frozen?.setup) evaluated.push({setup: frozen.setup as FullSetup, result: terminalResult(frozen)});
    else evaluated.push({setup, result: evaluate(setup)});
  }
  for (const plan of inheritedTerminals) {
    if (!plan.setup) continue;
    const key = setupKey(plan.setup as FullSetup, fixed);
    if (seen.has(key)) continue;
    seen.add(key);
    evaluated.push({setup: plan.setup as FullSetup, result: terminalResult(plan)});
  }
  if (!evaluated.length) {
    if (incomplete > 0)
      return result('unavailable', 'ประวัติ M15 ก่อนแท่ง Setup ไม่ครบ (ต้องมีอย่างน้อย ' + m15PlanLookback +
        ' แท่งปิดก่อน Setup) จึงไม่ยืนยัน Setup เดิม และไม่สร้างระดับใหม่จากหน้าต่างที่เลื่อน',
        'รอ M15 ปิดใหม่ที่มีประวัติก่อน Setup ครบ หรือเริ่ม Replay ที่มีประวัติย้อนหลังพอ');
    return result('setup', 'ยังไม่มี M15 ปิดพ้นแนวที่ตรวจได้', waitForSetup);
  }

  const withRanks = evaluated.map(item => ({...item, rank: rankOf(item.setup, item.result, fixed)}));
  const active = withRanks.filter(item => !item.result.suppressed && activePhases.has(item.result.phase));
  const parked = withRanks.filter(item => Boolean(item.result.suppressed));
  const byRank = [...withRanks].sort((a, b) => compareRank(a.rank, b.rank));
  const selected = active.length ? active.slice().sort((a, b) => compareRank(a.rank, b.rank))[0]
    : parked.length ? parked.slice().sort((a, b) => compareRank(a.rank, b.rank))[0]
    : [...withRanks].sort((a, b) => b.setup.closedAt - a.setup.closedAt ||
      compareRank(a.rank, b.rank))[0];
  const winnerRank = selected.rank;
  const selectedKey = setupKey(selected.setup, fixed);

  let selectedResult = selected.result;
  if (priorResult && selected.setup) {
    const selectedUsable = !selectedResult.suppressed && activePhases.has(selectedResult.phase);
    const priorEnded = !priorResult.suppressed && isTerminalPhase(priorResult.phase);
    let old: {setup: Setup; phase: DeskPhase; outcome?: DeskOutcome; outcomeAt?: number} | undefined;
    if (selectedUsable && priorSetup && priorKey && priorKey !== selectedKey && priorEnded) {
      old = {setup: priorSetup, phase: priorResult.phase,
        ...(priorResult.outcome ? {outcome: priorResult.outcome} : {}),
        ...(priorResult.outcomeAt !== undefined ? {outcomeAt: priorResult.outcomeAt} : {})};
    } else if (selectedUsable) {
      const ended = inheritedTerminals.filter(plan => plan.setup &&
        setupKey(plan.setup as FullSetup, fixed) !== selectedKey && isTerminalPhase(plan.phase))
        .sort((a, b) => ((b.outcomeAt ?? b.setup!.closedAt) - (a.outcomeAt ?? a.setup!.closedAt)) ||
          (b.setup!.closedAt - a.setup!.closedAt));
      const plan = ended[0];
      if (plan?.setup) old = {setup: plan.setup, phase: plan.phase,
        ...(plan.outcome ? {outcome: plan.outcome} : {}),
        ...(plan.outcomeAt !== undefined ? {outcomeAt: plan.outcomeAt} : {})};
    }
    if (old) {
      const oldLabel = setupLabel(old.setup, precision);
      selectedResult = {...selectedResult,
        previousPlan: {closedAt: old.setup.closedAt, direction: old.setup.direction, level: fixed(old.setup.level.price),
          phase: old.phase,
          ...(old.outcome ? {outcome: old.outcome} : {}),
          ...(old.outcomeAt !== undefined ? {outcomeAt: old.outcomeAt} : {})},
        reason: 'Setup ใหม่ (คนละแผนกับ Setup เดิม ' + oldLabel + ') · ' + selectedResult.reason};
    }
  }

  const parkedPlans = parked.slice().sort((a, b) => compareRank(a.rank, b.rank))
    .map(item => item.result.suppressed!);
  const selectedActive = Boolean(!selected.result.suppressed && activePhases.has(selected.result.phase));
  const candidates: DeskPlanChoice[] = byRank.map(item => {
    const isSelected = setupKey(item.setup, fixed) === selectedKey;
    const eligible = Boolean(!item.result.suppressed && activePhases.has(item.result.phase));
    const status: DeskPlanChoice['status'] = item.result.suppressed ? 'parked'
      : eligible ? 'eligible'
      : item.result.phase === 'unavailable' ? 'unavailable' : 'terminal';
    const excludedReason = status === 'eligible' ? undefined
      : status === 'parked' ? item.result.suppressed!.reason
      : status === 'unavailable' ? item.result.reason
      : 'แผนจบแล้ว: ' + item.result.reason;
    const rankReason = isSelected && !selectedActive
      ? (selected.result.suppressed
        ? 'พักแผนจากหลักฐาน M1 · ไม่ใช่แผนหลัก · ' + planKindLabel(item.setup.kind) + ' ' + item.setup.direction
        : 'แสดงเป็นแผนล่าสุดที่จบแล้ว · ' + planKindLabel(item.setup.kind) + ' ' + item.setup.direction +
          ' · กติกา: ' + deskPlanSelectionRule)
      : rankComparison(item.rank, winnerRank, isSelected);
    return {
      kind: item.setup.kind, direction: item.setup.direction, edge: fixed(item.setup.level.price),
      setupClosedAt: item.setup.closedAt, phase: item.result.phase, status,
      ...(item.setup.evidence?.target ? {target: fixed(item.setup.evidence.target.price),
        targetSource: item.setup.evidence.target.source + ' · ' + item.setup.evidence.target.kind} : {}),
      ...(item.rank.netR !== undefined ? {netR: item.rank.netR} : {}),
      ...(item.rank.room !== undefined ? {barrierRoomMultiple: item.rank.room} : {}),
      stopKnownBeforeM5: item.rank.stopKnownBeforeM5, selected: isSelected,
      ...(item.result.outcome ? {outcome: item.result.outcome} : {}),
      ...(item.result.outcomeAt !== undefined ? {outcomeAt: item.result.outcomeAt} : {}),
      ...(excludedReason ? {excludedReason} : {}),
      rankReason,
    };
  });

  const terminalPlans: FrozenTerminal[] = [];
  const terminalKeys = new Set<string>();
  for (const item of evaluated) {
    if (item.result.suppressed || !isTerminalPhase(item.result.phase)) continue;
    const key = setupKey(item.setup, fixed);
    if (terminalKeys.has(key)) continue;
    terminalKeys.add(key);
    terminalPlans.push(frozenTerminalOf(item.result));
  }
  terminalPlans.sort((a, b) => ((a.setup?.closedAt ?? 0) - (b.setup?.closedAt ?? 0)) ||
    (setupKey(a.setup as FullSetup, fixed).localeCompare(setupKey(b.setup as FullSetup, fixed))));
  selectedResult = {
    ...selectedResult,
    ...(parkedPlans.length ? {parkedPlans} : {}),
    candidates,
    ...(terminalPlans.length ? {terminalPlans} : {}),
  };
  return selectedResult;
}
