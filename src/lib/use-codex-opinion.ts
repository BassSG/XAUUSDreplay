import {useEffect, useRef, useState} from 'react';
import {CodexError, askGold, needsHelperIntro, type CodexAnswer, type CodexOpinion, type GoldPlan} from './codex-helper.ts';

export type CodexAsk = {viewId: number; key: string; seq: number; phase: 'intro' | 'asking' | 'done' | 'failed';
  answer?: CodexAnswer<CodexOpinion>; error?: string; showRules: boolean};

/**
 * Codex's reading of the gold plan. It is asked once per press; after that only the trader asks again,
 * and an answer about an earlier plan is marked old instead of being replaced on its own.
 */
export function useCodexOpinion(scope: string, viewId: number | undefined, question: {payload: GoldPlan; key: string} | undefined) {
  const [asks, setAsks] = useState<Record<string, CodexAsk>>({});
  const run = useRef(0), pressed = useRef<Record<string, number>>({});
  const stored = asks[scope];
  const current = stored && stored.viewId === viewId ? stored : undefined;

  // A late answer only lands on the request that is still the newest one for its chart.
  const settle = (target: string, seq: number, part: Partial<CodexAsk>) => setAsks(all =>
    all[target]?.seq === seq ? {...all, [target]: {...all[target], ...part}} : all);

  async function ask(connect = false) {
    if (viewId === undefined || !question) return;
    const target = scope, seq = ++run.current, {payload, key} = question;
    pressed.current[target] = viewId;
    setAsks(all => ({...all, [target]: {viewId, key, seq, phase: 'asking', showRules: false}}));
    try {
      if (!connect && await needsHelperIntro()) { settle(target, seq, {phase: 'intro'}); return; }
      settle(target, seq, {phase: 'done', answer: await askGold(payload)});
    } catch (error) {
      settle(target, seq, {phase: 'failed', error: error instanceof CodexError ? error.message : 'Codex ตอบไม่สำเร็จ'});
    }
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
    ask: () => { void ask(true); },
    showRules: () => setAsks(all => all[scope] ? {...all, [scope]: {...all[scope], showRules: true}} : all),
  };
}
