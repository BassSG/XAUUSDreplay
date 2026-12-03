import {z} from 'zod';
import {tradingSession} from './journal-stats.ts';

const time = z.number().int().positive().max(253402300799);
const finite = z.number().finite();
type PriceBar = {time: number; open: number; high: number; low: number; close: number};

const blockObject = z.object({
  count: z.number().int().positive(),
  firstTime: time, lastTime: time, highTime: time, lowTime: time,
  open: finite, high: finite, low: finite, close: finite,
});

function validBlock(block: z.infer<typeof blockObject>) {
  return block.firstTime <= block.lastTime &&
    [block.highTime, block.lowTime].every(value => value >= block.firstTime && value <= block.lastTime) &&
    block.low <= Math.min(block.open, block.close) && block.high >= Math.max(block.open, block.close);
}
const blockSchema = blockObject.refine(validBlock);

export const analysisHistorySchema = z.object({
  barCount: z.number().int().positive(),
  blocks: z.array(blockSchema).min(1).max(8),
}).refine(history => history.barCount === history.blocks.reduce((count, block) => count + block.count, 0) &&
  history.blocks.every((block, i) => i === 0 || history.blocks[i - 1].lastTime < block.firstTime));

export function summarizeAnalysisHistory(bars: readonly PriceBar[]) {
  const blocks: z.infer<typeof blockSchema>[] = [];
  const size = Math.ceil(bars.length / 8);
  for (let offset = 0; offset < bars.length; offset += size) {
    const first = bars[offset];
    const within = bars.slice(offset, offset + size);
    const last = within[within.length - 1];
    let high = first;
    let low = first;
    for (const bar of within) {
      if (bar.high > high.high) high = bar;
      if (bar.low < low.low) low = bar;
    }
    blocks.push({count: within.length, firstTime: first.time, lastTime: last.time,
      highTime: high.time, lowTime: low.time, open: first.open, close: last.close, high: high.high, low: low.low});
  }
  return {barCount: bars.length, blocks};
}

export const deskSessionRangesSchema = z.array(blockObject.extend({
  session: z.enum(['asia', 'london', 'newyork']),
}).refine(validBlock)).max(9);

export function summarizeDeskSessions(bars: readonly PriceBar[]) {
  const ranges: z.infer<typeof deskSessionRangesSchema> = [];
  for (const bar of bars) {
    const {key: session} = tradingSession(bar.time);
    if (session === 'late') continue;
    const previous = ranges.at(-1);
    if (previous?.session !== session || bar.time - previous.lastTime >= 8 * 3600) {
      ranges.push({session, count: 1, firstTime: bar.time, lastTime: bar.time,
        open: bar.open, close: bar.close, high: bar.high, low: bar.low, highTime: bar.time, lowTime: bar.time});
      continue;
    }
    previous.count++;
    previous.lastTime = bar.time;
    previous.close = bar.close;
    if (bar.high > previous.high) {previous.high = bar.high; previous.highTime = bar.time;}
    if (bar.low < previous.low) {previous.low = bar.low; previous.lowTime = bar.time;}
  }
  return ranges.slice(-9);
}

export function isTradingDesk(chart: {symbol?: string}) {
  return chart.symbol?.toUpperCase() === 'XAUUSD';
}

export const deskSourceLabels = {
  sessions: 'ภาพรวม Asia / London / NY',
  dxy: 'DXY', spdr: 'SPDR', macro: 'ข่าวและปฏิทินเศรษฐกิจ', dailySr: 'Daily SR', amm: 'AMM',
  carryOver: 'ระดับจากเซสชันก่อน', risk: 'ต้นทุนและความเสี่ยง', audit: 'หลักฐานตรวจผล',
} as const;

export type DeskSourceKey = keyof typeof deskSourceLabels;

const evidence = z.object({
  source: z.string().trim().min(1).max(100),
  observedAt: time,
  summary: z.string().trim().min(1).max(600),
  quality: z.enum(['verified', 'partial']).optional(),
  links: z.array(z.object({label: z.string().trim().min(1).max(60), url: z.string().url().max(300)}).strict()).max(8).optional(),
}).strict();

export const deskEvidenceSchema = z.object({
  sessions: evidence.optional(), dxy: evidence.optional(), spdr: evidence.optional(), macro: evidence.optional(),
  dailySr: evidence.optional(), amm: evidence.optional(), carryOver: evidence.optional(),
  risk: evidence.optional(), audit: evidence.optional(),
}).strict();
export type DeskEvidence = z.infer<typeof deskEvidenceSchema>;

export const deskSourceStates = ['verified', 'partial', 'stale', 'missing', 'blocked'] as const;
export type DeskSourceState = typeof deskSourceStates[number];
export const deskSourceStatusSchema = z.object({
  key: z.enum(['sessions', 'dxy', 'spdr', 'macro', 'dailySr', 'amm', 'carryOver', 'risk', 'audit']),
  state: z.enum(deskSourceStates),
  source: z.string().trim().min(1).max(100).optional(),
  observedAt: time.optional(),
  detail: z.string().trim().min(1).max(320),
}).strict();
export type DeskSourceStatus = z.infer<typeof deskSourceStatusSchema>;
export const deskStatusSchema = z.array(deskSourceStatusSchema).max(9);

const evidenceKey = 'xau-magic-desk-evidence';

export function readDeskEvidence(storage?: Storage): DeskEvidence {
  try {
    const parsed = deskEvidenceSchema.safeParse(JSON.parse((storage ?? globalThis.sessionStorage).getItem(evidenceKey) ?? '{}'));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

export function writeDeskEvidence(value: DeskEvidence, storage?: Storage) {
  try {
    (storage ?? globalThis.sessionStorage).setItem(evidenceKey, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function deskEvidenceAt(input: DeskEvidence | undefined, asOf: number): DeskEvidence {
  return Object.fromEntries(Object.entries(input ?? {}).filter(([, item]) => item.observedAt <= asOf));
}

export const deskSections = [
  ['01', 'ข้อสรุปสำหรับตัดสินใจ'], ['02', 'เปรียบเทียบแต่ละเซสชัน'], ['03', 'มุมมองหลายกรอบเวลา'],
  ['04', 'ภาวะตลาดและความผันผวน'], ['05', 'All Indy และ EBW Fibo'], ['06', 'ตัวกรอง DXY'],
  ['07', 'กระแสเงิน SPDR'], ['08', 'ข่าวทองและปัจจัยมหภาค'], ['09', 'ตรวจคุณภาพแหล่งข่าว'],
  ['10', 'ทวน Daily SR และ AMM'], ['11', 'แผนที่ราคาและระดับจากรอบก่อน'], ['12', 'แนวคิดเข้าตามเงื่อนไข'],
  ['13', 'โซนรอและโซนงดเทรด'], ['14', 'แผนและการตรวจ RR'], ['15', 'เงื่อนไขยกเลิกแผน'],
  ['16', 'เงื่อนไขติดตามแต่ละสถานการณ์'], ['17', 'ตรวจผลเบื้องต้นของเซสชัน'], ['18', 'รายการตรวจก่อนเข้า'],
  ['19', 'สรุปสิ่งที่ต้องติดตาม'], ['20', 'ผลประเมินสุดท้าย'],
] as const;

// The chart-only magic button reports these sections. IDs stay stable for
// Register/older records; source-only topics (DXY/SPDR/news/AMM) are omitted.
export const chartDeskSections = [
  ['01', 'ข้อสรุปสำหรับตัดสินใจ'], ['02', 'เปรียบเทียบแต่ละเซสชัน'], ['03', 'มุมมองหลายกรอบเวลา'],
  ['04', 'ภาวะตลาดและความผันผวน'], ['05', 'All Indy และ EBW Fibo'], ['10', 'Daily SR จากแท่ง D1'],
  ['11', 'ระดับจากเซสชันก่อน'], ['12', 'แนวคิดเข้าตามเงื่อนไข'], ['13', 'โซนรอและโซนงดเทรด'],
  ['14', 'แผนและการตรวจ RR'], ['15', 'เงื่อนไขยกเลิกแผน'], ['16', 'เงื่อนไขติดตามแต่ละสถานการณ์'],
  ['18', 'รายการตรวจก่อนเข้า'], ['19', 'สรุปสิ่งที่ต้องติดตาม'], ['20', 'ผลประเมินสุดท้าย'],
] as const;

export const deskSectionTextSchema = z.record(
  z.string().regex(/^(0[1-9]|1[0-9]|20)$/), z.string().trim().min(1).max(260),
);

// These sections can suggest an entry, so the report uses the checked status
// instead of model prose whenever the plan is blocked.
export const deskExecutionSections = new Set(['12', '14', '16', '18', '19', '20']);

export function deskSectionMissing(
  section: string, evidence: DeskEvidence, frameSeconds: ReadonlySet<number>, indicators: ReadonlySet<string>, hasSessions: boolean,
) {
  const needed: Partial<Record<string, DeskSourceKey[]>> = {
    '06': ['dxy'], '07': ['spdr'], '08': ['macro'], '09': ['macro'],
    '10': ['dailySr', 'amm'], '11': ['carryOver'], '14': ['risk'], '17': ['audit'],
    '18': ['dxy', 'macro', 'risk'],
  };
  const missing = (needed[section] ?? []).filter(key => !evidence[key] || evidence[key]?.quality === 'partial')
    .map(key => deskSourceLabels[key] as string);
  if (section === '02' && !hasSessions && !evidence.sessions) missing.push('ช่วงราคาแยกเซสชัน');
  if (section === '03' && ![604800, 86400, 14400].some(seconds => frameSeconds.has(seconds))) missing.push('กรอบใหญ่');
  if (section === '05') missing.push(...['All Indy', 'EBW Fibo'].filter(name => !indicators.has(name)));
  if (section === '18') {
    if (!frameSeconds.has(900)) missing.push('M15');
    if (!frameSeconds.has(300)) missing.push('M5');
  }
  return missing;
}

