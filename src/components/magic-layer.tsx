import {useId, type CSSProperties} from 'react';
import {ArrowDown, ArrowUp, Check, ChevronDown, ChevronUp, Clock, Eye, EyeOff, Loader2, Pin, RotateCcw, Sparkles, TriangleAlert, X} from 'lucide-react';
import {magicGoodText, magicNoTrade, magicPrice, magicSetupName, magicVisibleZones, magicWaitText, magicZoneWhen, scoreMagicSetup, type MagicEntryTime, type MagicProgress, type MagicSetup} from '../lib/magic-plan';
import type {MagicPlan, MagicView} from '../lib/use-magic-plan';
import './magic.css';
import {MagicScene, useOverlay} from './magic-scene';
import {layoutScene, zoneScene, type Frame} from '../lib/magic-chart-layout';
import {CodexAnswerView, CodexPairAgain, CodexProblem, CodexUnrevoked, CodexUnsaved, codexAnalyzedLabel, codexWaitingText} from './magic-codex';

export type MagicChartProps = {plan: MagicPlan; onPin: () => void; onRun: () => void};

const weakScore = 50;

export function magicProgressText(setup: MagicSetup, state: MagicProgress['state']) {
  switch (state) {
    case 'broken': return (setup.side === 'long' ? 'ทะลุ' : 'หลุด') + 'แล้ว รอย้อนทดสอบโซน';
    case 'in-zone': return 'ราคาอยู่ในโซน รอแท่งปิดยืนยัน';
    case 'active': return 'เงื่อนไขเข้าครบแล้ว กำลังวัดไปเป้า';
    case 'tp1': return 'ถึง TP1 แล้ว';
    case 'tp2': return 'ถึง TP2 แล้ว แผนจบ';
    case 'stopped': return 'ชน SL แล้ว แผนจบ';
    case 'cancelled': return 'หลุดจุดยกเลิกก่อนยืนยัน แผนนี้เลิกใช้';
    case 'missed': return 'ราคาไปถึงเป้าโดยไม่เข้าโซน รอบนี้ไม่ไล่ราคา';
    default: return setup.kind === 'pullback' ? 'รอราคาเข้าโซน'
      : setup.side === 'long' ? 'รอแท่งปิดเหนือแนวต้าน' : 'รอแท่งปิดใต้แนวรับ';
  }
}

/** The same state in a word or two, for the phone bar. */
export function magicShortState(setup: Pick<MagicSetup, 'kind'>, state: MagicProgress['state']) {
  switch (state) {
    case 'broken': return 'รอทดสอบ';
    case 'in-zone': return 'รอแท่งปิด';
    case 'active': return 'กำลังไปเป้า';
    case 'tp1': return 'ถึง TP1';
    case 'tp2': return 'ถึง TP2 จบ';
    case 'stopped': return 'ชน SL จบ';
    case 'cancelled': return 'เลิกใช้แล้ว';
    case 'missed': return 'ไม่ไล่ราคา';
    default: return setup.kind === 'pullback' ? 'รอเข้าโซน' : 'รอเบรก';
  }
}

export function MagicMarks({plan, setup, progress, pinned, width, height, leftInset, rightInset, narrow, lastX, last, lastPrice, barWidth, xAt, yAt}: {
  plan: MagicPlan; setup?: MagicSetup; progress?: MagicProgress; pinned: boolean; width: number; height: number;
  leftInset: number; rightInset: number; narrow: boolean; lastX: number | null; last?: Frame['last']; lastPrice: number; barWidth: number;
  xAt: (time: number) => number | null; yAt: (price: number) => number | null;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '') + 'scan';
  const [ref, overlay] = useOverlay();
  const view = plan.view!, basis = view.basis;
  // A phone shows only the zone of the chosen plan, so the candles stay readable.
  const zones = !basis ? [] : narrow && setup ? basis.zones.filter(zone => zone.id === setup.zoneId)
    : magicVisibleZones(basis, [plan.main, plan.alt]);
  const scene = setup && progress && zoneScene(setup, progress.state, lastPrice, value => magicPrice(value, basis?.precision ?? 2), pinned, view.mode === 'live');
  const layout = scene && layoutScene(scene, {width, height, leftInset, rightInset, narrow, statusHidden: narrow, lastX, last, price: lastPrice, barWidth, yAt, ...overlay});
  const endX = layout?.x1 ?? width - rightInset;
  const sweep = Math.max(120, width * .24);

  return <svg ref={ref} className="magic-overlay" key={view.id} width={width} height={height} aria-hidden="true" data-magic-phase={view.phase} data-narrow={narrow || undefined}>
    <defs>
      <linearGradient id={id}><stop offset="0" stopColor="#f3d082" stopOpacity="0"/>
        <stop offset=".85" stopColor="#f3d082" stopOpacity=".2"/><stop offset="1" stopColor="#ffe9b0" stopOpacity=".75"/></linearGradient>
    </defs>
    {zones.map((zone, i) => {
      const top = yAt(zone.high), bottom = yAt(zone.low);
      if (top === null || bottom === null || bottom < 0 || top > height) return null;
      const from = Math.max(0, xAt(zone.firstTime) ?? 0);
      return <g key={zone.id} className="magic-zone" data-side={zone.price >= (basis?.price ?? 0) ? 'above' : 'below'}
        data-used={zone.id === setup?.zoneId || undefined} style={{'--i': i} as CSSProperties}>
        <rect x={from} width={Math.max(0, endX - from)} y={Math.min(top, bottom)} height={Math.max(2, Math.abs(bottom - top))} rx="2"/>
      </g>;
    })}
    {plan.busy && <rect className="magic-scan" key={view.phase} width={sweep} height={height} fill={'url(#' + id + ')'}
      style={{'--scan-end': width + 'px', '--scan-size': -sweep + 'px'} as CSSProperties}/>}
    {scene && layout && <g className="magic-plan-marks" key={setup!.id}><MagicScene scene={scene} layout={layout} width={width} height={height} narrow={narrow}/></g>}
  </svg>;
}

function Scanning({view}: {view: MagicView}) {
  const basis = view.basis;
  const steps = [
    {done: true, text: 'อ่านแท่งปิดบนกราฟ ' + view.barCount + ' แท่ง'},
    {done: Boolean(basis), text: basis ? (view.frames.length ? 'เทียบกรอบใหญ่ ' + view.frames.join(' · ') : 'ไม่มีข้อมูลกรอบใหญ่ ใช้กราฟที่เปิด') : 'เทียบกรอบใหญ่'},
    {done: Boolean(basis), text: basis ? 'เจอโซน ' + basis.zones.length + ' จุด คัดได้ ' + basis.setups.length + ' แผน' : 'หาโซนและจุดเข้า'},
    {done: false, text: codexWaitingText},
  ];
  const current = steps.findIndex(step => !step.done);
  return <ol className="magic-scan-steps" role="status" aria-live="polite">{steps.map((step, i) =>
    <li key={i} data-state={step.done ? 'done' : i === current ? 'now' : 'next'}>
      {step.done ? <Check size={15}/> : i === current ? <Loader2 size={15}/> : <i/>}{step.text}</li>)}</ol>;
}

export function MagicCard({magic, progress, pinned, narrow, time, label, entry, style}: {
  magic: MagicChartProps; progress?: MagicProgress; pinned: boolean; narrow: boolean; time: string; label: string; style: CSSProperties;
  entry?: MagicEntryTime;
}) {
  const {plan} = magic, view = plan.view!, {basis, reading} = view, setup = plan.active;
  const tools = <div className="magic-card-tools">
    {setup && <button type="button" aria-label={view.hidden ? 'แสดงแผนบนกราฟ' : 'ซ่อนแผนบนกราฟ'} title={view.hidden ? 'แสดงแผนบนกราฟ' : 'ซ่อนแผนบนกราฟ'}
      aria-pressed={view.hidden} onClick={plan.toggleHidden}>{view.hidden ? <EyeOff size={16}/> : <Eye size={16}/>}</button>}
    {(view.codex !== 'pair' || view.showRules) && <button type="button" aria-label={view.collapsed ? 'ขยายแผน' : 'ย่อแผน'} title={view.collapsed ? 'ขยายแผน' : 'ย่อแผน'}
      aria-expanded={!view.collapsed} onClick={plan.toggleCollapsed}>{view.collapsed !== narrow ? <ChevronDown size={17}/> : <ChevronUp size={17}/>}</button>}
    <button type="button" aria-label="ปิดแผน" title="ปิดแผน" onClick={plan.close}><X size={16}/></button>
  </div>;
  const p = (value: number) => magicPrice(value, basis?.precision ?? 2);
  const noTrade = basis && setup && progress ? magicNoTrade(basis, setup, progress.state) : null;
  const when = basis && setup && progress ? magicZoneWhen(basis, setup, progress.state, entry) : null;
  // The score was tested with every larger frame present.
  const scoreOf = (item?: MagicSetup) => basis && item && view.input && !view.missing.length ? scoreMagicSetup(item, basis, view.input) : null;
  const rating = scoreOf(setup), weak = rating ? rating.score < weakScore : view.choice === 'main' && reading?.stance === 'avoid';
  const good = basis && setup ? magicGoodText(setup, basis) : '';
  const minus = rating ? rating.cuts.slice(0, 3).map(cut => cut.text + ' −' + cut.points)
    : setup?.checks.filter(check => !check.ok).slice(0, 2).map(check => check.label) ?? [];
  const badge = rating && <span className="magic-score" data-weak={weak || undefined} title="ความครบของแผน ไม่ใช่โอกาสชนะ">{rating.score}<small>/100</small></span>;

  // Until Codex answers, the rule plan shows only when the trader asks for it.
  const held = view.codex && !view.showRules ? view.codex : undefined;
  const ai = reading?.source === 'ai' ? reading : undefined;
  // Replay stepped past the press this card answers.
  const moved = view.mode === 'replay' && plan.now !== view.asOf;
  const stale = Boolean(ai && setup && progress && (moved
    || progress.state !== (setup.kind === 'pullback' && setup.distanceAtr === 0 ? 'in-zone' : 'waiting')));
  const askAgain = () => { plan.edge.preferZones(); magic.onRun(); };
  // A collapsed card shows no answer box, so what must be known about the answer gets its own line.
  const answered = view.phase === 'ready' && !held && setup && progress ? ai : undefined;
  const analyzed = ai ? codexAnalyzedLabel(view.answeredAt, view.mode) : undefined;
  const busyText = view.phase === 'thinking' ? codexWaitingText : 'กำลังอ่านกราฟ…';
  const unrevoked = <CodexUnrevoked message={plan.revokeNote} onClose={() => plan.noteRevoke()}/>;
  const problem = view.phase === 'ready' && held && <CodexProblem pair={held === 'pair'} message={view.error} requestId={view.requestId} onAsk={plan.retry} onPairMode={plan.openPair} onRules={plan.showRules}/>;

  if (narrow && view.collapsed && held !== 'pair') {
    const over = !progress || ['tp2', 'stopped', 'cancelled', 'missed'].includes(progress.state);
    return <section ref={plan.reveal} className="magic-dock" aria-label="แผนจากปุ่มวิเศษ" style={{left: style.left, bottom: style.bottom, width: style.width}}>
      {plan.busy && <p role="status"><Loader2 size={16} aria-hidden="true"/>{busyText}</p>}
      {view.phase === 'failed' && <><p role="alert">{view.error}</p>
        <button type="button" onClick={magic.onRun}><RotateCcw size={15}/>ลองใหม่</button></>}
      {view.phase === 'ready' && held && <><p className="magic-dock-problem" role="alert">{view.error}</p>
        <button type="button" onClick={plan.retry}>ลองใหม่</button>
        <CodexPairAgain onPairMode={plan.openPair}/>
        <button type="button" onClick={plan.showRules}>ดูกฎ</button></>}
      {view.phase === 'ready' && !held && reading && setup && progress && <>
        {noTrade && <div className="magic-where" role="status"><b>No trade</b><span>{noTrade}</span></div>}
        <div className="magic-picks" role="group" aria-label="เลือกแผน">
          {([['main', 'แผนหลัก', plan.main], ['alt', 'แผนสำรอง', plan.alt]] as const).map(([key, name, item]) => {
            if (!item) return null;
            const chosen = item === setup, side = item.side === 'long' ? 'Buy' : 'Sell';
            const lean = key === 'main' && reading.source === 'ai' && reading.stance !== 'avoid' && !(chosen && over) && (scoreOf(item)?.score ?? 100) >= weakScore;
            const now = chosen ? weak && progress.state === 'waiting' ? 'ยังไม่น่าเล่น'
              : magicShortState(item, progress.state) : '';
            return <button key={key} type="button" data-plan={key} data-side={item.side} aria-pressed={chosen} onClick={() => plan.choose(key)}>
              <b>{item.side === 'long' ? <ArrowUp size={16} aria-hidden="true"/> : <ArrowDown size={16} aria-hidden="true"/>}{lean ? 'เชียร์ ' : ''}{side}</b>
              <small>{chosen && rating ? rating.score + '/100' : key === 'main' && reading.source === 'system' ? 'แผนระบบ' : now && key === 'alt' ? 'สำรอง' : name}{now && ' · ' + now}</small></button>;
          })}
        </div>
        <button type="button" className="magic-dock-tool" aria-label="ดูรายละเอียดแผน" title="ดูรายละเอียดแผน" aria-expanded={false}
          onClick={plan.toggleCollapsed}><ChevronUp size={18}/></button>
      </>}
      <button type="button" className="magic-dock-tool" aria-label="ปิดแผน" title="ปิดแผน" onClick={plan.close}><X size={17}/></button>
      {answered && stale && <p className="magic-dock-codex" role="status"><span>{'คำตอบเก่า · ' + answered.headline}</span>{analyzed && <small className="magic-codex-time">{analyzed}</small>}<button type="button" onClick={askAgain}>ถามใหม่</button></p>}
      {answered && !stale && analyzed && <p className="magic-dock-codex" role="status"><span>{'Codex · ' + answered.headline}</span><small className="magic-codex-time">{analyzed}</small></p>}
      <CodexUnsaved/>
      {unrevoked}
    </section>;
  }

  return <section ref={plan.reveal} className="magic-card" aria-label="แผนจากปุ่มวิเศษ" data-narrow={narrow || undefined} data-collapsed={view.collapsed || undefined}
    data-side={setup?.side} style={style}>
    <header className="magic-card-head">
      {plan.alt ? <div className="magic-tabs" role="group" aria-label="เลือกแผน">
        {([['main', 'หลัก', plan.main], ['alt', 'สำรอง', plan.alt]] as const).map(([key, name, item]) =>
          item && <button key={key} type="button" aria-pressed={view.choice === key} data-side={item.side} onClick={() => plan.choose(key)}>
            {name}<b>{item.side === 'long' ? 'Buy' : 'Sell'}</b></button>)}
        </div>
        : <span className="magic-card-title"><Sparkles size={15} aria-hidden="true"/><b>แผนวิเศษ</b>
        <small title={label}>{basis?.timeframe ?? label}</small></span>}
      {tools}
    </header>
    {held !== 'pair' && <CodexUnsaved/>}
    {unrevoked}
    {plan.busy && (view.collapsed ? <p className="magic-card-status" role="status">{busyText}</p> : <Scanning view={view}/>)}
    {view.phase === 'failed' && <div className="magic-card-failed" role="alert"><p>{view.error}</p>
      <button type="button" onClick={magic.onRun}><RotateCcw size={15}/>ลองใหม่</button></div>}
    {problem}
    {view.phase === 'ready' && !held && ai && !setup && <CodexAnswerView headline={ai.headline} summary={ai.story} watchTitle="เหตุผล" watch={ai.why}
      caution={ai.caution} model={ai.model} seconds={view.seconds} requestId={view.requestId} answeredAt={view.answeredAt} mode={view.mode} stale={false} onAsk={askAgain} onUnpaired={plan.openPair} onUnrevoked={plan.noteRevoke}/>}
    {view.phase === 'ready' && !held && basis && reading && setup && progress && <>
      {noTrade ? <div className="magic-where" role="status"><b>No trade</b><span>{noTrade}</span></div>
        : <p className="magic-card-status" role="status" data-state={progress.state}><i aria-hidden="true"/>{magicProgressText(setup, progress.state)}</p>}
      {when && <p className="magic-zone-when"><Clock size={14} aria-label="ได้เข้าตอนไหน"/><span>{when}</span></p>}
      {view.collapsed && answered && stale && <div className="magic-card-retry"><p className="magic-card-status" role="status"><span>{'คำตอบเก่า · ' + answered.headline}</span>{analyzed && <small className="magic-codex-time">{analyzed}</small>}</p>
        <button type="button" onClick={askAgain}>ถามใหม่</button></div>}
      {view.collapsed && answered && !stale && analyzed && <p className="magic-card-status" role="status"><span>{'Codex · ' + answered.headline}</span><small className="magic-codex-time">{analyzed}</small></p>}
      {!view.collapsed && <>
        {ai && <CodexAnswerView headline={ai.headline} summary={ai.story} watchTitle="ทำไมเลือกแผนนี้" watch={ai.why} caution={ai.caution}
          model={ai.model} seconds={view.seconds} requestId={view.requestId} answeredAt={view.answeredAt} mode={view.mode} stale={stale} onAsk={askAgain} onUnpaired={plan.openPair} onUnrevoked={plan.noteRevoke}/>}
        <dl className="magic-levels">
          <div data-kind="entry"><dt>เข้า</dt><dd>{p(setup.entry)}</dd></div>
          <div data-kind="stop"><dt>SL</dt><dd>{p(setup.stop)}</dd></div>
          <div data-kind="target"><dt>TP1 <small title="แท่งยืนยันยิ่งปิดไกลโซน R ยิ่งลด">≤{setup.rr1.toFixed(1)}R</small></dt><dd>{p(setup.tp1)}</dd></div>
          {setup.tp2 !== undefined && <div data-kind="target"><dt>TP2 <small>≤{setup.rr2!.toFixed(1)}R</small></dt><dd>{p(setup.tp2)}</dd></div>}
        </dl>
        <div className="magic-brief">
          {rating ? <p className="magic-brief-score"><b>ความครบของแผน</b>{badge}{weak && <em>แผนอ่อน ควรข้าม</em>}</p>
            : weak && <p className="magic-brief-score"><em>ยังไม่น่าเล่น</em></p>}
          {good && <p data-kind="good"><Check size={14} aria-label="ข้อดี"/>{good}</p>}
          {minus.length > 0 && <p data-kind="minus"><TriangleAlert size={14} aria-label="ข้อเสีย"/><span>{minus.join(' · ')}</span></p>}
          <small>{[!narrow && time, rating && 'คะแนนไม่ใช่โอกาสชนะ แบคเทสคะแนนสูงยังแค่เสมอตัว',
            view.input?.symbol === 'XAUUSD' && 'แผนโซนของทองแบคเทสยังขาดทุน' + (view.missing.length ? '' : ' กดปุ่มวิเศษเพื่อกลับแผนหลัก'),
            view.missing.length > 0 && 'โหลด ' + view.missing.join(' ') + ' ไม่ทัน กดใหม่เพื่อเทียบให้ครบ',
            ai ? 'เข้า/SL/TP คำนวณจากกฎ Codex เปลี่ยนไม่ได้' : 'แผนจากกฎ ไม่ใช่คำตอบ Codex' + (view.error ? ' (' + view.error + ')' : '')]
            .filter(Boolean).join(' · ')}{!ai && <> <button type="button" onClick={plan.retry}>ถาม Codex</button></>}</small>
        </div>
        <footer className="magic-actions">
          <button type="button" className="magic-pin" disabled={pinned} onClick={magic.onPin}>{pinned ? <Check size={15}/> : <Pin size={15}/>}{pinned ? 'อยู่บนกราฟแล้ว' : 'ตรึงลงกราฟ'}</button>
          <button type="button" onClick={magic.onRun} aria-label="วิเคราะห์ใหม่" title={'วิเคราะห์ใหม่ · ' + magicWaitText(basis, setup)}><RotateCcw size={15}/></button>
        </footer>
      </>}
    </>}
  </section>;
}
