import {useEffect,useMemo,useState} from 'react';
import {
  getTaproSheetSnapshot,
  loadTaproSheetOrders,
  mergeTaproOrders,
  taproDrawings,
  type TaproOrder,
  type TaproSheetName,
} from './tapro-orders.ts';
import {parseTaproAt, parseTaproWebhookEvent, type TaproWebhookEvent} from './tapro-webhook-schema.ts';
import {taproReceiverConfig, taproReceiverLabel, type TaproReceiverMode} from './tapro-receiver-config.ts';

const refreshMs = 60_000;
const eventRefreshMs = 30_000;
// Build-time opt-in. Empty on GitHub Pages, so the static site never calls
// /api/* and never implies that a webhook is connected.
const receiverConfig = taproReceiverConfig(import.meta.env.VITE_TAPRO_RECEIVER_URL, import.meta.env.DEV);

// The page owns the sheet snapshots; Live and Replay each mount their own hook.
const sheetState = {
  cache: new Map<TaproSheetName, TaproOrder[]>(),
  failed: new Set<TaproSheetName>(),
  latestSettled: new Map<TaproSheetName, number>(),
  latestSuccessful: new Map<TaproSheetName, number>(),
};
type SheetListener = (orders: TaproOrder[], warnings: TaproSheetName[]) => void;
const sheetListeners = new Set<SheetListener>();
const broadcastSheets: SheetListener = (orders, warnings) => {
  for (const listen of sheetListeners) listen(orders, warnings);
};

export type {TaproReceiverMode} from './tapro-receiver-config.ts';

export function useTaproOrders(enabled: boolean, asOf: number, seconds: number, max = 8) {
  const [orders, setOrders] = useState<TaproOrder[]>([]);
  const [events, setEvents] = useState<TaproWebhookEvent[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [lastSync, setLastSync] = useState<number | null>(null);
  const [lastEvent, setLastEvent] = useState<number | null>(null);
  const [receiver, setReceiver] = useState<TaproReceiverMode>('csv');

  useEffect(() => {
    if (!enabled) {
      setOrders([]); setEvents([]); setError(''); setLoading(false); setLastSync(null); setLastEvent(null); setReceiver('csv');
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setInterval> | undefined;
    const showSheets: SheetListener = (rows, warnings) => {
      setOrders(rows);
      setError(warnings.length ? 'โหลด TAPro ไม่สำเร็จ: ' + warnings.join(', ') : '');
      if (sheetState.cache.size) setLastSync(Date.now());
    };
    sheetListeners.add(showSheets);
    const {orders: cachedOrders, warnings} = getTaproSheetSnapshot(sheetState);
    showSheets(cachedOrders, warnings);
    const load = async () => {
      if (!alive) return;
      setLoading(true);
      try {
        await loadTaproSheetOrders(Math.floor(Date.now() / refreshMs), fetch, {
          ...sheetState,
          onUpdate: broadcastSheets,
        });
      } finally {
        if (alive) setLoading(false);
      }
    };
    void load();
    timer = setInterval(() => void load(), refreshMs);
    return () => {
      alive = false;
      sheetListeners.delete(showSheets);
      if (timer) clearInterval(timer);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) { setReceiver('csv'); return; }
    if (!receiverConfig.enabled) { setReceiver('csv'); return; }
    let alive = true;
    let polling = false;
    let stream: EventSource | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    const add = (event: TaproWebhookEvent) => {
      if (!alive) return;
      setEvents(previous => previous.some(item => item.eventId === event.eventId) ? previous : [...previous, event]);
      const at = parseTaproAt(event.at);
      if (at !== null) setLastEvent(at);
    };
    const loadEvents = async () => {
      try {
        const response = await fetch(receiverConfig.eventsUrl + '?limit=500', {cache: 'no-store'});
        if (!response.ok) return;
        const data = await response.json();
        if (!Array.isArray(data?.events)) return;
        for (const item of data.events) {
          const valid = parseTaproWebhookEvent(item);
          if (valid.ok) add(valid.event);
        }
        // A working events endpoint is a real receiver path, but polling is
        // not a live stream: show Events until the SSE connection opens.
        polling = true;
        if (alive) setReceiver(previous => previous === 'live' ? 'live' : 'events');
      } catch { /* The receiver is optional; CSV remains the source. */ }
    };
    void loadEvents();
    timer = setInterval(() => void loadEvents(), eventRefreshMs);
    try {
      stream = new EventSource(receiverConfig.streamUrl);
      stream.onopen = () => { if (alive) setReceiver('live'); };
      stream.onmessage = message => {
        try {
          const valid = parseTaproWebhookEvent(JSON.parse(message.data));
          if (valid.ok) add(valid.event);
        } catch { /* Ignore malformed events. */ }
      };
      stream.onerror = () => {
        if (!alive) return;
        // Polling may still work (for example a Worker without SSE); drop the
        // Live claim and fall back to the source that actually answered.
        stream?.close();
        stream = undefined;
        setReceiver(polling ? 'events' : 'csv');
      };
    } catch { /* Polling above keeps working. */ }
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
      stream?.close();
    };
  }, [enabled]);

  const merged = useMemo(() => enabled ? mergeTaproOrders(orders, events, asOf) : [], [enabled, orders, events, asOf]);
  const drawings = useMemo(() => enabled ? taproDrawings(merged, asOf, seconds, max) : [], [enabled, merged, asOf, seconds, max]);
  return {
    orders: merged,
    drawings,
    error: enabled ? error : '',
    loading,
    lastSync,
    lastEvent,
    receiver,
    receiverLabel: taproReceiverLabel(receiver),
    receiverEnabled: receiverConfig.enabled,
  };
}
