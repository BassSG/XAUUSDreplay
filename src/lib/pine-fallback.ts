import type {IPineInput} from 'pinets';
import type {PineBand} from './pine-bands';
import type {PineAlert, PineStrategySummary} from './live-pine';
import type {PineDrawing, PinePlot, PineShape, PineTable} from '../components/replay-chart';

export type StudyStatus = {
  id: string;
  name: string;
  inputs: IPineInput[];
  error: string;
  bridge: boolean;
  ms: number;
  mode?: 'initial' | 'incremental';
  kind?: 'indicator' | 'strategy';
  stale?: boolean;
};

export type PineFrame = {
  key: string;
  plots: PinePlot[];
  fills: PineBand[];
  shapes: PineShape[];
  drawings: PineDrawing[];
  tables: PineTable[];
  studies: StudyStatus[];
  strategies: PineStrategySummary[];
  alerts: PineAlert[];
  errors: string[];
  warnings: string[];
};

export type PineScriptRef = {id: string; name: string; signature: string};

export type DisplayedPineFrame = {
  frame: PineFrame;
  visualScope: string;
  asOf: number;
  scripts: PineScriptRef[];
  /** Only frames that actually became the visible cursor are eligible for fallback. */
  displayed: boolean;
};

export type PineFallbackResult = {
  frame: PineFrame;
  stale: string[];
  /** Frame key that supplied each stale script, for provenance and tests. */
  used: Record<string, string>;
};

export function recordDisplayedFrame(history: DisplayedPineFrame[], entry: DisplayedPineFrame): DisplayedPineFrame[] {
  if (!entry.displayed) return history;
  return [...history.filter(item => item.frame.key !== entry.frame.key || item.visualScope !== entry.visualScope), entry].slice(-12);
}

const scriptId = (item: {indicatorId?: string}) => item.indicatorId ?? 'legacy';
const before = (time: number | undefined, asOf: number) => time === undefined || time <= asOf;

function goodStudy(frame: PineFrame, id: string): StudyStatus | undefined {
  const study = frame.studies.find(item => item.id === id);
  return study && !study.error ? study : undefined;
}

function latestDisplayed(
  history: DisplayedPineFrame[], visualScope: string, asOf: number, script: PineScriptRef,
): DisplayedPineFrame | undefined {
  let best: DisplayedPineFrame | undefined;
  for (const entry of history) {
    if (!entry.displayed || entry.visualScope !== visualScope || entry.asOf > asOf) continue;
    // The script id is stable across a source edit, so the last displayed result
    // of this script can still be shown when the new source fails to compile.
    // A different script (including one that replaced it) has a different id.
    if (!entry.scripts.some(ref => ref.id === script.id)) continue;
    if (!goodStudy(entry.frame, script.id)) continue;
    if (!best || entry.asOf >= best.asOf) best = entry;
  }
  return best;
}

function collect(frame: PineFrame, script: PineScriptRef, asOf: number): PineFrame {
  const plots = frame.plots.filter(plot => scriptId(plot) === script.id).map(plot => ({
    ...plot,
    data: plot.data.filter(point => before(point.time, asOf)),
  }));
  const fills = frame.fills.filter(fill => scriptId(fill) === script.id).map(fill => ({
    ...fill,
    runs: fill.runs.map(run => ({...run, points: run.points.filter(point => before(point[0], asOf))})).filter(run => run.points.length),
  })).filter(fill => fill.runs.length);
  const shapes = frame.shapes.filter(shape => scriptId(shape) === script.id && before(shape.time, asOf));
  const drawings = frame.drawings.filter(drawing => scriptId(drawing) === script.id);
  const tables = frame.tables.filter(table => scriptId(table) === script.id);
  const strategies = frame.strategies.filter(strategy => strategy.indicatorId === script.id).map(strategy => ({
    ...strategy,
    trades: strategy.trades.filter(trade => before(trade.entryTime, asOf) && before(trade.exitTime, asOf)),
  }));
  const alerts = frame.alerts.filter(alert => alert.indicatorId === script.id && before(alert.time, asOf));
  return {key: frame.key, plots, fills, shapes, drawings, tables, studies: [], strategies, alerts, errors: [], warnings: []};
}

function mergeFrames(target: PineFrame, source: PineFrame) {
  target.plots.push(...source.plots);
  target.fills.push(...source.fills);
  target.shapes.push(...source.shapes);
  target.drawings.push(...source.drawings);
  target.tables.push(...source.tables);
  target.strategies.push(...source.strategies);
  target.alerts.push(...source.alerts);
}

/**
 * Choose only results that were displayed at or before the current cursor.
 * A frame that was merely prepared for the next replay step is never eligible.
 * Fallback is per script, so one broken script does not hide another script.
 */
export function selectPineFallback(
  current: PineFrame,
  scripts: PineScriptRef[],
  visualScope: string,
  asOf: number,
  history: DisplayedPineFrame[],
): PineFallbackResult {
  const result: PineFrame = {
    key: current.key, plots: [], fills: [], shapes: [], drawings: [], tables: [],
    studies: [], strategies: [], alerts: [], errors: current.errors, warnings: current.warnings,
  };
  const stale: string[] = [], used: Record<string, string> = {}, fallbackStudies: Record<string, StudyStatus> = {};
  const currentIds = new Set(scripts.map(script => script.id));
  for (const script of scripts) {
    const study = current.studies.find(item => item.id === script.id);
    const hasError = !!study?.error;
    if (!hasError) {
      if (study) mergeFrames(result, collect(current, script, asOf));
      continue;
    }
    const fallback = latestDisplayed(history, visualScope, asOf, script);
    if (!fallback) continue;
    mergeFrames(result, collect(fallback.frame, script, asOf));
    stale.push(script.id);
    used[script.id] = fallback.frame.key;
    const oldStudy = goodStudy(fallback.frame, script.id);
    if (oldStudy) fallbackStudies[script.id] = oldStudy;
  }
  for (const study of current.studies) {
    if (!currentIds.has(study.id)) continue;
    const old = fallbackStudies[study.id];
    result.studies.push(stale.includes(study.id)
      ? {...(old ?? {}), ...study, inputs: study.inputs.length ? study.inputs : old?.inputs ?? [], stale: true}
      : study);
  }
  // A fallback study may not exist in a partial frame; keep the last good
  // name/inputs so the stale script is still identifiable.
  for (const id of stale) {
    if (result.studies.some(study => study.id === id)) continue;
    const script = scripts.find(item => item.id === id)!;
    const study = fallbackStudies[id];
    if (study) result.studies.push({...study, stale: true});
    else result.studies.push({id, name: script.name, inputs: [], error: 'ผลเก่า', bridge: false, ms: 0, stale: true});
  }
  return {frame: result, stale: scripts.filter(script => stale.includes(script.id)).map(script => script.name), used};
}
