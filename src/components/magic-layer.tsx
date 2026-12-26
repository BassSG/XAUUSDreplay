import {useId, type CSSProperties} from 'react';
import {ArrowDown, ArrowRight, ArrowUp, Check, ChevronDown, ChevronUp, Eye, EyeOff, FileText, Loader2, Pin, RotateCcw, Sparkles, X} from 'lucide-react';
import {magicNoTrade, magicPrice, magicSetupName, magicVisibleZones, magicWaitText, type MagicProgress, type MagicSetup} from '../lib/magic-plan';
import type {MagicPlan, MagicView} from '../lib/use-magic-plan';
import './magic.css';

export type MagicChartProps = {plan: MagicPlan; onPin: () => void; onReport: () => void; onRun: () => void};

const colors = {entry: '#f3d082', stop: '#ff9aa2', target: '#80dfd5'};
const waitingStates: MagicProgress['state'][] = ['waiting', 'broken', 'in-zone'];
const stanceText = {ready: 'ราคาถึงโซน', wait: 'รอจังหวะ', avoid: 'ยังไม่น่าเล่น'};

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

/** Keeps price tags readable when two levels sit close together. */
function spread(tags: {y: number; text: string; color: string}[], gap: number) {
  const sorted = [...tags].sort((a, b) => a.y - b.y).map(tag => ({...tag, at: tag.y}));
  for (let i = 1; i < sorted.length; i++) sorted[i].at = Math.max(sorted[i].at, sorted[i - 1].at + gap);
  return sorted;
}

export function MagicMarks({plan, setup, progress, pinned, width, height, leftInset, rightInset, narrow, lastX, lastPrice, barWidth, xAt, yAt}: {
  plan: MagicPlan; setup?: MagicSetup; progress?: MagicProgress; pinned: boolean; width: number; height: number;
  leftInset: number; rightInset: number; narrow: boolean; lastX: number | null; lastPrice: number; barWidth: number;
  xAt: (time: number) => number | null; yAt: (price: number) => number | null;
}) {
  const id = useId();
  const view = plan.view!, basis = view.basis;
  const edge = width - rightInset;
  // A phone shows only the zone of the chosen plan, so the candles stay readable.
  const zones = !basis ? [] : narrow && setup ? basis.zones.filter(zone => zone.id === setup.zoneId)
    : magicVisibleZones(basis, [plan.main, plan.alt]);
  const startX = xAt(view.lastBarTime);
  const p = (value: number) => magicPrice(value, basis?.precision ?? 2);
  const endX = startX === null || lastX === null ? edge
    : Math.min(edge, Math.max(startX + barWidth * 28, lastX + barWidth * 10));

  const box = (from: number, to: number, className: string) => {
    const a = yAt(from), b = yAt(to);
    return startX === null || a === null || b === null || endX <= startX ? null
      : <rect className={className} x={startX} width={endX - startX} y={Math.min(a, b)} height={Math.max(1, Math.abs(a - b))}/>;
  };

  let route: {x: number; y: number; step?: string}[] = [];
  if (setup && progress && lastX !== null) {
    const span = endX - lastX - 10;
    const at = (share: number, price: number, step?: string) => {
      const y = yAt(price);
      return y === null ? [] : [{x: lastX + span * share, y, step}];
    };
    const middle = (setup.entryLow + setup.entryHigh) / 2;
    const reach = (share: number) => setup.entry + (setup.tp1 - setup.entry) * share;
    const tail = [...at(.72, setup.tp1, '3'), ...(setup.tp2 === undefined ? [] : [
      ...at(.8, setup.tp1 - (setup.tp1 - setup.entry) * .22), ...at(1, setup.tp2)])];
    if (span > 24 && waitingStates.includes(progress.state)) route = [
      ...at(0, lastPrice),
      ...(setup.kind === 'breakout' && progress.state === 'waiting' ? at(.18, reach(.35), '1') : []),
      ...at(.36, middle, setup.kind === 'breakout' && progress.state === 'waiting' ? '2' : '1'),
      ...(setup.kind === 'pullback' || progress.state !== 'waiting' ? at(.48, reach(.3), '2') : []), ...tail];
    else if (span > 24 && progress.state === 'active') route = [...at(0, lastPrice), ...tail];
    else if (span > 24 && progress.state === 'tp1' && setup.tp2 !== undefined) route = [...at(0, lastPrice), ...at(1, setup.tp2)];
  }
  const line = route.map((point, i) => (i ? 'L' : 'M') + point.x.toFixed(1) + ' ' + point.y.toFixed(1)).join(' ');
  const tip = route.at(-1), before = route.at(-2);
  const angle = tip && before ? Math.atan2(tip.y - before.y, tip.x - before.x) * 180 / Math.PI : 0;

  const tags = setup ? spread([
    {price: setup.tp2, text: 'TP2', color: colors.target, rr: setup.rr2}, {price: setup.tp1, text: 'TP1', color: colors.target, rr: setup.rr1},
    {price: setup.entry, text: progress && waitingStates.includes(progress.state) ? 'รอ ' + (setup.side === 'long' ? 'Buy' : 'Sell') : 'เข้า', color: colors.entry}, {price: setup.stop, text: 'SL', color: colors.stop},
  // Pinned objects carry their own labels; only the live position tool has no TP2.
  ].filter(tag => !pinned || (view.mode === 'live' && tag.text === 'TP2')).flatMap(tag => {
    const y = tag.price === undefined ? null : yAt(tag.price);
    return y === null || y < 0 || y > height ? [] : [{y, color: tag.color,
      // The price axis beside a phone tag already carries the number.
      text: tag.text + (narrow && !pinned ? '' : ' ' + p(tag.price!)) + ('rr' in tag && tag.rr !== undefined ? ' · ' + tag.rr.toFixed(1) + 'R' : '')}];
  }), 22) : [];

  return <svg className="magic-overlay" key={view.id} width={width} height={height} aria-hidden="true" data-magic-phase={view.phase}>
    <defs>
      <linearGradient id={id + 'scan'}><stop offset="0" stopColor="#f3d082" stopOpacity="0"/>
        <stop offset=".85" stopColor="#f3d082" stopOpacity=".2"/><stop offset="1" stopColor="#ffe9b0" stopOpacity=".75"/></linearGradient>
      <mask id={id + 'draw'} maskUnits="userSpaceOnUse" x="0" y="0" width={width} height={height}>
        <path className="magic-route-reveal" key={setup?.id} d={line} pathLength={1}/></mask>
    </defs>
    {zones.map((zone, i) => {
      const top = yAt(zone.high), bottom = yAt(zone.low);
      if (top === null || bottom === null || bottom < 0 || top > height) return null;
      const from = Math.max(0, xAt(zone.firstTime) ?? 0);
      const used = zone.id === setup?.zoneId;
      const labelX = Math.max(from, leftInset) + 7, y = Math.min(top, bottom);
      return <g key={zone.id} className="magic-zone" data-side={zone.price >= (basis?.price ?? 0) ? 'above' : 'below'}
        data-used={used || undefined} style={{'--i': i} as CSSProperties}>
        <rect x={from} width={Math.max(0, endX - from)} y={y} height={Math.max(2, Math.abs(bottom - top))} rx="2"/>
        {!narrow && y > 14 && <text x={labelX} y={y - 5}>{zone.sources.slice(0, 2).join(' + ')
          + (zone.sources.length > 2 ? ' +' + (zone.sources.length - 2) : '') + (zone.holds ? ' · รับ/ต้าน ' + zone.holds + ' ครั้ง' : '')}</text>}
      </g>;
    })}
    {plan.busy && <rect className="magic-scan" key={view.phase} width={Math.max(120, width * .24)} height={height} fill={'url(#' + id + 'scan)'}
      style={{'--scan-end': width + 'px', '--scan-size': -Math.max(120, width * .24) + 'px'} as CSSProperties}/>}
    {setup && <g className="magic-plan-marks" key={setup.id}>
      {!pinned && <>
        {box(setup.entry, setup.stop, 'magic-box-stop')}
        {box(setup.entry, setup.tp1, 'magic-box-target')}
        {setup.tp2 !== undefined && box(setup.tp1, setup.tp2, 'magic-box-target magic-box-far')}
        {box(setup.entryLow, setup.entryHigh, 'magic-box-entry')}
      </>}
      {line && <>
        <path className="magic-route" d={line} mask={'url(#' + id + 'draw)'}/>
        {tip && <path className="magic-route-tip" d="M-9 -5 L2 0 L-9 5 Z" transform={'translate(' + tip.x + ' ' + tip.y + ') rotate(' + angle + ')'}/>}
        {!(narrow && view.collapsed) && route.filter(point => point.step).map(point => <g key={point.step} className="magic-step"
          transform={'translate(' + point.x + ' ' + point.y + ')'}><circle r="9"/><text dy="4">{point.step}</text></g>)}
      </>}
      {tags.map(tag => {
        const size = tag.text.length * 6.6 + 14;
        return <g key={tag.text} className="magic-tag" style={{color: tag.color}}>
          <line x1={Math.max(0, startX ?? 0)} x2={endX} y1={tag.y} y2={tag.y}/>
          <rect x={edge - size - 4} y={tag.at - 10} width={size} height="20" rx="4"/>
          <text x={edge - size / 2 - 4} y={tag.at + 4}>{tag.text}</text>
        </g>;
      })}
    </g>}
  </svg>;
}

const trendIcon = {up: ArrowUp, down: ArrowDown, side: ArrowRight};
const trendName = {up: 'ขึ้น', down: 'ลง', side: 'ออกข้าง'};

function Scanning({view}: {view: MagicView}) {
  const basis = view.basis;
  const steps = [
    {done: true, text: 'อ่านแท่งปิดบนกราฟ ' + view.barCount + ' แท่ง'},
    {done: Boolean(basis), text: basis ? (view.frames.length ? 'เทียบกรอบใหญ่ ' + view.frames.join(' · ') : 'ไม่มีข้อมูลกรอบใหญ่ ใช้กราฟที่เปิด') : 'เทียบกรอบใหญ่'},
    {done: Boolean(basis), text: basis ? 'เจอโซน ' + basis.zones.length + ' จุด คัดได้ ' + basis.setups.length + ' แผน' : 'หาโซนและจุดเข้า'},
    {done: false, text: 'AI เลือกแผนที่น่ารอที่สุด'},
  ];
  const current = steps.findIndex(step => !step.done);
  return <ol className="magic-scan-steps" role="status" aria-live="polite">{steps.map((step, i) =>
    <li key={i} data-state={step.done ? 'done' : i === current ? 'now' : 'next'}>
      {step.done ? <Check size={15}/> : i === current ? <Loader2 size={15}/> : <i/>}{step.text}</li>)}</ol>;
}

export function MagicCard({magic, progress, pinned, narrow, time, label, style}: {
  magic: MagicChartProps; progress?: MagicProgress; pinned: boolean; narrow: boolean; time: string; label: string; style: CSSProperties;
}) {
  const {plan} = magic, view = plan.view!, {basis, reading} = view, setup = plan.active;
  const tools = <div className="magic-card-tools">
    {setup && <button type="button" aria-label={view.hidden ? 'แสดงแผนบนกราฟ' : 'ซ่อนแผนบนกราฟ'} title={view.hidden ? 'แสดงแผนบนกราฟ' : 'ซ่อนแผนบนกราฟ'}
      aria-pressed={view.hidden} onClick={plan.toggleHidden}>{view.hidden ? <EyeOff size={16}/> : <Eye size={16}/>}</button>}
    <button type="button" aria-label={view.collapsed ? 'ขยายแผน' : 'ย่อแผน'} title={view.collapsed ? 'ขยายแผน' : 'ย่อแผน'}
      aria-expanded={!view.collapsed} onClick={plan.toggleCollapsed}>{view.collapsed !== narrow ? <ChevronDown size={17}/> : <ChevronUp size={17}/>}</button>
    <button type="button" aria-label="ปิดแผน" title="ปิดแผน" onClick={plan.close}><X size={16}/></button>
  </div>;
  const p = (value: number) => magicPrice(value, basis?.precision ?? 2);
  const over = setup?.side === 'long' ? 'เหนือ ' : 'ใต้ ';
  const noTrade = basis && setup && progress ? magicNoTrade(basis, setup, progress.state) : null;
  const done = setup?.checks.filter(check => check.ok).length ?? 0;

  if (narrow && view.collapsed) {
    const over = !progress || ['tp2', 'stopped', 'cancelled', 'missed'].includes(progress.state);
    return <section className="magic-dock" aria-label="แผนจากปุ่มวิเศษ" style={{left: style.left, bottom: style.bottom, width: style.width}}>
      {plan.busy && <p role="status"><Loader2 size={16} aria-hidden="true"/>กำลังอ่านกราฟ…</p>}
      {view.phase === 'failed' && <><p role="alert">{view.error}</p>
        <button type="button" onClick={magic.onRun}><RotateCcw size={15}/>ลองใหม่</button></>}
      {view.phase === 'ready' && reading && setup && progress && <>
        {noTrade && <div className="magic-where" role="status"><b>No trade</b><span>{noTrade}</span></div>}
        <div className="magic-picks" role="group" aria-label="เลือกแผน">
          {([['main', 'แผนหลัก', plan.main], ['alt', 'แผนสำรอง', plan.alt]] as const).map(([key, name, item]) => {
            if (!item) return null;
            const chosen = item === setup, side = item.side === 'long' ? 'Buy' : 'Sell';
            const lean = key === 'main' && reading.source === 'ai' && reading.stance !== 'avoid' && !(chosen && over);
            const now = chosen ? key === 'main' && reading.stance === 'avoid' && progress.state === 'waiting' ? 'ยังไม่น่าเล่น'
              : magicShortState(item, progress.state) : '';
            return <button key={key} type="button" data-plan={key} data-side={item.side} aria-pressed={chosen} onClick={() => plan.choose(key)}>
              <b>{item.side === 'long' ? <ArrowUp size={16} aria-hidden="true"/> : <ArrowDown size={16} aria-hidden="true"/>}{lean ? 'เชียร์ ' : ''}{side}</b>
              <small>{key === 'main' && reading.source === 'system' ? 'แผนระบบ' : now && key === 'alt' ? 'สำรอง' : name}{now && ' · ' + now}</small></button>;
          })}
        </div>
        <button type="button" className="magic-dock-tool" aria-label="ดูรายละเอียดแผน" title="ดูรายละเอียดแผน" aria-expanded={false}
          onClick={plan.toggleCollapsed}><ChevronUp size={18}/></button>
      </>}
      <button type="button" className="magic-dock-tool" aria-label="ปิดแผน" title="ปิดแผน" onClick={plan.close}><X size={17}/></button>
    </section>;
  }

  return <section className="magic-card" aria-label="แผนจากปุ่มวิเศษ" data-narrow={narrow || undefined} data-collapsed={view.collapsed || undefined}
    data-side={setup?.side} style={style}>
    <header className="magic-card-head">
      <span className="magic-card-title"><Sparkles size={15} aria-hidden="true"/><b>แผนวิเศษ</b>
        <small>{label}{basis ? ' ' + basis.timeframe : ''}</small></span>
      {tools}
    </header>
    {plan.busy && (view.collapsed ? <p className="magic-card-status" role="status">กำลังอ่านกราฟ…</p> : <Scanning view={view}/>)}
    {view.phase === 'failed' && <div className="magic-card-failed" role="alert"><p>{view.error}</p>
      <button type="button" onClick={magic.onRun}><RotateCcw size={15}/>ลองใหม่</button></div>}
    {view.phase === 'ready' && basis && reading && setup && progress && <>
      <div className="magic-card-lead">
        <div className="magic-lead-top"><span className="magic-stance" data-stance={reading.stance}>{stanceText[reading.stance]}</span><small>{time}</small></div>
        {noTrade && <div className="magic-where" role="status"><b>No trade</b><span>{noTrade}</span></div>}
        <h3>{view.choice === 'alt' ? magicSetupName(setup) : reading.headline}</h3>
        <p className="magic-card-status" role="status" data-state={progress.state}><i aria-hidden="true"/>{magicProgressText(setup, progress.state)}</p>
      </div>
      <dl className="magic-levels">
        <div data-kind="entry"><dt>เข้า</dt><dd>{p(setup.entry)}</dd></div>
        <div data-kind="stop"><dt>SL</dt><dd>{p(setup.stop)}</dd></div>
        <div data-kind="target"><dt>TP1 <small>{setup.rr1.toFixed(1)}R</small></dt><dd>{p(setup.tp1)}</dd></div>
        {setup.tp2 !== undefined && <div data-kind="target"><dt>TP2 <small>{setup.rr2!.toFixed(1)}R</small></dt><dd>{p(setup.tp2)}</dd></div>}
      </dl>
      {!view.collapsed && <div className="magic-card-body">
        {plan.alt && <div className="magic-tabs" role="group" aria-label="เลือกแผน">
          {([['main', 'แผนหลัก', plan.main], ['alt', 'แผนสำรอง', plan.alt]] as const).map(([key, name, item]) =>
            item && <button key={key} type="button" aria-pressed={view.choice === key} data-side={item.side} onClick={() => plan.choose(key)}>
              {name}<b>{item.side === 'long' ? 'Buy' : 'Sell'}</b></button>)}
        </div>}
        <ol className="magic-steps">
          {setup.kind === 'pullback' ? <>
            <li>รอราคาเข้าโซน {p(setup.entryLow)}–{p(setup.entryHigh)}</li>
            <li>เข้าเมื่อแท่ง {basis.timeframe} ปิด{over}{p(setup.entry)}</li>
          </> : <>
            <li>รอแท่ง {basis.timeframe} ปิด{over}{p(setup.entry)}</li>
            <li>รอย้อนทดสอบ {p(setup.entryLow)}–{p(setup.entryHigh)} แล้วปิด{over}โซนอีกครั้ง</li>
          </>}
          <li>เก็บที่ {p(setup.tp1)}{setup.tp2 !== undefined && ' แล้วต่อ ' + p(setup.tp2)}</li>
          <li className="magic-steps-stop">เลิกแผนทันทีเมื่อถึง {p(setup.stop)}</li>
        </ol>
        <div className="magic-trends" aria-label="ทิศแต่ละกรอบเวลา">{basis.trends.map(trend => {
          const Icon = trendIcon[trend.dir];
          return <span key={trend.timeframe} data-dir={trend.dir} title={trend.timeframe + ' ' + trendName[trend.dir]}>
            {trend.timeframe}<Icon size={13} aria-hidden="true"/><em>{trendName[trend.dir]}</em></span>;
        })}</div>
        {view.missing.length > 0 && <p className="magic-note">รอบนี้โหลด {view.missing.join(' · ')} ไม่ทัน แผนจึงยังไม่ได้เทียบกรอบนี้ กดปุ่มวิเศษอีกครั้งเพื่อเทียบให้ครบ</p>}
        {view.choice === 'main' && <div className="magic-story"><p>{reading.story}</p>
          {reading.source === 'ai' && reading.why.length > 0 && <ul>{reading.why.map(item => <li key={item}>{item}</li>)}</ul>}
          {reading.source === 'ai' && reading.caution && <p className="magic-caution">ระวัง: {reading.caution}</p>}</div>}
        <details className="magic-checks" open={reading.source === 'system' || view.choice === 'alt' || undefined}>
          <summary>เช็กลิสต์ผ่าน {done}/{setup.checks.length}<span aria-hidden="true">{setup.checks.map((check, i) => <i key={i} data-ok={check.ok}/>)}</span></summary>
          <ul>{setup.checks.map(check => <li key={check.label} data-ok={check.ok}>{check.ok ? <Check size={14}/> : <X size={14}/>}{check.label}</li>)}
            <li className="magic-source">เป้าแรก: {setup.tp1Source}</li></ul>
        </details>
        <p className="magic-note">เส้นประคือทางที่แผนรอ ไม่ใช่คำทำนาย · R คิดจากขอบเข้าที่เสียเปรียบสุดของโซน แท่งปิดยืนยันไกลกว่านี้ R จะลดลง และยังไม่รวมสเปรด</p>
        <p className="magic-model">{reading.source === 'ai' ? 'DeepSeek V4.1 Flash · OpenRouter'
          : <>แผนจากระบบ · {view.error ?? 'AI ไม่พร้อม'} <button type="button" onClick={plan.retry}>ให้ AI อ่านอีกครั้ง</button></>}</p>
        <footer className="magic-actions">
          <button type="button" className="magic-pin" disabled={pinned} onClick={magic.onPin}>{pinned ? <Check size={15}/> : <Pin size={15}/>}{pinned ? 'อยู่บนกราฟแล้ว' : 'ตรึงลงกราฟ'}</button>
          <button type="button" onClick={magic.onReport}><FileText size={15}/>รายงานละเอียด</button>
          <button type="button" onClick={magic.onRun} aria-label="วิเคราะห์ใหม่" title={'วิเคราะห์ใหม่ · ' + magicWaitText(basis, setup)}><RotateCcw size={15}/></button>
        </footer>
      </div>}
    </>}
  </section>;
}
