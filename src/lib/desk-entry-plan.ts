import {analysisPeriodWindow, chartBrokerCost, closedCandleWindow,
  type BidAsk, type ChartAnalysis} from './chart-analysis.ts';
import {chartDeskWatchLevels, type DeskWatchLevel} from './desk-chart-levels.ts';
import {deriveDeskStructure} from './desk-chart-structure.ts';

const M15 = 900;
const M5 = 300;
const H1 = 3600;
const maxQuoteAge = 120; // Eightcap quote freshness policy, in seconds.
type Direction = 'long' | 'short';
type Phase = 'unavailable' | 'setup' | 'retest' | 'cancelled' | 'structure' | 'costs' | 'rejected' | 'price' | 'confirmed';
type Setup = {direction: Direction; level: DeskWatchLevel; closedAt: number};
type Entry = {entryLow: number; entryHigh: number; stop: number; target: number; netR?: number};
export type DeskEntryResult = {
  phase: Phase;
  reason: string;
  next: string;
  levels: DeskWatchLevel[];
  setup?: Setup;
  trigger?: {closedAt: number};
  plan?: Entry;
  lastM15?: number;
  lastM5?: number;
  quote?: BidAsk;
};
type LiveReference = {now: number; quote?: BidAsk};

function settledFrame(chart: ChartAnalysis, seconds: number, asOf = chart.asOf) {
  const rows = chart.timeframeSeconds === seconds ? chart.structureBars ?? chart.bars
    : chart.contextFrames?.find(frame => frame.timeframeSeconds === seconds)?.bars ?? [];
  const cutoff = {timeframeSeconds: seconds, asOf, calendar: chart.calendar};
  return rows.filter(bar => closedCandleWindow(cutoff, bar)).map(bar => ({...bar,
    closedAt: analysisPeriodWindow(bar.time, seconds, chart.calendar ?? 'eightcap').close}));
}

/** Evaluate the sequence from settled Eightcap bars. No inferred fills or model-generated price levels. */
export function deskEntryPlan(chart: ChartAnalysis, live: LiveReference = {now: chart.asOf, quote: chart.bidAsk}): DeskEntryResult {
  const m15 = settledFrame(chart, M15);
  const m5 = settledFrame(chart, M5);
  const lastM15 = m15.at(-1)?.closedAt;
  const lastM5 = m5.at(-1)?.closedAt;
  const levels = chartDeskWatchLevels(chart, m15.at(-1)?.time ?? chart.asOf);
  let evidence: Omit<DeskEntryResult, 'phase' | 'reason' | 'next'> = {
    levels, lastM15, lastM5, quote: chart.mode === 'live' ? live.quote : undefined,
  };
  const result = (phase: Phase, reason: string, next: string): DeskEntryResult => ({...evidence, phase, reason, next});
  const refresh = 'เมื่อฟีดพร้อม กดวิเคราะห์ใหม่เพื่อทวนแท่งปิดและราคา';
  const now = chart.mode === 'live' ? Math.max(chart.asOf, live.now) : chart.asOf;
  if (chart.symbol !== 'XAUUSD' || chart.source !== 'Eightcap MT5')
    return result('unavailable', 'ยังยืนยันแหล่ง XAUUSD Eightcap MT5 ไม่ได้', refresh);
  if (chart.mode === 'live') {
    const quote = live.quote;
    if (quote?.status === 'closed') return result('unavailable', 'ตลาด Eightcap ปิด', refresh);
    if (!quote || !Number.isFinite(quote.bid) || !Number.isFinite(quote.ask) || quote.bid <= 0 || quote.ask < quote.bid)
      return result('unavailable', 'Bid/Ask ของ Eightcap ยังไม่พร้อม', refresh);
    if (quote.status !== 'live' || quote.time > now || now - quote.time > maxQuoteAge)
      return result('unavailable', 'ราคา Eightcap ล่าช้า หรือเวลาอ้างอิงคลาดเคลื่อน', refresh);
    if (quote.time < chart.asOf - maxQuoteAge) return result('unavailable', 'ราคา Eightcap มาก่อนช่วงแผน', refresh);
  }
  if (lastM15 === undefined || lastM5 === undefined || now - lastM15 >= M15 || now - lastM5 >= M5) {
    const missing = [lastM15 === undefined || now - lastM15 >= M15 ? 'M15' : '',
      lastM5 === undefined || now - lastM5 >= M5 ? 'M5' : ''].filter(Boolean).join(' และ ');
    return result('unavailable', 'ยังไม่มีแท่งปิด ' + missing + ' ล่าสุดในรอบนี้', refresh);
  }

  const fixed = (value: number) => Number(value.toFixed(chart.pricePrecision ?? 2));
  const crossed = (direction: Direction, price: number, edge: number) =>
    direction === 'long' ? fixed(price) > fixed(edge) : fixed(price) < fixed(edge);
  const oldestM5 = m5[0].time;
  let setup: (Setup & {range: DeskWatchLevel[]}) | undefined;
  // Freeze the range before each candidate opens. A later M15 close can
  // cancel a setup, but its own high/low cannot move that setup's edge.
  for (const bar of m15.filter(bar => bar.closedAt >= oldestM5)) {
    if (setup) {
      const active = setup;
      const brokeBack = !crossed(active.direction, bar.close, active.level.price) ||
        m5.some(candle => candle.time >= active.closedAt && candle.closedAt <= bar.closedAt &&
          !crossed(active.direction, candle.close, active.level.price));
      if (!brokeBack) continue;
    }
    const range = chartDeskWatchLevels(chart, bar.time);
    const level = range.find(level =>
      crossed(level.side === 'upper' ? 'long' : 'short', bar.close, level.price));
    if (!level) continue;
    setup = {direction: level.side === 'upper' ? 'long' : 'short', level, closedAt: bar.closedAt, range};
  }
  const waitForSetup = 'รอ M15 ปิดพ้นขอบตามฝั่งด้านล่าง แล้วรอ M5 กลับมาทดสอบขอบเดิม';
  if (!setup) return result('setup', 'ยังไม่มี M15 ปิดพ้นแนวที่ตรวจได้', waitForSetup);

  const {direction, level, closedAt} = setup;
  const long = direction === 'long';
  const edge = fixed(level.price);
  const shownEdge = edge.toFixed(chart.pricePrecision ?? 2);
  evidence = {...evidence, setup, levels: setup.range};
  const nextSetup = 'ยกเลิกแผนฝั่งนี้ แล้วรอ M15 ปิดให้เกิด Setup ใหม่';
  if (m15.some(bar => bar.closedAt > closedAt && !crossed(direction, bar.close, edge)))
    return result('cancelled', 'M15 ปิดกลับผ่านขอบ ' + shownEdge, nextSetup);

  const afterSetup = m5.filter(bar => bar.time >= closedAt);
  if (afterSetup.some((bar, index) => bar.time !== closedAt + index * M5))
    return result('unavailable', 'แท่ง M5 หลัง Setup ขาดช่วง จึงตรวจลำดับไม่ได้', refresh);
  const touched = (bar: (typeof m5)[number]) => fixed(bar.low) <= edge && fixed(bar.high) >= edge;
  const invalid = afterSetup.find(bar => !crossed(direction, bar.close, edge));
  if (invalid) return result('cancelled', 'M5 ปิดกลับที่หรือผ่านขอบ ' + shownEdge, nextSetup);
  const trigger = afterSetup.find(touched);
  if (!trigger) return result('retest', 'M15 ปิดพ้น ' + shownEdge + ' แล้ว ยังไม่มี M5 กลับทดสอบและปิดยืนยัน',
    'รอ M5 แตะ ' + shownEdge + ' และปิด' + (long ? 'เหนือ' : 'ใต้') + 'ขอบเดิม ห้ามไล่ราคา');

  evidence = {...evidence, trigger: {closedAt: trigger.closedAt}};
  const settlement = fixed(trigger.close);
  const entryLow = Math.min(edge, settlement);
  const entryHigh = Math.max(edge, settlement);
  const stop = fixed(long ? trigger.low : trigger.high);
  const entry = long ? entryHigh : entryLow;
  const setupBar = m15.find(bar => bar.closedAt === closedAt)!;
  const targets = [M15, H1].flatMap(tf => deriveDeskStructure(settledFrame(chart, tf, setupBar.time)))
    .filter(item => item.kind.endsWith(long ? '-high' : '-low'))
    .map(item => fixed(item.price)).filter(price => crossed(direction, price, entry))
    .sort((a, b) => long ? a - b : b - a);
  const target = targets[0];
  if (target === undefined || (long ? stop >= entryLow : stop <= entryHigh))
    return result('structure', 'แท่งยืนยันครบ แต่ยังไม่มี SL นอกโซนหรือ TP1 จากโครงสร้างเดิม', waitForSetup);
  evidence = {...evidence, plan: {entryLow, entryHigh, stop, target}};
  if ([setupBar, ...afterSetup].some(bar => long ? fixed(bar.high) >= target : fixed(bar.low) <= target))
    return result('cancelled', 'ราคาแตะ TP1 ' + target.toFixed(chart.pricePrecision ?? 2) + ' ไปแล้ว', nextSetup);
  if (afterSetup.some(bar => bar.closedAt > trigger.closedAt &&
      (long ? fixed(bar.low) <= stop : fixed(bar.high) >= stop)))
    return result('cancelled', 'ราคาแตะจุดตัดขาดทุนตามโครงสร้างแล้ว', nextSetup);

  const quote = evidence.quote;
  if (quote) {
    if (long ? quote.bid <= stop || quote.bid >= target : quote.bid >= stop || quote.bid <= target)
      return result('cancelled', 'Bid ล่าสุดถึงจุดยกเลิกหรือ TP1 แล้ว', nextSetup);
    if (quote.bid < entryLow || quote.bid > entryHigh)
      return result('price', 'แท่งยืนยันครบ แต่ Bid อยู่นอกโซนประเมินเข้า', 'รอราคากลับเข้าโซนและทวนเงื่อนไขใหม่');
  }
  const cost = quote && chartBrokerCost(chart.costs, quote, now);
  if (cost === undefined) return result('costs', 'แท่งยืนยันครบ แต่ยังไม่มีต้นทุน Eightcap ที่ตรวจยืนยันได้',
    'ทวน spread ค่าคอมมิชชัน และ slippage ก่อนประเมิน Net RR ขั้นต่ำ 1.10');
  const netR = (Math.abs(target - entry) - cost) / (Math.abs(entry - stop) + cost);
  evidence = {...evidence, plan: {entryLow, entryHigh, stop, target, netR}};
  if (netR < 1.1 - 1e-9) return result('rejected', 'Net RR หลังต้นทุนต่ำกว่า 1.10 ที่ขอบโซนฝั่งเสียเปรียบ', nextSetup);
  return result('confirmed', 'M15 / M5 และ Net RR ผ่านเงื่อนไขแผน ราคายังอยู่ในโซน',
    'ทวนสถานะความเสี่ยงบัญชีก่อนตัดสินใจด้วยตนเอง');
}

