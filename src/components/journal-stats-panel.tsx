import {useEffect, useId, useMemo, useState, type ReactNode} from 'react';
import {BarChart3, CalendarDays, Database, Tag, Target, TrendingDown, TrendingUp} from 'lucide-react';
import type {Trade} from '../lib/engine';
import {
  buildCurve, buildJournalSnapshot, filterClosedTrades, groupBySession, groupBySetup,
  journalRangeLabels, reviewBuckets, summarize, type JournalCurvePoint, type JournalRange,
  type JournalReview, type JournalSummary,
} from '../lib/journal-stats';
import {loadJournalStats, saveJournalStats} from '../lib/storage';

const number = (n: number, digits = 2) => new Intl.NumberFormat('en-US', {
  minimumFractionDigits: digits, maximumFractionDigits: digits,
}).format(Number.isFinite(n) ? n : 0);
const money = (n: number) => (n < 0 ? '−' : '') + '$' + number(Math.abs(n));
const signedMoney = (n: number) => n > 0 ? '+$' + number(n) : n < 0 ? '−$' + number(-n) : '$0.00';
const signed = (n: number, digits = 2) => (n > 0 ? '+' : '') + number(n, digits);
const percent = (n: number) => number(n, 1) + '%';
const clock = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
});
const shortDate = new Intl.DateTimeFormat('th-TH', {timeZone: 'Asia/Bangkok', day: '2-digit', month: 'short'});

function profitFactor(summary: JournalSummary): string {
  if (!summary.trades) return '—';
  if (summary.grossLoss === 0) return summary.grossProfit > 0 ? '∞' : '—';
  return number(summary.profitFactor ?? 0);
}

function winRate(summary: JournalSummary): string {
  return summary.trades ? percent(summary.winRate) : '—';
}

function tone(n: number): string {
  return n > 0 ? 'positive' : n < 0 ? 'negative' : 'muted';
}

function Stat({label, value, detail, tone: color = '', icon}: {
  label: string; value: string; detail: string; tone?: string; icon: ReactNode;
}) {
  return <div className="journal-stat">
    <span className="journal-stat-label">{icon}{label}</span>
    <strong className={color}>{value}</strong>
    <small>{detail}</small>
  </div>;
}

function EquityCurve({points}: {points: JournalCurvePoint[]}) {
  const gradient = 'journal-fill-' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!points.length) return <div className="journal-curve-empty">
    <BarChart3 size={22}/>
    <span>ยังไม่มีออเดอร์ที่ปิดในช่วงนี้</span>
  </div>;
  const sampled = points.length > 240
    ? points.filter((_, index) => index % Math.ceil(points.length / 240) === 0 || index === points.length - 1)
    : points;
  const values = sampled.map(point => point.r);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const width = 640, height = 220, left = 48, right = 14, top = 18, bottom = 30;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const x = (index: number) => left + (sampled.length === 1 ? plotWidth / 2 : index / (sampled.length - 1) * plotWidth);
  const y = (value: number) => top + (max - value) / span * plotHeight;
  const line = sampled.map((point, index) => `${x(index).toFixed(1)},${y(point.r).toFixed(1)}`).join(' ');
  const zero = y(0);
  const ticks = [...new Set([max, (max + min) / 2, min])];
  const plotted = sampled.map((point, index) => ({x: x(index), y: y(point.r), r: point.r}));
  const areas: {positive: boolean; points: string}[] = [];
  let run: typeof plotted = [];
  let sign = 0;
  const flush = () => {
    if (run.length > 1) {
      const first = run[0], last = run[run.length - 1];
      areas.push({
        positive: sign > 0,
        points: `${first.x.toFixed(1)},${zero.toFixed(1)} ${run.map(point => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ')} ${last.x.toFixed(1)},${zero.toFixed(1)}`,
      });
    }
    run = [];
  };
  for (const point of plotted) {
    const next = point.r >= 0 ? 1 : -1;
    if (sign === 0) { sign = next; run = [point]; continue; }
    if (next === sign) { run.push(point); continue; }
    const previous = run[run.length - 1];
    const ratio = previous.r / (previous.r - point.r);
    const crossing = {x: previous.x + (point.x - previous.x) * ratio, y: zero, r: 0};
    run.push(crossing);
    flush();
    sign = next;
    run = [crossing, point];
  }
  flush();
  const last = sampled.at(-1)!;
  return <svg className="journal-curve" viewBox={`0 0 ${width} ${height}`} role="img"
    aria-label={`Equity curve สะสม ${signed(last.r)} R จาก ${sampled.length} จุด`}>
    <defs>
      <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#d7b46a" stopOpacity=".28"/>
        <stop offset="100%" stopColor="#d7b46a" stopOpacity="0"/>
      </linearGradient>
    </defs>
    {ticks.map(tick => <g key={tick}>
      <line x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} stroke={tick === 0 ? '#536177' : '#25303c'} strokeWidth={tick === 0 ? 1.2 : 1}/>
      <text x={left - 8} y={y(tick) + 4} textAnchor="end" fill="#71839b" fontSize="10">{signed(tick, 1)}</text>
    </g>)}
    {areas.map((area, index) => <polygon key={index} points={area.points}
      fill={area.positive ? `url(#${gradient})` : '#ef7a8716'}/>)}
    <polyline points={line} fill="none" stroke="#d7b46a" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round"/>
    {sampled.length <= 20 && sampled.map((point, index) =>
      <circle key={point.time + ':' + index} cx={x(index)} cy={y(point.r)} r="2.6" fill="#101720" stroke="#e8cc8d" strokeWidth="1.5"/>)}
    <circle cx={x(sampled.length - 1)} cy={y(last.r)} r="4" fill={last.r >= 0 ? '#35c4a0' : '#ef7a87'}/>
    <text x={left} y={height - 7} fill="#71839b" fontSize="10">{shortDate.format(sampled[0].time * 1000)}</text>
    <text x={width - right} y={height - 7} textAnchor="end" fill="#71839b" fontSize="10">{shortDate.format(last.time * 1000)}</text>
  </svg>;
}

function GroupList({groups, empty}: {groups: ReturnType<typeof groupBySetup>; empty: string}) {
  if (!groups.length) return <p className="journal-empty">{empty}</p>;
  return <div className="journal-group-list">{groups.map(group => <div className="journal-group-row" key={group.key}>
    <div className="journal-group-name">
      <strong>{group.label}</strong>
      <small>{group.summary.trades} เทรด · ชนะ {winRate(group.summary)}</small>
    </div>
    <div className="journal-group-value">
      <strong className={tone(group.summary.totalPnl)}>{signedMoney(group.summary.totalPnl)}</strong>
      <small className={tone(group.summary.totalR)}>{signed(group.summary.totalR)} R</small>
    </div>
  </div>)}</div>;
}

export default function JournalStatsPanel({sessionId, trades, setups}: {
  sessionId: string;
  trades: Trade[];
  setups: Record<string, string>;
}) {
  const [range, setRange] = useState<JournalRange>('all');
  const [review, setReview] = useState<JournalReview>('daily');
  const [saved, setSaved] = useState<{signature: string; at: number} | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const snapshot = useMemo(() => buildJournalSnapshot(sessionId, trades, setups), [sessionId, trades, setups]);
  const allClosed = useMemo(() => filterClosedTrades(trades, 'all'), [trades]);
  const filtered = useMemo(() => filterClosedTrades(trades, range), [trades, range]);
  const summary = useMemo(() => summarize(filtered), [filtered]);
  const bySetup = useMemo(() => groupBySetup(filtered, setups), [filtered, setups]);
  const bySession = useMemo(() => groupBySession(filtered), [filtered]);
  const curve = useMemo(() => buildCurve(filtered), [filtered]);
  const buckets = useMemo(() => reviewBuckets(filtered, review), [filtered, review]);
  const tagged = allClosed.filter(trade => (setups[trade.id] || '').trim()).length;
  const maxBucket = Math.max(1, ...buckets.map(bucket => Math.abs(bucket.summary.totalPnl)));

  useEffect(() => {
    let active = true;
    setSaved(null);
    loadJournalStats(sessionId).then(row => {
      if (active && row) setSaved({signature: row.signature, at: row.computedAt});
    }).catch(() => {});
    return () => { active = false; };
  }, [sessionId]);

  useEffect(() => {
    let active = true;
    setSaveState('saving');
    const timer = setTimeout(() => {
      saveJournalStats(snapshot).then(() => {
        if (!active) return;
        setSaved({signature: snapshot.signature, at: snapshot.computedAt});
        setSaveState('saved');
      }).catch(() => { if (active) setSaveState('error'); });
    }, 700);
    return () => { active = false; clearTimeout(timer); };
  }, [snapshot.signature, snapshot.sessionId]);

  const current = saved?.signature === snapshot.signature;
  return <section className="journal-stats" aria-label="สถิติ Journal">
    <header className="journal-stats-head">
      <div>
        <span className="eyebrow">JOURNAL ANALYTICS</span>
        <h2><BarChart3 size={20}/>สถิติ Journal</h2>
        <p>คำนวณจากออเดอร์ที่ปิดครบแล้วเท่านั้น · ไม่รวม Position ที่ยังเปิด</p>
      </div>
      <div className="journal-range" role="group" aria-label="ช่วงเวลาของสถิติ">
        {(Object.keys(journalRangeLabels) as JournalRange[]).map(value =>
          <button key={value} type="button" className={range === value ? 'selected' : ''}
            onClick={() => setRange(value)}>{journalRangeLabels[value]}</button>)}
      </div>
    </header>

    {!snapshot.summary.trades && <div className="journal-stats-empty">
      <Target size={26}/>
      <div><strong>ยังไม่มีออเดอร์ที่ปิด</strong><p>ปิดออเดอร์อย่างน้อย 1 ใบใน Replay สถิติจะคำนวณให้ทันที</p></div>
    </div>}

    <div className="journal-kpis">
      <Stat label="จำนวนเทรด" value={String(summary.trades)} icon={<BarChart3 size={13}/>}
        detail={`${summary.wins} ชนะ · ${summary.losses} แพ้ · ${summary.breakeven} เสมอ`}/>
      <Stat label="Win rate" value={winRate(summary)} tone={summary.wins ? 'positive' : ''} icon={<TrendingUp size={13}/>}
        detail={`จาก ${summary.trades} ออเดอร์ที่ปิด`}/>
      <Stat label="Average win" value={summary.wins ? '+$' + number(summary.averageWin) : '—'} tone={summary.wins ? 'positive' : ''} icon={<TrendingUp size={13}/>}
        detail="เฉลี่ยเฉพาะเทรดที่ชนะ"/>
      <Stat label="Average loss" value={summary.losses ? '−$' + number(summary.averageLoss) : '—'} tone={summary.losses ? 'negative' : ''} icon={<TrendingDown size={13}/>}
        detail="เฉลี่ยเฉพาะเทรดที่แพ้"/>
      <Stat label="Profit factor" value={profitFactor(summary)} tone={summary.profitFactor === null ? (summary.grossProfit > 0 ? 'positive' : '') : summary.profitFactor >= 1 ? 'positive' : 'negative'} icon={<BarChart3 size={13}/>}
        detail={`กำไร $${number(summary.grossProfit)} ÷ ขาดทุน $${number(summary.grossLoss)}`}/>
      <Stat label="Expectancy" value={summary.trades ? signedMoney(summary.expectancy) : '—'} tone={tone(summary.expectancy)} icon={<Target size={13}/>}
        detail={`${signed(summary.expectancyR)} R ต่อเทรด`}/>
      <Stat label="ผลรวม R" value={summary.trades ? signed(summary.totalR) + ' R' : '—'} tone={tone(summary.totalR)} icon={<TrendingUp size={13}/>}
        detail={`P&L ${signedMoney(summary.totalPnl)}`}/>
    </div>

    <section className="journal-curve-card">
      <div className="journal-section-head">
        <div><h3>Equity curve · สะสม R</h3><small>เรียงตามเวลาที่ออเดอร์ปิด · เริ่มที่ 0 R</small></div>
        <strong className={tone(summary.totalR)}>{summary.trades ? signed(summary.totalR) + ' R' : '—'}</strong>
      </div>
      <EquityCurve points={curve}/>
      <div className="journal-curve-foot">
        <span>{summary.firstTime ? clock.format(summary.firstTime * 1000) : '—'}</span>
        <span>{summary.trades} เทรด · {journalRangeLabels[range]}</span>
        <span>{summary.lastTime ? clock.format(summary.lastTime * 1000) : '—'}</span>
      </div>
    </section>

    <div className="journal-breakdowns">
      <section className="journal-breakdown">
        <div className="journal-section-head">
          <div><h3>ตาม Setup / Tag</h3><small>{tagged ? `ติดแท็กแล้ว ${tagged} เทรด` : 'ยังไม่ได้ติดแท็ก'}</small></div>
          <Tag size={16}/>
        </div>
        <GroupList groups={bySetup} empty="ยังไม่มีออเดอร์ในช่วงนี้"/>
        <p className="journal-hint">พิมพ์ Setup / Tag ในตาราง Trade journal ด้านล่าง เช่น Breakout, Pullback, Reversal</p>
      </section>
      <section className="journal-breakdown">
        <div className="journal-section-head">
          <div><h3>ตาม Session</h3><small>เวลาไทย · แยกตามเวลาเข้าเทรด</small></div>
          <CalendarDays size={16}/>
        </div>
        <GroupList groups={bySession} empty="ยังไม่มีออเดอร์ในช่วงนี้"/>
        <p className="journal-hint">Asia 07–15 · London 15–20 · New York 20–04 · Late 04–07</p>
      </section>
    </div>

    <section className="journal-review">
      <div className="journal-section-head">
        <div><h3>Daily / Weekly review</h3><small>ใช้เวลาที่ออเดอร์ปิด · ล่าสุดก่อน</small></div>
        <div className="journal-toggle" role="group" aria-label="มุมมองรีวิว">
          <button type="button" className={review === 'daily' ? 'selected' : ''} onClick={() => setReview('daily')}>รายวัน</button>
          <button type="button" className={review === 'weekly' ? 'selected' : ''} onClick={() => setReview('weekly')}>รายสัปดาห์</button>
        </div>
      </div>
      {buckets.length ? <div className="journal-review-list">{buckets.map(bucket => <div className="journal-review-row" key={bucket.key}>
        <div className="journal-review-name">
          <strong>{bucket.label}</strong>
          <small>{bucket.summary.trades} เทรด · ชนะ {winRate(bucket.summary)} · PF {profitFactor(bucket.summary)}</small>
          <span className="journal-review-track"><span className={tone(bucket.summary.totalPnl)}
            style={{width: `${Math.max(3, Math.abs(bucket.summary.totalPnl) / maxBucket * 100)}%`}}/></span>
        </div>
        <div className="journal-review-value">
          <strong className={tone(bucket.summary.totalPnl)}>{signedMoney(bucket.summary.totalPnl)}</strong>
          <small className={tone(bucket.summary.totalR)}>{signed(bucket.summary.totalR)} R</small>
        </div>
      </div>)}</div> : <p className="journal-empty">ยังไม่มีออเดอร์ในช่วงนี้</p>}
    </section>

    <footer className="journal-stats-foot">
      <span className={saveState === 'error' ? 'negative' : current ? 'positive' : 'muted'}>
        <Database size={13}/>
        {saveState === 'error' ? 'บันทึกสถิติไม่สำเร็จ' : saveState === 'saving' && !current ? 'กำลังบันทึกสถิติ…' : current ? `บันทึกในเครื่องแล้ว · ${snapshot.summary.trades} เทรด · ${clock.format(saved?.at ?? snapshot.computedAt)}` : 'สถิติใหม่รอการบันทึก'}
      </span>
      <span>IndexedDB · เก็บเฉพาะเครื่องนี้ · ไม่มีคลาวด์ซิงก์</span>
    </footer>
  </section>;
}
