import type {PineAlert} from './live-pine.ts';
import type {PineFrame} from './pine-fallback.ts';

export type WorkerScriptRef = {
  id: string;
  name: string;
  source: string;
  inputs?: Record<string, string | number | boolean>;
  builtinId?: string;
};

export const MAX_PINE_WORKERS = 2;

const LEGACY_ALL_INDY_MARKER = 'indicator("All Indy (EBW) V10.4.4';
const LEGACY_FIBO_MARKER = 'indicator("EBW-Fibo 1.9';
const FOCUS_ALL_INDY_ID = 'ebw-focus-all-indy';
const FOCUS_FIBO_ID = 'ebw-focus-fibo';

export function hasLegacyZoneBridgePair(scripts: readonly WorkerScriptRef[]): boolean {
  const hasAllIndy = scripts.some(s => s.source.includes(LEGACY_ALL_INDY_MARKER));
  const hasFibo = scripts.some(s => s.source.includes(LEGACY_FIBO_MARKER));
  return hasAllIndy && hasFibo;
}

/**
 * Partition scripts into up to `maxWorkers` independent execution lanes.
 * - Legacy `All Indy V10.4.4` + `EBW-Fibo 1.9` share a Zone Bridge (`ZB 00-16`)
 *   and therefore MUST stay in the same lane to preserve 100% parity.
 * - Independent Focus indicators (`ebw-focus-all-indy`, `ebw-focus-fibo`) are
 *   placed on separate lanes so they execute in parallel from t=0.
 * - Additional scripts (e.g. `TAPro`) queue behind the lighter lane so the
 *   worker count stays bounded for mobile RAM safety.
 */
export function partitionScriptsForWorkers<T extends WorkerScriptRef>(
  scripts: readonly T[] | undefined,
  maxWorkers = MAX_PINE_WORKERS,
): T[][] {
  if (!scripts?.length) return [];
  const cap = Math.max(1, Math.min(MAX_PINE_WORKERS, Math.floor(maxWorkers)));
  if (scripts.length === 1 || cap === 1 || hasLegacyZoneBridgePair(scripts)) {
    return [scripts.slice()];
  }

  const lanes: T[][] = Array.from({length: Math.min(cap, scripts.length)}, () => []);
  const allIndy = scripts.find(s => s.builtinId === FOCUS_ALL_INDY_ID || s.source.includes(LEGACY_ALL_INDY_MARKER));
  const fibo = scripts.find(s => s !== allIndy && (s.builtinId === FOCUS_FIBO_ID || s.source.includes(LEGACY_FIBO_MARKER)));

  const assigned = new Set<T>();
  if (allIndy) {
    lanes[0].push(allIndy);
    assigned.add(allIndy);
  }
  if (fibo && lanes.length > 1) {
    lanes[1].push(fibo);
    assigned.add(fibo);
  }

  let nextLane = allIndy && fibo && lanes.length > 1 ? 1 : 0;
  for (const script of scripts) {
    if (assigned.has(script)) continue;
    if (!lanes[0].length) {
      lanes[0].push(script);
    } else if (lanes.length > 1 && !lanes[1].length) {
      lanes[1].push(script);
    } else {
      lanes[nextLane % lanes.length].push(script);
      nextLane += 1;
    }
    assigned.add(script);
  }
  return lanes.filter(lane => lane.length > 0);
}

/**
 * Guard ensuring a message from an older run epoch or superseded job ID
 * can never mutate the current chart frame.
 */
export function isStaleWorkerEvent(
  currentEpoch: number,
  eventEpoch: number,
  activeJobId: number | null | undefined,
  eventJobId: number | null | undefined,
): boolean {
  if (currentEpoch !== eventEpoch) return true;
  if (activeJobId == null || eventJobId == null) return true;
  return activeJobId !== eventJobId;
}

/**
 * Merge partial or complete lane frames into one deterministic `PineFrame`.
 * Preserves script ordering so parallel completion order never affects output.
 */
export function mergeWorkerFrames(
  laneFrames: readonly (PineFrame | null | undefined)[],
  requestedKey: string,
  scriptOrder?: readonly string[],
): PineFrame {
  const rank = new Map<string, number>();
  scriptOrder?.forEach((id, index) => rank.set(id, index));
  const sortById = <T extends {indicatorId?: string; id?: string}>(items: T[]) => {
    if (!rank.size) return items;
    return items.slice().sort((a, b) => {
      const ra = rank.get(a.indicatorId ?? a.id ?? '') ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(b.indicatorId ?? b.id ?? '') ?? Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });
  };

  let plots: PineFrame['plots'] = [];
  let fills: PineFrame['fills'] = [];
  let shapes: PineFrame['shapes'] = [];
  let drawings: PineFrame['drawings'] = [];
  let tables: PineFrame['tables'] = [];
  let studies: PineFrame['studies'] = [];
  let strategies: PineFrame['strategies'] = [];
  const alertMap = new Map<string, PineAlert>();
  const errors: string[] = [];
  const warnings: string[] = [];

  for (const frame of laneFrames) {
    if (!frame) continue;
    const replacedIds = new Set<string>();
    const mark = (id?: string) => { if (id) replacedIds.add(id); };
    for (const s of frame.studies) mark(s.id);
    for (const p of frame.plots) mark(p.indicatorId);
    for (const f of frame.fills) mark(f.indicatorId);
    for (const s of frame.shapes) mark(s.indicatorId);
    for (const d of frame.drawings) mark(d.indicatorId);
    for (const t of frame.tables) mark(t.indicatorId);
    for (const s of frame.strategies) mark(s.indicatorId);
    for (const a of frame.alerts) mark(a.indicatorId);

    if (replacedIds.size) {
      plots = plots.filter(p => !p.indicatorId || !replacedIds.has(p.indicatorId));
      fills = fills.filter(f => !f.indicatorId || !replacedIds.has(f.indicatorId));
      shapes = shapes.filter(s => !s.indicatorId || !replacedIds.has(s.indicatorId));
      drawings = drawings.filter(d => !d.indicatorId || !replacedIds.has(d.indicatorId));
      tables = tables.filter(t => !t.indicatorId || !replacedIds.has(t.indicatorId));
      studies = studies.filter(s => !replacedIds.has(s.id));
      strategies = strategies.filter(s => !s.indicatorId || !replacedIds.has(s.indicatorId));
      for (const [k, a] of alertMap) {
        if (a.indicatorId && replacedIds.has(a.indicatorId)) alertMap.delete(k);
      }
    }

    plots.push(...frame.plots);
    fills.push(...frame.fills);
    shapes.push(...frame.shapes);
    drawings.push(...frame.drawings);
    tables.push(...frame.tables);
    studies.push(...frame.studies);
    strategies.push(...frame.strategies);
    for (const alert of frame.alerts) {
      const alertKey = `${alert.indicatorId}|${alert.time}|${alert.barIndex}|${alert.id}|${alert.message}`;
      alertMap.set(alertKey, alert);
    }
    errors.push(...frame.errors);
    warnings.push(...frame.warnings);
  }

  // Final defense-in-depth dedupe so duplicate React keys can never escape.
  const drawingMap = new Map<string, PineFrame['drawings'][number]>();
  const unkeyedDrawings: PineFrame['drawings'] = [];
  for (const d of drawings) {
    if (d.indicatorId != null && d.kind != null && d.id != null) {
      drawingMap.set(`${d.indicatorId}|${d.kind}|${d.id}`, d);
    } else {
      unkeyedDrawings.push(d);
    }
  }
  const dedupedDrawings = [...drawingMap.values(), ...unkeyedDrawings];

  return {
    key: requestedKey,
    plots: sortById(plots),
    fills: sortById(fills),
    shapes: sortById(shapes),
    drawings: sortById(dedupedDrawings),
    tables: sortById(tables),
    studies: sortById(studies),
    strategies: sortById(strategies),
    alerts: [...alertMap.values()].sort((a, b) => a.time - b.time).slice(-100),
    errors: [...new Set(errors)],
    warnings: [...new Set(warnings)].slice(0, 12),
  };
}
