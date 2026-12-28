import {useEffect, useRef, useState} from 'react';
import {CodexError, askGold, getPairedVps, isVpsPaired, type CodexAnswer, type CodexOpinion, type GoldPlan} from './codex-helper.ts';

export type CodexAsk = {
  viewId: number; key: string; seq: number; phase: 'pair' | 'asking' | 'done' | 'failed';
  answer?: CodexAnswer<CodexOpinion>; error?: string; errorCode?: string; requestId?: string; showRules: boolean;
  /** The pairing form was asked for (pair again, unpair), so it opens at once. A first press leaves it folded. */
  opened?: boolean;
};

export function enterCodexPairState(ask: CodexAsk, note?: string): CodexAsk {
  return {...ask, phase: 'pair', answer: undefined, requestId: undefined, error: note, errorCode: 'not_paired', showRules: false, opened: true};
}

export function visibleCodexAnswer(ask: CodexAsk | undefined) {
  return ask?.phase === 'done' ? ask.answer : undefined;
}

/**
 * Codex's reading of the gold plan from the private VPS helper. It is asked once per press;
 * duplicate clicks while in flight are ignored, and an answer about an earlier plan is marked old.
 * Every timeframe shows the same gold plan, so a press there takes the answer another chart has or still waits for.
 * Opening the pairing form drops the request on its way, so its answer cannot cover the form.
 */
export function useCodexOpinion(scope: string, viewId: number | undefined, question: {payload: GoldPlan; key: string} | undefined) {
  const [asks, setAsks] = useState<Record<string, CodexAsk>>({});
  const run = useRef(0), pressed = useRef<Record<string, number>>({});
  // The one request each chart still waits for. Charts with the same question share it.
  const waiting = useRef<Record<string, {seq: number; key: string} | undefined>>({});
  const stored = asks[scope];
  // Without a pairing no answer stays on a card, whichever card or chart the unpair was pressed on.
  const current = !stored || stored.viewId !== viewId ? undefined
    : stored.phase !== 'done' || getPairedVps() ? stored : {...enterCodexPairState(stored), showRules: stored.showRules};

  // A late answer only lands on the charts whose newest request is still this one.
  const settle = (seq: number, part: Partial<CodexAsk>) => setAsks(all =>
    Object.fromEntries(Object.entries(all).map(([chart, item]) => [chart, item.seq === seq ? {...item, ...part} : item])));

  async function ask() {
    if (viewId === undefined || !question) return;
    const {payload, key} = question, held = Object.values(waiting.current).find(request => request?.key === key);
    pressed.current[scope] = viewId;
    if (held) {
      // The same question is already on its way: a new press waits for that answer instead of sending it again.
      waiting.current[scope] = held;
      setAsks(all => ({...all, [scope]: {showRules: false, ...(all[scope]?.seq === held.seq ? all[scope] : {}), viewId, key, seq: held.seq, phase: 'asking'}}));
      return;
    }
    const seq = ++run.current, request = {seq, key};
    waiting.current[scope] = request;
    const charts = () => Object.keys(waiting.current).filter(chart => waiting.current[chart] === request);
    const show = (part: Pick<CodexAsk, 'phase' | 'errorCode'>) => {
      const shown = charts().map(chart => [chart, {viewId: pressed.current[chart], key, seq, showRules: false, ...part}]);
      setAsks(all => ({...all, ...Object.fromEntries(shown)}));
    };
    const paired = await isVpsPaired();
    // A newer question or the pairing form took over while the pairing was read.
    if (!charts().length) return;
    show(paired ? {phase: 'asking'} : {phase: 'pair', errorCode: 'not_paired'});
    if (!paired) {
      for (const chart of charts()) waiting.current[chart] = undefined;
      return;
    }
    try {
      const answer = await askGold(payload);
      settle(seq, {phase: 'done', answer, requestId: answer.requestId});
    } catch (error) {
      const code = error instanceof CodexError ? error.code : 'codex_failed';
      const requestId = error instanceof CodexError ? error.requestId : undefined;
      const needsPair = code === 'not_paired' || code === 'device_revoked' || code === 'device_unauthorized';
      settle(seq, {
        phase: needsPair ? 'pair' : 'failed',
        error: error instanceof CodexError ? error.message : 'Codex ตอบไม่สำเร็จ',
        errorCode: code,
        requestId,
        // Old VPS helper cannot explain H4 Dual: show rule plan immediately without hiding it behind a click.
        ...(code === 'vps_outdated' ? {showRules: true} : {}),
      });
    } finally {
      for (const chart of charts()) waiting.current[chart] = undefined;
    }
  }

  function openPair(note?: string) {
    // No later press may join a request sent with the pairing that is being replaced.
    waiting.current = {};
    const seq = ++run.current;
    setAsks(all => all[scope] ? {...all, [scope]: {...enterCodexPairState(all[scope], note), seq}} : all);
  }

  useEffect(() => {
    if (viewId === undefined || !question || pressed.current[scope] === viewId) return;
    // The same plan pressed again, on this chart or another timeframe, keeps the answer it already has.
    const same = Object.values(asks).filter(item => item.phase === 'done' && item.key === question.key).sort((a, b) => b.seq - a.seq)[0];
    if (same) {
      pressed.current[scope] = viewId;
      setAsks(all => ({...all, [scope]: {...same, viewId}}));
    } else void ask();
  }, [scope, viewId, question?.key]);

  return {
    state: current,
    /** The plan moved on after the question was asked. */
    stale: Boolean(current && question && current.key !== question.key),
    busy: current?.phase === 'asking',
    ask: () => { void ask(); },
    openPair,
    /** Another card has just been paired: a form still open here gives way, and the plan asks when it shows again. */
    pairedElsewhere: () => {
      if (asks[scope]?.phase !== 'pair') return;
      delete pressed.current[scope];
      setAsks(({[scope]: _answered, ...all}) => all);
    },
    showRules: () => setAsks(all => all[scope] ? {...all, [scope]: {...all[scope], showRules: true}} : all),
  };
}
