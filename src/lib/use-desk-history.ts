import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {Bar} from './engine.ts';
import {
  deskHistoryContextKey, evaluateDeskHistoryFollowUp, mergeDeskHistory, parseDeskHistoryStore,
  readDeskHistoryPinsVisible, writeDeskHistoryPinsVisible,
  DESK_HISTORY_LIMIT, type DeskHistoryContext, type DeskHistoryFollowUp,
  type DeskHistoryOverlayData, type DeskHistoryPinData, type DeskHistoryRecord,
  type DeskHistorySaveInput,
} from './desk-history.ts';
import {loadDeskHistoryValue, saveDeskHistoryRecord} from './storage.ts';
import {goldHistoryDisplay} from './gold-card-display.ts';

export type DeskHistoryEntry = {
  record: DeskHistoryRecord;
  followUp: DeskHistoryFollowUp;
  anchorLoaded: boolean;
  expiredSinceClick: boolean;
};
export type DeskHistoryWriteState = {state: 'idle' | 'saving' | 'saved' | 'error'; message?: string; at?: number};
export type DeskHistoryController = {
  context: DeskHistoryContext | null;
  contextKey: string;
  views: DeskHistoryEntry[];
  selectedId: string | null;
  selected: DeskHistoryEntry | undefined;
  /** Null closes the detail and the list it was opened from. */
  select: (id: string | null) => void;
  /** Presses behind the chart badge that was opened, newest first; empty when it stood for one press. */
  group: DeskHistoryEntry[];
  /** Opens a chart badge: one press goes straight to its detail, several go to a list. */
  openPins: (ids: readonly string[]) => void;
  /** From a press back to the list of its badge. */
  backToGroup: () => void;
  save: (input: DeskHistorySaveInput) => Promise<{ok: boolean; error?: string; record?: DeskHistoryRecord}>;
  pins: DeskHistoryPinData[];
  overlay: DeskHistoryOverlayData | null;
  pinsVisible: boolean;
  setPinsVisible: (visible: boolean) => void;
  togglePinsVisible: () => void;
  storage: {
    phase: 'idle' | 'loading' | 'ready' | 'error';
    readError?: string;
    notice?: string;
    skipped: number;
    write: DeskHistoryWriteState;
  };
  limit: number;
};

type HistoryLoadState = {
  key: string;
  phase: 'idle' | 'loading' | 'ready' | 'error';
  records: DeskHistoryRecord[];
  skipped: number;
  readError?: string;
  notice?: string;
};

const noGroup: readonly string[] = [];
const emptyLoad: HistoryLoadState = {key: '', phase: 'idle', records: [], skipped: 0};

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function useDeskHistory(input: {
  context: DeskHistoryContext | null;
  loadedBars: readonly Pick<Bar, 'time'>[];
  evaluationBars: readonly Bar[];
  cutoff: number;
  auxM5?: readonly Bar[];
  auxM15?: readonly Bar[];
}): DeskHistoryController {
  const {context, loadedBars, evaluationBars, cutoff, auxM5, auxM15} = input;
  const contextKey = context ? deskHistoryContextKey(context) : '';
  const contextRef = useRef<DeskHistoryContext | null>(context);
  contextRef.current = context;
  const contextKeyRef = useRef(contextKey);
  contextKeyRef.current = contextKey;
  const [load, setLoad] = useState<HistoryLoadState>(emptyLoad);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [groupIds, setGroupIds] = useState<readonly string[]>(noGroup);
  const [write, setWrite] = useState<DeskHistoryWriteState>({state: 'idle'});
  const [pinsVisible, setPinsVisibleState] = useState(readDeskHistoryPinsVisible);
  const writeQueue = useRef<Promise<unknown>>(Promise.resolve());
  const loadGeneration = useRef(0);
  const setPinsVisible = useCallback((visible: boolean) => {
    setPinsVisibleState(visible);
    writeDeskHistoryPinsVisible(visible);
  }, []);
  const togglePinsVisible = useCallback(() => {
    setPinsVisibleState(current => {
      const next = !current;
      writeDeskHistoryPinsVisible(next);
      return next;
    });
  }, []);

  useEffect(() => {
    const generation = ++loadGeneration.current;
    setSelectedId(null);
    setGroupIds(noGroup);
    setWrite({state: 'idle'});
    if (!contextKey) {
      setLoad(emptyLoad);
      return;
    }
    setLoad({key: contextKey, phase: 'loading', records: [], skipped: 0});
    void loadDeskHistoryValue(contextKey).then(raw => {
      if (loadGeneration.current !== generation) return;
      const parsed = parseDeskHistoryStore(raw);
      setLoad(previous => {
        if (previous.key !== contextKey) return previous;
        // A click can be saved while this initial read is still in flight; never drop it.
        const records = mergeDeskHistory(parsed.records, previous.records);
        const skipped = parsed.skipped;
        const notice = skipped > 0 || !parsed.valid
          ? 'ข้ามประวัติเดิมที่ข้อมูลไม่ครบหรือเสียหาย ' + Math.max(1, skipped) + ' รายการ โดยปุ่มวิเศษยังทำงานปกติ'
          : undefined;
        return {key: contextKey, phase: 'ready', records, skipped, notice};
      });
    }).catch(error => {
      if (loadGeneration.current !== generation) return;
      setLoad(previous => previous.key === contextKey ? {
        ...previous, phase: 'error', readError: 'อ่านประวัติปุ่มวิเศษจากเบราว์เซอร์ไม่ได้: ' +
          errorMessage(error, 'ที่เก็บข้อมูลในเครื่องไม่พร้อม'),
      } : previous);
    });
  }, [contextKey]);

  const save = useCallback((inputRecord: DeskHistorySaveInput) => {
    const targetKey = deskHistoryContextKey(inputRecord.context);
    const task = writeQueue.current.catch(() => undefined).then(async () => {
      if (contextKeyRef.current === targetKey)
        setWrite(previous => ({...previous, state: 'saving', message: undefined}));
      try {
        // Storage does read, validation, ordinal assignment, merge and put in
        // one readwrite transaction so two tabs cannot overwrite each other.
        const {record, records} = await saveDeskHistoryRecord(inputRecord);
        if (contextKeyRef.current === targetKey) {
          setLoad(previous => previous.key === targetKey ? {
            ...previous, phase: 'ready', records: mergeDeskHistory(previous.records, records),
          } : previous);
          setWrite({state: 'saved', at: record.savedAt});
        }
        return {ok: true, record};
      } catch (error) {
        const message = errorMessage(error, 'ที่เก็บข้อมูลในเบราว์เซอร์ไม่พร้อม');
        if (contextKeyRef.current === targetKey)
          setWrite({state: 'error', message, at: Date.now()});
        return {ok: false, error: message};
      }
    });
    writeQueue.current = task.catch(() => undefined);
    return task;
  }, []);

  const mode = context?.mode;
  const timeframeSeconds = context?.timeframeSeconds;
  const calendar = context?.calendar;
  const loadedTimes = useMemo(() => new Set(loadedBars.map(bar => bar.time)), [loadedBars]);
  const views = useMemo<DeskHistoryEntry[]>(() => {
    if (!context || !contextKey || load.key !== contextKey || load.phase === 'loading' || load.phase === 'idle')
      return [];
    // Replay reveals only records whose event clock is at or before the current
    // cursor. Live history is always readable even if a reopened quote clock is
    // a couple of seconds behind the saved press time.
    if (mode !== 'live' && !(cutoff > 0)) return [];
    const visible = load.records.filter(record => record.contextKey === contextKey &&
      (mode !== 'replay' || record.asOf <= cutoff + 0.5));
    return visible.map(record => ({
      record,
      anchorLoaded: loadedTimes.has(record.anchorBarTime),
      expiredSinceClick: mode === 'live' && record.snapshot.usable &&
        record.snapshot.reference.expiresAt !== undefined && cutoff > record.snapshot.reference.expiresAt,
      followUp: evaluateDeskHistoryFollowUp(record, {
        bars: evaluationBars, timeframeSeconds: timeframeSeconds ?? record.context.timeframeSeconds,
        cutoff, calendar: calendar ?? record.context.calendar, auxM5, auxM15,
      }),
    })).sort((left, right) => right.record.ordinal - left.record.ordinal || right.record.savedAt - left.record.savedAt);
  }, [context, contextKey, load.key, load.phase, load.records, cutoff, loadedTimes, evaluationBars,
    timeframeSeconds, calendar, mode, auxM5, auxM15]);

  useEffect(() => {
    if (selectedId && !views.some(view => view.record.id === selectedId)) setSelectedId(null);
  }, [selectedId, views]);

  const selected = selectedId ? views.find(view => view.record.id === selectedId) : undefined;
  const select = useCallback((id: string | null) => {
    setSelectedId(id);
    if (id === null) setGroupIds(noGroup);
  }, []);
  const group = useMemo(() => groupIds.length ? views.filter(view => groupIds.includes(view.record.id)) : [], [groupIds, views]);
  const openPins = useCallback((ids: readonly string[]) => {
    setSelectedId(ids.length === 1 ? ids[0] : null);
    setGroupIds(ids.length > 1 ? ids : noGroup);
  }, []);
  const backToGroup = useCallback(() => setSelectedId(null), []);
  const pins = useMemo<DeskHistoryPinData[]>(() => pinsVisible ? views.filter(view => view.anchorLoaded).map(view => ({
    id: view.record.id, ordinal: view.record.ordinal, anchorTime: view.record.anchorBarTime,
    status: goldHistoryDisplay(view.record).status,
  })) : [], [views, pinsVisible]);
  const overlay = useMemo<DeskHistoryOverlayData | null>(() => {
    if (!pinsVisible || !selected) return null;
    const shown = goldHistoryDisplay(selected.record), {lines} = selected.record.snapshot.chart;
    return {
      id: selected.record.id, anchorTime: selected.record.anchorBarTime, status: shown.status, title: shown.headline,
      lines: shown.practice ? lines.map(line => ({...line, tone: 'neutral' as const, label: 'ซ้อม ' + line.label})) : lines,
    };
  }, [selected, pinsVisible]);

  return {
    context: contextRef.current, contextKey, views, selectedId, selected, select, group, openPins, backToGroup, save, pins, overlay,
    pinsVisible, setPinsVisible, togglePinsVisible,
    storage: {
      phase: load.key === contextKey ? load.phase : contextKey ? 'loading' : 'idle',
      readError: load.key === contextKey ? load.readError : undefined,
      notice: load.key === contextKey ? load.notice : undefined,
      skipped: load.key === contextKey ? load.skipped : 0,
      write,
    },
    limit: DESK_HISTORY_LIMIT,
  };
}
