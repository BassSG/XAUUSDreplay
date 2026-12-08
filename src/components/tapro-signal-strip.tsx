import {useEffect, useRef} from 'react';
import {ArrowDownRight, ArrowUpRight} from 'lucide-react';
import {activeTaproOrders, taproOrderDesignation, type TaproOrder} from '../lib/tapro-orders';
import './tapro-signal-strip.css';

function price(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : value.toFixed(2);
}

function rewardRisk(order: TaproOrder): string | null {
  if (order.entry === null || order.sl === null || order.tp === null) return null;
  const risk = Math.abs(order.entry - order.sl);
  const reward = Math.abs(order.tp - order.entry);
  if (!(risk > 0) || !(reward > 0)) return null;
  return (reward / risk).toFixed(2);
}

export default function TaproSignalStrip({orders, asOf}: {orders: TaproOrder[]; asOf: number}) {
  const signals = activeTaproOrders(orders, asOf, 8);
  const strip = useRef<HTMLDivElement>(null);
  const firstKey = signals[0] ? JSON.stringify([signals[0].runId, signals[0].username, signals[0].state]) : '';
  useEffect(() => {
    // A new signal is prepended, so keep the newest ticket in view instead of
    // leaving the strip anchored to an older card.
    if (firstKey) strip.current?.scrollTo({left: 0});
  }, [firstKey]);
  if (!signals.length) return null;
  return <div ref={strip} className="tapro-signal-strip" role="list" aria-label="TAPro Signal" tabIndex={0}>
    {signals.map(order => {
      const designation = taproOrderDesignation(order);
      const Direction = order.side === 'SELL' ? ArrowDownRight : ArrowUpRight;
      const rr = rewardRisk(order);
      return <article className="tapro-signal-card" data-state={order.state}
        data-side={order.side ? order.side.toLowerCase() : 'signal'} role="listitem"
        key={JSON.stringify([order.runId, order.username])}
        aria-label={`${order.state} ${designation}, Entry ${price(order.entry)}, SL ${price(order.sl)}, TP ${price(order.tp)}`}>
        <header>
          <span className="tapro-signal-state"><i aria-hidden="true"/>{order.state}</span>
          <strong className="tapro-signal-side">
            {order.side && <Direction size={14} strokeWidth={2.6} aria-hidden="true"/>}
            <span>{designation}</span>
          </strong>
          {rr && <span className="tapro-signal-rr" title="Reward / risk from Entry, SL and TP">R:R {rr}</span>}
        </header>
        <dl>
          <div className="tapro-level" data-level="entry"><dt>Entry</dt><dd>{price(order.entry)}</dd></div>
          <div className="tapro-level" data-level="sl"><dt>SL</dt><dd>{price(order.sl)}</dd></div>
          <div className="tapro-level" data-level="tp"><dt>TP</dt><dd>{price(order.tp)}</dd></div>
        </dl>
        {order.terminalTimeBasis === 'updated-at-estimate' && <div className="tapro-signal-time-note">End time estimated from UpdatedAt</div>}
        {order.terminalTimeBasis === 'scheduled-expiry-estimate' && <div className="tapro-signal-time-note">End time estimated from scheduled expiry</div>}
      </article>;
    })}
  </div>;
}
