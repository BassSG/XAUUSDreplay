/** Words only: how the card, the phone bar, the chart and the history show what magic-real-use decided. */
import type {DeskHistoryRecord, DeskHistorySnapshot, DeskHistoryBasis, DeskHistoryDisplayStatus, DeskHistoryGoldOption} from './desk-history';
import type {MagicEdge, MagicEdgePlanOption} from './magic-edge';
import {
  evaluateMagicRealUse,
  followWindowUntil,
  formatThaiShortDateTime,
  goldLegSideTag,
  goldLegStatusLabel,
  isGoldPractice,
  isGoldPracticeLeg,
  type GoldActionableEntry,
  type MagicRealUseQuoteStatus,
  type MagicRealUseView,
} from './magic-real-use.ts';

export type GoldCardTone = 'no' | 'wait' | 'go';
export type GoldCardEntry = GoldActionableEntry & {expired: boolean};
export type GoldCardAnswer = {badge: string; tone: GoldCardTone; message?: string; entries: GoldCardEntry[]};

export const GOLD_EXPIRED_TEXT = 'หมดเวลา ไม่ไล่ราคา';
/** The start of a history headline written from the card's own answer. Older records never had this form. */
const GO_HEADLINE = 'เข้า Buy ได้ · SL ';

/** Only a price the feed calls live may go into a ticket. */
export function goldQuote(quote: {price?: number; status?: MagicRealUseQuoteStatus} | undefined, lastClose?: number) {
  const live = quote?.status === 'live' && typeof quote.price === 'number' && Number.isFinite(quote.price);
  const status: MagicRealUseQuoteStatus = live ? 'live' : quote?.status === 'closed' ? 'closed' : 'stale';
  return {price: live ? quote!.price : lastClose, quoteStatus: status, marketOpen: status !== 'closed'};
}

/** The library's badge, made stricter where a green "buy" would mislead: a follow window that has passed, or a price that is not live. */
export function goldCardAnswer(real: MagicRealUseView, now: number, mode: 'live' | 'replay'): GoldCardAnswer {
  const decision = real.newTrade;
  const entries = decision.entries.map(entry => ({...entry, expired: now >= entry.until}));
  // The trade can only be taken when the next candle opens, so "enter" would be too early.
  const answer: GoldCardAnswer = {badge: decision.rule === 3 ? 'รอเปิด H4' : decision.badge, tone: decision.tone,
    message: decision.rule === 5 ? 'รอช่องว่าง' : decision.message, entries};
  if (mode === 'replay') return answer;
  const pending = decision.pendingOpenEntries.length;
  if (entries.length) {
    const open = entries.filter(entry => !entry.expired);
    if (!open.length && !pending) return {badge: GOLD_EXPIRED_TEXT, tone: 'wait', message: 'รอสัญญาณใหม่', entries};
    if (real.quoteBlockReason) return {...answer, badge: 'รอข้อมูลราคา', tone: 'wait', message: real.quoteBlockReason};
  }
  if (pending && !entries.some(entry => !entry.expired)) {
    return {...answer, badge: real.quoteBlockReason ? 'รอข้อมูลราคา' : 'รอเปิด H4', tone: 'wait',
      message: real.quoteBlockReason ?? 'แท่งถัดไปยังไม่เปิด'};
  }
  return answer;
}

/**
 * The folded phone bar has no ticket or list under it, so it carries the stop and the time itself, in short parts that
 * never break inside. Two filled slots show their own entry and latest stop; the details keep the reason.
 */
export function goldBarAnswer(answer: GoldCardAnswer, real: MagicRealUseView, plan: MagicEdge | undefined): {badge: string; parts: string[]} {
  const {rule, pendingOpenEntries} = real.newTrade;
  const asIs = {badge: answer.badge, parts: answer.message ? [answer.message] : []};
  const stops = (items: {stop: number}[]) => [...new Set(items.map(item => money(item.stop)))].join(' / ');
  const until = (entry: GoldCardEntry) => 'ถึง ' + entry.untilThai.replace(/ น\.$/, '');
  if (rule === 1) return asIs;
  const open = answer.entries.filter(entry => !entry.expired);
  if (open.length) {
    if (answer.tone !== 'go') return asIs;
    return {badge: answer.badge, parts: open.every(entry => entry.until === open[0].until)
      ? ['SL ' + stops(open), until(open[0])] : open.map(entry => 'SL ' + money(entry.stop) + ' ' + until(entry))};
  }
  if (pendingOpenEntries.length) return real.quoteBlockReason ? asIs : {badge: answer.badge, parts: ['เข้า Buy เมื่อแท่งถัดไปเปิด', 'SL≈ ' + stops(pendingOpenEntries)]};
  // The reason a slot is too close to its stop is in the details.
  const waiting = rule === 4 && answer.message
    ? {badge: answer.badge, parts: [answer.message.split(' · ')[0].replace(/^ให้(.+) ก่อน$/, '$1')]} : asIs;
  if (answer.entries.length || plan?.main) return waiting;
  // No plan to wait for: both slots are filled.
  const held = [
    ...real.heldPositions.map(item => ({side: 'Buy', entry: item.entry, stop: item.stop})),
    ...(plan?.systemPositions ?? []).filter(isGoldPracticeLeg)
      .map(item => ({side: item.side === 'short' ? 'Sell' : 'Buy', entry: item.entry, stop: item.stop})),
  ];
  if (!held.length) return waiting;
  if (held.length === 1) return {badge: held[0].side + ' เปิดแล้ว', parts: ['ที่ ' + money(held[0].entry), 'SL ล่าสุด ' + money(held[0].stop)]};
  const same = held.every(item => item.side === held[0].side);
  return {
    badge: same ? `${held[0].side} เปิดแล้ว ${held.length} ช่อง` : `เปิดแล้ว ${held.length} ช่อง`,
    parts: held.map(item => `${same ? 'ที่' : item.side} ${money(item.entry)} SL ${money(item.stop)}`),
  };
}

/** What a tab says about one plan: it may not claim more than the answer above it. */
export function goldTabLabel(option: MagicEdgePlanOption, answer: GoldCardAnswer | undefined, real: MagicRealUseView | undefined) {
  const side = goldLegSideTag(option);
  if (option.status === 'ready' && real?.mode === 'live' && real.quoteBlockReason) return {side, state: 'รอข้อมูลราคา'};
  if (isGoldPracticeLeg(option)) return {side, state: goldLegStatusLabel(option, option.status)};
  const entry = answer?.entries.find(item => item.slot === option.slot);
  const state = entry ? entry.expired ? 'หมดเวลา' : 'เข้าได้'
    : real?.newTrade.pendingOpenEntries.some(item => item.slot === option.slot) ? 'รอเปิดแท่ง'
    : real?.newTrade.tooCloseSlots.some(item => item.slot === option.slot) ? 'ชิด SL'
    : option.status === 'ready' && !real ? 'เข้าได้' : 'รอ';
  return {side, state};
}

/** Rows saved by earlier versions may still carry practice or money wording. It is taken off when they are shown. */
export const goldPlainText = (text: string) => text
  .replace(/ยังไม่มีไม้เงินจริง/g, 'ยังไม่เข้า Buy')
  .replace(/ ?· ?เงินไม่พอ lot ขั้นต่ำ/g, '')
  .replace(/ ?\(ไม้ซ้อม ไม่ใช้เงินจริง\)| ?\(ซ้อม\)/g, '')
  .replace(/(ไม้ซ้อม )?ไม่ใช้เงินจริง( · )?|^ซ้อม · /g, '')
  .replace(/รอซ้อม|ซ้อมรอ/g, 'รอ')
  .replace(/ซ้อมได้/g, 'เข้าได้')
  .replace(/ซ้อม (?=(Sell|Buy))/g, 'เข้า ')
  .replace(/^ซ้อม +/, '')
  .replace(/ไม้ซ้อม|ไม้จำลอง/g, 'แผน')
  // The size of a trade is the user's own decision.
  .replace(/ ?\(\d+(?:\.\d+)?R\)/g, '');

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

/** Only a plan with a ticket has a follow window, so only its expiry wording is brought up to date. */
export function goldInvalidationShown(option: {invalidation: string; openedAt?: number; estimate?: boolean}, noTicket: boolean): string {
  return noTicket || option.estimate ? option.invalidation : goldExpiryText(option.invalidation, option.openedAt);
}

/** How one saved press is shown today. The stored record stays as it was. */
export function goldHistoryDisplay(record: DeskHistoryRecord): {
  status: DeskHistoryDisplayStatus; text: (value: string) => string; headline: string;
  /** The condition and the cancel line of one saved plan. */
  condition: (option: DeskHistoryGoldOption) => string; invalidation: (option: DeskHistoryGoldOption) => string;
} {
  const {snapshot, context} = record, main = snapshot.goldPlan?.main;
  // Only a plan that can be followed has a time; older rows never saved it and keep their words.
  const openedAt = main && !main.estimate && !isGoldPractice(main, context.mode) ? main.openedAt : undefined;
  return {
    status: snapshot.status,
    text: value => goldPlainText(goldExpiryText(value, openedAt)),
    headline: goldPlainText(snapshot.headline),
    condition: option => goldPlainText(option.condition),
    invalidation: option => goldInvalidationShown(option, isGoldPractice(option, context.mode)),
  };
}

const money = (value: number) => value.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});

/** True when a saved headline came from the card's answer, so "no new entry" wording under it would contradict it. */
export const goldHistoryAnswered = (headline: string) => headline.startsWith(GO_HEADLINE);

/** A new history row says what the card said at the press, including a follow entry the two plan slots do not list. */
export function alignGoldHistoryEntry(
  entry: {snapshot: DeskHistorySnapshot; basis: DeskHistoryBasis},
  plan: MagicEdge | undefined,
  at: {mode: 'live' | 'replay'; now: number; price?: number},
): {snapshot: DeskHistorySnapshot; basis: DeskHistoryBasis} {
  // Replay has nothing to follow, and missing data already reads the same in both places.
  if (!plan || plan.state === 'data' || !Array.isArray(plan.options) || at.mode === 'replay') return entry;
  const real = evaluateMagicRealUse({plan, price: at.price, quoteStatus: 'live', marketOpen: true, mode: 'live', now: at.now});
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
  if (answer.tone === 'go') {
    const open = answer.entries.filter(item => !item.expired);
    const stops = [...open, ...real.newTrade.pendingOpenEntries].map(item => item.stop);
    if (stops.length) return rewrite(GO_HEADLINE + stops.map(money).join(' และ '), 'PASS',
      main ? undefined : {next: 'ตั้ง SL ตามนี้ · เลยเวลาตามแล้วไม่ไล่ราคา', summary: [
        ...open.map(item => item.slotLabel + ' ตามได้ถึง ' + item.untilThai + ' · SL ' + money(item.stop)),
        ...real.newTrade.pendingOpenEntries.map(item => item.slotLabel + ' เข้าเมื่อแท่ง 4 ชม. ถัดไปเปิด · SL ' + money(item.stop)),
      ].join(' | ')});
  }
  // The plan slot reads "enter", the card does not: the row must not stay green. Sell and the reversal Buy keep their own words.
  if (main && !isGoldPracticeLeg(main) && main.status === 'ready')
    return rewrite(answer.badge + (answer.message ? ' · ' + answer.message : ''), 'WAIT');
  return entry;
}
