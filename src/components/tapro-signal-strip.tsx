import {activeTaproOrders, taproOrderDesignation, type TaproOrder} from '../lib/tapro-orders';
import './tapro-signal-strip.css';

function price(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : value.toFixed(2);
}

export default function TaproSignalStrip({orders, asOf}: {orders: TaproOrder[]; asOf: number}) {
  const signals = activeTaproOrders(orders, asOf, 8);
  if (!signals.length) return null;
  return <div className="tapro-signal-strip" role="list" aria-label="TAPro Signal" tabIndex={0}>
    {signals.map(order => {
      const designation = taproOrderDesignation(order);
      return <article className="tapro-signal-card" data-state={order.state} role="listitem" key={JSON.stringify([order.runId, order.username])}
        aria-label={`${order.state} ${designation}, Entry ${price(order.entry)}, SL ${price(order.sl)}, TP ${price(order.tp)}`}>
        <header><span className="tapro-signal-state">{order.state}</span><strong>{designation}</strong></header>
        <dl>
          <div><dt>Entry</dt><dd>{price(order.entry)}</dd></div>
          <div><dt>SL</dt><dd>{price(order.sl)}</dd></div>
          <div><dt>TP</dt><dd>{price(order.tp)}</dd></div>
        </dl>
        {order.terminalTimeBasis === 'updated-at-estimate' && <div className="tapro-signal-time-note">End time estimated from UpdatedAt</div>}
        {order.terminalTimeBasis === 'scheduled-expiry-estimate' && <div className="tapro-signal-time-note">End time estimated from scheduled expiry</div>}
      </article>;
    })}
  </div>;
}
