import {analysisPeriodWindow, closedCandleWindow, type BidAsk, type ChartAnalysis} from './chart-analysis.ts';
import {summarizeDeskSessions} from './chart-analysis-desk.ts';
import {aggregateDeskBars, mergeOlderDeskBars, type DeskWatchLevel} from './desk-chart-levels.ts';
import {deriveDeskStructure} from './desk-chart-structure.ts';
import {deskStatus, type DeskEntryResult, type DeskM1Check, type DeskOutcome, type DeskPhase,
  type DeskPlanKind, type DeskSuppressedPlan} from './desk-entry-plan.ts';
import type {CandleCalendar} from './engine.ts';

const M15 = 900;
const M5 = 300;
const H1 = 3600;
const MIN_BARRIER_BARS = 4;

type PriceBar = {time: number; open: number; high: number; low: number; close: number};
type ClosedBar = PriceBar & {closedAt: number};
type SessionRange = ReturnType<typeof summarizeDeskSessions>[number];
type Direction = 'long' | 'short';

const clockText = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const shortClockText = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const dateTimeText = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short',
});

const tfLabel = (seconds: number) => seconds === M15 ? 'M15' : seconds === M5 ? 'M5' : seconds === H1 ? 'H1'
  : seconds === 86400 ? 'D1' : seconds === 14400 ? 'H4' : seconds === 604800 ? 'W1' : seconds + 's';
const kindLabelOf = (kind: string) => kind === 'swing-high' ? 'swing high' : kind === 'swing-low' ? 'swing low'
  : kind === 'range-high' ? 'range high' : 'range low';
const sessionLabel = (session: SessionRange['session']) => session === 'newyork' ? 'NY' : session === 'london' ? 'London' : 'Asia';
const dirLabel = (direction: Direction) => direction === 'long' ? 'Long' : 'Short';
const planKindLabel = (kind: DeskPlanKind) => kind === 'reversal' ? 'กลับตัวที่ขอบ' : 'ทะลุแล้วย่อ';
const targetLabel = (target: {source: string; kind: string}) =>
  target.source.endsWith(target.kind) ? target.source : target.source + ' · ' + target.kind;

export type DeskBarrier = {
  price: number;
  label: string;
  sourceRef: string;
  timeframeSeconds?: number;
  closedAt?: number;
  distance: number;
};

export type DeskWatchZone = {
  side: 'upper' | 'lower';
  direction: Direction;
  stage: 'fresh' | 'retest' | 'pending' | 'confirmed';
  origin: 'fresh' | 'active';
  price: number;
  priceText: string;
  timeframeSeconds: number;
  sourceRef: string;
  closedAt: number;
  kindLabel: string;
  bar?: ClosedBar;
  distanceFromClose: number;
  distanceText: string;
  barrier?: DeskBarrier;
  volatilityMultiple?: number;
  condition: string;
  why: string;
  invalidation: string;
  missing?: string;
};

export type DeskReference = {
  price: number;
  priceText: string;
  label: string;
  detail: string;
  draw: boolean;
  sourceRef?: string;
  timeframeSeconds?: number;
  closedAt?: number;
};

export type DeskFrame = {
  bar: ClosedBar;
  above?: DeskBarrier;
  below?: DeskBarrier;
  text: string;
};

export type DeskIndicatorOverlay = {
  name: string;
  label: string;
  kind: 'box' | 'line' | 'label';
  low?: number;
  high?: number;
  price?: number;
  text: string;
};

export type DeskOldPlan = {
  phase: DeskPhase;
  direction: Direction;
  edgeText: string;
  edgeSourceRef?: string;
  edgeTimeframeSeconds?: number;
  edgeClosedAt?: number;
  setupClosedAt: number;
  targetText?: string;
  targetSource?: string;
  triggerClosedAt?: number;
  outcome?: DeskOutcome;
  outcomeAt?: number;
  endLabel: string;
  summary: string;
  reason: string;
  history?: {
    entryText: string;
    slText: string;
    tp1Text: string;
    grossR: string;
    netR?: string;
    targetSource?: string;
    note: string;
  };
};

export type DeskPlanCandidate = {
  direction: Direction;
  entryLow: number;
  entryHigh: number;
  entryLowText: string;
  entryHighText: string;
  stop: number;
  stopText: string;
  target: number;
  targetText: string;
  grossR: number;
  grossRText: string;
  netR?: number;
  netRText?: string;
  targetSource: string;
  riskDistance: number;
  rewardDistance: number;
  m15RangeAvg: number;
  riskDistanceText: string;
  rewardDistanceText: string;
  m15RangeAvgText: string;
  volatilityText: string;
};

export type DeskActivePlan = {
  stage: 'retest' | 'evidence' | 'price' | 'costs' | 'context' | 'confirmed';
  kind: DeskPlanKind;
  kindLabel: string;
  direction: Direction;
  edgeSide: 'upper' | 'lower';
  edge: number;
  edgeText: string;
  edgeSourceRef: string;
  edgeTimeframeSeconds: number;
  edgeClosedAt: number;
  setupClosedAt: number;
  triggerClosedAt?: number;
  barrier?: {price: number; priceText: string; label: string; distanceText: string; volatilityText?: string};
  condition: string;
  m5Event: string;
  invalidation: string;
  invalidationLevel?: number;
  invalidationLevelText?: string;
  reviewAt?: number;
  reviewAtText: string;
  waitingFor: string[];
  candidate?: DeskPlanCandidate;
};

export type DeskFocusBarrier = {
  price: number;
  priceText: string;
  label: string;
  distanceText: string;
  volatilityText?: string;
  sourceRef?: string;
};

export type DeskFocusLevel = {
  side: 'upper' | 'lower';
  label: string;
  priceText: string;
  tone: 'long' | 'short' | 'neutral';
  barrier?: DeskFocusBarrier;
  missing?: string;
  detail?: string;
};

/** Nearest observation area only. It never names a trade side without a verified plan. */
export type DeskFocusObservation = {
  side: 'upper' | 'lower';
  role: 'nearest-observation';
  edgeText: string;
  barrierText: string;
  zoneText: string;
  nextEvent: string;
  invalidation: string;
  reviewText: string;
  noSideText: string;
};

/** Top-of-panel decision block: what is being waited for, or why there is no entry to wait for. */
export type DeskFocus = {
  kind: 'unavailable' | 'confirmed' | 'active' | 'zones' | 'frame' | 'frame-context' | 'missing-barrier' | 'none';
  title: string;
  note?: string;
  levels: DeskFocusLevel[];
  plan?: DeskPlanCandidate;
  m5Event?: string;
  invalidation?: string;
  reviewText?: string;
  observation?: DeskFocusObservation;
};

export type DeskChartLine = {
  kind: 'watch' | 'reference' | 'entry-zone' | 'stop' | 'target' | 'barrier' | 'frame';
  low: number;
  high: number;
  label: string;
  tone: 'long' | 'short' | 'neutral';
  side?: 'upper' | 'lower';
  sourceRef?: string;
};

export type DeskChartOverlay = {
  status: DeskBriefStatus;
  title: string;
  detail: string;
  reference: string;
  referenceAt: number;
  expired: boolean;
  lines: DeskChartLine[];
};

export type DeskBriefStatus = ReturnType<typeof deskStatus>;

export type DeskWatchBrief = {
  status: DeskBriefStatus;
  phase: DeskPhase;
  terminal: boolean;
  expired: boolean;
  usable: boolean;
  headline: string;
  shortReason: string;
  nextStep: string;
  reason: string;
  focus: DeskFocus;
  reference: {
    mode: 'live' | 'replay';
    asOf: number;
    asOfText: string;
    lastM15?: number;
    lastM5?: number;
    quote?: BidAsk;
    expiresAt?: number;
    expiresAtText?: string;
    expiryLabel: string;
    expiryShort: string;
  };
  oldPlan?: DeskOldPlan;
  activePlan?: DeskActivePlan;
  suppressed?: DeskSuppressedPlan;
  parkedPlans: DeskSuppressedPlan[];
  m1?: DeskM1Check;
  watchZones: DeskWatchZone[];
  noZoneReason?: string;
  references: DeskReference[];
  frame?: DeskFrame;
  indicatorOverlays: DeskIndicatorOverlay[];
  sessionReferences: {label: string; priceText: string; detail: string}[];
  missing: string[];
  chart: DeskChartOverlay;
};

function frameRows(chart: ChartAnalysis, seconds: number): readonly PriceBar[] {
  if (chart.timeframeSeconds === seconds) return chart.structureBars ?? chart.bars;
  return chart.contextFrames?.find(frame => frame.timeframeSeconds === seconds)?.bars ?? [];
}

function closedRows(chart: ChartAnalysis, seconds: number, asOf = chart.asOf): ClosedBar[] {
  const calendar = chart.calendar ?? 'eightcap';
  return frameRows(chart, seconds).flatMap(bar => {
    if (!closedCandleWindow({timeframeSeconds: seconds, asOf, calendar: chart.calendar}, bar)) return [];
    return [{time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close,
      closedAt: analysisPeriodWindow(bar.time, seconds, calendar).close}];
  });
}

function withClosed(bars: readonly PriceBar[], seconds: number, calendar: CandleCalendar): ClosedBar[] {
  return bars.map(bar => ({...bar, closedAt: analysisPeriodWindow(bar.time, seconds, calendar).close}));
}

/** Closed M15/H1 bars, using the same settled-bar reconstruction as deskEntryPlan for non-M15 charts. */
function canonicalClosed(chart: ChartAnalysis) {
  const calendar = chart.calendar ?? 'eightcap';
  const m15Raw = closedRows(chart, M15);
  const h1Raw = closedRows(chart, H1);
  if (chart.timeframeSeconds === M15) return {m15: m15Raw, h1: h1Raw};
  let m15 = m15Raw;
  if (chart.timeframeSeconds === M5) {
    const baseM5 = frameRows(chart, M5).filter(bar => closedCandleWindow(
      {timeframeSeconds: M5, asOf: chart.asOf, calendar: chart.calendar}, bar));
    const derived = withClosed(aggregateDeskBars(baseM5, M5, M15, chart.asOf, calendar), M15, calendar);
    m15 = mergeOlderDeskBars(m15Raw, derived);
  }
  const derivedH1 = withClosed(aggregateDeskBars(m15, M15, H1, chart.asOf, calendar), H1, calendar);
  const h1 = mergeOlderDeskBars(h1Raw, derivedH1);
  return {m15, h1};
}

function sessionRangesOf(chart: ChartAnalysis, m15: readonly ClosedBar[]): readonly SessionRange[] {
  return chart.deskSessionRanges?.length ? chart.deskSessionRanges : summarizeDeskSessions(m15);
}

function findBarrier(direction: Direction, zonePrice: number, m15: readonly ClosedBar[], h1: readonly ClosedBar[],
  sessions: readonly SessionRange[], cutoff: number, precision: number, calendar: CandleCalendar): DeskBarrier | undefined {
  const fixed = (value: number) => Number(value.toFixed(precision));
  const zone = fixed(zonePrice);
  const crossed = (price: number) => direction === 'long' ? fixed(price) > zone : fixed(price) < zone;
  const found: DeskBarrier[] = [];
  for (const [tf, bars, seconds] of [['M15', m15, M15], ['H1', h1, H1]] as const) {
    if (bars.length < MIN_BARRIER_BARS) continue;
    for (const item of deriveDeskStructure(bars)) {
      if (item.kind.endsWith('-high') !== (direction === 'long')) continue;
      const price = fixed(item.price);
      if (!crossed(price)) continue;
      found.push({price, label: tf + ' ' + kindLabelOf(item.kind), sourceRef: tf + ':' + item.sourceRef,
        timeframeSeconds: seconds, closedAt: analysisPeriodWindow(item.time, seconds, calendar).close,
        distance: fixed(Math.abs(price - zone))});
    }
  }
  for (const range of sessions) {
    const closedAt = analysisPeriodWindow(range.lastTime, M15, calendar).close;
    if (closedAt > cutoff) continue;
    const side = direction === 'long' ? 'high' : 'low';
    const price = fixed(range[side]);
    if (!crossed(price)) continue;
    found.push({price, label: sessionLabel(range.session) + ' session ' + side,
      sourceRef: 'session:' + range.session + ':' + side, closedAt,
      distance: fixed(Math.abs(price - zone))});
  }
  found.sort((a, b) => a.distance - b.distance ||
    (b.timeframeSeconds ?? 0) - (a.timeframeSeconds ?? 0) || a.price - b.price);
  return found[0];
}

function sourceInfo(level: DeskWatchLevel, m15: readonly ClosedBar[], h1: readonly ClosedBar[], precision: number) {
  const tf = tfLabel(level.timeframeSeconds);
  const bars = level.timeframeSeconds === M15 ? m15 : h1;
  const bar = bars.find(item => item.time === level.closedAt - level.timeframeSeconds);
  let kindLabel = tf + ' แนวจากแท่งปิด';
  if (bars.length >= MIN_BARRIER_BARS) {
    const fixed = (value: number) => Number(value.toFixed(precision));
    const high = level.sourceRef.endsWith('.high');
    const match = deriveDeskStructure(bars).find(item => item.kind.endsWith('-high') === high &&
      fixed(item.price) === fixed(level.price) && item.time + level.timeframeSeconds === level.closedAt);
    if (match) kindLabel = tf + ' ' + kindLabelOf(match.kind);
  }
  return {tf, bar, kindLabel};
}

function buildIndicatorOverlays(chart: ChartAnalysis, precision: number): DeskIndicatorOverlay[] {
  const text = (value: number) => value.toFixed(precision);
  const overlays: DeskIndicatorOverlay[] = [];
  for (const indicator of chart.indicators ?? []) {
    for (const drawing of indicator.drawings ?? []) {
      const name = indicator.name;
      const label = drawing.label?.trim() || (drawing.kind === 'box' ? 'กล่อง' : drawing.kind === 'label' ? 'ป้าย' : 'เส้น');
      if (drawing.low !== undefined && drawing.high !== undefined) {
        overlays.push({name, label, kind: drawing.kind, low: drawing.low, high: drawing.high,
          text: text(drawing.low) + '–' + text(drawing.high)});
      } else if (drawing.fromPrice !== undefined && drawing.toPrice !== undefined) {
        const low = Math.min(drawing.fromPrice, drawing.toPrice), high = Math.max(drawing.fromPrice, drawing.toPrice);
        overlays.push({name, label, kind: 'line', low, high, text: text(low) + '–' + text(high)});
      } else if (drawing.price !== undefined) {
        overlays.push({name, label, kind: drawing.kind, price: drawing.price, text: text(drawing.price)});
      }
    }
  }
  return overlays;
}

function oldPlanFromEntry(chart: ChartAnalysis, entry: DeskEntryResult): DeskOldPlan | undefined {
  const precision = chart.pricePrecision ?? 2;
  const text = (value: number) => value.toFixed(precision);
  const fixed = (value: number) => Number(value.toFixed(precision));
  const setup = entry.setup;
  if (entry.previousPlan && !entry.setup) {
    const previous = entry.previousPlan;
    const endLabel = previous.phase === 'cancelled' ? 'แผนถูกยกเลิก'
      : previous.phase === 'rejected' ? 'แผนไม่ผ่าน Net RR'
      : previous.outcome === 'target' ? 'ถึงเป้าแรก (ไม่มีหลักฐาน fill)'
      : previous.outcome === 'stop' ? 'แตะ SL (ไม่มีหลักฐาน fill)'
      : previous.outcome === 'ambiguous' ? 'ลำดับราคาในแท่งไม่ชัด' : 'แผนเสียโครงสร้าง';
    return {phase: previous.phase ?? 'cancelled', direction: previous.direction, edgeText: text(previous.level),
      setupClosedAt: previous.closedAt,
      ...(previous.outcome ? {outcome: previous.outcome} : {}),
      ...(previous.outcomeAt !== undefined ? {outcomeAt: previous.outcomeAt} : {}),
      endLabel, reason: 'Setup ใหม่แทนที่แผนเดิม · ' + endLabel +
        (previous.outcomeAt !== undefined ? ' เมื่อ ' + shortClockText.format(previous.outcomeAt * 1000) + ' ICT' : ''),
      summary: dirLabel(previous.direction) + ' ' + text(previous.level) + ' · M15 ปิด ' + shortClockText.format(previous.closedAt * 1000) +
        ' · ' + endLabel + (previous.outcomeAt !== undefined ? ' · ' + shortClockText.format(previous.outcomeAt * 1000) + ' ICT' : '')};
  }
  if (!setup) return undefined;
  const target = setup.evidence?.target;
  let endLabel = 'แผนถูกยกเลิก';
  if (entry.phase === 'rejected') endLabel = 'แผนไม่ผ่าน Net RR ≥ 1.10';
  else if (entry.phase === 'completed') {
    endLabel = entry.outcome === 'target' ? 'ถึงเป้าแรก (ไม่มีหลักฐาน fill)'
      : entry.outcome === 'stop' ? 'แตะ SL (ไม่มีหลักฐาน fill)'
      : entry.outcome === 'ambiguous' ? 'ลำดับราคาในแท่งไม่ชัด' : 'แผนเสียโครงสร้าง (ไม่มีหลักฐาน fill)';
  } else if (entry.phase === 'cancelled') {
    endLabel = /TP1/.test(entry.reason) && /ก่อน M5|ตอน M15 ยืนยัน/.test(entry.reason) ? 'ยกเลิกก่อน M5 ยืนยัน (แตะ TP1)'
      : /ปิดกลับ/.test(entry.reason) ? 'ยกเลิก (ปิดกลับผ่านขอบ)' : 'แผนถูกยกเลิก';
  } else if (entry.phase === 'unavailable') endLabel = 'ประเมินต่อไม่ได้';
  const outcomeAt = entry.outcomeAt ?? (entry.phase === 'cancelled' && entry.trigger === undefined
    && /ตอน M15 ยืนยัน/.test(entry.reason) ? setup.closedAt : undefined);
  const plan = entry.plan;
  const history = plan ? {
    entryText: text(plan.entryLow) + '–' + text(plan.entryHigh), slText: text(plan.stop),
    tp1Text: text(plan.target), grossR: plan.grossR.toFixed(2),
    ...(plan.netR !== undefined ? {netR: plan.netR.toFixed(2)} : {}),
    ...(plan.targetSource ? {targetSource: plan.targetSource} : {}),
    note: 'ตัวเลขของแผนเดิม เก็บไว้เป็นประวัติ ไม่ใช่แผนปัจจุบัน · การแตะแนว/เป้าหมายไม่ใช่หลักฐาน fill',
  } : undefined;
  return {
    phase: entry.phase,
    direction: setup.direction, edgeText: text(setup.level.price), edgeSourceRef: setup.level.sourceRef,
    edgeTimeframeSeconds: setup.level.timeframeSeconds, edgeClosedAt: setup.level.closedAt,
    setupClosedAt: setup.closedAt,
    ...(target ? {targetText: text(target.price), targetSource: targetLabel(target)} : {}),
    ...(entry.trigger ? {triggerClosedAt: entry.trigger.closedAt} : {}),
    ...(entry.outcome ? {outcome: entry.outcome} : {}),
    ...(outcomeAt !== undefined ? {outcomeAt} : {}),
    endLabel, reason: entry.reason,
    summary: dirLabel(setup.direction) + ' ' + text(setup.level.price) + ' · M15 ปิด ' + shortClockText.format(setup.closedAt * 1000) +
      ' → ' + endLabel + (outcomeAt !== undefined ? ' ' + shortClockText.format(outcomeAt * 1000) + ' ICT' : ''),
    ...(history ? {history} : {}),
  };
}

function waitingGates(entry: DeskEntryResult, kind: DeskPlanKind = 'breakout-retest', stopText?: string): string[] {
  if (entry.phase === 'retest') return [kind === 'reversal'
    ? 'M5 กลับมาทดสอบขอบเดิมและปิดยืนยัน โดยไม่หลุดจุดผิดทาง ' + (stopText ?? 'ของแท่งปฏิเสธ')
    : 'M5 กลับมาทดสอบขอบเดิมและปิดยืนยัน'];
  if (entry.phase === 'structure') return ['หลักฐาน SL/TP1 จากโครงสร้างเดิมยังไม่พอ'];
  if (entry.phase === 'price') return [entry.reason];
  if (entry.phase === 'costs') return ['ต้นทุน Eightcap (spread/ค่าคอมมิชชัน/slippage) ที่ยืนยันได้'];
  if (entry.phase === 'context') {
    return [
      entry.context.dxy.state !== 'verified' ? 'DXY ที่ยืนยันเวลาได้' : '',
      entry.context.news.state !== 'verified' ? 'ข่าว/ปฏิทินที่ยืนยันเวลาได้' : '',
    ].filter(Boolean);
  }
  return [];
}

/** Build the single result set rendered by both the panel and the chart overlay. */
export function deskWatchBrief(chart: ChartAnalysis, entry: DeskEntryResult): DeskWatchBrief {
  const precision = chart.pricePrecision ?? 2;
  const calendar = chart.calendar ?? 'eightcap';
  const text = (value: number) => value.toFixed(precision);
  const fixed = (value: number) => Number(value.toFixed(precision));
  const status = deskStatus(entry.phase);
  const terminal = entry.phase === 'cancelled' || entry.phase === 'rejected' || entry.phase === 'completed';
  const unavailable = entry.phase === 'unavailable';
  const expired = unavailable && /เก่ากว่าหนึ่งช่วง/.test(entry.reason);
  const live = chart.mode === 'live';
  const asOfText = clockText.format(chart.asOf * 1000);
  const shortAsOf = shortClockText.format(chart.asOf * 1000);
  const expiresAt = live && entry.lastM15 !== undefined && entry.lastM5 !== undefined
    ? Math.min(entry.lastM15 + M15, entry.lastM5 + M5) : undefined;
  const expiresAtText = expiresAt !== undefined ? clockText.format(expiresAt * 1000) : undefined;
  const expiryLabel = !live ? 'อ้างอิงเวลาจำลอง · ไม่หมดอายุตามนาฬิกาจริง'
    : expired ? 'หมดอายุแล้ว · แท่งปิดเก่ากว่าหนึ่งช่วง กดวิเคราะห์ใหม่'
    : unavailable ? 'ยังใช้ประเมินไม่ได้ · ข้อมูลไม่พร้อม'
    : expiresAtText ? 'ใช้ได้ถึง ' + expiresAtText + ' ICT' : 'ยังไม่ทราบเวลาหมดอายุ';
  const expiryShort = !live ? 'เวลาจำลอง' : expired ? 'หมดอายุ' : unavailable ? 'ข้อมูลไม่พร้อม'
    : expiresAtText ? 'ใช้ได้ถึง ' + expiresAtText : 'ไม่ทราบอายุ';
  const quote = entry.quote ?? (live ? chart.bidAsk : undefined);

  const {m15, h1} = canonicalClosed(chart);
  const lastM15Bar = entry.lastM15 !== undefined ? m15.find(bar => bar.closedAt === entry.lastM15) : undefined;
  const lastClose = lastM15Bar ? fixed(lastM15Bar.close) : undefined;
  const cutoff = entry.lastM15 ?? chart.asOf;
  const sessions = sessionRangesOf(chart, m15).filter(range =>
    analysisPeriodWindow(range.lastTime, M15, calendar).close <= cutoff);
  const freshLevels = entry.levels.filter(level => level.side === 'upper' || level.side === 'lower');
  const avg = entry.volatility?.m15RangeAvg;
  const reference: DeskWatchBrief['reference'] = {
    mode: chart.mode, asOf: chart.asOf, asOfText,
    ...(entry.lastM15 !== undefined ? {lastM15: entry.lastM15} : {}),
    ...(entry.lastM5 !== undefined ? {lastM5: entry.lastM5} : {}),
    ...(quote ? {quote} : {}),
    ...(expiresAt !== undefined ? {expiresAt, expiresAtText} : {}),
    expiryLabel, expiryShort,
  };

  const missing: string[] = [];
  const references: DeskReference[] = [];
  const oldPlan = (terminal || unavailable) ? oldPlanFromEntry(chart, entry)
    : entry.previousPlan ? oldPlanFromEntry(chart, {...entry, setup: undefined}) : undefined;
  if (unavailable) missing.push(entry.reason);

  // Reference frame from the latest closed M15 bar. It is context, never an automatic entry.
  // An expired/unavailable result carries no live frame or overlay context.
  let frame: DeskFrame | undefined;
  if (lastM15Bar && !unavailable) {
    const above = findBarrier('long', lastM15Bar.high, m15, h1, sessions, cutoff, precision, calendar);
    const below = findBarrier('short', lastM15Bar.low, m15, h1, sessions, cutoff, precision, calendar);
    const parts = ['กรอบอ้างอิง M15 ปิด ' + shortClockText.format(lastM15Bar.closedAt * 1000) + ' ICT: High ' + text(lastM15Bar.high) +
      ' / Low ' + text(lastM15Bar.low) + ' (Close ' + text(lastM15Bar.close) + ')'];
    parts.push(above ? 'เหนือกรอบ → แนวกั้นแรก ' + text(above.price) + ' (' + above.label + ') ห่าง ' + text(above.distance)
      : 'เหนือกรอบ → ยังไม่พบแนวกั้นแรกจากแท่งปิด/เซสชัน');
    parts.push(below ? 'ใต้กรอบ → แนวกั้นแรก ' + text(below.price) + ' (' + below.label + ') ห่าง ' + text(below.distance)
      : 'ใต้กรอบ → ยังไม่พบแนวกั้นแรกจากแท่งปิด/เซสชัน');
    frame = {bar: lastM15Bar, ...(above ? {above} : {}), ...(below ? {below} : {}), text: parts.join(' · ')};
  }

  let activePlan: DeskActivePlan | undefined;
  const setup = entry.setup;
  if (!terminal && !unavailable && !entry.suppressed && setup) {
    const direction = setup.direction;
    const kind: DeskPlanKind = setup.kind ?? 'breakout-retest';
    const long = direction === 'long';
    const edge = fixed(setup.level.price);
    const edgeText = text(edge);
    const target = setup.evidence?.target;
    const plan = entry.plan;
    const reversalStop = kind === 'reversal' && setup.evidence?.signalBar
      ? fixed(long ? setup.evidence.signalBar.low : setup.evidence.signalBar.high) : undefined;
    const stopText = reversalStop !== undefined ? text(reversalStop) : undefined;
    let stage: DeskActivePlan['stage'] = 'retest';
    if (entry.phase === 'structure') stage = 'evidence';
    else if (entry.phase === 'price') stage = 'price';
    else if (entry.phase === 'costs') stage = 'costs';
    else if (entry.phase === 'context') stage = 'context';
    else if (entry.phase === 'confirmed') stage = 'confirmed';
    const barrier = target ? {
      price: fixed(target.price), priceText: text(fixed(target.price)),
      label: targetLabel(target),
      distanceText: text(fixed(Math.abs(fixed(target.price) - edge))),
      ...(avg && avg > 0 ? {volatilityText: (Math.abs(fixed(target.price) - edge) / avg).toFixed(2) + ' × ช่วง M15 เฉลี่ย'} : {}),
    } : undefined;
    const waitingFor = waitingGates(entry, kind, stopText);
    let condition = entry.next;
    if (stage === 'retest')
      condition = kind === 'reversal'
        ? 'M15 ปิดกลับที่ขอบ ' + edgeText + ' (จุดผิดทาง ' + stopText + ') แล้ว · รอ M5 กลับมาแตะ ' + edgeText +
          ' และปิด' + (long ? 'เหนือ' : 'ใต้') + 'ขอบเดิม โดยไม่หลุด ' + stopText + ' · ห้ามไล่ราคา'
        : 'M15 ปิด' + (long ? 'เหนือ' : 'ใต้') + ' ' + edgeText + ' แล้ว · รอ M5 กลับมาแตะ ' + edgeText +
          ' และปิด' + (long ? 'เหนือ' : 'ใต้') + 'ขอบเดิม · ห้ามไล่ราคา';
    else if (stage === 'costs') condition = 'รอต้นทุน Eightcap (spread/ค่าคอมมิชชัน/slippage) ที่ยืนยันได้ แล้วคำนวณ Net RR ≥ 1.10';
    else if (stage === 'context') condition = 'เงื่อนไขราคาและ Net RR ผ่านแล้ว · รอ ' + waitingFor.join(' และ ') + ' ที่ยืนยันเวลาได้';
    else if (stage === 'confirmed') condition = 'ครบเงื่อนไขราคา ต้นทุน และข้อมูลเสริม · ทวนความเสี่ยงบัญชีก่อนตัดสินใจเอง';
    const m5Event = stage === 'retest'
      ? (kind === 'reversal'
        ? 'M5 แตะ ' + edgeText + ' แล้วปิด' + (long ? 'เหนือ' : 'ใต้') + ' ' + edgeText + ' โดยไม่หลุด ' + stopText
        : 'M5 แตะ ' + edgeText + ' แล้วปิด' + (long ? 'เหนือ' : 'ใต้') + ' ' + edgeText)
      : stage === 'evidence'
        ? 'ยังระบุเงื่อนไข M5 ไม่ได้จนมีแนวกั้น TP1 ที่ตรวจได้'
        : entry.trigger
          ? 'M5 ปิดยืนยัน ' + shortClockText.format(entry.trigger.closedAt * 1000) + ' ICT · ' + entry.next
          : 'M5 ปิดยืนยันตามเงื่อนไขที่ตรวจได้';
    const invalidationLevel = plan ? plan.stop : reversalStop ?? edge;
    const invalidationLevelText = text(invalidationLevel);
    const invalidation = (kind === 'reversal' && !plan ? 'จุดผิดทางหลังแท่งปฏิเสธ ' + stopText + ' หรือ ' : '') +
      'ยกเลิกเมื่อ M15 หรือ M5 ปิดกลับถึง/ผ่านขอบ ' + edgeText +
      (target ? ' หรือราคาไปถึง TP1 ' + text(target.price) + ' ก่อน M5 ยืนยัน' : '') +
      ' · การแตะเป้าหรือ SL ไม่ใช่หลักฐาน fill';
    const candidate: DeskPlanCandidate | undefined = plan ? {
      direction, entryLow: plan.entryLow, entryHigh: plan.entryHigh,
      entryLowText: text(plan.entryLow), entryHighText: text(plan.entryHigh),
      stop: plan.stop, stopText: text(plan.stop),
      target: plan.target, targetText: text(plan.target),
      grossR: plan.grossR, grossRText: plan.grossR.toFixed(2),
      ...(plan.netR !== undefined ? {netR: plan.netR, netRText: plan.netR.toFixed(2)} : {}),
      targetSource: plan.targetSource, riskDistance: plan.riskDistance, rewardDistance: plan.rewardDistance,
      m15RangeAvg: plan.m15RangeAvg, riskDistanceText: text(plan.riskDistance), rewardDistanceText: text(plan.rewardDistance),
      m15RangeAvgText: text(plan.m15RangeAvg),
      volatilityText: plan.m15RangeAvg > 0
        ? text(plan.m15RangeAvg) + ' (' + (plan.riskDistance / plan.m15RangeAvg).toFixed(1) + '–' + (plan.rewardDistance / plan.m15RangeAvg).toFixed(1) + ' ช่วง)'
        : 'ยังวัดไม่ได้',
    } : undefined;
    const activeReviewAt = expiresAt ?? (entry.lastM5 !== undefined ? entry.lastM5 + M5 : undefined);
    const activeReviewText = live ? expiryLabel
      : 'เวลาจำลอง · ทบทวนเมื่อ M5 ปิดถัดไป ' + shortClockText.format(activeReviewAt! * 1000) + ' ICT';
    activePlan = {
      stage, kind, kindLabel: planKindLabel(kind), direction, edgeSide: setup.level.side, edge, edgeText, edgeSourceRef: setup.level.sourceRef,
      edgeTimeframeSeconds: setup.level.timeframeSeconds, edgeClosedAt: setup.level.closedAt,
      setupClosedAt: setup.closedAt, ...(entry.trigger ? {triggerClosedAt: entry.trigger.closedAt} : {}),
      ...(barrier ? {barrier} : {}), condition, m5Event, invalidation, invalidationLevel, invalidationLevelText,
      ...(activeReviewAt !== undefined ? {reviewAt: activeReviewAt} : {}), reviewAtText: activeReviewText, waitingFor,
      ...(candidate ? {candidate} : {}),
    };
  }

  // Fresh next-bar levels from closed bars. If both sides sit inside one
  // average M15 range, keep them as faint references instead of inviting entries.
  const freshZones: DeskWatchZone[] = [];
  if (!unavailable) {
    for (const level of freshLevels) {
      const long = level.side === 'upper';
      const direction: Direction = long ? 'long' : 'short';
      const price = fixed(level.price);
      const info = sourceInfo(level, m15, h1, precision);
      const barrier = findBarrier(direction, price, m15, h1, sessions, cutoff, precision, calendar);
      const distanceFromClose = lastClose !== undefined ? fixed(price - lastClose) : 0;
      freshZones.push({
        side: level.side, direction, stage: 'fresh', origin: 'fresh', price, priceText: text(price),
        timeframeSeconds: level.timeframeSeconds, sourceRef: level.sourceRef, closedAt: level.closedAt,
        kindLabel: info.kindLabel, ...(info.bar ? {bar: info.bar} : {}),
        distanceFromClose,
        distanceText: lastClose !== undefined ? (price - lastClose >= 0 ? '+' : '') + text(price - lastClose) : '—',
        ...(barrier ? {barrier} : {}),
        ...(barrier && avg && avg > 0 ? {volatilityMultiple: barrier.distance / avg} : {}),
        condition: 'M15 ปิด' + (long ? 'เหนือ ' : 'ใต้ ') + text(price) + ' → รอ M5 กลับมาแตะ ' + text(price) +
          ' แล้วปิด' + (long ? 'เหนือ' : 'ใต้') + 'ขอบเดิม → ตรวจโซน/SL/TP1/Net RR ≥ 1.10 · ห้ามไล่ราคา',
        why: 'แนว' + (long ? 'ต้าน' : 'รับ') + ' ' + info.kindLabel + ' ปิด ' + dateTimeText.format(level.closedAt * 1000) +
          ' ICT (' + level.sourceRef + ')' + (lastClose !== undefined
            ? ' · ราคาปิด M15 ล่าสุด ' + text(lastClose) + ' อยู่' + (long ? 'ใต้' : 'เหนือ') + 'แนว ' + text(Math.abs(price - lastClose)) : ''),
        invalidation: 'ถ้า M15 หรือ M5 ปิดกลับถึง/ผ่านขอบ ' + text(price) + ' ให้ยกเลิกฝั่งนี้',
        ...(barrier ? {} : {missing: 'ไม่พบแนวกั้นแรกจากแท่งปิด/เซสชัน → คำนวณระยะไม่ได้ · ยังไม่มีแผนที่ผ่าน'}),
      });
    }
  }
  let watchZones: DeskWatchZone[] = [];
  let noZoneReason: string | undefined;
  const upperFresh = freshZones.find(zone => zone.side === 'upper');
  const lowerFresh = freshZones.find(zone => zone.side === 'lower');
  const spread = upperFresh && lowerFresh ? fixed(upperFresh.price - lowerFresh.price) : undefined;
  const squeezed = spread !== undefined && avg !== undefined && avg > 0 && spread <= avg;
  // Only zones with a verified first barrier are actionable watch zones.
  // Levels without a barrier are context/missing data and never enter a wait-to-enter sentence.
  const actionableFresh = freshZones.filter(zone => zone.barrier);
  const contextFresh = freshZones.filter(zone => !zone.barrier);

  if (activePlan && setup) {
    const long = activePlan.direction === 'long';
    const info = sourceInfo(setup.level, m15, h1, precision);
    const barrier: DeskBarrier | undefined = activePlan.barrier ? {
      price: fixed(activePlan.barrier.price),
      label: activePlan.barrier.label + ' · TP1 ที่ตรวจไว้',
      distance: fixed(Math.abs(fixed(activePlan.barrier.price) - activePlan.edge)),
      sourceRef: 'setup:' + activePlan.edgeSourceRef,
    } : undefined;
    const stage: DeskWatchZone['stage'] = activePlan.stage === 'retest' ? 'retest'
      : activePlan.stage === 'confirmed' ? 'confirmed' : 'pending';
    const distanceFromClose = lastClose !== undefined ? fixed(activePlan.edge - lastClose) : 0;
    watchZones = [{
      side: activePlan.edgeSide, direction: activePlan.direction, stage, origin: 'active',
      price: activePlan.edge, priceText: activePlan.edgeText,
      timeframeSeconds: activePlan.edgeTimeframeSeconds, sourceRef: activePlan.edgeSourceRef,
      closedAt: activePlan.edgeClosedAt, kindLabel: info.kindLabel, ...(info.bar ? {bar: info.bar} : {}),
      distanceFromClose,
      distanceText: lastClose !== undefined ? (distanceFromClose >= 0 ? '+' : '') + text(distanceFromClose) : '—',
      ...(barrier ? {barrier} : {}),
      ...(barrier && avg && avg > 0 ? {volatilityMultiple: barrier.distance / avg} : {}),
      condition: activePlan.condition,
      why: (activePlan.kind === 'reversal'
        ? 'Setup ' + dirLabel(activePlan.direction) + ' กลับตัวที่ขอบ ' + activePlan.edgeText + ' (จุดผิดทาง ' +
          (activePlan.invalidationLevelText ?? activePlan.edgeText) + ') · M15 ปิดปฏิเสธ ' +
          shortClockText.format(activePlan.setupClosedAt * 1000) + ' ICT'
        : 'Setup ' + dirLabel(activePlan.direction) + ' ทะลุแล้วย่อจาก M15 ปิด' + (long ? 'เหนือ' : 'ใต้') + ' ' + activePlan.edgeText +
          ' เมื่อ ' + shortClockText.format(activePlan.setupClosedAt * 1000) + ' ICT') +
        ' · แนวเดิม ' + activePlan.edgeSourceRef + ' ปิด ' + dateTimeText.format(activePlan.edgeClosedAt * 1000) + ' ICT' +
        (activePlan.stage === 'retest' ? ' · ราคาปิด M15 แล้ว แต่ยังไม่มี M5 กลับมาทดสอบและปิดยืนยัน' : ''),
      invalidation: activePlan.invalidation,
      ...(barrier ? {} : {missing: 'ยังไม่มีแนวกั้น TP1 ที่ตรวจได้จากหลักฐานก่อนยืนยัน'}),
    }];
    // Other-side fresh level is reference context only while the setup sequence is active.
    for (const zone of freshZones) {
      if (zone.side === watchZones[0].side) continue;
      references.push({price: zone.price, priceText: zone.priceText, label: 'แนวอ้างอิงฝั่งตรงข้าม',
        detail: zone.kindLabel + ' ปิด ' + dateTimeText.format(zone.closedAt * 1000) + ' ICT (' + zone.sourceRef + ')' +
          (zone.barrier ? ' · แนวกั้นแรก ' + text(zone.barrier.price) + ' (' + zone.barrier.label + ') ห่าง ' + text(zone.barrier.distance)
            : ' · ' + (zone.missing ?? 'ยังคำนวณแนวกั้นแรกไม่ได้')),
        draw: false, sourceRef: zone.sourceRef, timeframeSeconds: zone.timeframeSeconds, closedAt: zone.closedAt});
    }
  } else if (!unavailable) {
    if (squeezed && upperFresh && lowerFresh) {
      // When a reference frame with a barrier is the focus, the chart draws the
      // frame edges and the squeezed pair moves to the details only.
      const pointAtFrame = Boolean(frame && (frame.above || frame.below));
      noZoneReason = 'แนวเฝ้ารอบราคาเบียดกัน: บน ' + upperFresh.priceText + ' กับล่าง ' + lowerFresh.priceText +
        ' ห่างกัน ' + text(spread!) + ' ไม่ถึงค่าเหวี่ยง M15 เฉลี่ย ' + text(avg!) +
        ' → เก็บเป็นแนวอ้างอิง ยังไม่มีโซนเฝ้าหลักและยังไม่มีแผนที่ผ่าน';
      for (const zone of [upperFresh, lowerFresh]) {
        references.push({price: zone.price, priceText: zone.priceText,
          label: 'แนวอ้างอิงฝั่ง' + (zone.side === 'upper' ? 'บน' : 'ล่าง') + ' (เบียดกัน)',
          detail: zone.kindLabel + ' ปิด ' + dateTimeText.format(zone.closedAt * 1000) + ' ICT (' + zone.sourceRef + ')' +
            ' · ห่างราคาปิดล่าสุด ' + zone.distanceText + ' · ' +
            (zone.barrier ? 'แนวกั้นแรก ' + text(zone.barrier.price) + ' (' + zone.barrier.label + ') ห่าง ' + text(zone.barrier.distance) +
              (zone.volatilityMultiple !== undefined ? ' (' + zone.volatilityMultiple.toFixed(2) + ' × ช่วง M15 เฉลี่ย)' : '') +
              ' · ' + zone.condition : zone.missing ?? 'ยังคำนวณแนวกั้นแรกไม่ได้'),
          draw: !pointAtFrame, sourceRef: zone.sourceRef, timeframeSeconds: zone.timeframeSeconds, closedAt: zone.closedAt});
      }
    } else {
      watchZones = actionableFresh;
      for (const zone of contextFresh) {
        references.push({price: zone.price, priceText: zone.priceText, label: 'แนวบริบท · ขาดแนวกั้นแรก',
          detail: zone.kindLabel + ' ปิด ' + dateTimeText.format(zone.closedAt * 1000) + ' ICT (' + zone.sourceRef + ')' +
            ' · ห่างราคาปิดล่าสุด ' + zone.distanceText + ' · ' + (zone.missing ?? 'ไม่พบแนวกั้นแรกจากแท่งปิด/เซสชัน'),
          draw: false, sourceRef: zone.sourceRef, timeframeSeconds: zone.timeframeSeconds, closedAt: zone.closedAt});
      }
      if (!freshZones.length) noZoneReason = 'ยังไม่มีแนวจากแท่งปิด M15/H1 ที่ตรวจได้ (ประวัติก่อนหน้าอาจไม่พอ) · ยังไม่มีแผนที่ผ่าน';
      else if (!watchZones.length) noZoneReason = 'แนวจากแท่งปิดที่พบยังขาดแนวกั้นแรกที่คำนวณได้ จึงเก็บเป็นบริบท/ข้อมูลขาด · ยังไม่มีโซนเฝ้าหลักและยังไม่มีแผนให้เข้า';
    }
  }
  const squeezedNoPlan = !activePlan && !unavailable && squeezed && Boolean(upperFresh && lowerFresh);

  for (const zone of watchZones) {
    if (zone.missing && !missing.includes(zone.missing)) missing.push(zone.missing);
  }
  for (const zone of contextFresh) {
    if (zone.missing && !missing.includes(zone.missing)) missing.push(zone.missing);
  }
  if (squeezedNoPlan) missing.push('แนวเฝ้าทั้งสองฝั่งเบียดกัน (' + text(spread!) + ' ≤ ' + text(avg!) + ') จึงยังไม่มีโซนเฝ้าหลัก');
  if (activePlan) {
    for (const gate of activePlan.waitingFor) if (!missing.includes(gate)) missing.push(gate);
  }
  if (entry.m1 && (entry.m1.status === 'missing' || entry.m1.status === 'gap')) {
    const limitation = 'ข้อจำกัด M1: ' + entry.m1.detail;
    if (!missing.includes(limitation)) missing.push(limitation);
  }

  const sessionReferences: DeskWatchBrief['sessionReferences'] = [];
  for (const range of unavailable ? [] : sessions.slice(-3)) {
    const closedAt = analysisPeriodWindow(range.lastTime, M15, calendar).close;
    const name = sessionLabel(range.session);
    for (const side of ['high', 'low'] as const) {
      sessionReferences.push({label: name + ' ' + side, priceText: text(range[side]),
        detail: 'ข้อมูลถึง ' + dateTimeText.format(closedAt * 1000) + ' ICT · H ' + text(range.high) + ' / L ' + text(range.low)});
    }
  }

  const indicatorOverlays = unavailable ? [] : buildIndicatorOverlays(chart, precision);

  // Top-of-panel focus: what is waited for (with first-barrier distance), or why there is no entry.
  const focusBarrierOf = (barrier: DeskBarrier | undefined, labelOverride?: string): DeskFocusBarrier | undefined => barrier ? {
    price: barrier.price, priceText: text(barrier.price),
    label: labelOverride ?? barrier.label,
    distanceText: text(barrier.distance),
    ...(avg && avg > 0 ? {volatilityText: (barrier.distance / avg).toFixed(2) + ' × ช่วง M15 เฉลี่ย'} : {}),
    sourceRef: barrier.sourceRef,
  } : undefined;
  let focus: DeskFocus;
  if (unavailable) {
    focus = {
      kind: 'unavailable',
      title: expired ? 'ไม่มีจุดให้รอเข้า · ข้อมูลหมดอายุ' : 'ไม่มีจุดให้รอเข้า · ข้อมูลไม่พร้อม',
      note: 'กดวิเคราะห์ใหม่เมื่อได้แท่งปิดและราคาล่าสุดจาก Eightcap',
      levels: [],
    };
  } else if (activePlan && setup) {
    const nested = watchZones[0];
    const side: DeskFocusLevel['side'] = activePlan.edgeSide;
    const tone: DeskFocusLevel['tone'] = activePlan.direction === 'long' ? 'long' : 'short';
    if (activePlan.stage === 'confirmed' && activePlan.candidate) {
      focus = {
        kind: 'confirmed',
        title: 'พร้อมพิจารณาแผน ' + dirLabel(activePlan.direction) + ' · Net RR ' + (activePlan.candidate.netRText ?? '—'),
        note: 'M15/M5 และ Net RR ผ่านเงื่อนไข ราคายังอยู่ในโซน · ทวนความเสี่ยงบัญชีก่อนตัดสินใจเอง · ห้ามไล่ราคา',
        levels: [],
        plan: activePlan.candidate,
        m5Event: activePlan.m5Event,
        invalidation: activePlan.invalidation,
        reviewText: activePlan.reviewAtText,
      };
    } else if (!activePlan.barrier) {
      focus = {
        kind: 'missing-barrier',
        title: 'ยังไม่มีแผน · ขาดแนวกั้น TP1',
        note: 'ขอบ Setup ' + activePlan.edgeText + ' เป็นเพียงบริบท เพราะยังไม่มีแนวกั้น TP1 ที่ตรวจได้จากแท่งปิด/เซสชันก่อนยืนยัน · ยังไม่คำนวณ Entry/SL/RR และไม่มีจุดให้รอเข้า · ' +
          activePlan.kindLabel + ' ' + dirLabel(activePlan.direction),
        levels: [{side, label: 'ขอบ Setup · บริบท', priceText: activePlan.edgeText, tone,
          missing: 'ยังไม่มีแนวกั้น TP1 ที่ตรวจได้'}],
        m5Event: activePlan.m5Event,
        invalidation: activePlan.invalidation,
        reviewText: activePlan.reviewAtText,
      };
    } else {
      const barrier: DeskFocusBarrier = {
        price: activePlan.barrier.price, priceText: activePlan.barrier.priceText,
        label: 'แนวกั้นแรก / TP1 ที่ตรวจไว้',
        distanceText: activePlan.barrier.distanceText,
        ...(activePlan.barrier.volatilityText ? {volatilityText: activePlan.barrier.volatilityText} : {}),
        sourceRef: activePlan.edgeSourceRef,
      };
      const sideText = activePlan.direction === 'long' ? 'เหนือ' : 'ใต้';
      focus = {
        kind: 'active',
        title: activePlan.stage === 'retest'
          ? 'แผนหลัก · ' + activePlan.kindLabel + ' · รอ M5 กลับทดสอบ ' + activePlan.edgeText + ' และปิด' + sideText + 'ขอบเดิม'
          : 'แผนหลัก · ' + activePlan.kindLabel + ' · ' + activePlan.condition,
        note: 'Setup ' + dirLabel(activePlan.direction) + ' · M15 ปิด ' + shortClockText.format(activePlan.setupClosedAt * 1000) +
          ' ICT · ขอบ ' + activePlan.edgeText + ' (' + activePlan.edgeSourceRef + ')' +
          (activePlan.stage === 'retest' ? ' · ยังไม่มีแผนให้เข้า' : ' · ยังไม่ผ่านเงื่อนไข'),
        levels: [{side, label: activePlan.stage === 'retest' ? 'ขอบ Setup · รอ M5 ยืนยัน' : 'ขอบ Setup',
          priceText: activePlan.edgeText, tone, barrier,
          detail: (nested?.bar ? 'OHLC ปิด ' + text(nested.bar.close) + ' · ' : '') +
            activePlan.kindLabel + ' · ' + nested?.kindLabel}],
        ...(activePlan.candidate ? {plan: activePlan.candidate} : {}),
        m5Event: activePlan.m5Event,
        invalidation: activePlan.invalidation,
        reviewText: activePlan.reviewAtText,
      };
    }
  } else if (frame && (frame.above || frame.below)) {
    // No usable plan: choose ONE neutral observation area, nearest to the last
    // M15 close among sides that have a verified first barrier. This is never
    // a Buy/Sell side choice. Unknown/missing barriers never become the focus.
    const closeRef = fixed(lastClose ?? frame.bar.close);
    const sides = (['upper', 'lower'] as const).flatMap(side => {
      const barrier = side === 'upper' ? frame!.above : frame!.below;
      if (!barrier) return [];
      return [{side, barrier, edge: side === 'upper' ? frame!.bar.high : frame!.bar.low}];
    }).sort((a, b) => Math.abs(fixed(a.barrier.price) - closeRef) - Math.abs(fixed(b.barrier.price) - closeRef) ||
      (a.side === 'upper' ? -1 : 1));
    const pick = sides[0];
    const edgeText = text(pick.edge);
    const barrierText = text(fixed(pick.barrier.price));
    const zoneText = pick.side === 'upper' ? edgeText + '–' + barrierText : barrierText + '–' + edgeText;
    const sideWord = pick.side === 'upper' ? 'เหนือ' : 'ใต้';
    const backWord = pick.side === 'upper' ? 'ใต้' : 'เหนือ';
    const nextEvent = 'M15 ปิด' + sideWord + ' ' + barrierText + ' → ตรวจแนวกั้นถัดไป แล้วรอย่อทดสอบและ M5 ปิดยืนยัน';
    const invalidation = 'ถ้าทดสอบโซนแล้ว M15 ปิดกลับ' + backWord + ' ' + edgeText + ' → เลิกเฝ้าการทะลุและประเมินใหม่';
    const reviewText = expiresAtText ? 'ทบทวน/หมดอายุ ' + expiresAtText + ' ICT'
      : 'เวลาจำลอง · ทบทวนเมื่อ M15 ปิดถัดไป ' + shortClockText.format((frame.bar.closedAt + M15) * 1000) + ' ICT';
    const noSideText = 'ยังไม่เลือกฝั่ง · ใช้เป็นจุดสังเกตเท่านั้น ไม่มีคำสั่ง Buy/Sell';
    const observation: DeskFocusObservation = {side: pick.side, role: 'nearest-observation', edgeText, barrierText,
      zoneText, nextEvent, invalidation, reviewText, noSideText};
    focus = {
      kind: 'frame',
      title: 'จุดสังเกต · เฝ้า ' + zoneText + (expiresAtText ? ' ถึง ' + expiresAtText : '') + ' · ยังไม่เลือกฝั่ง',
      note: 'แนวจากแท่งปิด M15 ' + shortClockText.format(frame.bar.closedAt * 1000) + ' ICT · ' + nextEvent +
        ' · ' + invalidation + ' · ' + reviewText + ' · ' + noSideText,
      levels: [{
        side: pick.side, label: (pick.side === 'upper' ? 'จุดสังเกตฝั่งบน' : 'จุดสังเกตฝั่งล่าง') + ' · ยังไม่เลือกฝั่ง',
        priceText: edgeText, tone: 'neutral', barrier: focusBarrierOf(pick.barrier, 'แนวกั้นแรก'),
        detail: 'โซน ' + zoneText + ' · ' + nextEvent,
      }],
      m5Event: nextEvent, invalidation, reviewText, observation,
    };
    const missingSide: 'upper' | 'lower' | undefined = frame.above ? (frame.below ? undefined : 'lower')
      : (frame.below ? 'upper' : undefined);
    if (missingSide) {
      const msg = 'ไม่พบแนวกั้นแรก' + (missingSide === 'upper' ? 'เหนือ' : 'ใต้') +
        'กรอบจากแท่งปิด/เซสชัน → คำนวณระยะไม่ได้ · เป็นเพียงบริบท';
      if (!missing.includes(msg)) missing.push(msg);
    }
    const otherSide: 'upper' | 'lower' = pick.side === 'upper' ? 'lower' : 'upper';
    const otherBarrier = otherSide === 'upper' ? frame.above : frame.below;
    if (otherBarrier) {
      references.push({price: fixed(otherBarrier.price), priceText: text(fixed(otherBarrier.price)),
        label: otherSide === 'upper' ? 'แนวกั้นบน (บริบท)' : 'แนวกั้นล่าง (บริบท)',
        detail: 'ห่างจากขอบกรอบ ' + text(otherBarrier.distance) + ' · ยังไม่ใช่จุดสังเกตหลักและไม่ชี้ฝั่ง',
        draw: false, sourceRef: otherBarrier.sourceRef});
    }
  } else if (frame) {
    const barText = 'กรอบอ้างอิงจากแท่งปิด M15 ' + shortClockText.format(frame.bar.closedAt * 1000) + ' ICT (High/Low)';
    focus = {
      kind: 'frame-context',
      title: 'ยังไม่มีแผน · กรอบอ้างอิง ' + text(frame.bar.low) + '–' + text(frame.bar.high),
      note: barText + ' · ขาดแนวกั้นแรกทั้งสองฝั่ง จึงเป็นเพียงบริบท · สิ่งถัดไป: รอแท่ง M15 ปิดใหม่ที่ให้แนวกั้นแรกจากแท่งปิด/เซสชัน · ยังไม่เลือกฝั่งและไม่มีจุดให้รอเข้า',
      levels: (['upper', 'lower'] as const).map(side => ({
        side, label: side === 'upper' ? 'เหนือกรอบ' : 'ใต้กรอบ',
        priceText: text(side === 'upper' ? frame!.bar.high : frame!.bar.low), tone: 'neutral',
        missing: 'ไม่พบแนวกั้นแรก' + (side === 'upper' ? 'เหนือ' : 'ใต้') + 'กรอบจากแท่งปิด/เซสชัน → คำนวณระยะไม่ได้ · เป็นเพียงบริบท',
      })),
    };
  } else {
    focus = {
      kind: 'none',
      title: 'ยังไม่มีแผน · ยังไม่มีแนวและแนวกั้นที่ตรวจได้',
      note: 'รอแท่งปิดใหม่ที่ให้แนวและแนวกั้นแรกจากแท่งปิด/เซสชัน · ยังไม่มีจุดให้รอเข้า',
      levels: [],
    };
  }
  if (focus.kind === 'frame' || focus.kind === 'frame-context') {
    for (const level of focus.levels) {
      if (level.missing && !missing.includes(level.missing)) missing.push(level.missing);
    }
  }

  const parkedPlans: DeskSuppressedPlan[] = [];
  for (const item of [...(entry.suppressed ? [entry.suppressed] : []), ...(entry.parkedPlans ?? [])]) {
    if (!parkedPlans.some(existing => existing.kind === item.kind && existing.direction === item.direction &&
      existing.edge === item.edge && existing.setupClosedAt === item.setupClosedAt)) parkedPlans.push(item);
  }
  const topParked = parkedPlans[0];

  // Headline, short reason, next step and chart summary all derive from this same brief.
  let headline: string;
  let nextStep: string;
  let shortReason: string;
  let reason = entry.reason;
  const observation = focus.observation;
  if (unavailable) {
    headline = expired ? 'ไม่มีแผน · ข้อมูลหมดอายุ' : 'ไม่มีแผน · ข้อมูลไม่พร้อม';
    nextStep = 'กดวิเคราะห์ใหม่เมื่อได้แท่งปิดและราคาล่าสุดจาก Eightcap';
    shortReason = expired ? 'แท่งปิดเก่ากว่าหนึ่งช่วง · กดวิเคราะห์ใหม่' : entry.reason;
  } else if (focus.kind === 'confirmed' && activePlan?.candidate) {
    headline = 'พร้อมพิจารณาแผน';
    nextStep = 'ทวนความเสี่ยงบัญชีและเงื่อนไขก่อนตัดสินใจเอง · ห้ามไล่ราคา';
    shortReason = 'M15/M5 และ Net RR ผ่านเงื่อนไข ราคายังอยู่ในโซน';
  } else if (focus.kind === 'missing-barrier' && activePlan) {
    headline = 'ยังไม่มีแผน · ขาดแนวกั้น TP1';
    nextStep = 'ยังไม่มีจุดให้รอเข้า เพราะยังขาดแนวกั้น TP1 จากหลักฐานก่อนยืนยัน · รอแท่งปิดที่ให้หลักฐานเพิ่ม';
    shortReason = 'Setup ' + dirLabel(activePlan.direction) + ' ' + activePlan.edgeText + ' ปิด ' +
      shortClockText.format(activePlan.setupClosedAt * 1000) + ' ICT แต่ยังไม่มีแนวกั้น TP1 ที่ตรวจได้';
  } else if (activePlan && focus.kind === 'active') {
    headline = activePlan.stage === 'retest'
      ? 'แผนหลักรอ M5 · ' + activePlan.kindLabel + ' ' + dirLabel(activePlan.direction) + ' ' + activePlan.edgeText
      : 'ยังไม่มีแผน · รอเงื่อนไขก่อนพิจารณา';
    nextStep = activePlan.condition;
    if (activePlan.stage === 'retest') {
      shortReason = activePlan.kind === 'reversal'
        ? 'M15 ปิดกลับที่ขอบ ' + activePlan.edgeText + ' (จุดผิดทาง ' + (activePlan.invalidationLevelText ?? '') +
          ') แล้ว · ยังไม่มี M5 กลับมาทดสอบและปิดยืนยัน'
        : 'M15 ปิดพ้น ' + activePlan.edgeText + ' แล้ว · ยังไม่มี M5 กลับมาทดสอบและปิดยืนยัน';
    } else if (activePlan.stage === 'costs') {
      shortReason = 'ราคาและโครงสร้างผ่านแล้ว แต่ยังขาดต้นทุน Eightcap (spread/ค่าคอมมิชชัน/slippage) ที่ยืนยันได้';
    } else if (activePlan.stage === 'context') {
      shortReason = 'ราคาและ Net RR ผ่านแล้ว แต่ขาด ' + activePlan.waitingFor.join(' และ ') + ' ที่ยืนยันเวลาได้';
    } else {
      shortReason = entry.reason;
    }
  } else {
    if (terminal) headline = 'ไม่มีแผน · แผนเดิมจบแล้ว';
    else if (topParked) headline = 'พักแผน · ' + planKindLabel(topParked.kind) + ' ' + dirLabel(topParked.direction) + ' ' + text(topParked.edge);
    else if (focus.kind === 'frame') headline = 'ยังไม่มีแผน · ' + focus.title;
    else if (focus.kind === 'frame-context') headline = 'ยังไม่มีแผน · ขาดแนวกั้นแรก';
    else if (focus.kind === 'zones') headline = 'ยังไม่มีแผน · รอ M15 ปิดพ้นแนว';
    else headline = 'ยังไม่มีแผน · รอแนวและแนวกั้นที่ตรวจได้';
    if (focus.kind === 'frame' && observation)
      nextStep = observation.nextEvent + ' · ' + observation.invalidation + ' · ยังไม่มีแผนที่ผ่าน';
    else if (focus.kind === 'frame-context')
      nextStep = 'รอแท่ง M15 ปิดใหม่ที่ให้แนวกั้นแรกจากแท่งปิด/เซสชัน · ยังไม่มีจุดให้รอเข้า';
    else nextStep = 'ยังไม่มีจุดให้รอเข้า เพราะขาดแนวกั้นแรกจากแท่งปิด/เซสชัน · รอแท่งปิดใหม่ · ยังไม่มีแผนที่ผ่าน';
    if (topParked) {
      shortReason = topParked.reason;
    } else if (oldPlan) {
      const target = oldPlan.targetText;
      if (oldPlan.phase === 'rejected') shortReason = 'แผนเดิมไม่ผ่าน Net RR ≥ 1.10 หลังต้นทุน';
      else if (entry.phase === 'completed') {
        shortReason = oldPlan.outcome === 'target' ? 'ถึงเป้าแรกหลังยืนยันแล้ว · ไม่มีหลักฐาน fill'
          : oldPlan.outcome === 'stop' ? 'แตะ SL หลังยืนยันแล้ว · ไม่มีหลักฐาน fill'
          : oldPlan.outcome === 'ambiguous' ? 'แท่งหลังยืนยันแตะทั้ง TP1/SL · ลำดับราคาไม่ชัด'
          : 'ปิดกลับผ่านขอบหลังยืนยัน · แผนเสียโครงสร้าง';
      } else if (oldPlan.phase === 'cancelled' && /TP1/.test(reason) && /ก่อน M5|ตอน M15/.test(reason)) {
        shortReason = 'ยกเลิกก่อน M5 ยืนยัน · แตะ TP1 ' + (target ?? '') + (/ตอน M15/.test(reason) ? ' ตอน M15 ปิด' : '');
      } else if (oldPlan.phase === 'unavailable') shortReason = entry.reason;
      else shortReason = oldPlan.endLabel + (oldPlan.outcomeAt !== undefined ? ' ' + shortClockText.format(oldPlan.outcomeAt * 1000) + ' ICT' : '');
    } else if (entry.previousPlan) {
      shortReason = 'Setup ใหม่แทนแผนเดิม ' + dirLabel(entry.previousPlan.direction) + ' ' + text(entry.previousPlan.level) + ' · ' + entry.reason;
    } else if (focus.kind === 'frame' && observation) {
      shortReason = 'จุดสังเกต ' + observation.zoneText + ' · ' + observation.noSideText + ' · ยังไม่มีแผนให้เข้า';
    } else if (squeezedNoPlan) {
      shortReason = 'แนวเฝ้ารอบราคาเบียดกัน (' + text(spread!) + ' ≤ ช่วง M15 เฉลี่ย ' + text(avg!) + ') · ยังไม่มีโซนเฝ้าหลัก';
    } else if (contextFresh.length) {
      shortReason = 'แนวจากแท่งปิดยังขาดแนวกั้นแรก · เป็นเพียงบริบท/ข้อมูลขาด ไม่มีจุดให้รอเข้า';
    } else if (watchZones.length) {
      shortReason = 'ยังไม่มี M15 ปิดพ้นแนวและ M5 กลับมาทดสอบและปิดยืนยัน';
    } else {
      shortReason = entry.reason;
    }
  }
  if (entry.previousPlan && activePlan) {
    reason = 'Setup ใหม่แทนแผนเดิม ' + dirLabel(entry.previousPlan.direction) + ' ' + text(entry.previousPlan.level) +
      ' ปิด ' + shortClockText.format(entry.previousPlan.closedAt * 1000) + ' · ' + entry.reason;
  }

  // Chart overlay lines: active plan first; old plan Entry/SL/RR and expired levels never draw.
  const lines: DeskChartLine[] = [];
  const toneOf = (direction: Direction): DeskChartLine['tone'] => direction === 'long' ? 'long' : 'short';
  if (!unavailable) {
    if (activePlan) {
      const zone = watchZones[0];
      if (activePlan.candidate) {
        const plan = activePlan.candidate;
        lines.push({kind: 'entry-zone', low: plan.entryLow, high: plan.entryHigh,
          label: 'โซนเข้า ' + plan.entryLowText + '–' + plan.entryHighText, tone: toneOf(plan.direction)});
        lines.push({kind: 'stop', low: plan.stop, high: plan.stop, label: 'SL ' + plan.stopText,
          tone: 'short', side: plan.direction === 'long' ? 'lower' : 'upper', sourceRef: activePlan.edgeSourceRef});
        lines.push({kind: 'target', low: plan.target, high: plan.target, label: 'TP1 ' + plan.targetText,
          tone: 'long', side: plan.direction === 'long' ? 'upper' : 'lower'});
      } else if (!activePlan.barrier) {
        lines.push({kind: 'reference', low: activePlan.edge, high: activePlan.edge,
          label: 'ขอบ Setup ' + activePlan.edgeText + ' · บริบท (ขาดแนวกั้น)', tone: 'neutral',
          side: zone?.side, sourceRef: activePlan.edgeSourceRef});
      } else {
        lines.push({kind: 'watch', low: activePlan.edge, high: activePlan.edge,
          label: (activePlan.stage === 'retest' ? 'รอ M5 ' : 'เฝ้า ') + activePlan.edgeText,
          tone: 'neutral', side: zone?.side, sourceRef: activePlan.edgeSourceRef});
        lines.push({kind: 'barrier', low: activePlan.barrier.price, high: activePlan.barrier.price,
          label: 'TP1 ' + activePlan.barrier.priceText, tone: 'long',
          side: activePlan.direction === 'long' ? 'upper' : 'lower'});
      }
    } else if (focus.kind === 'frame' && frame) {
      lines.push({kind: 'frame', low: frame.bar.high, high: frame.bar.high,
        label: 'กรอบอ้างอิงบน ' + text(frame.bar.high), tone: 'neutral', side: 'upper'});
      lines.push({kind: 'frame', low: frame.bar.low, high: frame.bar.low,
        label: 'กรอบอ้างอิงล่าง ' + text(frame.bar.low), tone: 'neutral', side: 'lower'});
      if (focus.observation) {
        const side = focus.observation.side;
        const barrier = side === 'upper' ? frame.above : frame.below;
        if (barrier) lines.push({kind: 'barrier', low: barrier.price, high: barrier.price,
          label: (side === 'upper' ? 'แนวกั้นบน ' : 'แนวกั้นล่าง ') + text(barrier.price),
          tone: 'neutral', side, sourceRef: barrier.sourceRef});
      } else {
        if (frame.above) lines.push({kind: 'barrier', low: frame.above.price, high: frame.above.price,
          label: 'แนวกั้นบน ' + text(frame.above.price), tone: 'neutral', side: 'upper', sourceRef: frame.above.sourceRef});
        if (frame.below) lines.push({kind: 'barrier', low: frame.below.price, high: frame.below.price,
          label: 'แนวกั้นล่าง ' + text(frame.below.price), tone: 'neutral', side: 'lower', sourceRef: frame.below.sourceRef});
      }
    } else if (focus.kind === 'frame-context' && frame) {
      lines.push({kind: 'frame', low: frame.bar.high, high: frame.bar.high,
        label: 'กรอบอ้างอิงบน ' + text(frame.bar.high) + ' (บริบท)', tone: 'neutral', side: 'upper'});
      lines.push({kind: 'frame', low: frame.bar.low, high: frame.bar.low,
        label: 'กรอบอ้างอิงล่าง ' + text(frame.bar.low) + ' (บริบท)', tone: 'neutral', side: 'lower'});
    } else {
      for (const zone of watchZones) {
        lines.push({kind: 'watch', low: zone.price, high: zone.price,
          label: (zone.side === 'upper' ? 'เฝ้าบน ' : 'เฝ้าล่าง ') + zone.priceText,
          tone: 'neutral', side: zone.side, sourceRef: zone.sourceRef});
      }
    }
    if (!activePlan && focus.kind !== 'frame' && focus.kind !== 'frame-context') {
      for (const item of references) {
        if (!item.draw) continue;
        lines.push({kind: 'reference', low: item.price, high: item.price, label: 'อ้างอิง ' + item.priceText,
          tone: 'neutral', sourceRef: item.sourceRef});
      }
    }
  }

  const referenceLine = 'อ้างอิง ' + asOfText + ' ICT · ' + expiryShort;
  let chartTitle: string;
  let chartDetail = '';
  if (unavailable) {
    chartTitle = 'WAIT · ' + (expired ? 'ข้อมูลหมดอายุ' : 'ข้อมูลไม่พร้อม');
    chartDetail = expired ? 'แท่งปิดเก่ากว่าหนึ่งช่วง · กดวิเคราะห์ใหม่' : 'รอแท่งปิด/ราคา Eightcap ที่พร้อม';
  } else if (activePlan) {
    const plan = activePlan.candidate;
    if (activePlan.stage === 'confirmed' && plan) {
      chartTitle = 'PASS · แผน ' + dirLabel(plan.direction) + ' · Net RR ' + (plan.netRText ?? '—');
      chartDetail = 'โซน ' + plan.entryLowText + '–' + plan.entryHighText + ' · SL ' + plan.stopText + ' · TP1 ' + plan.targetText;
    } else if (activePlan.stage === 'retest') {
      chartTitle = 'WAIT · รอ M5 ทดสอบ ' + activePlan.edgeText;
      chartDetail = activePlan.barrier ? 'แนวกั้นแรก/TP1 ' + activePlan.barrier.priceText + ' · ห่าง ' + activePlan.barrier.distanceText : 'ยังไม่มีแนวกั้น TP1';
    } else if (activePlan.stage === 'costs') {
      chartTitle = 'WAIT · ขาดต้นทุนยืนยัน';
      chartDetail = 'โซน ' + (plan?.entryLowText ?? '') + '–' + (plan?.entryHighText ?? '') + ' · รอต้นทุน Eightcap';
    } else if (activePlan.stage === 'context') {
      chartTitle = 'WAIT · รอ DXY/ข่าวยืนยัน';
      chartDetail = plan ? 'โซน ' + plan.entryLowText + '–' + plan.entryHighText + ' · SL ' + plan.stopText + ' · TP1 ' + plan.targetText : '';
    } else if (activePlan.stage === 'price') {
      chartTitle = 'WAIT · รอราคากลับเข้าโซน';
      chartDetail = plan ? 'โซน ' + plan.entryLowText + '–' + plan.entryHighText + ' · SL ' + plan.stopText + ' · TP1 ' + plan.targetText : '';
    } else if (!activePlan.barrier) {
      chartTitle = 'WAIT · ขาดแนวกั้น TP1';
      chartDetail = 'ยังไม่มีแผนให้เข้า · ขอบ Setup ' + activePlan.edgeText + ' เป็นเพียงบริบท';
    } else {
      chartTitle = 'WAIT · หลักฐาน SL/TP1 ยังไม่พอ';
      chartDetail = 'แนวกั้น TP1 ' + activePlan.barrier.priceText;
    }
  } else if (focus.kind === 'zones') {
    chartTitle = terminal ? status + ' · แผนเดิมจบ · ยังไม่มีแผน' : 'WAIT · ยังไม่มีแผน';
    chartDetail = 'เฝ้า M15 ปิดพ้น ' + watchZones.map(zone => zone.priceText).join(' / ') +
      ' · แนวกั้น ' + watchZones.map(zone => text(zone.barrier!.price)).join(' / ') +
      ' · ห่าง ' + watchZones.map(zone => text(zone.barrier!.distance)).join(' / ') + ' · ไม่เลือกฝั่ง';
  } else if (focus.kind === 'frame' && frame && focus.observation) {
    const o = focus.observation;
    const sideWord = o.side === 'upper' ? 'เหนือ' : 'ใต้';
    const backWord = o.side === 'upper' ? 'ใต้' : 'เหนือ';
    chartTitle = status + (topParked && !terminal ? ' · พักแผน' : '') + ' · จุดสังเกต ' + o.zoneText + ' · ' + sideWord + ' ' + o.barrierText;
    const barrierDistance = (focus.levels[0]?.barrier?.distanceText ?? '').toString();
    chartDetail = 'เฝ้า ' + o.zoneText + (expiresAtText ? ' ถึง ' + expiresAtText : ' · เวลาจำลอง') +
      ' · M15 ปิด' + sideWord + ' ' + o.barrierText + (barrierDistance ? ' (ห่าง ' + barrierDistance + ')' : '') +
      ' → ตรวจแนวกั้น/M5 ปิดยืนยัน · กลับ' + backWord + ' ' + o.edgeText + ' → เลิกเฝ้า · ไม่เลือกฝั่ง';
  } else if (focus.kind === 'frame' && frame) {
    chartTitle = status + ' · รอกรอบอ้างอิง ' + text(frame.bar.low) + '–' + text(frame.bar.high);
    chartDetail = 'กรอบอ้างอิง · ' + focus.levels.filter(level => level.barrier)
      .map(level => (level.side === 'upper' ? 'เหนือ ' : 'ใต้ ') + level.barrier!.priceText + ' (ห่าง ' + level.barrier!.distanceText + ')')
      .join(' / ') + ' · ไม่มีแผนให้เข้า';
  } else if (focus.kind === 'frame-context' && frame) {
    chartTitle = 'WAIT · ขาดแนวกั้นแรก';
    chartDetail = 'กรอบอ้างอิง ' + text(frame.bar.low) + '–' + text(frame.bar.high) + ' เป็นบริบท · ยังไม่มีแผนให้เข้า';
  } else if (focus.kind === 'missing-barrier') {
    chartTitle = 'WAIT · ขาดแนวกั้นแรก';
    chartDetail = 'ยังไม่มีแผนให้เข้า · แนวที่พบเป็นเพียงบริบท';
  } else {
    chartTitle = 'WAIT · ยังไม่มีแผน';
    chartDetail = 'รอแนวและแนวกั้นแรกจากแท่งปิด';
  }

  return {
    status, phase: entry.phase, terminal, expired, usable: !unavailable,
    headline, shortReason, nextStep, reason, focus, reference, parkedPlans,
    ...(entry.suppressed ? {suppressed: entry.suppressed} : {}),
    ...(entry.m1 ? {m1: entry.m1} : {}),
    ...(oldPlan ? {oldPlan} : {}), ...(activePlan ? {activePlan} : {}),
    watchZones, ...(noZoneReason ? {noZoneReason} : {}),
    references, ...(frame ? {frame} : {}), indicatorOverlays, sessionReferences, missing,
    chart: {
      status, title: chartTitle, detail: chartDetail, reference: referenceLine,
      referenceAt: chart.asOf, expired, lines,
    },
  };
}
