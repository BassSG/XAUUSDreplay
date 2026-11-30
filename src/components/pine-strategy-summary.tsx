import type {PineAlert, PineStrategySummary, PineStrategyTrade} from '../lib/live-pine';

const money = (n: number) => (n < 0 ? '−' : '') + '$' + Math.abs(n).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const signed = (n: number) => (n > 0 ? '+' : '') + n.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const clock = new Intl.DateTimeFormat('th-TH', {timeZone: 'Asia/Bangkok', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false});

function tradeSide(trade: PineStrategyTrade) {
  return trade.size >= 0 ? 'LONG' : 'SHORT';
}

function TradeRow({trade}: {trade: PineStrategyTrade}) {
  const tone = (trade.profit ?? 0) >= 0 ? 'positive' : 'negative';
  return <tr>
    <td><span className={trade.size >= 0 ? 'positive' : 'negative'}>{tradeSide(trade)}</span><small>{trade.entryId || '—'}</small></td>
    <td>{clock.format(trade.entryTime * 1000)}<small>{trade.entryPrice}</small></td>
    <td>{trade.exitTime ? clock.format(trade.exitTime * 1000) : 'เปิดอยู่'}<small>{trade.exitPrice ?? '—'}</small></td>
    <td className={tone}>{trade.profit === undefined ? '—' : money(trade.profit)}</td>
  </tr>;
}

export default function PineStrategySummary({strategies, alerts, stale = []}: {strategies: PineStrategySummary[]; alerts: PineAlert[]; stale?: string[]}) {
  if (!strategies.length && !alerts.length) return null;
  return <section className="pine-strategy-summary" aria-label="ผล Pine Strategy และ alerts">
    {stale.length > 0 && <p className="pine-stale-note" role="status">ผลเก่า · ใช้ผลที่เคยแสดงจริงก่อนหน้า: {stale.join(', ')}</p>}
    {strategies.map(strategy => {
      const closed = strategy.closedTrades;
      const winRate = closed ? strategy.winTrades / closed * 100 : 0;
      const recent = strategy.trades.slice(-6).reverse();
      const isStale = stale.includes(strategy.indicatorName) || stale.includes(strategy.title);
      return <article className="pine-strategy-card" key={strategy.indicatorId}>
        <header>
          <div><span className="eyebrow">PINE STRATEGY · SIMULATED{isStale && <span className="pine-stale-pill">ผลเก่า</span>}</span><h4>{strategy.title}</h4></div>
          <span className={strategy.netprofit >= 0 ? 'pine-strategy-profit positive' : 'pine-strategy-profit negative'}>{money(strategy.netprofit)}</span>
        </header>
        <div className="pine-strategy-stats">
          <div><span>Equity</span><strong>{money(strategy.equity)}</strong></div>
          <div><span>Closed trades</span><strong>{closed}</strong><small>{strategy.winTrades}W · {strategy.lossTrades}L</small></div>
          <div><span>Win rate</span><strong>{closed ? winRate.toFixed(1) + '%' : '—'}</strong></div>
          <div><span>Max drawdown</span><strong className="negative">{money(strategy.maxDrawdown)}</strong></div>
          <div><span>Open</span><strong>{strategy.openTrades}</strong><small>{money(strategy.openprofit)} floating</small></div>
        </div>
        {recent.length > 0 && <div className="pine-strategy-trades"><table>
          <thead><tr><th>Side</th><th>Entry</th><th>Exit</th><th>P/L</th></tr></thead>
          <tbody>{recent.map((trade, index) => <TradeRow key={(trade.entryId || 'trade') + ':' + index} trade={trade}/>)}</tbody>
        </table></div>}
        <p className="chart-hint">จำลองคำสั่งใน PineTS เท่านั้น · ไม่เชื่อมกับสมุดออเดอร์หรือส่งคำสั่งจริง</p>
      </article>;
    })}
    {alerts.length > 0 && <article className="pine-alert-card">
      <header><div><span className="eyebrow">PINE ALERTS</span><h4>Alert ล่าสุด</h4></div><span className="pill">{alerts.length}</span></header>
      <ul>{alerts.slice(-6).reverse().map((alert, index) => <li key={(alert.id || 'alert') + ':' + alert.time + ':' + index}>
        <span>{clock.format(alert.time * 1000)}</span><strong>{alert.title || alert.id || 'Alert'}</strong><small>{alert.message || alert.type}</small>
      </li>)}</ul>
      <p className="chart-hint">เป็น event จาก alertcondition()/alert() ใน PineTS · ไม่ได้ส่ง push หรือคำสั่งจริง</p>
    </article>}
  </section>;
}
