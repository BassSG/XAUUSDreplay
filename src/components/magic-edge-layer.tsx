import type {CSSProperties} from 'react';
import {Check, ChevronDown, ChevronUp, Circle, Eye, EyeOff, Layers, Loader2, Pin, Sparkles, X} from 'lucide-react';
import {MAGIC_EDGE, magicEdgeRecord, type MagicEdge} from '../lib/magic-edge';
import {spread, type MagicChartProps} from './magic-layer';
import {visibleCodexAnswer} from '../lib/use-codex-opinion';
import {CodexAnswerView, CodexPairAgain, CodexProblem, CodexUnrevoked, CodexUnsaved, CodexWaiting, codexWaitingText} from './magic-codex';
import './magic.css';

const colors = {entry: '#f3d082', stop: '#ff9aa2', target: '#80dfd5'};
export const magicEdgePrice = (value: number) => value.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});

export function magicEdgeStatus(plan: MagicEdge, time: (at: number) => string): {badge: string; tone: 'no' | 'wait' | 'go'; text: string} {
  const p = magicEdgePrice, {levels} = plan;
  switch (plan.state) {
    case 'data': return {badge: 'พัก', tone: 'no', text: plan.reason + ' · ยังไม่ตัดสิน'};
    case 'off': return {badge: 'No trade', tone: 'no', text: 'D1 ยังไม่เป็นขาขึ้น'};
    case 'wait': return {badge: 'รอ', tone: 'wait', text: 'H4 ปิดเหนือ ' + p(plan.trigger)};
    case 'skip': return {badge: 'No trade', tone: 'no', text: 'แท่งใหม่เปิดชิด SL ข้ามไม้นี้'};
    case 'go': return {badge: 'Buy ได้', tone: 'go', text: plan.validUntil ? 'ใกล้ ' + p(levels!.entry) + ' ถึง ' + time(plan.validUntil)
      : 'ยืนยันแล้ว เข้าเมื่อ H4 ถัดไปเปิด'};
    case 'open': return {badge: 'ถืออยู่', tone: 'go', text: 'เข้า ' + p(levels!.entry) + ' แล้ว · ไม่ไล่ราคา'};
    default: return {badge: 'จบไม้', tone: plan.result === 'target' ? 'go' : 'no', text: (plan.result === 'target' ? 'ถึง TP แล้ว' : 'ชน SL แล้ว') + ' · รอสัญญาณใหม่'};
  }
}

export function MagicEdgeMarks({magic, pinned, width, height, rightInset, narrow, lastX, barWidth, xAt, yAt}: {
  magic: MagicChartProps; pinned: boolean; width: number; height: number; rightInset: number; narrow: boolean; lastX: number | null; barWidth: number;
  xAt: (time: number) => number | null; yAt: (price: number) => number | null;
}) {
  const {view, plan} = magic.plan.edge, edge = width - rightInset, sweep = Math.max(120, width * .24);
  const shown = plan && ['go', 'open', 'done'].includes(plan.state) ? plan.levels : undefined;
  const from = shown && xAt(shown.openedAt ?? shown.signalTime);
  const start = from === null || from === undefined ? null : Math.max(0, from);
  const end = Math.min(edge, Math.max((start ?? 0) + barWidth * 28, (lastX ?? 0) + barWidth * 14));
  const box = (a: number, b: number, className: string) => {
    const y1 = yAt(a), y2 = yAt(b);
    return start === null || y1 === null || y2 === null || end <= start ? null
      : <rect className={className} x={start} width={end - start} y={Math.min(y1, y2)} height={Math.max(1, Math.abs(y1 - y2))}/>;
  };
  const lines = !plan ? [] : shown ? pinned ? [] : [
    {price: shown.target, text: 'TP', color: colors.target}, {price: shown.entry, text: 'Buy', color: colors.entry}, {price: shown.stop, text: 'SL', color: colors.stop}]
    : plan.state === 'wait' ? [{price: plan.trigger, text: 'รอ H4 ปิดเหนือ', color: colors.entry}]
      : plan.state === 'off' && plan.trendAbove ? [{price: plan.trendAbove, text: 'รอ D1 ปิดเหนือ', color: colors.entry}] : [];
  const tags = spread(lines.flatMap(({price, text, color}) => {
    const y = yAt(price);
    // On a phone the price axis beside the tag already carries the number.
    return y === null || y < 0 || y > height ? [] : [{y, color, text: text + (narrow && shown ? '' : ' ' + magicEdgePrice(price))}];
  }), 22);
  return <svg className="magic-overlay" key={view!.id} width={width} height={height} aria-hidden="true" data-magic-edge={plan?.state ?? 'loading'}>
    <defs><linearGradient id="magic-edge-scan"><stop offset="0" stopColor="#f3d082" stopOpacity="0"/>
      <stop offset=".85" stopColor="#f3d082" stopOpacity=".2"/><stop offset="1" stopColor="#ffe9b0" stopOpacity=".75"/></linearGradient></defs>
    {view!.phase === 'loading' && <rect className="magic-scan" width={sweep} height={height} fill="url(#magic-edge-scan)"
      style={{'--scan-end': width + 'px', '--scan-size': -sweep + 'px'} as CSSProperties}/>}
    {plan && <g className="magic-plan-marks" opacity={plan.state === 'done' ? .45 : undefined}>
      {shown && !pinned && <>{box(shown.entry, shown.stop, 'magic-box-stop')}{box(shown.entry, shown.target, 'magic-box-target')}</>}
      {tags.map(tag => {
        const size = tag.text.length * 6.8 + 14;
        return <g key={tag.text} className="magic-tag" data-wait={!shown || undefined} style={{color: tag.color}}>
          <line x1={shown ? start ?? 0 : 0} x2={shown ? end : edge} y1={tag.y} y2={tag.y}/>
          <rect x={edge - size - 4} y={tag.at - 10} width={size} height="20" rx="4"/>
          <text x={edge - size / 2 - 4} y={tag.at + 4}>{tag.text}</text></g>;
      })}
    </g>}
  </svg>;
}

export function MagicEdgeCard({magic, pinned, narrow, time, style}: {
  magic: MagicChartProps; pinned: boolean; narrow: boolean; time: (at: number) => string; style: CSSProperties;
}) {
  const {edge} = magic.plan, view = edge.view!, {plan} = edge, status = plan && magicEdgeStatus(plan, time), p = magicEdgePrice;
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
    {asked && <p className="magic-dock-codex" role="status" data-failed={asked.phase === 'failed' || undefined}>
      {asked.phase === 'asking' ? <><span>{codexWaitingText}</span><Loader2 size={15} aria-hidden="true"/></>
        : answer ? <><span>{codex.stale ? 'คำตอบเก่า · ' : 'Codex · '}{answer.value.headline}</span>{codex.stale && <button type="button" onClick={codex.ask}>ถามใหม่</button>}</>
          : <><span>{asked.error}</span><button type="button" onClick={codex.ask}>ลองใหม่</button><CodexPairAgain onPairMode={codex.openPair}/></>}
    </p>}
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
