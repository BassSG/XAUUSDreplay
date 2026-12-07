import {useEffect,useMemo,useState} from 'react';
import {
  mergeTaproOrders,
  parseTaproCsv,
  taproDrawings,
  taproEndpoint,
  taproEventsPath,
  taproStreamPath,
  type TaproOrder,
} from './tapro-orders.ts';
import {parseTaproAt, parseTaproWebhookEvent, type TaproWebhookEvent} from './tapro-webhook-schema.ts';

const refreshMs = 60_000;
export type TaproReceiverMode = 'connecting' | 'live' | 'csv';

export function useTaproOrders(enabled: boolean, asOf: number, seconds: number, max = 8) {
  const [orders, setOrders] = useState<TaproOrder[]>([]);
  const [events, setEvents] = useState<TaproWebhookEvent[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [lastSync, setLastSync] = useState<number | null>(null);
  const [lastEvent, setLastEvent] = useState<number | null>(null);
  const [receiver, setReceiver] = useState<TaproReceiverMode>('connecting');

  useEffect(() => {
    if (!enabled) {
      setOrders([]); setEvents([]); setError(''); setLoading(false); setLastSync(null); setLastEvent(null); setReceiver('connecting');
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setInterval> | undefined;
    const load = async () => {
      if (!alive) return;
      setLoading(true);
      try {
        const response = await fetch(taproEndpoint + '&_=' + Math.floor(Date.now() / refreshMs), {cache: 'no-store'});
        if (!response.ok) throw Error('TAPro ' + response.status);
        const rows = parseTaproCsv(await response.text());
        if (!alive) return;
        setOrders(rows); setError(''); setLastSync(Date.now());
      } catch (reason) {
        if (alive) setError(reason instanceof Error ? reason.message : 'โหลด TAPro Signal ไม่สำเร็จ');
      } finally {
        if (alive) setLoading(false);
      }
    };
    void load();
    timer = setInterval(() => void load(), refreshMs);
    return () => { alive = false; if (timer) clearInterval(timer); };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let stream: EventSource | undefined;
    const add = (event: TaproWebhookEvent) => {
      if (!alive) return;
      setEvents(previous => previous.some(item => item.eventId === event.eventId) ? previous : [...previous, event]);
      const at = parseTaproAt(event.at);
      if (at !== null) setLastEvent(at);
    };
    const loadEvents = async () => {
      try {
        const response = await fetch(taproEventsPath + '?limit=500', {cache: 'no-store'});
        if (!response.ok) return;
        const data = await response.json();
        if (!Array.isArray(data?.events)) return;
        for (const item of data.events) {
          const valid = parseTaproWebhookEvent(item);
          if (valid.ok) add(valid.event);
        }
        if (alive) setReceiver(previous => previous === 'live' ? 'live' : 'csv');
      } catch { /* The receiver is optional; CSV remains the source. */ }
    };
    void loadEvents();
    try {
      stream = new EventSource(taproStreamPath);
      stream.onopen = () => { if (alive) setReceiver('live'); };
      stream.onmessage = message => {
        try {
          const valid = parseTaproWebhookEvent(JSON.parse(message.data));
          if (valid.ok) add(valid.event);
        } catch { /* Ignore malformed events. */ }
      };
      stream.onerror = () => {
        if (!alive) return;
        setReceiver('csv');
        stream?.close();
        stream = undefined;
      };
    } catch {
      setReceiver('csv');
    }
    return () => {
      alive = false;
      stream?.close();
    };
  }, [enabled]);

  const merged = useMemo(() => enabled ? mergeTaproOrders(orders, events) : [], [enabled, orders, events]);
  const drawings = useMemo(() => enabled ? taproDrawings(merged, asOf, seconds, max) : [], [enabled, merged, asOf, seconds, max]);
  return {orders: merged, drawings, error, loading, lastSync, lastEvent, receiver};
}
