// The only AI behind the magic button: Codex, through the helper the owner runs on their own machine
// (server/codex-helper). There is no other model and no fallback; without the helper the rule plan stays.
import {z} from 'zod';
import {magicReadingSchema, type MagicInput, type MagicReading} from './magic-plan.ts';
import type {MagicBar} from './magic-plan.ts';
import type {MagicEdge} from './magic-edge.ts';

export const HELPER_PORTS: readonly number[] = Array.from({length: 10}, (_, i) => 47831 + i);
const service = 'xauusd-tv-codex-helper', portKey = 'xau-codex-port', headers = {'X-XAUUSD-Helper': '1'};
const probeMs = 8000, promptMs = 60000, askMs = 105000;

const messages: Record<string, string> = {
  not_running: 'ยังไม่เปิดตัวช่วย Codex บนเครื่องนี้',
  blocked: 'เบราว์เซอร์ไม่อนุญาตให้ต่อกับตัวช่วยในเครื่อง · เปิดสิทธิ์ได้ที่ไอคอนข้างช่องที่อยู่เว็บ',
  mock_mode: 'ตัวช่วยเปิดอยู่ในโหมดจำลอง ยังไม่ได้ต่อ Codex',
  usage_limit: 'โควตา Codex ของแพ็กเกจ ChatGPT หมดชั่วคราว',
  subscription_sharing_usage_limit_exceeded: 'โควตา Codex ของแพ็กเกจ ChatGPT หมดชั่วคราว',
  hourly_limit: 'ถามครบจำนวนต่อชั่วโมงแล้ว ลองใหม่ภายหลัง',
  codex_timeout: 'Codex ตอบช้าเกินไป',
  unverified_answer: 'คำตอบของ Codex ไม่ผ่านตัวตรวจ จึงไม่แสดง',
  codex_failed: 'Codex ตอบไม่สำเร็จ',
};
export class CodexError extends Error {
  code: string;
  constructor(code: string, message?: unknown) {
    super(messages[code] ?? (typeof message === 'string' && message ? message : messages.codex_failed));
    this.code = code;
  }
}

const line = z.string().min(1).max(500);
const opinionSchema = z.object({headline: line, summary: line, reasons: z.array(line).max(3), watch: z.array(line).max(3), caution: line});
export type CodexOpinion = z.infer<typeof opinionSchema>;
export type CodexAnswer<T> = {value: T; model: string; seconds: number};
export const codexName = (model = '') => /luna/i.test(model) ? 'Luna' : model || 'Codex';

const host = () => globalThis.location?.hostname ?? '';
// A page from this machine needs no permission, whatever the browser answers when asked.
const local = () => ['127.0.0.1', 'localhost', '[::1]'].includes(host());
async function permission(): Promise<string> {
  // Chrome renamed the permission; older versions only know the second name.
  for (const name of ['loopback-network', 'local-network-access']) {
    try { return (await navigator.permissions.query({name: name as PermissionName})).state; } catch { /* Unknown name. */ }
  }
  return 'unknown';
}
/** True when the browser is about to ask about the local network, so the card can say why first. */
export async function needsHelperIntro() {
  return !local() && await permission() === 'prompt';
}

const remembered = () => { try { return Number(localStorage.getItem(portKey)); } catch { return 0; } };
const remember = (port: number) => { try { localStorage.setItem(portKey, String(port)); } catch { /* Found again next time. */ } };
const base = (port: number) => `http://127.0.0.1:${port}`;
type Status = {service?: string; mode?: string; ready?: boolean; code?: string; message?: string};

async function probe(port: number, timeoutMs: number): Promise<{port: number; status: Status}> {
  const response = await fetch(base(port) + '/api/codex/status', {headers, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeoutMs)});
  const status = await response.json() as Status;
  if (status?.service !== service) throw new CodexError('not_running');
  return {port, status};
}
const usable = (status: Status) => status.ready === true && status.mode !== 'mock';

/** Looks for the helper. Only ever called after a press, never when the page opens. */
async function findHelper(): Promise<number> {
  const timeout = await permission() === 'prompt' ? promptMs : probeMs;
  const last = remembered();
  let found = HELPER_PORTS.includes(last) ? await probe(last, timeout).catch(() => undefined) : undefined;
  if (!found || !usable(found.status)) {
    const all = (await Promise.allSettled(HELPER_PORTS.map(port => probe(port, timeout))))
      .flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    found = all.find(item => usable(item.status)) ?? all[0] ?? found;
  }
  if (!found) throw new CodexError(!local() && await permission() === 'denied' ? 'blocked' : 'not_running');
  const {status} = found;
  if (status.mode === 'mock') throw new CodexError('mock_mode');
  if (!status.ready) throw new CodexError(status.code ?? 'sign_in_required', status.message);
  remember(found.port);
  return found.port;
}

type Question = {kind: 'gold'; plan: GoldPlan} | {kind: 'zone'; input: MagicInput};
const asking = new Map<string, Promise<{data: Record<string, unknown>; seconds: number}>>();

/** The same question already on its way is not sent twice. */
function send(question: Question) {
  const body = JSON.stringify(question);
  let pending = asking.get(body);
  if (!pending) {
    pending = (async () => {
      const port = await findHelper(), started = Date.now();
      const response = await fetch(base(port) + '/api/codex/ask', {method: 'POST', headers: {...headers, 'Content-Type': 'application/json'},
        body, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(askMs)})
        .catch((error: Error) => { throw new CodexError(error?.name === 'TimeoutError' ? 'codex_timeout' : 'not_running'); });
      const data = await response.json().catch(() => null) as Record<string, unknown> | null;
      if (!response.ok || !data) throw new CodexError(typeof data?.error === 'string' ? data.error : 'codex_failed', data?.message);
      if (data.mock !== false) throw new CodexError('mock_mode');
      return {data, seconds: Math.max(1, Math.round((Date.now() - started) / 1000))};
    })().finally(() => asking.delete(body));
    asking.set(body, pending);
  }
  return pending;
}

export async function askGold(plan: GoldPlan): Promise<CodexAnswer<CodexOpinion>> {
  const {data, seconds} = await send({kind: 'gold', plan});
  const opinion = opinionSchema.safeParse(data.opinion);
  if (!opinion.success) throw new CodexError('unverified_answer');
  return {value: opinion.data, model: String(data.model ?? ''), seconds};
}

export async function askZone(input: MagicInput): Promise<CodexAnswer<MagicReading>> {
  const {data, seconds} = await send({kind: 'zone', input});
  const reading = magicReadingSchema.safeParse(data.reading);
  if (!reading.success || reading.data.source !== 'ai') throw new CodexError('unverified_answer');
  return {value: reading.data, model: String(data.model ?? ''), seconds};
}

export type GoldPlan = {state: MagicEdge['state']; votes: number; trigger: number; lastClosedAt: number; estimate: boolean;
  trendAbove?: number; price?: number; levels?: {entry: number; stop: number; target: number}};

/**
 * What Codex is told about the gold plan, and the key that says when an answer is out of date.
 * `known` is already cut at the chart's clock, so Replay never sends later candles.
 * `replayAt` is set in Replay only: there every step makes the old answer old.
 */
export function goldQuestion(plan: MagicEdge, known: {h4: readonly MagicBar[]; forming?: MagicBar}, replayAt?: number) {
  const {levels} = plan, price = known.forming?.close ?? known.h4.at(-1)?.close;
  const payload: GoldPlan = {state: plan.state, votes: plan.votes, trigger: plan.trigger, lastClosedAt: plan.lastClosedAt,
    estimate: plan.estimate === true, trendAbove: plan.trendAbove, price,
    levels: levels && {entry: levels.entry, stop: levels.stop, target: levels.target}};
  return {payload, key: [plan.state, plan.trigger.toFixed(2), levels?.signalTime ?? '', plan.result ?? '', replayAt ?? ''].join('|')};
}
