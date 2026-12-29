import {useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject} from 'react';
import {FileText, Loader2, Sparkles, X} from 'lucide-react';
import type {ChartAnalysisLayerContent} from './chart-analysis-layer';
import {
  analysisPeriods,
  analysisSteps,
  chartAnalysisContextPeriods,
  chartAnalysisResultSchema,
  deskTradePlan,
  resolveAnalysisPath,
  resolveChartAnalysisMarks,
  reviewAnalysisPlan,
  withChartAnalysisContext,
  CHART_ANALYSIS_TIMEOUTS,
  type AnalysisPeriod,
  type ChartAnalysis,
  type ChartAnalysisContextSource,
  type ChartAnalysisResult,
} from '../lib/chart-analysis';
import {brokerTimeToUtc} from '../lib/engine';
import {isMt5FeedSymbol} from '../lib/market-symbol';
import {deskEvidenceAt, isTradingDesk, type DeskEvidence} from '../lib/chart-analysis-desk';
import {chartEvidence, type DeskChartEvidence} from '../lib/desk-chart-evidence';
import {collectDeskEvidence, collectDeskExternal, writeDeskAudit, type DeskCollection} from '../lib/desk-sources';
import {registerAnalysisForecast, type DeskRecord} from '../lib/desk-register';
import {chartDeskOutlook} from '../lib/desk-chart-outlook';
import {deskEntryPlan, type DeskEntryResult} from '../lib/desk-entry-plan';
import {deskWatchBrief} from '../lib/desk-watch-brief';
import {buildDeskHistoryBasis, buildDeskHistorySnapshot, buildGoldHistoryEntry, type DeskHistoryContext} from '../lib/desk-history';
import {alignGoldHistoryEntry} from '../lib/gold-card-display';
import {readGoldLotSettings} from '../lib/magic-real-use';
import type {DeskHistoryController} from '../lib/use-desk-history';
import type {MagicPlan, MagicStart, MagicStartOutcome} from '../lib/use-magic-plan';
import {ChartAnalysisRegister} from './chart-analysis-register';
import {DeskAnalysisReport} from './chart-analysis-desk-panel';
import {DeskHistoryPanel, HistoryTrigger} from './chart-analysis-history';
import './chart-analysis.css';

const formatDate = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short',
});
const clock = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const clockSeconds = new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const day = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Bangkok'});
const priceText = (value: number, precision: number) => new Intl.NumberFormat('en-US',
  {minimumFractionDigits: precision, maximumFractionDigits: precision}).format(value);
const priceStatus = {live: 'live', stale: 'ล่าช้า', closed: 'ตลาดปิด'} as const;
const timeframeLabel = (seconds: number) => seconds >= 86400 ? seconds / 86400 + 'D'
  : seconds >= 3600 ? seconds / 3600 + 'H' : seconds / 60 + 'm';
const contextNames: Record<AnalysisPeriod, string> = {'1m': 'M1', '5m': 'M5', '15m': 'M15', '1h': 'H1', '4h': 'H4', '1d': 'D1', '1w': 'W1'};

/** MT5 feed symbols carry the broker's clock; the report is read in Thai time. */
const realTime = (snapshot: ChartAnalysis, time: number) =>
  snapshot.symbol && isMt5FeedSymbol(snapshot.symbol) ? brokerTimeToUtc(time) : time;

function marketReference(snapshot: ChartAnalysis) {
  const precision = snapshot.pricePrecision ?? 2;
  const parts: string[] = [];
  if (snapshot.lastClosedTime !== undefined && snapshot.lastClosedAt !== undefined) {
    const opened = realTime(snapshot, snapshot.lastClosedTime) * 1000, closed = realTime(snapshot, snapshot.lastClosedAt) * 1000;
    const sameDay = day.format(opened) === day.format(closed);
    parts.push('แท่งปิดล่าสุด ' + (sameDay
      ? clock.format(opened) + '–' + clock.format(closed)
      : clock.format(opened) + ' ' + formatDate.format(opened) + ' – ' + formatDate.format(closed)));
  } else {
    parts.push('อ้างอิงตลาด ' + formatDate.format(realTime(snapshot, snapshot.asOf) * 1000));
  }
  if (snapshot.livePrice) parts.push('ราคา ' + (snapshot.livePrice.kind === 'bid' ? 'Bid ' : '') +
    priceText(snapshot.livePrice.value, precision) + ' (' + clockSeconds.format(snapshot.livePrice.time * 1000) +
    ', ' + priceStatus[snapshot.livePrice.status] + ')');
  if (snapshot.bidAsk) parts.push('Bid/Ask ' + priceText(snapshot.bidAsk.bid, precision) + '/' +
    priceText(snapshot.bidAsk.ask, precision) + ' · ' + clockSeconds.format(snapshot.bidAsk.time * 1000));
  return parts.join(' · ');
}
const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
const production = location.origin === 'https://basssg.github.io';
const endpoint = local ? import.meta.env.BASE_URL + 'api/chart-analysis'
  : 'https://xauusd-replay-analysis.bass1135.workers.dev/api/chart-analysis';
const biasNames = {long: 'ให้น้ำหนักฝั่ง Long', short: 'ให้น้ำหนักฝั่ง Short', wait: 'รอดู'};

export type MagicActions = {run: () => void; paper: () => void | Promise<void>};
const modelNames = {openrouter: 'DeepSeek V4.1 Flash · OpenRouter', free: 'DeepSeek V4.1 Flash Free', go: 'DeepSeek V4.1 Flash · Go'};

export default function ChartAnalysisButton({capture, magic, magicSource, magicActions, loadContext, desk, deskQuote, marketNow, disabled, beforeRun, onBegin, onPublish, history}: {
  capture: () => ChartAnalysis | null; disabled?: boolean; beforeRun?: () => void;
  magic: MagicPlan;
  /** Everything on the open chart that the captured snapshot does not carry. */
  magicSource: (chart: ChartAnalysis) => Pick<MagicStart, 'bars' | 'drawings' | 'livePrice'>;
  /** Lets the plan card on the chart use the same actions as this button. */
  magicActions: RefObject<MagicActions | null>;
  desk?: boolean;
  deskQuote?: ChartAnalysis['bidAsk'];
  marketNow?: () => number;
  loadContext?: (period: AnalysisPeriod, chart: ChartAnalysis, signal: AbortSignal, need?: number) => Promise<ChartAnalysisContextSource['bars']>;
  onBegin: () => void;
  onPublish: (layer: ChartAnalysisLayerContent) => void;
  history?: DeskHistoryController;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const running = useRef(false);
  const activeRequest = useRef<AbortController | null>(null);
  const pinnedPlan = useRef<{entry?: DeskEntryResult}>({});
  const historyButton = useRef<HTMLButtonElement>(null);
  const historyPanel = useRef<HTMLElement>(null);
  // The history dialog belongs to the page; while it is open, its clicks and Escape are not for the panel.
  const historyReading = useRef(false);
  historyReading.current = Boolean(history?.selected || history?.group.length);
  const viewRef = useRef<{snapshot?: ChartAnalysis; entry?: DeskEntryResult; brief?: ReturnType<typeof deskWatchBrief>;
    collection?: DeskCollection}>({});
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyStyle, setHistoryStyle] = useState<CSSProperties>({});
  const activePress = useRef<AbortController | null>(null);
  useEffect(() => () => { activeRequest.current?.abort(); activePress.current?.abort(); }, []);
  const [snapshot, setSnapshot] = useState<ChartAnalysis>();
  const [loading, setLoading] = useState(false);
  const [stage, setStage] = useState('');
  const [answer, setReport] = useState<ChartAnalysisResult>();
  const [contextReady, setContextReady] = useState(false);
  const [visible, setVisible] = useState(false);
  const [clockTick, setClockTick] = useState(0);
  const [error, setError] = useState('');
  const [collection, setCollection] = useState<DeskCollection>();
  const [readiness, setReadiness] = useState<DeskChartEvidence>();
  const [register, setRegister] = useState<DeskRecord>();
  const [registerError, setRegisterError] = useState('');

  useEffect(() => {
    // Keep the live reference clock moving even when the dialog is closed so
    // the chart overlay and the panel expire the same result together.
    if (!desk || snapshot?.mode !== 'live') return;
    const interval = setInterval(() => setClockTick(tick => tick + 1), 1000);
    return () => clearInterval(interval);
  }, [desk, snapshot?.mode]);

  const outlook = useMemo(() => desk && snapshot ? chartDeskOutlook(snapshot, answer ?? {}) : undefined,
    [desk, snapshot, answer]);
  const entry = useMemo(() => {
    if (!desk || !snapshot || !contextReady) return;
    // Keep the report on the same snapshot clock and quote. A later live quote
    // must not be mixed with older closed bars; staleness still advances via now.
    const quote = snapshot.bidAsk ?? (deskQuote && deskQuote.time <= snapshot.asOf ? deskQuote : undefined);
    // Carry frozen setup evidence and known terminal history into every
    // re-evaluation in this component scope, including the live clock tick on
    // the same snapshot. A restarted analysis (new component scope) has no prior.
    const prior = pinnedPlan.current.entry;
    const result = deskEntryPlan(snapshot, snapshot.mode === 'live'
      ? {now: marketNow?.() ?? snapshot.asOf, quote} : undefined, prior);
    // A transient expiry/staleness tick has no setup evidence; keep the last
    // plan-bearing result as prior so the next usable snapshot still knows the
    // old setup ended and cannot revive it.
    if (result.setup || !prior) pinnedPlan.current = {entry: result};
    return result;
  }, [desk, snapshot, contextReady, marketNow, deskQuote, clockTick]);
  const brief = useMemo(() => desk && snapshot && entry ? deskWatchBrief(snapshot, entry) : undefined,
    [desk, snapshot, entry]);
  viewRef.current = {snapshot, entry, brief, collection};

  useLayoutEffect(() => {
    if (!historyOpen) return;
    const place = () => {
      const trigger = historyButton.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const viewportWidth = window.innerWidth, viewportHeight = window.innerHeight;
      const width = Math.min(392, Math.max(236, viewportWidth - 16));
      const left = Math.max(8, Math.min(viewportWidth - width - 8, rect.right - width));
      const top = Math.max(8, Math.min(viewportHeight - 160, rect.bottom + 8));
      setHistoryStyle({position: 'fixed', zIndex: 75, left, top, width,
        maxHeight: Math.max(170, viewportHeight - top - 12)});
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [historyOpen]);

  useEffect(() => {
    if (!historyOpen) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target || historyPanel.current?.contains(target) || historyButton.current?.contains(target)) return;
      if (historyReading.current) return;
      setHistoryOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !historyReading.current) setHistoryOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', escape);
    };
  }, [historyOpen]);

  const layerRef = useRef<ChartAnalysisLayerContent | null>(null);
  const publishRef = useRef(onPublish);
  publishRef.current = onPublish;
  const layerKey = useMemo(() => {
    if (!desk || !snapshot || !outlook || !brief) {
      layerRef.current = null;
      return '';
    }
    const layer: ChartAnalysisLayerContent = {
      bias: outlook.bias, asOf: snapshot.asOf, marks: [], path: [],
      steps: {legacy: false, direction: brief.activePlan?.direction ?? 'none', now: brief.headline,
        wait: brief.nextStep, pass: '', fail: brief.activePlan?.invalidation ?? '', pathText: ''},
      lastBarTime: snapshot.bars.at(-1)?.time ?? snapshot.asOf,
      pricePrecision: snapshot.pricePrecision ?? 2,
      executionWait: brief.headline,
      desk: brief.chart,
      openDetails: () => showReport(),
    };
    layerRef.current = layer;
    // Only republish when what the chart draws changes (not on every live quote tick).
    return JSON.stringify({bias: layer.bias, asOf: layer.asOf, desk: brief.chart});
  }, [desk, snapshot, outlook, brief]);
  useEffect(() => {
    if (layerRef.current) publishRef.current(layerRef.current);
  }, [layerKey]);

  useEffect(() => {
    let current = true;
    if (!snapshot) { setReadiness(undefined); return () => { current = false; }; }
    chartEvidence(snapshot).then(evidence => {
      if (current) setReadiness(evidence);
    }).catch(() => {
      if (current) setReadiness(undefined);
    });
    return () => { current = false; };
  }, [snapshot]);

  function showReport() {
    const report = dialog.current;
    if (!report || report.open) return;
    if (desk) {
      for (const section of report.querySelectorAll<HTMLDetailsElement>('details[open]')) section.open = false;
    }
    report.showModal();
    report.scrollTop = 0;
    setVisible(true);
  }

  function nextClickId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return 'click-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  }

  function beginHistoryClick(chart: ChartAnalysis | null) {
    const context = history?.context;
    if (!history || !desk || !context || !chart) return null;
    // Freeze the page context, anchor clock and press time now. A slow context
    // load or AI fallback must not attribute this result to a later page/bar.
    return {id: nextClickId(), context: {...context}, asOf: chart.asOf, clickedAt: Date.now()};
  }

  async function persistHistoryClick(token: ReturnType<typeof beginHistoryClick> | undefined, controller: AbortController,
    settledCollection?: DeskCollection) {
    if (!token || !history || controller.signal.aborted) return;
    const started = Date.now();
    while (!controller.signal.aborted && Date.now() - started < 1500) {
      const view = viewRef.current;
      const ready = view.snapshot?.asOf === token.asOf && view.entry && view.brief &&
        (!settledCollection || view.collection === settledCollection);
      if (ready) break;
      await new Promise<void>(resolve => setTimeout(resolve, 20));
    }
    if (controller.signal.aborted) return;
    const view = viewRef.current;
    if (!view.snapshot || !view.entry || !view.brief || view.snapshot.asOf !== token.asOf) return;
    const anchorBarTime = view.snapshot.lastClosedTime ?? view.snapshot.bars.at(-1)?.time;
    if (!anchorBarTime) return;
    void history.save({
      id: token.id, context: token.context, anchorBarTime,
      ...(view.snapshot.lastClosedAt !== undefined ? {anchorBarCloseAt: view.snapshot.lastClosedAt} : {}),
      asOf: view.snapshot.asOf, clickedAt: token.clickedAt,
      snapshot: buildDeskHistorySnapshot(view.brief),
      basis: buildDeskHistoryBasis(view.brief, view.snapshot.pricePrecision ?? 2),
    });
  }

  /** The plan card needs no report, but the press must still reach the desk history. */
  async function rememberPress(captured: ChartAnalysis, token: ReturnType<typeof beginHistoryClick>, planned: Promise<MagicStartOutcome>) {
    if (!token || !history) return;
    activePress.current?.abort();
    const controller = new AbortController();
    activePress.current = controller;
    // The plan loads first; the history bars must not compete with it on a slow feed.
    const outcome = await planned.catch(() => undefined);
    if (controller.signal.aborted) return;
    if (outcome?.kind === 'gold') {
      if (outcome.stale) return;
      const anchorBarTime = captured.lastClosedTime ?? captured.bars.at(-1)?.time;
      if (!anchorBarTime) return;
      const entry = alignGoldHistoryEntry(buildGoldHistoryEntry(outcome.plan, captured), outcome.plan, {
        mode: captured.mode, now: captured.mode === 'live' ? marketNow?.() ?? captured.asOf : captured.asOf,
        price: captured.bars.at(-1)?.close, lotSettings: readGoldLotSettings(),
      });
      void history.save({
        id: token.id, context: token.context, anchorBarTime,
        ...(captured.lastClosedAt !== undefined ? {anchorBarCloseAt: captured.lastClosedAt} : {}),
        asOf: captured.asOf, clickedAt: token.clickedAt,
        snapshot: entry.snapshot, basis: entry.basis,
      });
      return;
    }
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(7500)]);
    const sources = await loadSources(captured, signal);
    if (controller.signal.aborted) return;
    const chart = sources.length ? withChartAnalysisContext(captured, sources) : captured;
    const result = deskEntryPlan(chart, chart.mode === 'live'
      ? {now: marketNow?.() ?? chart.asOf, quote: chart.bidAsk} : undefined);
    const watch = deskWatchBrief(chart, result);
    const anchorBarTime = chart.lastClosedTime ?? chart.bars.at(-1)?.time;
    if (!anchorBarTime) return;
    void history.save({
      id: token.id, context: token.context, anchorBarTime,
      ...(chart.lastClosedAt !== undefined ? {anchorBarCloseAt: chart.lastClosedAt} : {}),
      asOf: chart.asOf, clickedAt: token.clickedAt,
      snapshot: buildDeskHistorySnapshot(watch), basis: buildDeskHistoryBasis(watch, chart.pricePrecision ?? 2),
    });
  }

  async function loadSources(captured: ChartAnalysis, signal: AbortSignal): Promise<ChartAnalysisContextSource[]> {
    if (!loadContext) return [];
    const deadline = new Promise<ChartAnalysisContextSource['bars']>(resolve =>
      signal.addEventListener('abort', () => resolve([]), {once: true}));
    return Promise.all(chartAnalysisContextPeriods(captured).map(async period => ({
      timeframeSeconds: analysisPeriods[period],
      bars: await Promise.race([loadContext(period, captured, signal).catch(() => []), deadline]),
    })));
  }

  async function request(captured: ChartAnalysis, historyToken?: ReturnType<typeof beginHistoryClick>) {
    if (running.current) return;
    running.current = true;
    const controller = new AbortController();
    activeRequest.current = controller;
    setLoading(true);
    setStage('กำลังโหลดกรอบเวลา');
    setError('');
    setCollection(undefined);
    try {
      // Supplementary layers are fetched in parallel so the OHLC plan can
      // render before slow network sources or the AI commentary finish.
      const externalPromise = desk && isTradingDesk(captured)
        ? collectDeskExternal(captured, {signal: controller.signal})
          .catch(() => ({evidence: {} as DeskEvidence, statuses: {}}))
        : Promise.resolve({evidence: {} as DeskEvidence, statuses: {}});
      let chart = captured;
      const contextPeriods = chartAnalysisContextPeriods(captured);
      if (loadContext && contextPeriods.length) {
        chart = withChartAnalysisContext(captured, await loadSources(captured,
          AbortSignal.any([controller.signal, AbortSignal.timeout(7500)])));
      }
      if (controller.signal.aborted) return;
      let finalChart = chart;
      setSnapshot(chart);
      setContextReady(true);
      setStage('กำลังวิเคราะห์');
      const collectionPromise = desk && isTradingDesk(chart) ? externalPromise.then(external => {
        if (controller.signal.aborted) return undefined;
        const collected = collectDeskEvidence(chart, external);
        const enriched: ChartAnalysis = {...chart,
          deskEvidence: deskEvidenceAt(collected.evidence, chart.asOf), deskStatus: collected.statuses};
        finalChart = enriched;
        setCollection(collected);
        setSnapshot(enriched);
        return collected;
      }).catch(() => undefined) : Promise.resolve(undefined);
      const responseTask = fetch(endpoint, {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(chart),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(CHART_ANALYSIS_TIMEOUTS.clientMs)]), redirect: 'error',
      }).then(async response => ({response, data: await response.json()} as const),
        error => ({error} as const));
      // Snapshot the displayed OHLC/fallback result after supplementary sources
      // have had a short chance to settle. AI success/failure must not decide
      // whether this click is remembered.
      const settledCollection = desk && isTradingDesk(chart)
        ? await Promise.race([collectionPromise, new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 2500))])
        : undefined;
      await persistHistoryClick(historyToken, controller, settledCollection);
      const outcome = await responseTask;
      if ('error' in outcome) throw outcome.error;
      const {response, data} = outcome;
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setError(typeof data?.error === 'string' ? data.error : 'บริการวิเคราะห์ไม่พร้อมใช้งาน');
        return;
      }
      const parsed = chartAnalysisResultSchema.safeParse(data);
      if (!parsed.success) {
        setError('อ่านผลวิเคราะห์ไม่ได้');
      } else {
        // Verify again on the client: the chart must never draw a branch that
        // the plan itself contradicts, even with an older Worker response.
        const review = reviewAnalysisPlan(chart, parsed.data);
        const blocked = review.blocked ?? parsed.data.blocked;
        const rejectedPlan = review.deskPlan ?? parsed.data.deskPlan;
        const failedRR = rejectedPlan?.netQuality === 'verified' && !rejectedPlan.pass ? rejectedPlan : undefined;
        // A Worker rejection removes the scenario and refs needed to recompute RR.
        // Retain a failed RR for display without restoring the rejected plan.
        const verifiedPlan = blocked ? failedRR : review.deskPlan ??
          (isTradingDesk(chart) ? deskTradePlan(chart, review.plan) : undefined);
        const verified: ChartAnalysisResult = {...parsed.data, ...review.plan,
          deskPlan: verifiedPlan,
          blocked,
          notes: review.notes.length ? review.notes : parsed.data.notes,
          rules: blocked ? [] : parsed.data.rules};
        setReport(verified);
        const marks = blocked ? [] : resolveChartAnalysisMarks(chart, verified.markerRefs);
        if (isTradingDesk(chart)) {
          const auditPlan = blocked ? undefined : verifiedPlan;
          const invalidation = marks.find(mark => mark.kind === 'invalidation');
          const confirmation = marks.find(mark => mark.kind === 'confirmation');
          writeDeskAudit({asOf: chart.asOf, mode: chart.mode, symbol: chart.symbol,
            timeframeSeconds: chart.timeframeSeconds, triggerTimeframeSeconds: analysisPeriods['5m'], bias: verified.bias,
            direction: verified.direction ?? auditPlan?.direction ??
              (verified.bias === 'long' || verified.bias === 'short' ? verified.bias : undefined),
            entry: auditPlan?.entry, stop: auditPlan?.stop ?? invalidation?.low,
            target: auditPlan?.target, confirmation: confirmation?.low});
        }
        const path = blocked ? [] : resolveAnalysisPath(chart, verified);
        if (!desk) {
          const steps = analysisSteps(verified, marks, chart.pricePrecision ?? 2, path);
          onPublish({bias: verified.bias, asOf: chart.asOf, steps, marks, path,
            lastBarTime: chart.bars.at(-1)?.time ?? chart.asOf,
            pricePrecision: chart.pricePrecision ?? 2, openDetails: showReport});
        }
        // Give the existing supplementary sources a short chance to settle so
        // Register/export keeps the same source statuses shown in the report.
        if (desk && isTradingDesk(chart)) await Promise.race([
          collectionPromise,
          new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 2500)),
        ]);
        try {
          const evidence = await chartEvidence(finalChart);
          const record = await registerAnalysisForecast({chart: finalChart, result: verified, marks, path, evidence});
          if (!controller.signal.aborted) {
            setRegister(record);
            setRegisterError('');
          }
        } catch {
          if (!controller.signal.aborted) {
            const message = 'บันทึก Register ในเครื่องไม่ได้';
            // Register errors are separate from analysis errors. Both the dialog
            // and chart trigger read this state, so the report stays available.
            setRegisterError(message);
          }
        }
        // The one-click action opens the report and its Register controls.
      }
    } catch {
      if (!controller.signal.aborted) setError('ติดต่อบริการวิเคราะห์ไม่ได้ กรุณาลองใหม่');
    } finally {
      activeRequest.current = null;
      running.current = false;
      if (!controller.signal.aborted) { setLoading(false); setStage(''); }
    }
  }

  function runMagic() {
    if (disabled || magic.busy || running.current) return;
    beforeRun?.();
    const chart = capture();
    // The chart is still loading: keep the press and plan as soon as its bars arrive.
    if (!chart) { setError(''); magic.wait(); return; }
    startMagic(chart);
  }

  function runPaper() {
    if (disabled || magic.busy || running.current) return;
    beforeRun?.();
    const chart=capture();
    if(!chart){setError('ข้อมูลกราฟยังไม่พร้อม กรุณาลองใหม่');return;}
    return magic.beginPaper(chart,magicSource(chart).bars,loadContext);
  }

  function startMagic(chart: ChartAnalysis) {
    const historyToken = beginHistoryClick(chart);
    history?.select(null);
    setHistoryOpen(false);
    setError('');
    onBegin();
    activeRequest.current?.abort();
    const planned = magic.start({chart, ...magicSource(chart), loadContext});
    void rememberPress(chart, historyToken, planned).catch(() => {});
  }

  function open(remember = true) {
    if (running.current || loading) return;
    beforeRun?.();
    const chart = capture();
    if (!chart && !desk) { setError('ข้อมูลกราฟยังไม่พร้อม กรุณาลองใหม่'); return; }
    const historyToken = remember ? beginHistoryClick(chart) : null;
    history?.select(null);
    setHistoryOpen(false);
    showReport();
    if (dialog.current) dialog.current.scrollTop = 0;
    onBegin();
    setSnapshot(chart ?? undefined);
    setReport(undefined);
    setContextReady(false);
    setError('');
    setCollection(undefined);
    setRegister(undefined);
    setRegisterError('');
    if (chart) void request(chart, historyToken);
  }

  useEffect(() => {
    if (!magic.waiting || disabled || magic.busy || running.current) return;
    const chart = capture();
    if (chart) startMagic(chart);
  });

  useEffect(() => {
    magicActions.current = {run: runMagic, paper: runPaper};
  });
  useEffect(()=>{
    if(!magic.paper)return;
    const chart=capture();if(chart?.timeframeSeconds===14400)magic.registerPaperSource(chart,loadContext);
    // After a reload the chart may not be ready yet, so also retry when its bars arrive.
  },[magic.paper?.startedAt,magic.paper?.lastBarTime,magic.paperNeedsSource]);

  const chartContext = snapshot && <>
      <p className="muted">{snapshot.label ?? snapshot.symbol ?? 'สินทรัพย์'} · {snapshot.mode === 'live' ? 'Live' : 'Replay'} · TF&nbsp;
        {timeframeLabel(snapshot.timeframeSeconds)}
        {' · '}วิเคราะห์ {formatDate.format(realTime(snapshot, snapshot.asOf) * 1000)} น.</p>
      <p className="muted">{marketReference(snapshot)}</p>
      <p className="muted">{snapshot.indicators.length
        ? snapshot.indicators.map(indicator => indicator.name).join(' · ')
        : 'ข้อมูลแท่งราคา'}</p>
      {readiness && <p className="muted" data-desk-readiness={readiness.readinessSummary.core}>
        ข้อมูลส่งจริง · {readiness.sourceAvailable ? readiness.source : 'ไม่ระบุ source'} · TF {timeframeLabel(snapshot.timeframeSeconds)}
        {' · '}{snapshot.structureBars?.length
          ? 'โครงสร้าง ' + snapshot.structureBars.length + ' แท่งปิด · จังหวะล่าสุด ' + readiness.barCount + ' แท่ง'
          : 'แท่งปิด ' + readiness.barCount} · {readiness.freshness === 'fresh' ? 'สด'
          : readiness.freshness === 'aging' ? 'ใกล้เก่า' : readiness.freshness === 'stale' ? 'เก่า' : 'ไม่ระบุเวลา'}
        {' · '}ส่ง: แท่งราคา{readiness.indicatorNames.length ? ' + ' + readiness.indicatorNames.join(' + ') : ''}
      </p>}
      {(() => {
        const expected = chartAnalysisContextPeriods(snapshot);
        if (!expected.length) return null;
        const available = expected.filter(period => snapshot.contextFrames?.some(frame => frame.timeframeSeconds === analysisPeriods[period]));
        return <p className="muted">
          ภาพกว้าง: {available.length ? available.map(period => contextNames[period]).join(' · ') : 'ใช้ประวัติกรอบที่เปิด'}
        </p>;
      })()}
  </>;

  if (!local && !production) return null;

  const busy = loading || magic.busy || magic.waiting;
  const problem = registerError || (!busy && (error || (magic.missed && 'กราฟยังไม่ได้แท่งราคาสด รอสักครู่แล้วกดปุ่มวิเศษอีกครั้ง'))) || '';
  const historyContextLabel = history?.context
    ? history.context.symbol + ' · ' + timeframeLabel(history.context.timeframeSeconds) + ' · ' +
      (history.context.mode === 'live' ? 'Live' : 'Replay') + ' · ' +
      (history.context.datasetLabel ?? history.context.datasetKey)
    : '';

  return <>
    <span className="chart-analysis-trigger chart-analysis-trigger-desk" data-loading={busy || undefined}>
      <button type="button" className="chart-analysis-icon" aria-label={busy ? 'กำลังวางแผนบนกราฟ' : 'ปุ่มวิเศษ · วางแผนบนกราฟ'}
        aria-busy={busy} title={busy ? 'กำลังวางแผน' : 'ปุ่มวิเศษ · กดครั้งเดียว วางแผนให้บนกราฟนี้'}
        disabled={disabled || busy} onClick={runMagic}>
        {busy ? <Loader2 className="chart-analysis-spinner" size={20} aria-hidden="true"/> : <Sparkles size={20} aria-hidden="true"/>}
        <span className="chart-analysis-trigger-label">ปุ่มวิเศษ</span>
      </button>
      {loading && <span className="chart-analysis-loading" role="status" aria-live="polite">กำลังวิเคราะห์</span>}
      {magic.waiting && !loading && <span className="chart-analysis-loading" role="status" aria-live="polite">รอแท่งราคาล่าสุด แล้วจะวางแผนให้เลย</span>}
      {problem && <span className="chart-analysis-load-error" role="alert"
        data-chart-register-error={registerError || undefined}>{problem}</span>}
    </span>
    {/* The older report stays reachable. Gold opens it from the history panel; other charts have no panel. */}
    {!(desk && history?.context) && <button type="button" className="chart-analysis-report-entry" data-old-report
      aria-label="รายงานแบบเดิม · ใช้ AI ตัวอื่น ไม่ใช่ Codex" title="รายงานแบบเดิม · ใช้ AI ตัวอื่น ไม่ใช่ Codex"
      disabled={disabled || busy} onClick={() => open(false)}><FileText size={16} aria-hidden="true"/><small>AI อื่น</small></button>}
    {desk && history && history.context && <HistoryTrigger history={history} open={historyOpen}
      buttonRef={historyButton} onToggle={() => { if (!historyOpen) beforeRun?.(); setHistoryOpen(!historyOpen); }}/>}
    {desk && history && history.storage.write.state === 'error' && !historyOpen &&
      <span className="chart-analysis-history-error-toast" role="alert" data-history-save-error>
        บันทึกประวัติในเครื่องไม่สำเร็จ · ปุ่มวิเศษยังทำงานปกติ
      </span>}
    <dialog ref={dialog} className={'modal chart-analysis-dialog' + (desk ? ' chart-analysis-dialog-desk' : '')}
      aria-label="ปุ่มวิเศษ · วิเคราะห์กราฟ" aria-modal="true" onClose={() => setVisible(false)}>
      <header className="modal-head">
        <h2>{desk ? 'Trading Desk' : 'ปุ่มวิเศษ'}</h2>
        <div className="desk-dialog-actions">
          {desk && <button type="button" onClick={() => open()} disabled={loading} className="desk-refresh">วิเคราะห์ใหม่</button>}
          <form method="dialog"><button type="submit" className="icon-button" aria-label="ปิด"><X size={20}/></button></form>
        </div>
      </header>
      {(magic.view ?? magic.edge.view)?.phase === 'ready' && <p className="magic-report-note">
        รายงานนี้ใช้กติกาเฝ้า M15 รอ M5 แยกจากแผนวิเศษบนกราฟ ทิศและราคาจึงต่างกันได้ · ถ้าสองแผนสวนกัน ให้ถือว่ายังไม่ชัดและรอก่อน
      </p>}
      {desk && snapshot && outlook && entry && brief && <DeskAnalysisReport chart={snapshot} answer={answer}
        outlook={outlook} entry={entry} brief={brief} collection={collection}/>}
      {desk && !snapshot && !loading && <div className="desk-executive" data-desk-phase="unavailable">
        <div className="desk-executive-head"><h3>พักแผน · ข้อมูลไม่พร้อม</h3><strong className="desk-wait-chip">WAIT</strong></div>
        <p className="desk-next-action">รอกราฟได้รับแท่งปิดจาก Eightcap MT5 แล้วกดวิเคราะห์ใหม่</p>
      </div>}
      {registerError && <p className="negative" data-desk-register-error role="alert">{registerError}</p>}
      {loading && <p role="status">{entry ? 'แผนจากแท่งปิดพร้อมแล้ว · กำลังเติมบทวิเคราะห์ AI' : stage || 'กำลังวิเคราะห์'}…</p>}
      {error && <p className={entry ? 'muted' : 'negative'} role={entry ? 'status' : 'alert'}>
        {entry && 'รายงานเสริม · '}{error}</p>}
      {snapshot && (desk ? <details className="desk-diagnostics chart-analysis-context">
        <summary>รายละเอียดข้อมูลกราฟและโมเดล</summary>
        {answer && <p className="chart-analysis-model">{modelNames[answer.provider]}</p>}
        {answer?.blocked && <p className="muted" data-desk-ai-blocked>
          AI เสนอแผนไม่ผ่านการตรวจเส้น: {answer.blocked} · รายงานหลักใช้แท่ง OHLC
        </p>}
        {chartContext}
      </details> : chartContext)}
      {answer && snapshot && !desk && (() => {
        const marks = resolveChartAnalysisMarks(snapshot, answer.markerRefs);
        const path = resolveAnalysisPath(snapshot, answer);
        const visibleAnswer = answer;
        const steps = analysisSteps(visibleAnswer, marks, snapshot.pricePrecision ?? 2, path);
        return <section aria-live="polite">
          <p className="chart-analysis-model">{modelNames[answer.provider]}</p>
          <strong className="chart-analysis-bias" data-bias={answer.bias}>Bias · {biasNames[answer.bias]}</strong>
          {visibleAnswer.overview && <p><strong>ภาพรวม</strong> {visibleAnswer.overview}</p>}
          {answer.blocked ? <>
            <p className="negative" role="status">หยุดแผน: {answer.blocked}</p>
            <p className="chart-analysis-blocked-wait">ทวนอีกครั้งเมื่อหลักฐานครบ</p>
          </> : <>
            <dl className="chart-analysis-plan">
              <div><dt>1 · ตอนนี้</dt><dd>{steps.now}</dd></div>
              <div><dt>2 · รอให้เกิด</dt><dd>{steps.wait}</dd></div>
              <div><dt>3 · ถ้าผ่านแล้ว</dt><dd>{steps.pathText || steps.pass || 'รอประเมินใหม่หลังแท่งปิด'}</dd></div>
              <div><dt>4 · ถ้าไม่ผ่าน</dt><dd>{steps.fail || 'ยังไม่มีจุดยกเลิกที่ตรวจได้'}</dd></div>
              <div><dt>เหตุผล</dt><dd>{visibleAnswer.reason}</dd></div>
            </dl>
            {visibleAnswer.notes?.map(note => <p key={note} className="muted">{note}</p>)}
            {steps.insufficient && <p className="negative">ข้อมูลไม่พอ: {steps.insufficient}</p>}
            {steps.legacy && <p className="muted">ผลรูปแบบเดิม ไม่มีขั้นตอนหลังยืนยันแยกมาให้</p>}
            {answer.rules?.length ? <p className="muted">หลักที่ใช้: {answer.rules.map(rule =>
              rule.id + ' · ' + rule.source + ' p.' + rule.page).join(' | ')}</p> : null}
          </>}
        </section>;
      })()}
      {desk && (answer || !loading) && <details className="desk-diagnostics desk-register-panel">
        <summary>Register · ประวัติการวิเคราะห์และ Audit{register && <small className="desk-register-saved"> · บันทึกแล้ว</small>}</summary>
        <ChartAnalysisRegister currentRecord={register} onCurrentRecordChange={setRegister}/>
      </details>}
    </dialog>
    {desk && history && history.context && historyOpen && <DeskHistoryPanel history={history} style={historyStyle}
      panelRef={historyPanel} onClose={() => setHistoryOpen(false)} contextLabel={historyContextLabel}
      onReport={() => open(false)} reportDisabled={disabled || busy}/>}
  </>;
}
