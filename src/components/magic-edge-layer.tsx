import {useId, type CSSProperties} from 'react';
import {Check, ChevronDown, ChevronUp, Circle, Clock, Eye, EyeOff, Layers, Loader2, Pin, Sparkles, TriangleAlert, X} from 'lucide-react';
import {GOLD_DUAL, magicEdgeOpenFallbackNote, type MagicEdge, type MagicEdgePlanOption} from '../lib/magic-edge';
import {goldBarAnswer, goldCardAnswer, goldInvalidationShown, goldPlainText, goldQuote, goldTabLabel, type GoldCardAnswer} from '../lib/gold-card-display';
import {
  evaluateMagicRealUse,
  isGoldPracticeLeg,
  goldLegSideTag,
  type MagicRealUseQuoteStatus,
  type MagicRealUseView,
} from '../lib/magic-real-use';
import {formatDualCodexOpinion, isDualCodexOpinion} from '../lib/codex-helper';
import {type MagicChartProps} from './magic-layer';
import {MagicScene, useOverlay} from './magic-scene';
import {goldScene, layoutScene, type Frame, type Scene} from '../lib/magic-chart-layout';
import {magicEdgeWhen, type MagicWhen} from '../lib/magic-when';
import {visibleCodexAnswer} from '../lib/use-codex-opinion';
import {CodexAnswerView, CodexPairAgain, CodexProblem, CodexUnrevoked, CodexUnsaved, CodexWaiting, codexAnalyzedLabel, codexSettlingText, codexWaitingText} from './magic-codex';
import {GoldHeld, GoldLegStats, GoldSystemPositions, GoldTickets} from './magic-gold-card';
import './magic.css';

/** A price the plan does not have is a dash: the status line and the card never throw or print NaN. */
export const magicEdgePrice = (value?: number) => typeof value === 'number' && Number.isFinite(value)
  ? value.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2}) : '—';

export function magicEdgeStatus(
  plan: MagicEdge,
  time: (at: number) => string,
  choice?: 'main' | 'alt',
): {badge: string; tone: 'no' | 'wait' | 'go'; text: string} {
  const p = magicEdgePrice;
  if (plan.state === 'data') return {badge: 'รอข้อมูลราคา', tone: 'no', text: (plan.reason ?? 'ข้อมูลไม่พอ') + ' · ยังไม่ตัดสิน'};
  if (Array.isArray(plan.options)) {
    const option = choice === 'alt' ? plan.alt ?? plan.main : plan.main;
    if (!option) {
      return {
        badge: 'ยังไม่เปิดไม้ใหม่',
        tone: 'no',
        text: 'รอช่องว่าง',
      };
    }
    const side = goldLegSideTag(option);
    if (option.status === 'ready') {
      return {
        badge: `เข้า ${side} ได้`,
        tone: 'go',
        text: option.validUntil
          ? `ใกล้ ${p(option.entry)} ถึง ${time(option.validUntil)}`
          : 'เข้าเมื่อแท่ง 4 ชม. ถัดไปเปิด',
      };
    }
    if (option.status === 'open') {
      return {
        badge: 'แผนที่ระบบเปิดแล้ว',
        tone: 'no',
        text: `${side} เปิดที่ ${p(option.entry)}`,
      };
    }
    const dirWord = option.triggerDir === 'below' ? 'ใต้' : 'เหนือ';
    return {
      badge: `รอ ${side}`,
      tone: 'wait',
      text: `H4 ปิด${dirWord} ${p(option.trigger ?? option.entry)}`,
    };
  }
  // Legacy fallback for minimal mock plans in existing unit tests.
  const {levels} = plan;
  switch (plan.state) {
    case 'off': return {badge: 'No trade', tone: 'no', text: 'D1 ยังไม่เป็นขาขึ้น'};
    case 'wait': return {badge: 'รอ', tone: 'wait', text: 'H4 ปิดเหนือ ' + p(plan.trigger)};
    case 'skip': return {badge: 'No trade', tone: 'no', text: 'แท่งใหม่เปิดชิด SL ข้ามไม้นี้'};
    case 'go': return {badge: 'Buy ได้', tone: 'go', text: plan.validUntil ? 'ใกล้ ' + p(levels?.entry) + ' ถึง ' + time(plan.validUntil)
      : 'ยืนยันแล้ว เข้าเมื่อ H4 ถัดไปเปิด'};
    case 'open': return {badge: 'ถืออยู่', tone: 'go', text: 'เข้า ' + p(levels?.entry) + ' แล้ว · ไม่ไล่ราคา'};
    default: return {badge: 'จบไม้', tone: plan.result === 'target' ? 'go' : 'no', text: (plan.result === 'target' ? 'ถึง TP แล้ว' : 'ชน SL แล้ว') + ' · รอสัญญาณใหม่'};
  }
}

type EdgeQuote = {price?: number; status?: MagicRealUseQuoteStatus};

/** The card, the phone bar and the chart all start from this reading of the plan. */
function goldRealUse(view: {phase: string; mode: 'live' | 'replay'}, plan: MagicEdge | undefined, quote: EdgeQuote | undefined,
  price: number | undefined, now: number): MagicRealUseView | undefined {
  // Nothing loaded yet, or a bare plan without options: there is nothing to decide from.
  if (!plan && view.phase !== 'ready') return undefined;
  if (plan && plan.state !== 'data' && !Array.isArray(plan.options)) return undefined;
  return evaluateMagicRealUse({plan, ...goldQuote(quote, price), mode: view.mode, now});
}

/**
 * The trend Buy reading answers for the card, except while the chosen plan is a Sell or a reversal Buy with no
 * trend Buy to act on: then the plan speaks for itself ("รอ Sell").
 */
function goldSpeaks(real: MagicRealUseView | undefined, option: MagicEdgePlanOption | undefined) {
  if (!real) return false;
  if (real.newTrade.rule === 1 || real.newTrade.entries.length || real.newTrade.pendingOpenEntries.length) return true;
  return !(option && isGoldPracticeLeg(option));
}

function otherLegBlock(option: MagicEdgePlanOption | undefined, real: MagicRealUseView | undefined, now: number) {
  if (!option || !isGoldPracticeLeg(option) || option.status !== 'ready') return undefined;
  if (option.validUntil !== undefined && now >= option.validUntil) return 'หมดเวลา';
  if (option.estimate) return 'รอเปิด H4';
  if (real?.mode === 'live' && real.quoteBlockReason) return 'รอข้อมูลราคา';
  return undefined;
}

/** The chart label says what the card says. Only a go answer keeps the word "enter" on its line. */
function cardScene(scene: Scene, answer: GoldCardAnswer, real: MagicRealUseView, option?: MagicEdgePlanOption): Scene {
  // A waiting plan already says which close to wait for and how far it is.
  if (real.newTrade.rule === 4 && option?.status === 'wait' && real.mode === 'live') return scene;
  const stops = [...answer.entries.filter(entry => !entry.expired).map(entry => entry.stop),
    ...real.newTrade.pendingOpenEntries.map(item => item.stop)];
  const go = answer.tone === 'go';
  return {...scene,
    status: {...scene.status,
      tone: go ? 'go' : answer.tone === 'wait' ? 'wait' : 'muted',
      title: [answer.badge, answer.badge],
      detail: go && stops.length ? ['SL ' + stops.map(magicEdgePrice).join(' และ ')]
        // An empty list leaves the label with no size of its own and it stretches across the chart.
        : [...(answer.message ? [answer.message] : []), 'ดูคำตอบบนการ์ด'],
    },
    levels: go ? scene.levels
      : scene.levels.map(level => ({...level, labels: level.labels.map(label => label.replace(/^เข้า /, ''))})),
  };
}

export function MagicEdgeMarks({magic, pinned, width, height, leftInset, rightInset, narrow, lastX, last, price, axisPrice, barWidth, time, yAt}: {
  magic: MagicChartProps; pinned: boolean; width: number; height: number; leftInset: number; rightInset: number; narrow: boolean;
  lastX: number | null; last?: Frame['last']; price: number; axisPrice?: number; barWidth: number; time: (at: number) => string; yAt: (price: number) => number | null;
}) {
  const {view, plan} = magic.plan.edge, sweep = Math.max(120, width * .24);
  const choice = view?.choice ?? 'main';
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '') + 'edge-scan';
  const [ref, overlay] = useOverlay();
  const real = view && goldRealUse(view, plan, magic.plan.edge.quote, price, magic.plan.now);
  const option = choice === 'alt' ? plan?.alt ?? plan?.main : plan?.main;
  const planScene = plan && goldScene(
    plan,
    price,
    magicEdgeStatus(plan, time, choice).text,
    pinned,
    magicEdgePrice,
    // The time of the next chance is on the card or the phone bar, so the chart label does not repeat it.
    undefined,
    choice,
  );
  const blocked = otherLegBlock(option, real, magic.plan.now);
  const scene = planScene && blocked
    ? {...planScene, levels: [], boxes: [], route: [], status: {tone: 'wait' as const, title: [blocked], detail: []}}
    : planScene && real && real.newTrade.rule !== 1 && goldSpeaks(real, option)
    ? cardScene(planScene, goldCardAnswer(real, magic.plan.now, view!.mode), real, option)
    : planScene;
  const layout = scene && layoutScene(scene, {width, height, leftInset, rightInset, narrow, statusHidden: narrow, lastX, last, price, barWidth, yAt, ...overlay});
  return <svg ref={ref} className="magic-overlay" key={view!.id} width={width} height={height} aria-hidden="true" data-magic-edge={plan?.state ?? 'loading'} data-narrow={narrow || undefined} data-last-x={lastX ?? undefined} data-last-high={last ? yAt(last.high) ?? undefined : undefined}
    data-last-low={last ? yAt(last.low) ?? undefined : undefined} data-axis-y={yAt(axisPrice ?? price) ?? undefined} data-bar-width={barWidth}>
    <defs><linearGradient id={id}><stop offset="0" stopColor="#f3d082" stopOpacity="0"/>
      <stop offset=".85" stopColor="#f3d082" stopOpacity=".2"/><stop offset="1" stopColor="#ffe9b0" stopOpacity=".75"/></linearGradient></defs>
    {view!.phase === 'loading' && <rect className="magic-scan" width={sweep} height={height} fill={'url(#' + id + ')'}
      style={{'--scan-end': width + 'px', '--scan-size': -sweep + 'px'} as CSSProperties}/>}
    {scene && layout && <g className="magic-plan-marks" key={choice}><MagicScene scene={scene} layout={layout} width={width} height={height} narrow={narrow}/></g>}
  </svg>;
}

/** The answer to "when do I get in?", right under the state of the plan. */
function MagicWhenBlock({when}: {when: MagicWhen}) {
  return <section className="magic-when" aria-label="ได้เข้าตอนไหน">
    <b>{when.title.startsWith('เร็วสุด') ? 'เข้าได้' + when.title : when.title}</b>
    {when.note && <p>{when.note}</p>}
    {when.steps.length > 0 && <ol>{when.steps.map(step => <li key={step.key}>
      <i aria-hidden="true">{step.n ?? <Clock size={12}/>}</i><span>{step.text}<small>{step.note}</small></span></li>)}</ol>}
    {/* With one close to wait for, the state line above already says what to do after it. */}
    {when.steps.length > 0 && when.then && <p className="magic-when-then">{when.then}</p>}
  </section>;
}

/** Entry, stop and the way out. A trailing stop has no target, so none is made up. */
function MagicEdgeLevels({levels}: {levels: Pick<MagicEdgePlanOption, 'entry' | 'stop' | 'exit' | 'estimate'>}) {
  const about = levels.estimate ? '≈' : '', p = magicEdgePrice;
  return <dl className="magic-levels magic-edge-levels" data-estimate={levels.estimate || undefined}>
    <div data-kind="entry"><dt>เข้า{about}</dt><dd>{p(levels.entry)}</dd></div>
    <div data-kind="stop"><dt>SL{about}</dt><dd>{p(levels.stop)}</dd></div>
    {levels.exit.kind === 'tp'
      ? <div data-kind="target"><dt>ออกที่เป้า{about}</dt><dd>{p(levels.exit.target)}</dd></div>
      : <div data-kind="target"><dt>ออก (ไม่มีเป้า)</dt><dd>เลื่อน SL ตาม</dd></div>}
  </dl>;
}

export function MagicEdgeCard({magic, pinned, narrow, time, price, style, inFlow}: {
  magic: MagicChartProps; pinned: boolean; narrow: boolean; time: (at: number) => string; price?: number; style: CSSProperties; inFlow?: boolean;
}) {
  const {edge} = magic.plan, view = edge.view!, {plan} = edge, p = magicEdgePrice;
  const choice = view.choice ?? 'main';
  const main = plan?.main, alt = plan?.alt;
  const active = choice === 'alt' ? alt ?? main : main;
  const status = plan && magicEdgeStatus(plan, time, choice);
  const when = plan && magicEdgeWhen(plan, price, magic.plan.now, time, p, choice);
  const now = magic.plan.now;
  const real = goldRealUse(view, plan, edge.quote, price, now);
  const answerForCard = real && goldSpeaks(real, active) ? goldCardAnswer(real, now, view.mode) : undefined;
  const gold = !active && plan?.systemPositions?.length && real && answerForCard?.tone !== 'go'
    && !real.newTrade.entries.length && !real.newTrade.pendingOpenEntries.length
    ? {...answerForCard, badge: 'ยังไม่เปิดไม้ใหม่', tone: 'no' as const, message: 'รอช่องว่าง', entries: []}
    : answerForCard;
  const reason = real?.newTrade.rule === 1 ? plan?.reason ?? 'กำลังลองใหม่' : undefined;
  const optionBlocked = otherLegBlock(active, real, now);
  const bar = gold && real && !reason ? goldBarAnswer(gold, real, plan) : undefined;
  // With both slots filled the open card has no plan to show either, so it gives the same entries and stops.
  const filled = bar && plan && !plan.main && !gold?.entries.length && !real?.newTrade.pendingOpenEntries.length ? bar : undefined;
  const message = filled ? filled.parts.map((part, index) => <span key={index}>{part}</span>) : gold?.message;
  const state = gold ? <div className="magic-where magic-edge-state" role="status" data-tone={gold.tone}>
    <b>{reason ? 'รอข้อมูลราคา' : filled?.badge ?? gold.badge}</b>{message && <span>{message}{reason && ' · ' + reason}</span>}</div>
    : status || view.phase === 'ready' ? <div className="magic-where magic-edge-state" role="status" data-tone={optionBlocked ? 'wait' : status?.tone ?? 'no'}>
      <b>{optionBlocked ?? status?.badge ?? 'รอข้อมูลราคา'}</b>
      {!optionBlocked && <span>{status?.text ?? 'กำลังโหลด H4/D1'}</span>}</div>
      : <p className="magic-card-status" role="status"><Loader2 className="magic-edge-spin" size={15} aria-hidden="true"/>กำลังอ่าน H4 และ D1…</p>;
  const close = <button type="button" className="magic-dock-tool" aria-label="ปิดแผน" title="ปิดแผน" onClick={edge.close}><X size={17}/></button>;
  const {codex} = edge, asked = plan && plan.state !== 'data' ? codex.state : undefined;
  // A pairing form that was asked for must be visible even on a small screen. After a first press it is only a row at the end.
  const pairing = asked?.phase === 'pair' && Boolean(asked.opened);
  const collapsed = view.collapsed && !pairing;
  const answer = visibleCodexAnswer(asked);
  const isDualPlan = Array.isArray(plan?.options);
  const outdatedAnswer = Boolean(answer && isDualPlan && !isDualCodexOpinion(answer.value));
  const renderedAnswer = answer && !outdatedAnswer
    ? (isDualCodexOpinion(answer.value) ? formatDualCodexOpinion(answer.value, plan) : answer.value)
    : undefined;
  const analyzed = answer && renderedAnswer ? codexAnalyzedLabel(answer.answeredAt, view.mode) : undefined;
  const outdatedNotice = 'ตัวช่วย Codex บน VPS ยังเป็นรุ่นเก่า ต้องอัปเดตตัวช่วยก่อนใช้คำอธิบายแบบใหม่ · แผนจากกฎยังแสดงและใช้งานได้ตามปกติ';
  const unrevoked = <CodexUnrevoked message={magic.plan.revokeNote} onClose={() => magic.plan.noteRevoke()}/>;
  const choose = (next: 'main' | 'alt') => edge.choose?.(next);

  const showLevels = active ?? (!Array.isArray(plan?.options) && plan?.levels ? {
    entry: plan.levels.entry,
    stop: plan.levels.stop,
    exit: plan.levels.target !== undefined
      ? {kind: 'tp' as const, rr: GOLD_DUAL.sellReward, target: plan.levels.target}
      : {kind: 'trail' as const, trailAtr: plan.levels.trailAtr ?? GOLD_DUAL.trailAtr},
    estimate: Boolean(plan.estimate),
    riskR: GOLD_DUAL.bullSlotRisk,
    side: 'long' as const,
    invalidation: '',
    sellNote: undefined,
  } : undefined);

  // Sell and the reversal Buy have no ticket; their own prices and "when" stay on the card.
  const otherLeg = Boolean(active && isGoldPracticeLeg(active));
  const ticketed = Boolean(active && real && (real.newTrade.entries.some(entry => entry.slot === active.slot)
    || real.newTrade.pendingOpenEntries.some(item => item.slot === active.slot)));
  // With the trend Buy reading, the chosen plan's prices are only repeated while it is still waiting for its close.
  const levels = real?.newTrade.rule === 1 || optionBlocked ? undefined : !real || otherLeg ? showLevels : active && !ticketed && active.status === 'wait' ? active : undefined;
  const showWhen = !optionBlocked && (!real || otherLeg || real.newTrade.rule === 4 || real.newTrade.rule === 5);
  const tickets = real && gold && <GoldTickets answer={gold} real={real} now={now} mode={view.mode}/>;
  const held = real && <GoldHeld real={real}/>;
  const tab = (item: MagicEdgePlanOption) => goldTabLabel(item, real && goldCardAnswer(real, now, view.mode), real);

  if (narrow && collapsed) {
    return <section ref={magic.plan.reveal} className="magic-dock magic-edge-dock magic-gold-compact" aria-label="แผนวิเศษทอง"
      data-codex-phase={asked?.phase} style={{left: style.left, bottom: style.bottom, width: style.width}}>
      {bar && gold ? <div className="magic-where magic-edge-state" role="status" data-tone={gold.tone}>
        <b>{bar.badge}</b>{bar.parts.map((part, index) => <span key={index}>{part}</span>)}</div> : state}
      {view.phase === 'ready' && <button type="button" className="magic-dock-tool" aria-label="ดูรายละเอียดแผน" title="ดูรายละเอียดแผน"
        aria-expanded={false} onClick={edge.toggleCollapsed}><ChevronUp size={18}/></button>}
      {close}
    </section>;
  }

  const regimeText = plan && plan.state !== 'data' && plan.regime
    ? plan.regime === 'bull' ? `D1 ขาขึ้น (ปิด ${p(plan.d1Close)} > EMA50 ${p(plan.d1Ema50)})`
      : plan.regime === 'bear-confirmed' ? `D1 ขาลงยืนยัน (ปิด ${p(plan.d1Close)} < EMA50 ${p(plan.d1Ema50)} และ EMA20 ${p(plan.d1Ema20)} < EMA50)`
      : `D1 พักฐาน (ปิด ${p(plan.d1Close)} ≤ EMA50 ${p(plan.d1Ema50)} · ยังไม่ยืนยันขาลง)`
    : undefined;
  const checks = plan && plan.state !== 'data' && (Array.isArray(plan.options) ? (active ? [
    {ok: plan.trendUp || plan.bearConfirmed, text: regimeText ?? 'D1 EMA50', need: !plan.trendUp && !plan.bearConfirmed ? 'ขาลง Sell รอ D1 EMA20 < EMA50' : undefined},
    {ok: active.status !== 'wait', text: goldPlainText(active.condition), need: active.status === 'wait' ? 'ไส้เทียนแตะยังไม่นับ ต้องรอแท่ง H4 ปิดยืนยัน' : undefined},
  ] : [
    {ok: plan.trendUp || plan.bearConfirmed, text: regimeText ?? 'D1 EMA50'},
    // With a follow entry on the card, "wait for a slot to close" would say the opposite of the answer.
    ...(gold?.entries.length || real?.newTrade.pendingOpenEntries.length ? []
      : [{ok: false, text: 'ทั้งสองช่องมีแผนของระบบเปิดอยู่', need: 'รอช่องว่างก่อนมีแผนใหม่'}]),
  ]) : [
    {ok: plan.trendUp, text: 'D1 ขาขึ้น', need: plan.trendAbove && 'รอ D1 ปิดเหนือ ' + p(plan.trendAbove)},
    {ok: ['go', 'skip', 'open', 'done'].includes(plan.state), text: 'H4 ปิดเหนือ ' + p(plan.trigger), need: 'ไส้เทียนแตะยังไม่นับ ต้องปิดแท่ง'},
  ]);
  const canPin = Boolean(edge.group);
  const zones = <button type="button" title="แผนโซนแบบเดิม · แบคเทสทองยังขาดทุน" disabled={codex.busy} onClick={() => { edge.preferZones(); magic.onRun(); }}><Layers size={15}/>ดูโซนเดิม</button>;
  const extraOption = plan?.options && plan.options.length > 2 ? plan.options[2] : undefined;
  const openFallbackNote = plan && plan.state !== 'data' ? magicEdgeOpenFallbackNote(plan.openFallback) : undefined;
  const choiceOption = renderedAnswer?.choice ? plan?.options?.find(opt => opt.id === renderedAnswer.choice) : undefined;
  const choiceLabel = renderedAnswer?.choice === null ? 'ยังไม่เลือกแผนเข้าใหม่' : choiceOption?.label;
  // An AI "play" must not stand out as a green go-ahead where the card does not say go.
  const playAs = (gold ? gold.tone !== 'go' : optionBlocked || active?.status !== 'ready') ? 'blocked' as const : undefined;

  return <section ref={magic.plan.reveal} className="magic-card" data-gold-details-panel={inFlow || undefined} aria-label="แผนวิเศษทอง" data-narrow={narrow || undefined} data-collapsed={collapsed || undefined} data-side={active?.side} style={style}>
    <header className="magic-card-head">
      <span className="magic-card-title"><Sparkles size={15} aria-hidden="true"/><b>แผนวิเศษ</b><small title="ทุกกรอบเวลาใช้แผนเดียวกัน">H4 + D1</small></span>
      <div className="magic-card-tools">
        {plan && <button type="button" aria-label={view.hidden ? 'แสดงแผนบนกราฟ' : 'ซ่อนแผนบนกราฟ'} title={view.hidden ? 'แสดงแผนบนกราฟ' : 'ซ่อนแผนบนกราฟ'}
          aria-pressed={view.hidden} onClick={edge.toggleHidden}>{view.hidden ? <EyeOff size={16}/> : <Eye size={16}/>}</button>}
        {/* A pairing form that was asked for stays open whatever this says, so there is nothing to collapse. */}
        {!pairing && <button type="button" aria-label={collapsed ? 'ขยายแผน' : 'ย่อแผน'} title={collapsed ? 'ขยายแผน' : 'ย่อแผน'}
          aria-expanded={!collapsed} onClick={edge.toggleCollapsed}>{collapsed !== narrow ? <ChevronDown size={17}/> : <ChevronUp size={17}/>}</button>}
        <button type="button" aria-label="ปิดแผน" title="ปิดแผน" onClick={edge.close}><X size={16}/></button>
      </div>
    </header>
    {state}
    {!collapsed && tickets}
    {plan && !collapsed && levels && <>
      <MagicEdgeLevels levels={levels}/>
      {active?.estimate && <p className="magic-risk">≈ ราคาประมาณ</p>}
    </>}
    {showWhen && when?.short && collapsed && <p className="magic-card-status">{when.short}</p>}
    {asked && asked.phase !== 'pair' && <CodexUnsaved/>}
    {unrevoked}
    {asked && asked.phase !== 'pair' && collapsed && (asked.phase === 'failed' || outdatedAnswer
      // A dropped connection must not leave the collapsed card without a way on.
      ? <div className="magic-card-retry"><p className="magic-card-status" role="status">{outdatedAnswer ? outdatedNotice : asked.error}</p>
        <button type="button" onClick={codex.ask}>ลองใหม่</button><CodexPairAgain onPairMode={codex.openPair}/></div>
      : renderedAnswer && codex.stale
        ? <div className="magic-card-retry"><p className="magic-card-status" role="status"><span>{'คำตอบเก่า · ' + renderedAnswer.headline}</span>{analyzed && <small className="magic-codex-time">{analyzed}</small>}</p>
          <button type="button" onClick={codex.ask}>ถามใหม่</button></div>
        : <p className="magic-card-status" role="status">{asked.phase === 'asking' ? codexWaitingText
          : renderedAnswer ? <><span>{'Codex · ' + renderedAnswer.headline}</span>{analyzed && <small className="magic-codex-time">{analyzed}</small>}</> : asked.error}</p>)}
    {!asked && edge.settling && <p className="magic-card-status" role="status">{codexSettlingText}</p>}
    {plan && !collapsed && <>
      <details className="magic-more" open={narrow || undefined}>
        <summary>รายละเอียด เงื่อนไข และผลย้อนหลัง</summary>
        <GoldSystemPositions positions={plan.state !== 'data' ? plan.systemPositions : undefined}/>
        {held}
        {main && alt && <div className="magic-tabs" role="group" aria-label="เลือกแผนทอง">
          {([['main', 'หลัก', main], ['alt', 'สำรอง', alt]] as const).map(([key, name, item]) => {
            const label = tab(item);
            return <button key={key} type="button" aria-pressed={choice === key} data-side={item.side} onClick={() => choose(key)}>
              {name}<b>{label.side}</b><small>{label.state}</small></button>;
          })}
        </div>}
        {showWhen && when && <MagicWhenBlock when={when}/>}
        {asked?.phase === 'asking' && <CodexWaiting/>}
        {answer && renderedAnswer && <CodexAnswerView headline={renderedAnswer.headline} summary={renderedAnswer.summary} reasons={renderedAnswer.reasons} stance={renderedAnswer.stance} choiceLabel={choiceLabel} watchTitle="จุดที่ต้องดู" watch={renderedAnswer.watch}
          caution={renderedAnswer.caution} model={answer.model} seconds={answer.seconds} requestId={answer.requestId} answeredAt={answer.answeredAt} mode={view.mode} stale={codex.stale} onAsk={codex.ask} onUnpaired={codex.openPair} onUnrevoked={magic.plan.noteRevoke} playAs={playAs}/>}
        {(asked?.phase === 'failed' || outdatedAnswer) && <CodexProblem pair={false} message={outdatedAnswer ? outdatedNotice : asked?.error} requestId={asked?.requestId} onAsk={codex.ask} onPairMode={codex.openPair}/>}
        {openFallbackNote && <p className="magic-rule-note" data-open-fallback={plan.openFallback}>{openFallbackNote}</p>}
        {active && <div className="magic-brief">
          <p><span><b>รูปแบบ:</b> {active.label}</span></p>
          <p><span><b>ยกเลิกแผนถ้า:</b> {goldInvalidationShown(active, otherLeg || view.mode === 'replay')}</span></p>
          <p><span>{active.exit.kind === 'tp'
            ? `เป้าได้ ${active.exit.rr} เท่าของที่เสี่ยง`
            : `เลื่อน SL ตาม: เมื่อแท่ง 4 ชม. ปิด SL ขยับตามราคา ห่าง ${active.exit.trailAtr} เท่าของช่วงแกว่งเฉลี่ยต่อแท่ง (ATR)`}</span></p>
          {extraOption && <small>อีกช่องในโหมดนี้: {extraOption.label} · รอปิด{extraOption.triggerDir === 'below' ? 'ใต้' : 'เหนือ'} {p(extraOption.trigger ?? extraOption.entry)}</small>}
        </div>}
        {checks && <ul className="magic-edge-checks">{checks.map(check => <li key={check.text} data-ok={check.ok || undefined}>
          {check.ok ? <Check size={15} aria-label="ผ่าน"/> : <Circle size={13} aria-label="ยังไม่ผ่าน"/>}
          <span>{check.text}{!check.ok && check.need && <small>{check.need}</small>}</span></li>)}</ul>}
        <GoldLegStats/>
        {asked && <p className="magic-rule-note">เข้า/SL/เป้า มาจากกฎที่ทดสอบไว้ Codex เปลี่ยนราคาไม่ได้</p>}
      </details>
      {asked?.phase === 'pair' && <CodexProblem pair fold={{opened: pairing}} message={asked.error} onAsk={codex.ask}/>}
      <footer className="magic-actions magic-edge-actions" data-pairing={asked?.phase === 'pair' || undefined}>
        {canPin && <button type="button" className="magic-pin" disabled={pinned} onClick={magic.onPin}>{pinned ? <Check size={15}/> : <Pin size={15}/>}{pinned ? 'ตรึงแล้ว' : 'ตรึง'}</button>}
        {zones}
      </footer>
    </>}
    {!plan && view.phase === 'ready' && !collapsed && <footer className="magic-actions magic-edge-actions">{zones}</footer>}
  </section>;
}
