// The only AI behind the magic button: Codex (gpt-6.2-sol, effort high) on the owner's private VPS
// over authenticated private Tailscale HTTPS. Never probes localhost, home PC, public HTTPS, or any other AI.
// Device credentials use a non-extractable Web Crypto ECDSA P-256 key in IndexedDB (never a readable token in localStorage).
import {z} from 'zod';
import {magicReadingSchema, type MagicInput, type MagicReading} from './magic-plan.ts';
import type {MagicBar} from './magic-plan.ts';
import type {MagicEdge} from './magic-edge.ts';
import {isGoldPractice} from './magic-real-use.ts';

const service = 'xauusd-tv-codex-helper';
const legacyStorageKey = 'xau-codex-vps-v1';
/**
 * Says which stored pairings no longer count, until they are really gone from IndexedDB. All tabs share it.
 * 'drop:<ids>' = these were removed; 'keep:<id>' = only this newer one counts; 'keep:' = none counts.
 * Device ids only, never a credential.
 */
const removedKey = 'xau-codex-vps-removed';
const idbName = 'xau-codex-vps-auth', idbStore = 'device', idbKey = 'current';
const baseHeaders = {'X-XAUUSD-Helper': '1'};
/** Pairing and status only wait for the connection: with Tailscale off the address stays silent, so running out of time there means unreachable. */
const statusMs = 10_000, pairMs = 12_000, askMs = 105_000, storageOpenMs = 3_000;
const RESERVED_PORTS = new Set([80, 8443, 10000]);
const TAILNET_HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$/;

export const REQUIRED_MODEL_ID = 'gpt-6.2-sol';
export const REQUIRED_EFFORT = 'high';
export const REQUIRED_AUTH_TYPE = 'chatgpt_oauth';
const REQUEST_ID_RE = /^XAU-[A-F0-9]{8}$/;

const messages: Record<string, string> = {
  not_paired: 'ยังไม่ได้จับคู่อุปกรณ์นี้กับตัวช่วยบน VPS',
  invalid_vps_url: 'ที่อยู่ VPS ต้องเป็นต้นทาง HTTPS ส่วนตัวของ Tailscale (*.ts.net) ที่ไม่มี path และไม่ใช้พอร์ตห้ามใช้ (8443/10000)',
  invalid_pair_code: 'รหัสจับคู่ไม่ถูกต้องหรือหมดอายุ ขอสร้างรหัสใหม่จากฝั่ง VPS',
  invalid_public_key: 'ไม่สามารถยืนยันคีย์อุปกรณ์ได้ ลองจับคู่อีกครั้ง',
  pair_rate_limited: 'ใส่รหัสจับคู่ผิดหลายครั้ง รอสักครู่แล้วลองใหม่',
  device_unauthorized: 'อุปกรณ์นี้ยังไม่ได้รับสิทธิ์จากตัวช่วย VPS ต้องจับคู่ใหม่',
  device_revoked: 'อุปกรณ์นี้ถูกเพิกถอนสิทธิ์แล้ว ต้องจับคู่ใหม่จากฝั่ง VPS',
  forbidden_user: 'บัญชีเครือข่ายส่วนตัว (Tailscale) ไม่มีสิทธิ์เข้าถึงตัวช่วย VPS นี้',
  forbidden_origin: 'เว็บต้นทางนี้ไม่ได้รับอนุญาตให้เรียกตัวช่วย VPS',
  forbidden_host: 'ชื่อโฮสต์ของ VPS ไม่ตรงกับที่ตั้งไว้ฝั่งตัวช่วย',
  vps_unreachable: 'เชื่อมต่อตัวช่วยบน VPS ไม่ได้ · ตรวจว่าเปิด Tailscale ส่วนตัวแล้ว',
  mock_mode: 'ตัวช่วย VPS เปิดอยู่ในโหมดจำลอง ยังไม่ได้ต่อ Codex จริง',
  account_not_configured: 'ฝั่ง VPS ยังไม่ได้ตั้งบัญชี ChatGPT ที่อนุญาต',
  sign_in_required: 'Codex บน VPS ยังไม่ล็อกอินด้วยบัญชี ChatGPT',
  api_key_login: 'Codex บน VPS ล็อกอินด้วย API key อยู่ ใช้ได้เฉพาะ ChatGPT OAuth เท่านั้น',
  wrong_account: 'Codex บน VPS ล็อกอินคนละบัญชีกับที่กำหนดไว้',
  wrong_model: 'โมเดลหรือระดับคิดจริงไม่ตรงกับ gpt-6.2-sol (high) หรือยืนยันบัญชีไม่ได้ จึงปฏิเสธ',
  unverified_model: 'Codex ไม่ส่งหลักฐานรุ่นโมเดลและระดับคิดที่ยืนยันได้สำหรับคำขอนี้ จึงไม่แสดงผล',
  crypto_unavailable: 'เบราว์เซอร์นี้ไม่รองรับ Web Crypto (ECDSA) สำหรับการจับคู่แบบไม่เก็บความลับอ่านได้',
  usage_limit: 'โควตา Codex ของแพ็กเกจ ChatGPT หมดชั่วคราว',
  subscription_sharing_usage_limit_exceeded: 'โควตา Codex ของแพ็กเกจ ChatGPT หมดชั่วคราว',
  hourly_limit: 'ถามครบจำนวนต่อชั่วโมงแล้ว ลองใหม่ภายหลัง',
  busy: 'ตัวช่วยกำลังตอบคำถามก่อนหน้า รอสักครู่แล้วลองใหม่',
  codex_timeout: 'Codex ตอบช้าเกินไป',
  vps_outdated: 'ตัวช่วย Codex บน VPS ยังเป็นรุ่นเก่า ต้องอัปเดตตัวช่วยก่อนใช้คำอธิบายแบบใหม่ · แผนจากกฎยังแสดงและใช้งานได้ตามปกติ',
  unverified_answer: 'คำตอบของ Codex ไม่ผ่านตัวตรวจ จึงไม่แสดง',
  codex_failed: 'Codex ตอบไม่สำเร็จ',
};

export class CodexError extends Error {
  code: string;
  requestId?: string;
  constructor(code: string, message?: unknown, requestId?: string) {
    super(messages[code] ?? (typeof message === 'string' && message ? message : messages.codex_failed));
    this.code = code;
    if (requestId) this.requestId = requestId;
  }
}

export const DUAL_STANCES = ['play', 'wait', 'avoid'] as const;
export const DUAL_REASON_CODES = [
  'd1_bull',
  'd1_bear_confirmed',
  'd1_bear_unconfirmed',
  'signal_ready_buy',
  'signal_ready_sell',
  'waiting_breakout_buy',
  'waiting_pullback_buy',
  'waiting_breakout_sell',
  'waiting_pullback_sell',
  'waiting_d1_bear_confirm',
  'reversal_buy_available',
  'sell_unproven_history',
  'one_slot_system_open',
  'both_slots_system_open',
  'estimate_until_close',
] as const;
export const DUAL_WATCH_CODES = [
  'follow_card_levels',
  'wait_h4_close_buy',
  'wait_h4_close_sell',
  'wait_pullback_touch',
  'wait_d1_bear_confirm',
  'trail_exit_5atr',
  'fixed_tp_2r',
  'check_min_risk_015atr',
  'wait_system_slot_close',
  'enter_within_h4_window',
] as const;
export const DUAL_CAUTION_CODES = [
  'no_chase_after_open',
  'wick_does_not_confirm',
  'sell_10y_unproven',
  'system_position_not_user',
  'skip_if_too_close_sl',
  'wait_for_free_slot',
  'high_drawdown_risk',
] as const;

export type DualReasonCode = (typeof DUAL_REASON_CODES)[number];
export type DualWatchCode = (typeof DUAL_WATCH_CODES)[number];
export type DualCautionCode = (typeof DUAL_CAUTION_CODES)[number];

const line = z.string().min(1).max(500);
const legacyOpinionSchema = z.object({
  headline: line,
  summary: line,
  reasons: z.array(line).max(3),
  watch: z.array(line).max(3),
  caution: line,
  stance: z.enum(DUAL_STANCES).optional(),
  choice: z.string().min(1).max(64).nullable().optional(),
});
const dualOpinionSchema = z.strictObject({
  stance: z.enum(DUAL_STANCES),
  choice: z.string().min(1).max(64).nullable(),
  reasons: z.array(z.enum(DUAL_REASON_CODES)).min(1).max(3),
  watch: z.array(z.enum(DUAL_WATCH_CODES)).min(1).max(3),
  caution: z.enum(DUAL_CAUTION_CODES),
});

export type LegacyCodexOpinion = z.infer<typeof legacyOpinionSchema>;
export type DualCodexOpinion = z.infer<typeof dualOpinionSchema>;
export type CodexOpinion = LegacyCodexOpinion | DualCodexOpinion;
export type RenderedCodexOpinion = {
  headline: string;
  summary: string;
  reasons: string[];
  watch: string[];
  caution: string;
  stance?: 'play' | 'wait' | 'avoid';
  choice?: string | null;
};

export function isDualCodexOpinion(opinion: CodexOpinion): opinion is DualCodexOpinion {
  return !('headline' in opinion);
}

const DUAL_REASON_TEXT: Record<DualReasonCode, string> = {
  d1_bull: 'D1 ปิดเหนือ EMA50 อยู่ในโหมดขาขึ้น',
  d1_bear_confirmed: 'D1 ปิดต่ำกว่า EMA50 และ EMA20 ต่ำกว่า EMA50 ยืนยันโหมดขาลง',
  d1_bear_unconfirmed: 'D1 ปิดไม่เหนือ EMA50 แต่ยังไม่ยืนยันขาลง',
  signal_ready_buy: 'แท่ง H4 ปิดยืนยันสัญญาณ Buy ตามกฎแล้ว',
  signal_ready_sell: 'แท่ง H4 ปิดยืนยันสัญญาณ Sell ตามกฎแล้ว (ไม้ซ้อม ไม่ใช้เงินจริง)',
  waiting_breakout_buy: 'แท่ง H4 ยังไม่ปิดเหนือกรอบเบรก 30 แท่งสำหรับแผน Buy',
  waiting_pullback_buy: 'แท่ง H4 ยังไม่ปิดยืนยันจังหวะย่อ EMA20 สำหรับแผน Buy',
  waiting_breakout_sell: 'แท่ง H4 ยังไม่ปิดหลุดกรอบเบรก 30 แท่งสำหรับแผน Sell (ซ้อม)',
  waiting_pullback_sell: 'แท่ง H4 ยังไม่ปิดยืนยันจังหวะเด้ง EMA20 สำหรับแผน Sell (ซ้อม)',
  waiting_d1_bear_confirm: 'ฝั่ง Sell (ซ้อม) ยังต้องรอแท่ง D1 ยืนยันขาลงก่อน',
  reversal_buy_available: 'มีแผนกลับตัว Buy (ซ้อม ไม่ใช้เงินจริง) ตามกฎเมื่อ H4 ปิดเหนือกรอบ 30 แท่ง',
  sell_unproven_history: 'ฝั่ง Sell ย้อนหลัง มิ.ย. 2005–ธ.ค. 2026 ติดลบ −10.5R ใช้ซ้อมเท่านั้น',
  one_slot_system_open: 'มี 1 ช่องที่ระบบจำลองถือไม้อยู่ อีกช่องยังวางแผนเข้าใหม่ได้',
  both_slots_system_open: 'ทั้ง 2 ช่องมีไม้จำลองของระบบเปิดอยู่ กฎจึงยังไม่เปิดไม้ใหม่',
  estimate_until_close: 'ระดับราคาในแผนยังเป็นค่าประมาณจนกว่าแท่ง H4 จะปิดและเปิดแท่งถัดไป',
};

const DUAL_WATCH_TEXT: Record<DualWatchCode, string> = {
  follow_card_levels: 'ยึดจุดเข้า SL และทางออกจากตัวเลขในการ์ดของกฎ',
  wait_h4_close_buy: 'รอแท่ง H4 ปิดเหนือเงื่อนไขของแผน Buy โดยไม่นับไส้เทียน',
  wait_h4_close_sell: 'รอแท่ง H4 ปิดใต้เงื่อนไขของแผน Sell (ซ้อม) โดยไม่นับไส้เทียน',
  wait_pullback_touch: 'รอราคาแตะผ่าน EMA20 แล้วค่อยรอแท่ง H4 ปิดยืนยัน',
  wait_d1_bear_confirm: 'รอแท่ง D1 ปิดยืนยันขาลง (ปิดต่ำกว่า EMA50 และ EMA20 ต่ำกว่า EMA50)',
  trail_exit_5atr: 'แผน Buy ออกด้วย Trail 5 ATR ตามแท่งปิด ไม่มีเป้า TP ตายตัว',
  fixed_tp_2r: 'แผน Sell (ซ้อม) ใช้ SL 2 ATR และออกที่เป้าคงที่ TP 2R',
  check_min_risk_015atr: 'ตรวจว่าระยะเสี่ยงตอนเปิดแท่งมากกว่า 0.15 ATR ตามกฎ ไม่เช่นนั้นข้าม',
  wait_system_slot_close: 'รอไม้จำลองของระบบปิดอย่างน้อย 1 ช่องจึงจะมีแผนเข้าใหม่เพิ่ม',
  enter_within_h4_window: 'ถ้าจะเข้าให้เข้าภายในเวลาตามที่การ์ดกำหนด (ไม่เกิน 2 แท่ง H4 หลังเปิดไม้)',
};

const DUAL_CAUTION_TEXT: Record<DualCautionCode, string> = {
  no_chase_after_open: 'ห้ามไล่ราคาเมื่อเลยเวลาตามที่การ์ดกำหนด (เกิน 2 แท่ง H4 หลังเปิดไม้)',
  wick_does_not_confirm: 'ไส้เทียนแตะยังไม่นับเป็นสัญญาณ ต้องรอแท่ง H4 ปิดจริง',
  sell_10y_unproven: 'ฝั่ง Sell ย้อนหลังติดลบ −10.5R ใช้ซ้อมเท่านั้น ไม่ใช้เงินจริง',
  system_position_not_user: 'ไม้จำลองของระบบไม่ใช่ไม้ที่คุณถืออยู่จริง ห้ามเข้าใจผิดว่าถืออยู่',
  skip_if_too_close_sl: 'หากแท่งถัดไปเปิดชิด SL เกินเกณฑ์ 0.15 ATR กฎให้ข้ามไม้นี้',
  wait_for_free_slot: 'ทั้ง 2 ช่องมีไม้จำลองของระบบเปิดอยู่ ยังไม่มีแผนเข้าใหม่ตามกฎ',
  high_drawdown_risk: 'สูตรนี้มีช่วงขาดทุนสะสมลึกและแพ้ติดกันได้หลายไม้ ต้องคุมขนาดความเสี่ยงต่อ 1R',
};

/** Maps closed h4-dual Codex codes into web-authored Thai copy so free model prose never reaches the UI. */
export function formatDualCodexOpinion(
  opinion: DualCodexOpinion,
  plan?: {regime?: string; options?: readonly {id: string; label?: string; side?: string; kind?: string; status?: string}[]},
  mode: 'live' | 'replay' = 'live',
): RenderedCodexOpinion {
  const chosen = opinion.choice ? plan?.options?.find(opt => opt.id === opinion.choice) : undefined;
  const practice = chosen ? isGoldPractice(chosen, mode) : false;
  const label = chosen?.label ?? (chosen?.side === 'short' ? 'แผน Sell ตามกฎ' : chosen?.side === 'long' ? 'แผน Buy ตามกฎ' : undefined);
  const noOptions = Array.isArray(plan?.options) && plan.options.length === 0;
  let headline: string;
  let summary: string;
  if (opinion.stance === 'play' && label) {
    if (practice) {
      headline = `ซ้อมได้ · ${label}`;
      summary = `Codex เห็นว่า ${label} เข้าเงื่อนไขตามกฎแล้ว ${mode === 'replay' ? 'แต่โหมดดูย้อนหลังเป็นการซ้อมทั้งหมด' : 'แต่ขานี้ใช้ซ้อมเท่านั้น'} ไม่ใช้เงินจริง`;
    } else {
      headline = `พร้อมเข้า ${label}`;
      summary = `Codex เห็นด้วยให้เล่นแผน ${label} ตามกฎ โดยยึดจุดเข้า SL และวิธีออกในการ์ด`;
    }
  } else if (opinion.stance === 'avoid') {
    headline = label
      ? `ชะลอไว้ก่อน · ${label}${practice ? ' (ซ้อม)' : ''}`
      : 'ชะลอไว้ก่อน ยังไม่เข้าในรอบนี้';
    summary = label
      ? (practice
        ? `Codex แนะนำให้ชะลอแผน ${label} ไว้ก่อน (ไม้ซ้อม ไม่ใช้เงินจริง)`
        : `Codex แนะนำให้ชะลอแผน ${label} ไว้ก่อน โดยยังติดตามตัวเลขจากการ์ดของกฎได้`)
      : 'Codex แนะนำให้ชะลอรอบนี้ไว้ก่อน แม้แผนจากกฎจะยังแสดงให้ติดตามได้';
  } else {
    headline = label
      ? `${practice ? 'รอซ้อม' : 'รอเงื่อนไข'} · ${label}`
      : noOptions
        ? 'ทั้ง 2 ช่องมีไม้จำลองระบบ ยังไม่เปิดไม้ใหม่'
        : 'รอจังหวะตามกฎ ยังไม่เปิดไม้ใหม่';
    summary = label
      ? (practice
        ? `Codex แนะนำให้รอเงื่อนไขของแผน ${label} ให้ครบก่อน (ไม้ซ้อม ไม่ใช้เงินจริง)`
        : `Codex แนะนำให้รอเงื่อนไขของแผน ${label} ให้ครบก่อน โดยยึดตัวเลขจากการ์ดของกฎ`)
      : noOptions
        ? 'ทั้ง 2 ช่องมีไม้จำลองของระบบเปิดอยู่ ต้องรอปิดอย่างน้อย 1 ช่องก่อนมีแผนใหม่'
        : 'Codex แนะนำให้รอก่อน ยังไม่เปิดไม้ใหม่ในตอนนี้';
  }
  return {
    stance: opinion.stance,
    choice: opinion.choice,
    headline,
    summary,
    reasons: opinion.reasons.map(code => DUAL_REASON_TEXT[code]),
    watch: opinion.watch.map(code => DUAL_WATCH_TEXT[code]),
    caution: DUAL_CAUTION_TEXT[opinion.caution],
  };
}
export type CodexAnswer<T> = {value: T; model: string; modelId: string; effort: string; seconds: number; requestId: string; answeredAt: number};
export type PairedVps = {url: string; deviceId: string; label?: string; persistence: 'indexeddb' | 'memory'};
export type UnpairResult = {localCleared: boolean; vpsRevoked: boolean; message: string};
type StoredPair = {url: string; deviceId: string; label?: string; privateKey: CryptoKey; persistence: 'indexeddb' | 'memory'};

export const codexName = (model = '') => /sol/i.test(model) ? 'Sol 6.2 High' : model || 'Codex';

/** Safely removes the legacy plaintext localStorage key from 0.4.0 upgrades. */
export function purgeLegacyVpsStorage() {
  try { globalThis.localStorage?.removeItem(legacyStorageKey); } catch { /* Storage unavailable. */ }
}
purgeLegacyVpsStorage();

function configuredPinnedOrigin(): string | undefined {
  const raw = (import.meta as {env?: Record<string, unknown>}).env?.VITE_CODEX_VPS_ORIGIN;
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  return parsePrivateOrigin(raw);
}

function parsePrivateOrigin(raw: string): string {
  let parsed: URL;
  try { parsed = new URL(String(raw ?? '').trim()); } catch { throw new CodexError('invalid_vps_url'); }
  if (parsed.protocol !== 'https:') throw new CodexError('invalid_vps_url');
  if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new CodexError('invalid_vps_url');
  if (parsed.pathname !== '' && parsed.pathname !== '/') throw new CodexError('invalid_vps_url');
  const host = parsed.hostname.toLowerCase();
  if (!TAILNET_HOST_RE.test(host)) throw new CodexError('invalid_vps_url');
  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535 || RESERVED_PORTS.has(portNum)) {
      throw new CodexError('invalid_vps_url');
    }
  }
  return parsed.origin;
}

/**
 * Only private Tailscale HTTPS origins (`https://<machine>.<tailnet>.ts.net[:port]`) with no path and no reserved port.
 * Rejects public HTTPS (e.g. https://example.org/), all IPs, localhost, home LAN, and redirects.
 * When `VITE_CODEX_VPS_ORIGIN` is configured at build time, only that exact origin is accepted.
 */
export function validateVpsUrl(raw: string, allowedOrigin?: string): string {
  const origin = parsePrivateOrigin(raw);
  const pinned = allowedOrigin ? parsePrivateOrigin(allowedOrigin) : configuredPinnedOrigin();
  if (pinned && origin !== pinned) throw new CodexError('invalid_vps_url');
  return origin;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function openAuthDb(): Promise<IDBDatabase | null> {
  if (typeof globalThis.indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    let waiting = true;
    // Some browsers never answer an open request. Stop waiting, and close a database that opens too late.
    const finish = (db: IDBDatabase | null) => {
      if (!waiting) return db?.close();
      waiting = false;
      clearTimeout(timer);
      resolve(db);
    };
    const timer = setTimeout(() => finish(null), storageOpenMs);
    try {
      const req = globalThis.indexedDB.open(idbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(idbStore)) db.createObjectStore(idbStore);
      };
      req.onsuccess = () => finish(req.result);
      req.onerror = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

/** Runs one transaction without waiting forever. A silent one is aborted, so it cannot change anything later. */
function runTx<T>(db: IDBDatabase, mode: IDBTransactionMode, failed: T, start: (tx: IDBTransaction, done: (value: T) => void) => void): Promise<T> {
  return new Promise(resolve => {
    let tx: IDBTransaction | undefined;
    const done = (value: T) => { clearTimeout(timer); db.close(); resolve(value); };
    const timer = setTimeout(() => {
      try { tx?.abort(); } catch { /* Already finished. */ }
      done(failed);
    }, storageOpenMs);
    try {
      tx = db.transaction(idbStore, mode);
      tx.onerror = tx.onabort = () => done(failed);
      start(tx, done);
    } catch {
      done(failed);
    }
  });
}

/** null = no usable pairing is stored; undefined = storage could not be read, so the answer is unknown. */
async function readIdbPair(): Promise<StoredPair | null | undefined> {
  if (typeof globalThis.indexedDB === 'undefined') return null;
  const db = await openAuthDb();
  if (!db) return undefined;
  return runTx<StoredPair | null | undefined>(db, 'readonly', undefined, (tx, done) => {
    const req = tx.objectStore(idbStore).get(idbKey);
    req.onsuccess = () => {
      const val = req.result as Partial<StoredPair> | undefined;
      if (!val?.url || !val.deviceId || !val.privateKey || val.privateKey.extractable !== false) return done(null);
      try {
        const url = validateVpsUrl(val.url);
        done({url, deviceId: String(val.deviceId), label: val.label ? String(val.label) : undefined, privateKey: val.privateKey, persistence: 'indexeddb'});
      } catch {
        done(null);
      }
    };
  });
}

type PairRecord = Omit<StoredPair, 'persistence'> & {pairedAt: number};

/** When a stored pairing was made. 0 when unknown, or later than now because the clock was changed. */
function pairedAt(record: unknown): number {
  const at = (record as Partial<PairRecord> | undefined)?.pairedAt;
  return typeof at === 'number' && at <= Date.now() ? at : 0;
}

/** Saves a pairing if it is still valid when the save starts. `allowed` also gets the stored pairing that this one would overwrite. */
async function writeIdbPair(pair: PairRecord, allowed: (stored: unknown) => boolean): Promise<boolean> {
  const db = await openAuthDb();
  if (!db) return false;
  return runTx(db, 'readwrite', false, (tx, done) => {
    const store = tx.objectStore(idbStore), req = store.get(idbKey);
    let saved = false;
    req.onsuccess = () => {
      if (!allowed(req.result)) return;
      store.put(pair, idbKey);
      saved = true;
    };
    tx.oncomplete = () => done(saved);
  });
}

function readNote(): string | null {
  try { return globalThis.localStorage?.getItem(removedKey) ?? null; } catch { return null; }
}

function writeNote(note: string | null) {
  try {
    if (note === null) globalThis.localStorage?.removeItem(removedKey);
    else globalThis.localStorage?.setItem(removedKey, note);
  } catch { /* Storage unavailable. */ }
}

/** Whether a stored pairing may still be used. */
function counts(deviceId: string): boolean {
  const note = readNote();
  if (note === null) return true;
  return note.startsWith('drop:') ? !note.slice(5).split(' ').includes(deviceId) : note === 'keep:' + deviceId;
}

/** Notes a removal at once, before anything slow. Without an id every stored pairing is meant. A newer pairing from any tab stays valid. */
function noteRemoved(deviceId?: string) {
  const note = readNote();
  if (deviceId === undefined || note === 'keep:' + deviceId) writeNote('keep:');
  else if (note === null) writeNote('drop:' + deviceId);
  else if (note.startsWith('drop:') && counts(deviceId)) writeNote(note + ' ' + deviceId);
}

/**
 * Deletes the stored pairing only if it is the removed one, compared in the same transaction, so a newer one survives.
 * The note stays until this worked, so a failed delete cannot bring the pairing back after a refresh.
 */
async function deleteStoredPair(removed: (deviceId: string, record: unknown) => boolean): Promise<boolean> {
  if (typeof globalThis.indexedDB === 'undefined') return true;
  // One failed open or aborted transaction is common right after a phone wakes up.
  return await tryDeleteStoredPair(removed) || await tryDeleteStoredPair(removed);
}

async function tryDeleteStoredPair(removed: (deviceId: string, record: unknown) => boolean): Promise<boolean> {
  const db = await openAuthDb();
  if (!db) return false;
  return runTx(db, 'readwrite', false, (tx, done) => {
    const store = tx.objectStore(idbStore), req = store.get(idbKey);
    let note: string | null = null, id = '';
    req.onsuccess = () => {
      note = readNote();
      id = String((req.result as Partial<StoredPair> | undefined)?.deviceId);
      if (req.result && (removed(id, req.result) || !counts(id))) store.delete(idbKey);
    };
    tx.oncomplete = () => {
      // A 'keep:' note stays until the pairing it names is stored: another tab may still be saving an older one.
      if (note !== null && (note.startsWith('drop:') || note === 'keep:' + id) && readNote() === note) writeNote(null);
      done(true);
    };
  });
}

let memoryPair: StoredPair | null = null;
let hydrated = false;
/** The pairing this page forgot last, and how often its pairing changed. */
let forgottenId: string | undefined, changes = 0;
let hydrating: Promise<void> | null = null;

/** Loads the stored pairing once, shared by callers that ask at the same time. "Not paired" is never remembered: another tab may pair later. */
function hydratePair(): Promise<void> {
  return hydrating ??= (async () => {
    // A removal is unfinished. If it fails again, stay unpaired and try once more on the next press.
    if (readNote() !== null && !await deleteStoredPair(() => false)) return;
    let stored = await readIdbPair();
    if (stored === undefined) stored = await readIdbPair();
    if (hydrated || stored === undefined) return; // Paired or cleared while reading, or still unreadable.
    memoryPair = stored && counts(stored.deviceId) ? stored : null; // It may have been removed in another tab while reading.
    hydrated = memoryPair !== null;
  })().finally(() => { hydrating = null; });
}

async function readStoredPair(): Promise<StoredPair | null> {
  purgeLegacyVpsStorage();
  if (memoryPair) {
    try {
      const url = validateVpsUrl(memoryPair.url);
      return {...memoryPair, url};
    } catch {
      await clearPairedVps();
      return null;
    }
  }
  if (!hydrated) await hydratePair();
  return memoryPair;
}

/** Non-secret pairing metadata from memory cache (call loadPairedVps for initial IndexedDB hydration). */
export function getPairedVps(): PairedVps | null {
  purgeLegacyVpsStorage();
  return memoryPair ? {url: memoryPair.url, deviceId: memoryPair.deviceId, label: memoryPair.label, persistence: memoryPair.persistence} : null;
}

export async function loadPairedVps(): Promise<PairedVps | null> {
  const stored = await readStoredPair();
  return stored ? {url: stored.url, deviceId: stored.deviceId, label: stored.label, persistence: stored.persistence} : null;
}

export async function isVpsPaired(): Promise<boolean> {
  return (await readStoredPair()) !== null;
}

/** Forgets this pairing now. False means its stored copy could not be deleted yet. */
async function forgetPair(deviceId?: string): Promise<boolean> {
  purgeLegacyVpsStorage();
  const change = ++changes;
  memoryPair = null;
  hydrated = true;
  forgottenId = deviceId;
  noteRemoved(deviceId);
  const noted = readNote() === 'keep:'; // Full storage can keep an older note, which does not cover this removal.
  const deleted = await deleteStoredPair(id => deviceId === undefined ? !noted : id === deviceId);
  // Only a finished delete makes it safe to look again: what is stored after it comes from another tab.
  if (deleted && change === changes) hydrated = false;
  return deleted;
}

/** Forgets the pairing now. False means its stored copy could not be deleted yet. */
export const clearPairedVps = (): Promise<boolean> => forgetPair(memoryPair?.deviceId);

/** A late reply about an earlier pairing must not delete the one made since. */
function wasReplaced(pair: StoredPair | null): boolean {
  return memoryPair !== null && memoryPair.deviceId !== pair?.deviceId;
}

async function signHeaders(pair: StoredPair, method: string, path: string, rawBody = ''): Promise<Record<string, string>> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new CodexError('crypto_unavailable');
  const ts = String(Date.now());
  const nonce = randomHex(12);
  const bodyHash = await sha256Hex(rawBody);
  const canonical = `${method.toUpperCase()}\n${path}\n${ts}\n${nonce}\n${bodyHash}`;
  const sigBuf = await subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, pair.privateKey, new TextEncoder().encode(canonical));
  return {
    ...baseHeaders,
    'X-XAUUSD-Device-Id': pair.deviceId,
    'X-XAUUSD-Timestamp': ts,
    'X-XAUUSD-Nonce': nonce,
    'X-XAUUSD-Signature': toBase64Url(new Uint8Array(sigBuf)),
  };
}

export async function pairVps(rawUrl: string, code: string, deviceName = 'Mobile'): Promise<PairedVps> {
  purgeLegacyVpsStorage();
  const url = validateVpsUrl(rawUrl);
  const cleanCode = String(code ?? '').trim();
  if (!cleanCode) throw new CodexError('invalid_pair_code');
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new CodexError('crypto_unavailable');
  // Non-extractable private key: JS can sign with it, but can never read or export raw key bytes.
  const keyPair = await subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, false, ['sign', 'verify']);
  const spki = await subtle.exportKey('spki', keyPair.publicKey);
  const publicKey = toBase64Url(new Uint8Array(spki));

  const response = await fetch(url + '/api/codex/pair', {
    method: 'POST',
    headers: {...baseHeaders, 'Content-Type': 'application/json'},
    body: JSON.stringify({code: cleanCode, deviceName, publicKey}),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(pairMs),
  }).catch(() => { throw new CodexError('vps_unreachable'); });
  const data = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || !data?.ok || typeof data.deviceId !== 'string') {
    throw new CodexError(typeof data?.error === 'string' ? data.error : 'invalid_pair_code', data?.message);
  }
  if (data.configuredModelId !== REQUIRED_MODEL_ID || data.configuredEffort !== REQUIRED_EFFORT) {
    throw new CodexError('wrong_model');
  }
  const baseRecord = {
    url,
    deviceId: data.deviceId,
    label: typeof data.label === 'string' ? data.label : deviceName,
    privateKey: keyPair.privateKey,
    pairedAt: Date.now(),
  };
  // Current before it is saved, so a late reply about the old pairing cannot delete it during the save.
  const fresh: StoredPair = {url, deviceId: baseRecord.deviceId, label: baseRecord.label, privateKey: baseRecord.privateKey, persistence: 'memory'};
  const older = memoryPair?.deviceId ?? forgottenId; // Known to be older, whatever the clock says.
  changes++;
  memoryPair = fresh;
  hydrated = true;
  // Noted first: until the save worked, whatever is stored is older than this pairing and must not return after a refresh.
  const note = 'keep:' + fresh.deviceId, current = () => memoryPair === fresh;
  writeNote(note);
  const noted = readNote() === note;
  if (!noted) writeNote(null); // Full storage keeps the previous note, which would block saving this pairing.
  const olderThanFresh = (id: string, record: unknown) => id === older || pairedAt(record) < baseRecord.pairedAt;
  // Only a later pairing or removal in any tab changes the note. The clock, which can jump, decides only without one.
  const allowed = (stored: unknown) => current() && (noted
    ? readNote() === note
    : counts(fresh.deviceId) && (!stored || olderThanFresh(String((stored as Partial<PairRecord>).deviceId), stored)));
  if (await writeIdbPair(baseRecord, allowed) || current() && await writeIdbPair(baseRecord, allowed)) {
    fresh.persistence = 'indexeddb';
    if (readNote() === note) writeNote(null); // Otherwise a later removal or pairing owns the note.
  } else if (!noted && current()) {
    // No note without localStorage: delete the older pairing now, but not a newer one from another tab.
    await deleteStoredPair((id, record) => id !== fresh.deviceId && olderThanFresh(id, record));
  }
  return {url: fresh.url, deviceId: fresh.deviceId, label: fresh.label, persistence: fresh.persistence};
}

/**
 * Unpairs this device. Attempts signed VPS revocation first, then always stops using the local credentials.
 * `localCleared` is false when their stored copy could not be deleted, and the message says so.
 * Never claims VPS revocation succeeded unless the VPS explicitly confirms `{ok: true, revoked: true}`.
 */
export async function unpairVps(): Promise<UnpairResult> {
  // Pressed again after this page forgot its pairing: finish that removal, never remove what another tab paired since.
  const again = memoryPair === null ? forgottenId : undefined;
  const stored = again === undefined ? await readStoredPair() : null;
  let vpsRevoked = false;
  if (stored) {
    noteRemoved(stored.deviceId); // A refresh while waiting for the VPS must not bring it back.
    if (counts(stored.deviceId)) await deleteStoredPair(id => id === stored.deviceId); // No note without localStorage: delete it first.
    try {
      const url = validateVpsUrl(stored.url);
      const body = '{}';
      const headers = {...await signHeaders(stored, 'POST', '/api/codex/unpair', body), 'Content-Type': 'application/json'};
      const response = await fetch(url + '/api/codex/unpair', {
        method: 'POST',
        headers,
        body,
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(statusMs),
      });
      const data = await response.json().catch(() => null) as {ok?: boolean; revoked?: boolean} | null;
      if (response.ok && data?.ok === true && data.revoked === true) vpsRevoked = true;
    } catch {
      vpsRevoked = false;
    }
  }
  if (wasReplaced(stored)) return {
    localCleared: true,
    vpsRevoked,
    message: 'เลิกใช้การจับคู่เดิมแล้ว เครื่องนี้ใช้การจับคู่ใหม่ที่เพิ่งทำ กดปุ่มวิเศษได้เลย'
      + (vpsRevoked ? '' : ' · ยังไม่ยืนยันการเพิกถอนตัวเดิมฝั่ง VPS (ให้ EBot รัน revoke-device.ps1)'),
  };
  const removedId = stored?.deviceId ?? again;
  const localCleared = await forgetPair(removedId);
  if (!localCleared) return {
    localCleared,
    vpsRevoked,
    message: ((removedId === undefined ? readNote() === 'keep:' : !counts(removedId))
      ? 'เลิกใช้การจับคู่บนเครื่องนี้แล้ว แต่ยังลบข้อมูลที่เก็บไว้ไม่สำเร็จ เว็บจะลบให้อีกครั้งเมื่อเปิดใหม่'
      : 'ยังลบการจับคู่ที่เก็บในเครื่องนี้ไม่สำเร็จ เปิดเว็บใหม่แล้วอาจกลับมา ให้กดยกเลิกจับคู่อีกครั้ง')
      + (vpsRevoked ? ' · ฝั่ง VPS ยกเลิกแล้ว' : ' · ยังไม่ยืนยันการเพิกถอนฝั่ง VPS (ให้ EBot รัน revoke-device.ps1)'),
  };
  return {
    localCleared,
    vpsRevoked,
    message: vpsRevoked
      ? 'ยกเลิกการจับคู่ทั้งบนเครื่องนี้และฝั่ง VPS แล้ว'
      : 'ล้างสิทธิ์บนเครื่องนี้แล้ว แต่ยังติดต่อ VPS ไม่ได้ จึงยังไม่ยืนยันการเพิกถอนฝั่ง VPS (ให้ EBot รัน revoke-device.ps1)',
  };
}

type Status = {
  service?: string; version?: string; mode?: string; ready?: boolean; code?: string; message?: string;
  model?: string; configuredModelId?: string; configuredEffort?: string;
  accountLocked?: boolean; accountVerified?: boolean; authType?: string;
  goldStrategies?: string[];
};

async function verifyVpsReady(pair: StoredPair): Promise<Status> {
  const headers = await signHeaders(pair, 'GET', '/api/codex/status', '');
  const response = await fetch(pair.url + '/api/codex/status', {
    headers,
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(statusMs),
  }).catch(() => { throw new CodexError('vps_unreachable'); });
  const data = await response.json().catch(() => null) as (Status & {error?: string}) | null;
  if (response.status === 401 && data?.error === 'device_revoked') {
    if (!wasReplaced(pair)) await forgetPair(pair.deviceId);
    throw new CodexError('device_revoked', data.message);
  }
  if (!response.ok || !data) {
    throw new CodexError(typeof data?.error === 'string' ? data.error : 'vps_unreachable', data?.message);
  }
  if (data.service !== service) throw new CodexError('vps_unreachable');
  if (data.mode === 'mock') throw new CodexError('mock_mode');
  if (data.mode !== 'codex') throw new CodexError('wrong_model');
  if (!data.ready) throw new CodexError(data.code ?? 'sign_in_required', data.message);
  if (data.configuredModelId !== REQUIRED_MODEL_ID || data.configuredEffort !== REQUIRED_EFFORT) throw new CodexError('wrong_model');
  if (data.accountLocked !== true || data.accountVerified !== true || data.authType !== REQUIRED_AUTH_TYPE) {
    throw new CodexError(data.code ?? 'wrong_account', data.message);
  }
  return data;
}

type Question = {kind: 'gold'; plan: GoldPlan} | {kind: 'zone'; input: MagicInput};
const asking = new Map<string, Promise<{data: Record<string, unknown>; seconds: number; requestId: string; answeredAt: number}>>();

/** The same question already on its way is not sent twice. */
function send(question: Question) {
  const body = JSON.stringify(question);
  const needsDual = question.kind === 'gold' && question.plan.strategy === 'h4-dual';
  return (async () => {
    const pair = await readStoredPair();
    if (!pair) throw new CodexError('not_paired');
    const url = validateVpsUrl(pair.url);
    const key = `${url}|${pair.deviceId}|${body}`;
    let pending = asking.get(key);
    if (!pending) {
      pending = (async () => {
        const boundPair = {...pair, url};
        const status = await verifyVpsReady(boundPair);
        if (needsDual && !(Array.isArray(status.goldStrategies) && status.goldStrategies.includes('h4-dual-codes'))) {
          throw new CodexError('vps_outdated');
        }
        const started = Date.now();
        const headers = {...await signHeaders(boundPair, 'POST', '/api/codex/ask', body), 'Content-Type': 'application/json'};
        const response = await fetch(url + '/api/codex/ask', {
          method: 'POST',
          headers,
          body,
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(askMs),
        }).catch((error: Error) => {
          throw new CodexError(error?.name === 'TimeoutError' ? 'codex_timeout' : 'vps_unreachable');
        });
        const data = await response.json().catch(() => null) as Record<string, unknown> | null;
        const requestId = typeof data?.requestId === 'string' && REQUEST_ID_RE.test(data.requestId) ? data.requestId : undefined;
        if (response.status === 401 && data?.error === 'device_revoked') {
          if (!wasReplaced(pair)) await forgetPair(pair.deviceId);
          throw new CodexError('device_revoked', data.message, requestId);
        }
        if (!response.ok || !data) {
          const errCode = typeof data?.error === 'string' ? data.error : 'codex_failed';
          if (needsDual && errCode === 'invalid_plan') throw new CodexError('vps_outdated', undefined, requestId);
          throw new CodexError(errCode, data?.message, requestId);
        }
        if (data.mock !== false) throw new CodexError('mock_mode', undefined, requestId);
        // Require positive runtime verification evidence from Codex app-server, never a display label alone.
        if (data.modelVerified !== true || data.verificationSource !== 'codex_app_server'
          || data.modelId !== REQUIRED_MODEL_ID || data.effort !== REQUIRED_EFFORT
          || data.accountLocked !== true || data.accountVerified !== true
          || data.authType !== REQUIRED_AUTH_TYPE || !requestId) {
          throw new CodexError('unverified_model', undefined, requestId);
        }
        const answeredAt = typeof data.answeredAt === 'number' && Number.isFinite(data.answeredAt) && data.answeredAt > 0
          ? data.answeredAt : Date.now();
        return {data, seconds: Math.max(1, Math.round((Date.now() - started) / 1000)), requestId, answeredAt};
      })().finally(() => asking.delete(key));
      asking.set(key, pending);
    }
    return pending;
  })();
}

/** Client-side mirror of server closed-enum validation: rejects duplicates, unknown codes, or contradictions with the rule plan. */
export function validateDualOpinionCodes(opinion: DualCodexOpinion, plan: GoldPlan): boolean {
  const {stance, choice, reasons, watch, caution} = opinion;
  if (new Set(reasons).size !== reasons.length || new Set(watch).size !== watch.length) return false;
  const opts = plan.options ?? [];
  const sys = plan.systemPositions ?? [];
  const chosen = choice === null ? null : opts.find(opt => opt.id === choice);
  if (choice !== null && !chosen) return false;
  if (stance === 'play' && (!chosen || chosen.status !== 'ready')) return false;
  if (!opts.length && choice !== null) return false;

  const hasOptions = opts.length > 0;
  const hasReady = opts.some(opt => opt.status === 'ready');
  const hasReadyBuy = opts.some(opt => opt.status === 'ready' && opt.side === 'long');
  const hasReadySell = opts.some(opt => opt.status === 'ready' && opt.side === 'short');
  const hasWait = opts.some(opt => opt.status === 'wait');
  const hasWaitBuy = opts.some(opt => opt.status === 'wait' && opt.side === 'long');
  const hasWaitSell = opts.some(opt => opt.status === 'wait' && opt.side === 'short');
  const hasSell = opts.some(opt => opt.side === 'short');
  const hasTrail = opts.some(opt => opt.trailAtr !== undefined);
  const hasTp = opts.some(opt => opt.target !== undefined);
  const hasD1BearGate = opts.some(opt => opt.needsD1BearConfirm === true);
  const hasPullbackTouchGate = opts.some(opt => opt.needsPullbackTouch === true);
  const hasEstimate = plan.estimate === true || opts.some(opt => opt.estimate === true);
  const chosenSide = chosen?.side;
  const chosenIsTrail = chosen ? chosen.trailAtr !== undefined : undefined;
  const chosenIsTp = chosen ? chosen.target !== undefined : undefined;

  const reasonOk: Record<DualReasonCode, boolean> = {
    d1_bull: plan.regime === 'bull',
    d1_bear_confirmed: plan.regime === 'bear-confirmed',
    d1_bear_unconfirmed: plan.regime === 'bear-unconfirmed',
    signal_ready_buy: hasReadyBuy && !(stance === 'play' && chosenSide === 'short'),
    signal_ready_sell: hasReadySell && !(stance === 'play' && chosenSide === 'long'),
    waiting_breakout_buy: opts.some(opt => opt.status === 'wait' && opt.side === 'long' && opt.slot === 'breakout'),
    waiting_pullback_buy: opts.some(opt => opt.status === 'wait' && opt.side === 'long' && opt.slot === 'pullback'),
    waiting_breakout_sell: opts.some(opt => opt.status === 'wait' && opt.side === 'short' && opt.slot === 'breakout'),
    waiting_pullback_sell: opts.some(opt => opt.status === 'wait' && opt.side === 'short' && opt.slot === 'pullback'),
    waiting_d1_bear_confirm: hasD1BearGate,
    reversal_buy_available: plan.regime !== 'bull' && opts.some(opt => opt.side === 'long' && opt.slot === 'breakout'),
    sell_unproven_history: hasSell,
    one_slot_system_open: sys.length === 1,
    both_slots_system_open: !hasOptions && sys.length >= 2 && stance !== 'play',
    estimate_until_close: hasEstimate,
  };
  const watchOk: Record<DualWatchCode, boolean> = {
    follow_card_levels: hasOptions,
    wait_h4_close_buy: hasWaitBuy && !(stance === 'play' && chosenSide === 'short'),
    wait_h4_close_sell: hasWaitSell && !(stance === 'play' && chosenSide === 'long'),
    wait_pullback_touch: hasPullbackTouchGate,
    wait_d1_bear_confirm: hasD1BearGate,
    trail_exit_5atr: hasTrail && !(stance === 'play' && chosenIsTp === true),
    fixed_tp_2r: hasTp && !(stance === 'play' && chosenIsTrail === true),
    check_min_risk_015atr: hasOptions,
    wait_system_slot_close: sys.length > 0,
    enter_within_h4_window: hasReady,
  };
  const cautionOk: Record<DualCautionCode, boolean> = {
    no_chase_after_open: hasOptions,
    wick_does_not_confirm: hasWait,
    sell_10y_unproven: hasSell,
    system_position_not_user: sys.length > 0,
    skip_if_too_close_sl: hasOptions,
    wait_for_free_slot: !hasOptions && sys.length >= 2 && stance !== 'play',
    high_drawdown_risk: true,
  };

  return reasons.every(code => reasonOk[code] === true)
    && watch.every(code => watchOk[code] === true)
    && cautionOk[caution] === true;
}

export async function askGold(plan: GoldPlan): Promise<CodexAnswer<CodexOpinion>> {
  const {data, seconds, requestId, answeredAt} = await send({kind: 'gold', plan});
  const isDual = plan.strategy === 'h4-dual';
  if (isDual) {
    const raw = data.opinion;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new CodexError('unverified_answer', undefined, requestId);
    }
    // Old-format legacy response (lacking stance/choice) indicates an outdated VPS helper.
    if (!('stance' in raw) || !('choice' in raw)) {
      throw new CodexError('vps_outdated', undefined, requestId);
    }
    const parsed = dualOpinionSchema.safeParse(raw);
    if (!parsed.success || !validateDualOpinionCodes(parsed.data, plan)) {
      throw new CodexError('unverified_answer', undefined, requestId);
    }
    return {
      value: parsed.data,
      model: String(data.model ?? ''),
      modelId: String(data.modelId),
      effort: String(data.effort),
      seconds,
      requestId,
      answeredAt,
    };
  }
  const opinion = legacyOpinionSchema.safeParse(data.opinion);
  if (!opinion.success) throw new CodexError('unverified_answer', undefined, requestId);
  const choice = opinion.data.choice;
  if (choice && plan.options?.length && !plan.options.some(opt => opt.id === choice)) {
    throw new CodexError('unverified_answer', undefined, requestId);
  }
  return {
    value: opinion.data,
    model: String(data.model ?? ''),
    modelId: String(data.modelId),
    effort: String(data.effort),
    seconds,
    requestId,
    answeredAt,
  };
}

export async function askZone(input: MagicInput): Promise<CodexAnswer<MagicReading>> {
  const {data, seconds, requestId, answeredAt} = await send({kind: 'zone', input});
  const reading = magicReadingSchema.safeParse(data.reading);
  if (!reading.success || reading.data.source !== 'ai') throw new CodexError('unverified_answer', undefined, requestId);
  return {
    value: reading.data,
    model: String(data.model ?? ''),
    modelId: String(data.modelId),
    effort: String(data.effort),
    seconds,
    requestId,
    answeredAt,
  };
}

export type GoldPlanOptionPayload = {
  id: string;
  role: 'main' | 'alt';
  slot: 'breakout' | 'pullback';
  side: 'long' | 'short';
  status: 'ready' | 'wait';
  estimate: boolean;
  riskR: number;
  entry: number;
  stop: number;
  target?: number;
  trailAtr?: number;
  trigger?: number;
  needsD1BearConfirm?: boolean;
  needsPullbackTouch?: boolean;
  condition: string;
  invalidation: string;
  sellNote?: string;
};

export type GoldSystemPositionPayload = {
  id: string;
  slot: 'breakout' | 'pullback';
  side: 'long' | 'short';
  riskR: number;
  entry: number;
  stop: number;
  initialStop: number;
  target?: number;
  trailAtr?: number;
};

export type GoldPlan = {
  strategy?: 'h4-dual';
  state: MagicEdge['state'];
  regime?: MagicEdge['regime'];
  votes: number;
  trigger: number;
  lastClosedAt: number;
  estimate: boolean;
  trendAbove?: number;
  price?: number;
  d1?: {close: number; ema20: number; ema50: number};
  h4?: {close: number; ema20: number; atr14: number; high30: number; low30: number};
  levels?: {entry: number; stop: number; target?: number; trailAtr?: number};
  options?: GoldPlanOptionPayload[];
  systemPositions?: GoldSystemPositionPayload[];
};

/**
 * What Codex is told about the gold plan, and the key that says when an answer is out of date.
 * `known` is already cut at the chart's clock, so Replay never sends later candles.
 * `replayAt` is set in Replay only: there every step makes the old answer old.
 */
export function goldQuestion(plan: MagicEdge, known: {h4: readonly MagicBar[]; forming?: MagicBar}, replayAt?: number, livePrice?: number) {
  const {levels} = plan;
  const price = (replayAt === undefined && typeof livePrice === 'number' && Number.isFinite(livePrice) && livePrice > 0
    ? livePrice : undefined) ?? known.forming?.close ?? known.h4.at(-1)?.close;
  const legacyVotes = typeof (plan as unknown as {votes?: number}).votes === 'number'
    ? (plan as unknown as {votes: number}).votes
    : plan.trendUp ? 4 : plan.bearConfirmed ? 0 : 2;
  const isDual = Array.isArray(plan.options);
  const options: GoldPlanOptionPayload[] | undefined = isDual
    ? plan.options
      .filter((opt): opt is typeof opt & {status: 'ready' | 'wait'} => opt.status === 'ready' || opt.status === 'wait')
      .map(opt => ({
        id: opt.id,
        role: opt.role,
        slot: opt.slot,
        side: opt.side,
        status: opt.status,
        estimate: opt.estimate,
        riskR: opt.riskR,
        entry: opt.entry,
        stop: opt.stop,
        ...(opt.exit.kind === 'tp' ? {target: opt.exit.target} : {trailAtr: opt.exit.trailAtr}),
        ...(opt.trigger !== undefined ? {trigger: opt.trigger} : {}),
        ...(opt.needsD1BearConfirm ? {needsD1BearConfirm: true} : {}),
        ...(opt.needsPullbackTouch ? {needsPullbackTouch: true} : {}),
        condition: opt.condition,
        invalidation: opt.invalidation,
        ...(opt.sellNote ? {sellNote: opt.sellNote} : {}),
      }))
    : undefined;
  const systemPositions: GoldSystemPositionPayload[] | undefined = isDual && plan.systemPositions?.length
    ? plan.systemPositions.map(pos => ({
      id: pos.id,
      slot: pos.slot,
      side: pos.side,
      riskR: pos.riskR,
      entry: pos.entry,
      stop: pos.stop,
      initialStop: pos.initialStop,
      ...(pos.exit.kind === 'tp' ? {target: pos.exit.target} : {trailAtr: pos.exit.trailAtr}),
    }))
    : undefined;
  const payload: GoldPlan = {
    ...(isDual ? {strategy: 'h4-dual' as const, regime: plan.regime} : {}),
    state: plan.state,
    votes: legacyVotes,
    trigger: plan.trigger,
    lastClosedAt: plan.lastClosedAt,
    estimate: plan.estimate === true,
    trendAbove: plan.trendAbove,
    price,
    ...(Number.isFinite(plan.d1Close) && Number.isFinite(plan.d1Ema20) && Number.isFinite(plan.d1Ema50)
      ? {d1: {close: plan.d1Close, ema20: plan.d1Ema20, ema50: plan.d1Ema50}} : {}),
    ...(Number.isFinite(plan.h4Close) && Number.isFinite(plan.h4Ema20) && Number.isFinite(plan.h4Atr14)
      ? {h4: {close: plan.h4Close, ema20: plan.h4Ema20, atr14: plan.h4Atr14, high30: plan.high30, low30: plan.low30}} : {}),
    levels: levels && {
      entry: levels.entry,
      stop: levels.stop,
      ...(levels.target !== undefined ? {target: levels.target} : {}),
      ...(levels.trailAtr !== undefined ? {trailAtr: levels.trailAtr} : {}),
    },
    ...(options !== undefined ? {options} : {}),
    ...(systemPositions ? {systemPositions} : {}),
  };
  const optionKey = options
    ? options.map(opt => `${opt.id}:${opt.status}:${opt.side}:${opt.estimate}:${opt.status === 'wait' ? opt.entry.toFixed(2) : ''}`).join(',')
    : '';
  const systemKey = systemPositions
    ? systemPositions.map(pos => `${pos.id}:${pos.stop.toFixed(2)}`).join(',')
    : '';
  const mainTrigger = plan.main?.status === 'wait' ? plan.trigger.toFixed(2) : (plan.main?.signalTime ?? plan.trigger.toFixed(2));
  return {
    payload,
    key: [
      plan.state,
      plan.regime ?? '',
      mainTrigger,
      levels?.signalTime ?? '',
      plan.result ?? '',
      legacyVotes,
      plan.trendAbove?.toFixed(2) ?? '',
      plan.estimate === true,
      optionKey,
      systemKey,
      replayAt ?? '',
    ].join('|'),
  };
}
