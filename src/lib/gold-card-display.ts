/** Words only: how the card, the phone bar, the chart and the history show what magic-real-use decided. */
import type {DeskHistoryRecord, DeskHistorySnapshot, DeskHistoryBasis, DeskHistoryDisplayStatus, DeskHistoryGoldOption} from './desk-history';
import type {MagicEdge, MagicEdgePlanOption} from './magic-edge';
import {
  evaluateMagicRealUse,
  followWindowUntil,
  formatThaiShortDateTime,
  goldLegSideTag,
  goldPracticeStatusLabel,
  isGoldPractice,
  type GoldActionableEntry,
  type GoldLotSettings,
  type MagicRealUseQuoteStatus,
  type MagicRealUseView,
} from './magic-real-use.ts';

export type GoldCardTone = 'no' | 'wait' | 'go' | 'practice';
export type GoldCardEntry = GoldActionableEntry & {expired: boolean};
export type GoldCardAnswer = {badge: string; tone: GoldCardTone; message?: string; entries: GoldCardEntry[]};

export const GOLD_SKIP_BADGE = 'ข้ามไม้นี้';
export const GOLD_EXPIRED_TEXT = 'หมดเวลา ไม่ไล่ราคา';
/** The start of a history headline written from the card's own answer. Older records never had this form. */
const GO_HEADLINE = 'เข้า Buy ได้ · SL ';

/** Only a price the feed calls live may size a lot or go into a ticket. */
export function goldQuote(quote: {price?: number; status?: MagicRealUseQuoteStatus} | undefined, lastClose?: number) {
  const live = quote?.status === 'live' && typeof quote.price === 'number' && Number.isFinite(quote.price);
  const status: MagicRealUseQuoteStatus = live ? 'live' : quote?.status === 'closed' ? 'closed' : 'stale';
  return {price: live ? quote!.price : lastClose, quoteStatus: status, marketOpen: status !== 'closed'};
}

/**
 * The library's badge, made stricter where a green "buy" would mislead: money too small for
 * the minimum lot, a follow window that has passed, or a price that is not live.
 */
export function goldCardAnswer(real: MagicRealUseView, now: number, mode: 'live' | 'replay'): GoldCardAnswer {
  const decision = real.newTrade;
  const entries = decision.entries.map(entry => ({...entry, expired: now >= entry.until}));
  const answer: GoldCardAnswer = {badge: decision.badge, tone: decision.tone,
    message: decision.rule === 2 && entries.length === 1 ? undefined : decision.message, entries};
  if (mode === 'replay') return answer;
  const pending = decision.pendingOpenEntries.length;
  if (entries.length) {
    const open = entries.filter(entry => !entry.expired);
    if (!open.length && !pending) return {badge: GOLD_EXPIRED_TEXT, tone: 'wait', message: 'รอสัญญาณใหม่', entries};
    const skipped = open.filter(entry => entry.lotState === 'skip');
    if (skipped.length && skipped.length === open.length && !pending)
      return {badge: GOLD_SKIP_BADGE, tone: 'wait', message: 'มีสัญญาณ Buy แต่เงินไม่พอ lot ขั้นต่ำ', entries};
    if (skipped.length) return {...answer,
      message: 'เข้าได้ ' + (open.length - skipped.length + pending) + ' ช่อง · ' + skipped.map(entry => entry.slotLabel).join(' ') + ' ข้ามไม้นี้'};
    const waiting = open.find(entry => entry.lotState === 'quote_not_live' || entry.lotState === 'market_closed');
    if (waiting && !pending) return {...answer, tone: 'wait', message: waiting.lotNotice};
  }
  if (answer.tone === 'go' && pending && real.quoteBlockReason && !entries.length) return {...answer, tone: 'wait'};
  return answer;
}

/** What a tab says about one plan: it may not claim more than the answer above it. */
export function goldTabLabel(option: MagicEdgePlanOption, answer: GoldCardAnswer | undefined,
  real: MagicRealUseView | undefined, mode: 'live' | 'replay') {
  const side = goldLegSideTag(option, mode);
  if (isGoldPractice(option, mode)) return {side, state: goldPracticeStatusLabel(option, option.status, mode), practice: true};
  const entry = answer?.entries.find(item => item.slot === option.slot);
  const state = entry ? entry.expired ? 'หมดเวลา' : entry.lotState === 'skip' ? 'ข้าม' : 'เข้าได้'
    : real?.newTrade.pendingOpenEntries.some(item => item.slot === option.slot) ? 'รอเปิดแท่ง'
    : real?.newTrade.tooCloseSlots.some(item => item.slot === option.slot) ? 'ชิด SL'
    : option.status === 'ready' && !real ? 'เข้าได้' : 'รอ';
  return {side, state, practice: false};
}

/** Saved rows may still say "เข้า Sell ได้" or "เข้า Sell แท่งเปิดรอบนี้" from before practice plans had their own words. */
export const goldPracticeText = (text: string) =>
  text.replace(/เข้า (Sell|Buy กลับตัว|Buy) ได้/g, 'ซ้อม $1 ได้')
    .replace(/เข้า (Sell|Buy กลับตัว|Buy) แท่งเปิดรอบนี้/g, 'ซ้อม $1 แท่งเปิดรอบนี้')
    .replace(/รอเข้า (Sell|Buy กลับตัว|Buy) ตอนแท่ง H4 ถัดไปเปิด/g, 'รอซ้อม $1 ตอนแท่ง H4 ถัดไปเปิด');

/**
 * The plan's own text says the trade is only followed "till this candle ends", but the ticket follows it for two more
 * candles. Shown text must say the same time as the ticket. The stored text stays as it is, because the AI also reads it.
 */
const OLD_EXPIRY = /ชน SL ที่ ([\d,]+\.\d{2}) · หมดแท่งนี้ไม่ไล่ราคา/g;
export function goldExpiryText(text: string, openedAt: number | undefined): string {
  if (typeof openedAt !== 'number' || !Number.isFinite(openedAt)) return text;
  const until = formatThaiShortDateTime(followWindowUntil(openedAt));
  return text.replace(OLD_EXPIRY, (_all, stop: string) => `ชน SL ที่ ${stop} · เลย ${until} ไม่ไล่ราคา`);
}

/** Real-money plans only: a practice plan has no ticket, so its wording is left as it is. */
export function goldInvalidationShown(option: {invalidation: string; openedAt?: number; estimate?: boolean}, practice: boolean): string {
  return practice || option.estimate ? option.invalidation : goldExpiryText(option.invalidation, option.openedAt);
}

/** The condition of a plan as shown: a practice plan never reads like an entry. */
export const goldConditionShown = (condition: string, practice: boolean) => practice ? goldPracticeText(condition) : condition;

/** How one saved press is shown today. The stored record stays as it was. */
export function goldHistoryDisplay(record: DeskHistoryRecord): {
  practice: boolean; status: DeskHistoryDisplayStatus; text: (value: string) => string; headline: string;
  /** The condition and the cancel line of one saved plan, worded for what that plan is today. */
  condition: (option: DeskHistoryGoldOption) => string; invalidation: (option: DeskHistoryGoldOption) => string;
} {
  const {snapshot, context} = record, main = snapshot.goldPlan?.main;
  const answered = snapshot.headline.startsWith(GO_HEADLINE) && context.mode === 'live' || snapshot.headline.startsWith(GOLD_SKIP_BADGE);
  // Replay is practice even when both slots are held and there is no main plan to look at; missing data keeps its own words.
  const replayWithoutMain = !main && context.mode === 'replay' && snapshot.goldPlan !== undefined && snapshot.goldPlan.state !== 'data';
  const practice = (Boolean(main && isGoldPractice(main, context.mode)) || replayWithoutMain) && !answered;
  const optionPractice = (option: DeskHistoryGoldOption) => isGoldPractice(option, context.mode) || replayWithoutMain;
  const condition = (option: DeskHistoryGoldOption) => goldConditionShown(option.condition, optionPractice(option));
  const invalidation = (option: DeskHistoryGoldOption) => goldInvalidationShown(option, optionPractice(option));
  if (!practice) {
    // Only a plan that can be followed has a time; older rows never saved it and keep their words.
    const openedAt = main && !main.estimate && !isGoldPractice(main, context.mode) ? main.openedAt : undefined;
    return {practice, status: snapshot.status, text: value => goldExpiryText(value, openedAt), headline: snapshot.headline, condition, invalidation};
  }
  const headline = goldPracticeText(snapshot.headline);
  return {practice, status: 'PRACTICE', text: goldPracticeText, headline: headline.includes('ซ้อม') ? headline : 'ซ้อม · ' + headline, condition, invalidation};
}

const money = (value: number) => value.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});

/** True when a saved headline came from the card's answer, so "no new entry" wording under it would contradict it. */
export const goldHistoryAnswered = (headline: string) => headline.startsWith(GO_HEADLINE) || headline.startsWith(GOLD_SKIP_BADGE);

/** A new history row says what the card said at the press, including a follow entry the two plan slots do not list. */
export function alignGoldHistoryEntry(
  entry: {snapshot: DeskHistorySnapshot; basis: DeskHistoryBasis},
  plan: MagicEdge | undefined,
  at: {mode: 'live' | 'replay'; now: number; price?: number; lotSettings: GoldLotSettings},
): {snapshot: DeskHistorySnapshot; basis: DeskHistoryBasis} {
  // Replay is practice from end to end, and missing data already reads the same in both places.
  if (!plan || plan.state === 'data' || !Array.isArray(plan.options) || at.mode === 'replay') return entry;
  const real = evaluateMagicRealUse({plan, price: at.price, quoteStatus: 'live', marketOpen: true,
    mode: 'live', now: at.now, lotSettings: at.lotSettings});
  const answer = goldCardAnswer(real, at.now, 'live');
  const {snapshot} = entry;
  const main = plan.main;
  // With both slots occupied the saved reasons all say "no new entry"; a follow entry replaces them with its own facts.
  const rewrite = (headline: string, status: 'PASS' | 'WAIT' | undefined,
    facts?: {summary: string; next: string}) => ({...entry, snapshot: {
    ...snapshot,
    headline,
    ...(status ? {status, phase: status === 'PASS' ? 'confirmed' as const : 'setup' as const} : {}),
    ...(facts ? {shortReason: facts.summary, reason: facts.summary, nextStep: facts.next} : {}),
    focus: {...snapshot.focus, title: headline, ...(facts ? {note: facts.summary} : {})},
    chart: {...snapshot.chart, title: headline, ...(status ? {status} : {}), ...(facts ? {detail: facts.summary} : {})},
  }});
  if (answer.badge === GOLD_SKIP_BADGE) return rewrite(GOLD_SKIP_BADGE + ' · เงินไม่พอ lot ขั้นต่ำ', 'WAIT',
    main ? undefined : {next: 'ข้ามไม้นี้ · ไม่ต้องไล่ตาม', summary: answer.entries.filter(item => !item.expired)
      .map(item => item.slotLabel + ' · ' + item.lotNotice).join(' | ')});
  if (answer.tone === 'go') {
    const open = answer.entries.filter(item => !item.expired && item.lotState !== 'skip');
    const stops = [...open, ...real.newTrade.pendingOpenEntries].map(item => item.stop);
    if (stops.length) return rewrite(GO_HEADLINE + stops.map(money).join(' และ '), 'PASS',
      main ? undefined : {next: 'ตั้ง SL ตามนี้ · เลยเวลาตามแล้วไม่ไล่ราคา', summary: [
        ...open.map(item => item.slotLabel + ' ตามได้ถึง ' + item.untilThai + ' · SL ' + money(item.stop)),
        ...real.newTrade.pendingOpenEntries.map(item => item.slotLabel + ' เข้าเมื่อแท่ง 4 ชม. ถัดไปเปิด · SL ' + money(item.stop)),
      ].join(' | ')});
  }
  // The plan slot reads "enter", the card does not: the row must not stay green.
  if (main && !isGoldPractice(main, 'live') && main.status === 'ready')
    return rewrite(answer.badge + (answer.message ? ' · ' + answer.message : ''), 'WAIT');
  if (main && isGoldPractice(main, 'live'))
    return rewrite(answer.badge + ' · ' + goldPracticeText(snapshot.headline), undefined);
  return entry;
}
