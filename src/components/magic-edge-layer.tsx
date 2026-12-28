import {useId, type CSSProperties} from 'react';
import {Check, ChevronDown, ChevronUp, Circle, Clock, Eye, EyeOff, Layers, Loader2, Pin, Sparkles, X} from 'lucide-react';
import {MAGIC_EDGE, magicEdgeRecord, type MagicEdge} from '../lib/magic-edge';
import {type MagicChartProps} from './magic-layer';
import {MagicScene, useOverlay} from './magic-scene';
import {goldScene, layoutScene, type Frame} from '../lib/magic-chart-layout';
import {magicEdgeEarliest, magicEdgeWhen, type MagicWhen} from '../lib/magic-when';
import {visibleCodexAnswer} from '../lib/use-codex-opinion';
import {CodexAnswerView, CodexPairAgain, CodexProblem, CodexUnrevoked, CodexUnsaved, CodexWaiting, codexSettlingText, codexWaitingText} from './magic-codex';
import './magic.css';

/** A price the plan does not have is a dash: the status line and the card never throw or print NaN. */
export const magicEdgePrice = (value?: number) => typeof value === 'number' && Number.isFinite(value)
  ? value.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2}) : '—';

export function magicEdgeStatus(plan: MagicEdge, time: (at: number) => string): {badge: string; tone: 'no' | 'wait' | 'go'; text: string} {
  const p = magicEdgePrice, {levels} = plan;
  switch (plan.state) {
    case 'data': return {badge: 'พัก', tone: 'no', text: plan.reason + ' · ยังไม่ตัดสิน'};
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
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '') + 'edge-scan';
  const [ref, overlay] = useOverlay();
  const scene = plan && goldScene(plan, price, magicEdgeStatus(plan, time).text, pinned, magicEdgePrice, magicEdgeEarliest(plan, price, magic.plan.now, time, magicEdgePrice));
  const layout = scene && layoutScene(scene, {width, height, leftInset, rightInset, narrow, lastX, last, price, barWidth, yAt, ...overlay});
  return <svg ref={ref} className="magic-overlay" key={view!.id} width={width} height={height} aria-hidden="true" data-magic-edge={plan?.state ?? 'loading'}>
    <defs><linearGradient id={id}><stop offset="0" stopColor="#f3d082" stopOpacity="0"/>
      <stop offset=".85" stopColor="#f3d082" stopOpacity=".2"/><stop offset="1" stopColor="#ffe9b0" stopOpacity=".75"/></linearGradient></defs>
    {view!.phase === 'loading' && <rect className="magic-scan" width={sweep} height={height} fill={'url(#' + id + ')'}
      style={{'--scan-end': width + 'px', '--scan-size': -sweep + 'px'} as CSSProperties}/>}
    {scene && layout && <g className="magic-plan-marks"><MagicScene scene={scene} layout={layout} width={width} height={height}/></g>}
  </svg>;
}

/** The answer to "when do I get in?", right under the state of the plan. */
function MagicWhenBlock({when}: {when: MagicWhen}) {
  return <section className="magic-when" aria-label="ได้เข้าตอนไหน">
    <h3>ได้เข้าตอนไหน</h3>
    <b>{when.title}</b>
    {when.note && <p>{when.note}</p>}
    {when.steps.length > 0 && <ol>{when.steps.map(step => <li key={step.key}>
      <i aria-hidden="true">{step.n ?? <Clock size={12}/>}</i><span>{step.text}<small>{step.note}</small></span></li>)}</ol>}
    {when.then && <p className="magic-when-then">{when.then}</p>}
  </section>;
}

export function MagicEdgeCard({magic, pinned, narrow, time, price, style}: {
  magic: MagicChartProps; pinned: boolean; narrow: boolean; time: (at: number) => string; price?: number; style: CSSProperties;
}) {
  const {edge} = magic.plan, view = edge.view!, {plan} = edge, status = plan && magicEdgeStatus(plan, time), p = magicEdgePrice;
  const when = plan && magicEdgeWhen(plan, price, magic.plan.now, time, p);
  const state = status || view.phase === 'ready' ? <div className="magic-where magic-edge-state" role="status" data-tone={status?.tone ?? 'no'}>
    <b>{status?.badge ?? 'พัก'}</b><span>{status?.text ?? 'โหลดแท่ง H4/D1 ไม่ครบ · กำลังลองใหม่'}</span></div>
    : <p className="magic-card-status" role="status"><Loader2 className="magic-edge-spin" size={15} aria-hidden="true"/>กำลังอ่าน H4 และ D1…</p>;
  const close = <button type="button" className="magic-dock-tool" aria-label="ปิดแผน" title="ปิดแผน" onClick={edge.close}><X size={17}/></button>;
  const {codex} = edge, asked = plan && plan.state !== 'data' ? codex.state : undefined;
  // The pairing form must be visible even on a small screen.
  const collapsed = view.collapsed && asked?.phase !== 'pair';
  const rules = Boolean(plan) && (!asked || asked.phase === 'asking' || asked.phase === 'done' || asked.showRules);
  const answer = visibleCodexAnswer(asked);
  const unrevoked = <CodexUnrevoked message={magic.plan.revokeNote} onClose={() => magic.plan.noteRevoke()}/>;

  if (narrow && collapsed) return <section ref={magic.plan.reveal} className="magic-dock magic-edge-dock" aria-label="แผนวิเศษทอง"
    style={{left: style.left, bottom: style.bottom, width: style.width}}>
    {state}
    {view.phase === 'ready' && <button type="button" className="magic-dock-tool" aria-label="ดูรายละเอียดแผน" title="ดูรายละเอียดแผน" aria-expanded={false}
      onClick={edge.toggleCollapsed}><ChevronUp size={18}/></button>}
    {close}
    {when?.short && <p className="magic-dock-when">{when.short}</p>}
    {asked && <p className="magic-dock-codex" role="status" data-failed={asked.phase === 'failed' || undefined}>
      {asked.phase === 'asking' ? <><span>{codexWaitingText}</span><Loader2 size={15} aria-hidden="true"/></>
        : answer ? <><span>{codex.stale ? 'คำตอบเก่า · ' : 'Codex · '}{answer.value.headline}</span>{codex.stale && <button type="button" onClick={codex.ask}>ถามใหม่</button>}</>
          : <><span>{asked.error}</span><button type="button" onClick={codex.ask}>ลองใหม่</button><CodexPairAgain onPairMode={codex.openPair}/></>}
    </p>}
    {!asked && edge.settling && <p className="magic-dock-codex" role="status"><span>{codexSettlingText}</span><Loader2 size={15} aria-hidden="true"/></p>}
    {asked && <CodexUnsaved/>}
    {unrevoked}
  </section>;

  const broken = plan && ['go', 'skip', 'open', 'done'].includes(plan.state);
  const checks = plan && plan.state !== 'data' && [
    {ok: plan.trendUp, text: 'D1 ขาขึ้น ' + plan.votes + '/4', need: plan.trendAbove && 'ต้องได้ 3/4 · รอ D1 ปิดเหนือ ' + p(plan.trendAbove)},
    {ok: broken, text: broken ? 'H4 ปิดทะลุ High 55 แท่งแล้ว' : 'H4 ปิดเหนือ ' + p(plan.trigger), need: !broken && 'ไส้เทียนแตะยังไม่นับ ต้องปิดแท่ง'},
  ];
  const canPin = Boolean(edge.group);
  const zones = <button type="button" title="แผนโซนแบบเดิม · แบคเทสทองยังขาดทุน" disabled={codex.busy} onClick={() => { edge.preferZones(); magic.onRun(); }}><Layers size={15}/>ดูโซนเดิม</button>;
  return <section ref={magic.plan.reveal} className="magic-card" aria-label="แผนวิเศษทอง" data-narrow={narrow || undefined} data-collapsed={collapsed || undefined} style={style}>
    <header className="magic-card-head">
      <span className="magic-card-title"><Sparkles size={15} aria-hidden="true"/><b>แผนวิเศษ</b><small title="ทุกกรอบเวลาใช้แผนเดียวกัน">H4 + D1</small></span>
      <div className="magic-card-tools">
        {plan && <button type="button" aria-label={view.hidden ? 'แสดงแผนบนกราฟ' : 'ซ่อนแผนบนกราฟ'} title={view.hidden ? 'แสดงแผนบนกราฟ' : 'ซ่อนแผนบนกราฟ'}
          aria-pressed={view.hidden} onClick={edge.toggleHidden}>{view.hidden ? <EyeOff size={16}/> : <Eye size={16}/>}</button>}
        {/* The pairing form stays open whatever this says, so there is nothing to collapse. */}
        {asked?.phase !== 'pair' && <button type="button" aria-label={collapsed ? 'ขยายแผน' : 'ย่อแผน'} title={collapsed ? 'ขยายแผน' : 'ย่อแผน'}
          aria-expanded={!collapsed} onClick={edge.toggleCollapsed}>{collapsed !== narrow ? <ChevronDown size={17}/> : <ChevronUp size={17}/>}</button>}
        <button type="button" aria-label="ปิดแผน" title="ปิดแผน" onClick={edge.close}><X size={16}/></button>
      </div>
    </header>
    {state}
    {when && !collapsed && <MagicWhenBlock when={when}/>}
    {when?.short && collapsed && <p className="magic-card-status">{when.short}</p>}
    {asked && asked.phase !== 'pair' && <CodexUnsaved/>}
    {unrevoked}
    {asked && collapsed && (asked.phase === 'failed'
      // A dropped connection must not leave the collapsed card without a way on.
      ? <div className="magic-card-retry"><p className="magic-card-status" role="status">{asked.error}</p>
        <button type="button" onClick={codex.ask}>ลองใหม่</button><CodexPairAgain onPairMode={codex.openPair}/></div>
      : answer && codex.stale
        ? <div className="magic-card-retry"><p className="magic-card-status" role="status">{'คำตอบเก่า · ' + answer.value.headline}</p>
          <button type="button" onClick={codex.ask}>ถามใหม่</button></div>
        : <p className="magic-card-status" role="status">{asked.phase === 'asking' ? codexWaitingText
          : answer ? 'Codex · ' + answer.value.headline : asked.error}</p>)}
    {!asked && edge.settling && <p className="magic-card-status" role="status">{codexSettlingText}</p>}
    {plan && !collapsed && <>
      {asked?.phase === 'asking' && <CodexWaiting/>}
      {answer && <CodexAnswerView headline={answer.value.headline} summary={answer.value.summary} watchTitle="จุดที่ต้องดู" watch={answer.value.watch}
        caution={answer.value.caution} model={answer.model} seconds={answer.seconds} requestId={answer.requestId} stale={codex.stale} onAsk={codex.ask} onUnpaired={codex.openPair} onUnrevoked={magic.plan.noteRevoke}/>}
      {(asked?.phase === 'pair' || asked?.phase === 'failed') && <CodexProblem pair={asked.phase === 'pair'} message={asked.error} requestId={asked.requestId} onAsk={codex.ask}
        onPairMode={codex.openPair} onRules={asked.showRules ? undefined : codex.showRules}/>}
      {rules && plan.levels && <dl className="magic-levels magic-edge-levels" data-estimate={plan.estimate || undefined}>
        <div data-kind="entry"><dt>เข้า{plan.estimate && '≈'}</dt><dd>{p(plan.levels.entry)}</dd></div>
        <div data-kind="stop"><dt>SL{plan.estimate && '≈'}</dt><dd>{p(plan.levels.stop)}</dd></div>
        <div data-kind="target"><dt>TP{plan.estimate && '≈'} <small>{MAGIC_EDGE.reward}R</small></dt><dd>{p(plan.levels.target)}</dd></div>
      </dl>}
      {rules && asked && plan.levels && <p className="magic-rule-note">เข้า/SL/TP มาจากกฎที่ทดสอบไว้ Codex เปลี่ยนไม่ได้</p>}
      {rules && <details className="magic-more" open={!answer || undefined}><summary>เงื่อนไขกฎและผลแบคเทส</summary>
        {checks && <ul className="magic-edge-checks">{checks.map(check => <li key={check.text} data-ok={check.ok || undefined}>
          {check.ok ? <Check size={15} aria-label="ผ่าน"/> : <Circle size={13} aria-label="ยังไม่ผ่าน"/>}
          <span>{check.text}{!check.ok && check.need && <small>{check.need}</small>}</span></li>)}</ul>}
        <p className="magic-edge-record">แบคเทส {magicEdgeRecord.years} · {magicEdgeRecord.trades} ไม้ ชนะ {magicEdgeRecord.win}% เฉลี่ย +{magicEdgeRecord.averageR}R หลังหักต้นทุน
          <small>เคยแพ้ติดกัน {magicEdgeRecord.losses} ไม้ · ไม่การันตีอนาคต</small></p>
      </details>}
      <footer className="magic-actions magic-edge-actions" data-pairing={asked?.phase === 'pair' || undefined}>
        {canPin && <button type="button" className="magic-pin" disabled={pinned} onClick={magic.onPin}>{pinned ? <Check size={15}/> : <Pin size={15}/>}{pinned ? 'ตรึงแล้ว' : 'ตรึง'}</button>}
        {zones}
      </footer>
    </>}
    {!plan && view.phase === 'ready' && !collapsed && <footer className="magic-actions magic-edge-actions">{zones}</footer>}
  </section>;
}
