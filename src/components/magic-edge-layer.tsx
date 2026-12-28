import {useId, type CSSProperties} from 'react';
import {ArrowDown, ArrowUp, Check, ChevronDown, ChevronUp, Circle, Clock, Eye, EyeOff, Layers, Loader2, Pin, Sparkles, TriangleAlert, X} from 'lucide-react';
import {GOLD_DUAL, magicEdgeRecord, type MagicEdge, type MagicEdgePlanOption} from '../lib/magic-edge';
import {formatDualCodexOpinion, isDualCodexOpinion} from '../lib/codex-helper';
import {type MagicChartProps} from './magic-layer';
import {MagicScene, useOverlay} from './magic-scene';
import {goldScene, layoutScene, type Frame} from '../lib/magic-chart-layout';
import {magicEdgeWhen, type MagicWhen} from '../lib/magic-when';
import {visibleCodexAnswer} from '../lib/use-codex-opinion';
import {CodexAnswerView, CodexPairAgain, CodexProblem, CodexUnrevoked, CodexUnsaved, CodexWaiting, codexAnalyzedLabel, codexSettlingText, codexWaitingText} from './magic-codex';
import './magic.css';

/** A price the plan does not have is a dash: the status line and the card never throw or print NaN. */
export const magicEdgePrice = (value?: number) => typeof value === 'number' && Number.isFinite(value)
  ? value.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2}) : '—';

/** Risk as a share of one unit, the money one is ready to lose on a trade. The card explains the unit once. */
const riskText = (riskR: number) => (riskR === .25 ? '¼' : riskR === .5 ? '½' : String(riskR)) + ' หน่วย';
const sideText = (side: MagicEdgePlanOption['side']) => side === 'long' ? 'Buy' : 'Sell';

export function magicEdgeStatus(
  plan: MagicEdge,
  time: (at: number) => string,
  choice?: 'main' | 'alt',
): {badge: string; tone: 'no' | 'wait' | 'go'; text: string} {
  const p = magicEdgePrice;
  if (plan.state === 'data') return {badge: 'พัก', tone: 'no', text: (plan.reason ?? 'ข้อมูลไม่พอ') + ' · ยังไม่ตัดสิน'};
  if (Array.isArray(plan.options)) {
    const option = choice === 'alt' ? plan.alt ?? plan.main : plan.main;
    if (!option) {
      return {
        badge: 'ยังไม่เปิดไม้ใหม่',
        tone: 'no',
        text: plan.nextPlanCondition ?? 'ทั้ง 2 ช่องมีไม้จำลองของระบบเปิดอยู่ · รอปิดอย่างน้อย 1 ช่องก่อนมีแผนใหม่',
      };
    }
    const side = sideText(option.side);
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
        badge: 'ไม้จำลองระบบ',
        tone: 'no',
        text: `${side} เปิดที่ ${p(option.entry)} · ไม่ใช่ไม้ที่คุณถือ`,
      };
    }
    const dirWord = option.triggerDir === 'below' ? 'ใต้' : 'เหนือ';
    return {
      badge: `รอ ${side}`,
      tone: 'wait',
      text: `ให้แท่ง 4 ชม. ปิด${dirWord} ${p(option.trigger ?? option.entry)} ก่อน`,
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

export function MagicEdgeMarks({magic, pinned, width, height, leftInset, rightInset, narrow, lastX, last, price, barWidth, time, yAt}: {
  magic: MagicChartProps; pinned: boolean; width: number; height: number; leftInset: number; rightInset: number; narrow: boolean;
  lastX: number | null; last?: Frame['last']; price: number; barWidth: number; time: (at: number) => string; yAt: (price: number) => number | null;
}) {
  const {view, plan} = magic.plan.edge, sweep = Math.max(120, width * .24);
  const choice = view?.choice ?? 'main';
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '') + 'edge-scan';
  const [ref, overlay] = useOverlay();
  const scene = plan && goldScene(
    plan,
    price,
    magicEdgeStatus(plan, time, choice).text,
    pinned,
    magicEdgePrice,
    // The time of the next chance is on the card or the phone bar, so the chart label does not repeat it.
    undefined,
    choice,
  );
  const layout = scene && layoutScene(scene, {width, height, leftInset, rightInset, narrow, lastX, last, price, barWidth, yAt, ...overlay});
  return <svg ref={ref} className="magic-overlay" key={view!.id} width={width} height={height} aria-hidden="true" data-magic-edge={plan?.state ?? 'loading'}>
    <defs><linearGradient id={id}><stop offset="0" stopColor="#f3d082" stopOpacity="0"/>
      <stop offset=".85" stopColor="#f3d082" stopOpacity=".2"/><stop offset="1" stopColor="#ffe9b0" stopOpacity=".75"/></linearGradient></defs>
    {view!.phase === 'loading' && <rect className="magic-scan" width={sweep} height={height} fill={'url(#' + id + ')'}
      style={{'--scan-end': width + 'px', '--scan-size': -sweep + 'px'} as CSSProperties}/>}
    {scene && layout && <g className="magic-plan-marks" key={choice}><MagicScene scene={scene} layout={layout} width={width} height={height}/></g>}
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

export function MagicEdgeCard({magic, pinned, narrow, time, price, style}: {
  magic: MagicChartProps; pinned: boolean; narrow: boolean; time: (at: number) => string; price?: number; style: CSSProperties;
}) {
  const {edge} = magic.plan, view = edge.view!, {plan} = edge, p = magicEdgePrice;
  const choice = view.choice ?? 'main';
  const main = plan?.main, alt = plan?.alt;
  const active = choice === 'alt' ? alt ?? main : main;
  const status = plan && magicEdgeStatus(plan, time, choice);
  const when = plan && magicEdgeWhen(plan, price, magic.plan.now, time, p, choice);
  const state = status || view.phase === 'ready' ? <div className="magic-where magic-edge-state" role="status" data-tone={status?.tone ?? 'no'}>
    <b>{status?.badge ?? 'พัก'}</b><span>{status?.text ?? 'โหลดแท่ง H4/D1 ไม่ครบ · กำลังลองใหม่'}</span></div>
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

  if (narrow && collapsed) return <section ref={magic.plan.reveal} className="magic-dock magic-edge-dock" aria-label="แผนวิเศษทอง"
    style={{left: style.left, bottom: style.bottom, width: style.width}}>
    {state}
    {main && alt && <div className="magic-picks" role="group" aria-label="เลือกแผนทอง">
      {([['main', 'หลัก', main], ['alt', 'สำรอง', alt]] as const).map(([key, name, item]) => {
        const chosen = choice === key;
        const label = sideText(item.side);
        const shortState = item.status === 'ready' ? 'เข้าได้' : 'รอ';
        return <button key={key} type="button" data-plan={key} data-side={item.side} aria-pressed={chosen} onClick={() => choose(key)}>
          <b>{item.side === 'long' ? <ArrowUp size={15} aria-hidden="true"/> : <ArrowDown size={15} aria-hidden="true"/>}{label}</b>
          <small>{name} · {shortState}</small>
        </button>;
      })}
    </div>}
    {view.phase === 'ready' && <button type="button" className="magic-dock-tool" aria-label="ดูรายละเอียดแผน" title="ดูรายละเอียดแผน" aria-expanded={false}
      onClick={edge.toggleCollapsed}><ChevronUp size={18}/></button>}
    {close}
    {showLevels && <MagicEdgeLevels levels={showLevels}/>}
    {when?.short && <p className="magic-dock-when">{when.short}</p>}
    {active?.sellNote && <p className="magic-dock-warn" role="note"><TriangleAlert size={14} aria-label="ข้อควรระวัง"/><span>{active.sellNote}</span></p>}
    {asked && asked.phase !== 'pair' && <p className="magic-dock-codex" role="status" data-failed={asked.phase === 'failed' || outdatedAnswer || undefined}>
      {asked.phase === 'asking' ? <><span>{codexWaitingText}</span><Loader2 size={15} aria-hidden="true"/></>
        : renderedAnswer ? <><span>{codex.stale ? 'คำตอบเก่า · ' : 'Codex · '}{renderedAnswer.headline}</span>{analyzed && <small className="magic-codex-time">{analyzed}</small>}{codex.stale && <button type="button" onClick={codex.ask}>ถามใหม่</button>}</>
          : <><span>{outdatedAnswer ? outdatedNotice : asked.error}</span><button type="button" onClick={codex.ask}>ลองใหม่</button><CodexPairAgain onPairMode={codex.openPair}/></>}
    </p>}
    {!asked && edge.settling && <p className="magic-dock-codex" role="status"><span>{codexSettlingText}</span><Loader2 size={15} aria-hidden="true"/></p>}
    {asked && <CodexUnsaved/>}
    {unrevoked}
  </section>;

  const regimeText = plan && plan.state !== 'data' && plan.regime
    ? plan.regime === 'bull' ? `D1 ขาขึ้น (ปิด ${p(plan.d1Close)} > EMA50 ${p(plan.d1Ema50)})`
      : plan.regime === 'bear-confirmed' ? `D1 ขาลงยืนยัน (ปิด ${p(plan.d1Close)} < EMA50 ${p(plan.d1Ema50)} และ EMA20 ${p(plan.d1Ema20)} < EMA50)`
      : `D1 พักฐาน (ปิด ${p(plan.d1Close)} ≤ EMA50 ${p(plan.d1Ema50)} · ยังไม่ยืนยันขาลง)`
    : undefined;
  const checks = plan && plan.state !== 'data' && (Array.isArray(plan.options) ? (active ? [
    {ok: plan.trendUp || plan.bearConfirmed, text: regimeText ?? 'D1 EMA50', need: !plan.trendUp && !plan.bearConfirmed ? 'กลับตัว Buy ใช้ 0.25R · ขาลง Sell รอ D1 EMA20 < EMA50' : undefined},
    {ok: active.status !== 'wait', text: active.condition, need: active.status === 'wait' ? 'ไส้เทียนแตะยังไม่นับ ต้องรอแท่ง H4 ปิดยืนยัน' : undefined},
  ] : [
    {ok: plan.trendUp || plan.bearConfirmed, text: regimeText ?? 'D1 EMA50'},
    {ok: false, text: 'ช่องเบรกและช่องย่อยังมีไม้จำลองของระบบเปิดอยู่ทั้งคู่', need: 'รออย่างน้อย 1 ช่องปิดที่ SL/Trail หรือ TP 2R ก่อนจึงจะมีแผนเข้าใหม่'},
  ]) : [
    {ok: plan.trendUp, text: 'D1 ขาขึ้น', need: plan.trendAbove && 'รอ D1 ปิดเหนือ ' + p(plan.trendAbove)},
    {ok: ['go', 'skip', 'open', 'done'].includes(plan.state), text: 'H4 ปิดเหนือ ' + p(plan.trigger), need: 'ไส้เทียนแตะยังไม่นับ ต้องปิดแท่ง'},
  ]);
  const canPin = Boolean(edge.group);
  const zones = <button type="button" title="แผนโซนแบบเดิม · แบคเทสทองยังขาดทุน" disabled={codex.busy} onClick={() => { edge.preferZones(); magic.onRun(); }}><Layers size={15}/>ดูโซนเดิม</button>;
  const extraOption = plan?.options && plan.options.length > 2 ? plan.options[2] : undefined;
  const systemPositions = plan?.systemPositions ?? [];
  const choiceOption = renderedAnswer?.choice ? plan?.options?.find(opt => opt.id === renderedAnswer.choice) : undefined;
  const choiceLabel = renderedAnswer?.choice === null ? 'ยังไม่เลือกแผนเข้าใหม่' : choiceOption ? `${choiceOption.label} (${riskText(choiceOption.riskR)})` : undefined;

  return <section ref={magic.plan.reveal} className="magic-card" aria-label="แผนวิเศษทอง" data-narrow={narrow || undefined} data-collapsed={collapsed || undefined} data-side={active?.side} style={style}>
    <header className="magic-card-head">
      {main && alt ? <div className="magic-tabs" role="group" aria-label="เลือกแผนทอง">
        {([['main', 'หลัก', main], ['alt', 'สำรอง', alt]] as const).map(([key, name, item]) =>
          <button key={key} type="button" aria-pressed={choice === key} data-side={item.side} onClick={() => choose(key)}>
            {name}<b>{sideText(item.side)}</b></button>)}
      </div>
        : <span className="magic-card-title"><Sparkles size={15} aria-hidden="true"/><b>แผนวิเศษ</b><small title="ทุกกรอบเวลาใช้แผนเดียวกัน">H4 + D1</small></span>}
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
    {plan && !collapsed && showLevels && <>
      <MagicEdgeLevels levels={showLevels}/>
      {active && <p className="magic-risk">เสี่ยง {riskText(active.riskR)} (1 หน่วย = เงินที่ยอมเสียต่อไม้){active.estimate && ' · ≈ ราคาประมาณ'}</p>}
    </>}
    {when && !collapsed && <MagicWhenBlock when={when}/>}
    {!collapsed && active?.sellNote && <p className="magic-sell-note" role="note"><TriangleAlert size={14} aria-label="ข้อควรระวัง"/><span>{active.sellNote}</span></p>}
    {when?.short && collapsed && <p className="magic-card-status">{when.short}</p>}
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
      {asked?.phase === 'asking' && <CodexWaiting/>}
      {answer && renderedAnswer && <CodexAnswerView headline={renderedAnswer.headline} summary={renderedAnswer.summary} reasons={renderedAnswer.reasons} stance={renderedAnswer.stance} choiceLabel={choiceLabel} watchTitle="จุดที่ต้องดู" watch={renderedAnswer.watch}
        caution={renderedAnswer.caution} model={answer.model} seconds={answer.seconds} requestId={answer.requestId} answeredAt={answer.answeredAt} mode={view.mode} stale={codex.stale} onAsk={codex.ask} onUnpaired={codex.openPair} onUnrevoked={magic.plan.noteRevoke}/>}
      {(asked?.phase === 'failed' || outdatedAnswer) && <CodexProblem pair={false} message={outdatedAnswer ? outdatedNotice : asked?.error} requestId={asked?.requestId} onAsk={codex.ask} onPairMode={codex.openPair}/>}
      {systemPositions.length > 0 && <details className="magic-system-positions">
        <summary>ไม้จำลองของระบบ ({systemPositions.length}) <small>ไม่ใช่ไม้ที่คุณถือ</small></summary>
        <ul>{systemPositions.map(pos => <li key={pos.id} data-side={pos.side}>
          <div><b>{pos.slot === 'breakout' ? 'ช่องเบรก' : 'ช่องย่อ'} · {pos.label} ({riskText(pos.riskR)})</b>
            <small>เปิดเมื่อ {time(pos.openedAt)}</small></div>
          <p>เข้า {p(pos.entry)} · SL {p(pos.stop)} · {pos.exit.kind === 'tp' ? `เป้า ${p(pos.exit.target)}` : 'ออกโดยเลื่อน SL ตาม'}</p>
        </li>)}</ul>
      </details>}
      <details className="magic-more"><summary>รายละเอียด เงื่อนไข และผลย้อนหลัง</summary>
        {active && <div className="magic-brief">
          <p><span><b>รูปแบบ:</b> {active.label}</span></p>
          <p><span><b>ยกเลิกแผนถ้า:</b> {active.invalidation}</span></p>
          <p><span>{active.exit.kind === 'tp'
            ? `เป้าได้ ${active.exit.rr} เท่าของที่เสี่ยง`
            : `เลื่อน SL ตาม: เมื่อแท่ง 4 ชม. ปิด SL ขยับตามราคา ห่าง ${active.exit.trailAtr} เท่าของช่วงแกว่งเฉลี่ยต่อแท่ง (ATR)`}</span></p>
          {extraOption && <small>อีกช่องในโหมดนี้: {extraOption.label} ({riskText(extraOption.riskR)}) · รอปิด{extraOption.triggerDir === 'below' ? 'ใต้' : 'เหนือ'} {p(extraOption.trigger ?? extraOption.entry)}</small>}
        </div>}
        {checks && <ul className="magic-edge-checks">{checks.map(check => <li key={check.text} data-ok={check.ok || undefined}>
          {check.ok ? <Check size={15} aria-label="ผ่าน"/> : <Circle size={13} aria-label="ยังไม่ผ่าน"/>}
          <span>{check.text}{!check.ok && check.need && <small>{check.need}</small>}</span></li>)}</ul>}
        <p className="magic-edge-record">
          แบคเทส {magicEdgeRecord.years} · {magicEdgeRecord.trades} ไม้ ชนะ ~{magicEdgeRecord.win}% รวม +{magicEdgeRecord.totalR.toFixed(1)}R (เฉลี่ย +{magicEdgeRecord.averageR}R/ไม้) หลังหักต้นทุน
          <small>DD สูงสุด {magicEdgeRecord.drawdownR}R (สูงกว่าสูตรเดิม {magicEdgeRecord.oldDrawdownR}R) · ฝั่ง Sell 10 ปีราว {magicEdgeRecord.sellTenYearR}R · ไม่การันตีอนาคต</small>
          <small>R = 1 หน่วยเสี่ยง · DD = ช่วงขาดทุนสะสมลึกสุด</small>
        </p>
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
