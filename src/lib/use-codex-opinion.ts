import {useEffect, useRef, useState} from 'react';
import {CodexError, askGold, getPairedVps, isVpsPaired, type CodexAnswer, type CodexOpinion, type GoldPlan} from './codex-helper.ts';

export type CodexAsk = {
  viewId: number; key: string; seq: number; phase: 'pair' | 'asking' | 'done' | 'failed';
  answer?: CodexAnswer<CodexOpinion>; error?: string; errorCode?: string; requestId?: string; showRules: boolean;
};

export function enterCodexPairState(ask: CodexAsk, note?: string): CodexAsk {
  return {...ask, phase: 'pair', answer: undefined, requestId: undefined, error: note, errorCode: 'not_paired', showRules: false};
}

export function visibleCodexAnswer(ask: CodexAsk | undefined) {
  return ask?.phase === 'done' ? ask.answer : undefined;
}

/**
 * Codex's reading of the gold plan from the private VPS helper. It is asked once per press;
 * duplicate clicks while in flight are ignored, and an answer about an earlier plan is marked old.
 * Opening the pairing form drops the request on its way, so its answer cannot cover the form.
 */
export function useCodexOpinion(scope: string, viewId: number | undefined, question: {payload: GoldPlan; key: string} | undefined) {
  const [asks, setAsks] = useState<Record<string, CodexAsk>>({});
  const run = useRef(0), pressed = useRef<Record<string, number>>({});
  // The one request each chart still waits for, and the view its answer belongs to.
  const waiting = useRef<Record<string, {seq: number; key: string; viewId: number} | undefined>>({});
  const stored = asks[scope];
  // Without a pairing no answer stays on a card, whichever card or chart the unpair was pressed on.
  const current = !stored || stored.viewId !== viewId ? undefined
    : stored.phase !== 'done' || getPairedVps() ? stored : {...enterCodexPairState(stored), showRules: stored.showRules};

  // A late answer only lands on the request that is still the newest one for its chart.
  const settle = (target: string, seq: number, part: Partial<CodexAsk>) => setAsks(all =>
    all[target]?.seq === seq ? {...all, [target]: {...all[target], ...part}} : all);

  async function ask() {
    if (viewId === undefined || !question) return;
    const target = scope, {payload, key} = question, held = waiting.current[target];
    pressed.current[target] = viewId;
    if (held?.key === key) {
      // The same question is already on its way: a new press waits for that answer instead of sending it again.
      held.viewId = viewId;
      setAsks(all => all[target]?.seq === held.seq ? {...all, [target]: {...all[target], viewId}} : all);
      return;
    }
    const request = {seq: ++run.current, key, viewId}, {seq} = request;
    waiting.current[target] = request;
    const paired = await isVpsPaired();
    // A newer question or the pairing form took over while the pairing was read.
    if (waiting.current[target] !== request) return;
    if (!paired) {
      waiting.current[target] = undefined;
      setAsks(all => ({...all, [target]: {viewId: request.viewId, key, seq, phase: 'pair', errorCode: 'not_paired', showRules: false}}));
      return;
    }
    setAsks(all => ({...all, [target]: {viewId: request.viewId, key, seq, phase: 'asking', showRules: false}}));
    try {
      const answer = await askGold(payload);
      settle(target, seq, {phase: 'done', answer, requestId: answer.requestId});
    } catch (error) {
      const code = error instanceof CodexError ? error.code : 'codex_failed';
      const requestId = error instanceof CodexError ? error.requestId : undefined;
      const needsPair = code === 'not_paired' || code === 'device_revoked' || code === 'device_unauthorized';
      settle(target, seq, {
        phase: needsPair ? 'pair' : 'failed',
        error: error instanceof CodexError ? error.message : 'Codex ตอบไม่สำเร็จ',
        errorCode: code,
        requestId,
      });
    } finally {
      if (waiting.current[target] === request) waiting.current[target] = undefined;
    }
  }

  function openPair(note?: string) {
    waiting.current[scope] = undefined;
    const seq = ++run.current;
    setAsks(all => all[scope] ? {...all, [scope]: {...enterCodexPairState(all[scope], note), seq}} : all);
  }

  useEffect(() => {
    if (viewId === undefined || !question || pressed.current[scope] === viewId) return;
    // The same plan pressed again keeps the answer it already has.
    if (stored?.phase === 'done' && stored.key === question.key) {
      pressed.current[scope] = viewId;
      setAsks(all => ({...all, [scope]: {...all[scope], viewId}}));
    } else void ask();
  }, [scope, viewId, question?.key]);

  return {
    state: current,
    /** The plan moved on after the question was asked. */
    stale: Boolean(current && question && current.key !== question.key),
    busy: current?.phase === 'asking',
    ask: () => { void ask(); },
    openPair,
    showRules: () => setAsks(all => all[scope] ? {...all, [scope]: {...all[scope], showRules: true}} : all),
  };
}
