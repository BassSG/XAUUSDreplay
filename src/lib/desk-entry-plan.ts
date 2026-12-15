import {analysisPeriodWindow, chartBrokerCost, closedCandleWindow, maxContextBars,
  type BidAsk, type ChartAnalysis} from './chart-analysis.ts';
import {summarizeDeskSessions} from './chart-analysis-desk.ts';
import {aggregateDeskBars, chartDeskLevels, chartDeskWatchLevels, mergeOlderDeskBars,
  type DeskWatchLevel} from './desk-chart-levels.ts';
import {deriveDeskStructure} from './desk-chart-structure.ts';
import type {CandleCalendar} from './engine.ts';

const M15 = 900;
const M5 = 300;
const H1 = 3600;
const maxQuoteAge = 120; // Eightcap quote freshness policy, in seconds.
// A context frame carries at most 16 closed M15 bars. At the moment a setup
// candle closes, the 15 bars before it are the full pre-plan lookback.
const m15PlanLookback = maxContextBars - 1;
const h1PlanLookback = maxContextBars;
type Direction = 'long' | 'short';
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
type Setup = {direction: Direction; level: DeskWatchLevel; closedAt: number;
  range?: DeskWatchLevel[]; evidence?: SetupEvidence};
type Entry = {entryLow: number; entryHigh: number; stop: number; target: number; grossR: number; netR?: number;
  riskDistance: number; rewardDistance: number; targetSource: string; m15RangeAvg: number};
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
};
type LiveReference = {now: number; quote?: BidAsk};

const setupClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const setupLabel = (setup: Pick<Setup, 'direction' | 'level' | 'closedAt'>, precision: number) =>
  (setup.direction === 'long' ? 'Long' : 'Short') + ' ' + setup.level.price.toFixed(precision) +
  ' ปิด ' + setupClock.format(setup.closedAt * 1000);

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

/** Evaluate a frozen setup against settled bars. Only bars closed after setup and before the current cutoff are used. */
function evaluateSetup(chart: ChartAnalysis, setup: Setup & {range: DeskWatchLevel[]; evidence: SetupEvidence},
  m5: readonly SettledBar[], m15Later: readonly SettledBar[], calendar: CandleCalendar, now: number,
  baseEvidence: Omit<DeskEntryResult, 'phase' | 'reason' | 'next'>,
  waitForSetup: string, nextSetup: string, refresh: string): DeskEntryResult {
  const long = setup.direction === 'long';
  const {level, closedAt, evidence: setupEvidence} = setup;
  const fixed = (value: number) => Number(value.toFixed(chart.pricePrecision ?? 2));
  const text = (value: number) => value.toFixed(chart.pricePrecision ?? 2);
  const crossed = (direction: Direction, price: number, edge: number) =>
    direction === 'long' ? fixed(price) > fixed(edge) : fixed(price) < fixed(edge);
  let activeEvidence = baseEvidence;
  const result = (phase: DeskPhase, reason: string, next: string,
    extra: {outcome?: DeskOutcome; outcomeAt?: number} = {}): DeskEntryResult =>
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
  const stopPrice = trigger ? fixed(long ? trigger.low : trigger.high) : undefined;
  const targetHit = (bar: PriceBar) => long ? fixed(bar.high) >= target.price : fixed(bar.low) <= target.price;
  const stopHit = (bar: PriceBar) => stopPrice !== undefined &&
    (long ? fixed(bar.low) <= stopPrice : fixed(bar.high) >= stopPrice);

  // The signal candle is evidence known before confirmation. A target already
  // touched there ends the setup without a trigger, SL or RR.
  if (targetHit(setupEvidence.signalBar))
    return result('cancelled', 'ราคาไปถึง TP1 ' + text(target.price) + ' ตอน M15 ยืนยัน จึงไม่มี retest ที่ได้เปรียบ',
      nextSetup, {outcomeAt: closedAt});

  // Collect every first-touch/validity event before M5 confirmation in time
  // order, so a later M5 candle cannot retroactively rewrite an earlier target touch.
  const preEvents: {at: number; priority: number; reason: string}[] = [];
  for (const bar of afterSetup) {
    if (trigger && bar.closedAt >= trigger.closedAt) continue;
    if (!crossed(setup.direction, bar.close, edge)) {
      preEvents.push({at: bar.closedAt, priority: 0, reason: 'M5 ปิดกลับที่หรือผ่านขอบ ' + shownEdge});
    } else if (targetHit(bar)) {
      preEvents.push({at: bar.closedAt, priority: 2,
        reason: 'ราคาไปถึง TP1 ' + text(target.price) + ' ก่อน M5 ยืนยัน จึงไม่ได้เข้าแผน'});
    } else if (stopHit(bar)) {
      preEvents.push({at: bar.closedAt, priority: 3,
        reason: 'ราคาแตะ SL ' + text(stopPrice!) + ' ก่อน M5 ยืนยัน จึงไม่ได้เข้าแผน'});
    }
  }
  if (trigger && !crossed(setup.direction, trigger.close, edge))
    preEvents.push({at: trigger.closedAt, priority: 0, reason: 'M5 ปิดกลับที่หรือผ่านขอบ ' + shownEdge});
  for (const bar of m15Later) {
    if (trigger && bar.closedAt > trigger.closedAt) continue;
    if (!crossed(setup.direction, bar.close, edge))
      preEvents.push({at: bar.closedAt, priority: 1, reason: 'M15 ปิดกลับผ่านขอบ ' + shownEdge});
  }
  preEvents.sort((a, b) => a.at - b.at || a.priority - b.priority);
  if (preEvents.length)
    return result('cancelled', preEvents[0].reason, nextSetup, {outcomeAt: preEvents[0].at});

  if (!trigger) return result('retest', 'M15 ปิดพ้น ' + shownEdge + ' แล้ว ยังไม่มี M5 กลับทดสอบและปิดยืนยัน',
    'รอ M5 แตะ ' + shownEdge + ' และปิด' + (long ? 'เหนือ' : 'ใต้') + 'ขอบเดิม ห้ามไล่ราคา');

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
  let evidence: Omit<DeskEntryResult, 'phase' | 'reason' | 'next'> = {
    levels, lastM15, lastM5, quote, context, ...(volatility ? {volatility} : {}),
  };
  const result = (phase: DeskPhase, reason: string, next: string,
    extra: {outcome?: DeskOutcome; outcomeAt?: number} = {}): DeskEntryResult =>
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

  const fixed = (value: number) => Number(value.toFixed(chart.pricePrecision ?? 2));
  const text = (value: number) => value.toFixed(chart.pricePrecision ?? 2);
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

  function findSetup(afterClosedAt?: number) {
    let found: (Setup & {range: DeskWatchLevel[]; evidence: SetupEvidence}) | undefined;
    let incomplete = 0;
    for (const bar of m15Raw.filter(item => item.closedAt >= oldestM5)) {
      if (afterClosedAt !== undefined && bar.closedAt <= afterClosedAt) continue;
      if (found) {
        const active = found;
        const brokeBack = !crossed(active.direction, bar.close, active.level.price) ||
          m5.some(candle => candle.time >= active.closedAt && candle.closedAt <= bar.closedAt &&
            !crossed(active.direction, candle.close, active.level.price));
        if (!brokeBack) continue;
      }
      const ready = candidateEvidenceAt(bar);
      if (!ready) { incomplete++; continue; }
      const {m15Pre, h1Pre, range} = ready;
      const level = range.find(item =>
        crossed(item.side === 'upper' ? 'long' : 'short', bar.close, item.price));
      if (!level) continue;
      const direction: Direction = level.side === 'upper' ? 'long' : 'short';
      const sessions = sessionsBefore(chart, canonicalM15, bar.time, calendar, contextMode);
      const target = findTarget(direction, fixed(bar.close), m15Pre, h1Pre, sessions, fixed, crossed);
      const setupAverage = averageRange(m15Basis
        .filter(item => analysisPeriodWindow(item.time, M15, calendar).close <= bar.closedAt).slice(-8));
      found = {direction, level, closedAt: bar.closedAt, range,
        evidence: {signalBar: {time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close},
          m15: m15Pre, h1: h1Pre, ...(target ? {target} : {}),
          ...(setupAverage !== undefined ? {m15RangeAvg: setupAverage} : {})}};
    }
    return {found, incomplete};
  }

  const evaluate = (setupArg: Setup & {range: DeskWatchLevel[]; evidence: SetupEvidence}) => {
    const later = m15Basis.filter(bar => bar.closedAt > setupArg.closedAt);
    // Keep `levels` as the fresh next-bar watch levels from closed bars. The
    // active setup keeps its frozen edge/range inside `setup` for its history.
    return evaluateSetup(chart, setupArg, m5, later, calendar, now,
      {...evidence, setup: setupArg}, waitForSetup, nextSetup, refresh);
  };

  // Continue a previously confirmed setup with its frozen evidence. A rolling
  // window may remove the bars that formed it; this path never re-derives its
  // level, source, or time from the shorter history.
  const priorSetup = previous?.setup?.evidence && previous.setup.range ? previous.setup as Setup & {range: DeskWatchLevel[]; evidence: SetupEvidence} : undefined;
  if (priorSetup && lastM15 >= (previous!.lastM15 ?? 0) && lastM5 >= (previous!.lastM5 ?? 0)) {
    const terminal = previous!.phase === 'cancelled' || previous!.phase === 'completed' || previous!.phase === 'rejected';
    if (terminal) {
      const newer = findSetup(previous!.lastM15 ?? priorSetup.closedAt);
      if (newer.found) {
        const nextResult = evaluate(newer.found);
        const oldLabel = setupLabel(priorSetup, chart.pricePrecision ?? 2);
        return {...nextResult,
          previousPlan: {closedAt: priorSetup.closedAt, direction: priorSetup.direction, level: fixed(priorSetup.level.price),
            phase: previous!.phase, ...(previous!.outcome ? {outcome: previous!.outcome} : {}),
            ...(previous!.outcomeAt !== undefined ? {outcomeAt: previous!.outcomeAt} : {})},
          reason: 'Setup ใหม่ (คนละแผนกับ Setup เดิม ' + oldLabel + ') · ' + nextResult.reason};
      }
      const freshLevels = chartDeskWatchLevels(chart, lastM15 ?? chart.asOf);
      return {...previous!, levels: freshLevels, lastM15: lastM15 ?? previous!.lastM15, lastM5: lastM5 ?? previous!.lastM5,
        quote, context, ...(volatility ? {volatility} : {})};
    }
    return evaluate(priorSetup);
  }

  const {found: setup, incomplete} = findSetup();
  if (!setup) {
    if (incomplete > 0)
      return result('unavailable', 'ประวัติ M15 ก่อนแท่ง Setup ไม่ครบ (ต้องมีอย่างน้อย ' + m15PlanLookback +
        ' แท่งปิดก่อน Setup) จึงไม่ยืนยัน Setup เดิม และไม่สร้างระดับใหม่จากหน้าต่างที่เลื่อน',
        'รอ M15 ปิดใหม่ที่มีประวัติก่อน Setup ครบ หรือเริ่ม Replay ที่มีประวัติย้อนหลังพอ');
    return result('setup', 'ยังไม่มี M15 ปิดพ้นแนวที่ตรวจได้', waitForSetup);
  }
  return evaluate(setup);
}
