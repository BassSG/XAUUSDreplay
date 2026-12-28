// The only AI behind the magic button: Codex (gpt-6.2-sol, effort high) on the owner's private VPS
// over authenticated private Tailscale HTTPS. Never probes localhost, home PC, public HTTPS, or any other AI.
// Device credentials use a non-extractable Web Crypto ECDSA P-256 key in IndexedDB (never a readable token in localStorage).
import {z} from 'zod';
import {magicReadingSchema, type MagicInput, type MagicReading} from './magic-plan.ts';
import type {MagicBar} from './magic-plan.ts';
import type {MagicEdge} from './magic-edge.ts';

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
  vps_outdated: 'ตัวช่วย Codex บน VPS ยังเป็นรุ่นเก่า ยังไม่รองรับแผนทองใหม่ · กำลังใช้แผนจากกฎตามปกติ',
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

const line = z.string().min(1).max(500);
const opinionSchema = z.object({
  headline: line,
  summary: line,
  reasons: z.array(line).max(3),
  watch: z.array(line).max(3),
  caution: line,
  /** Optional plan choice and play/wait/avoid stance returned when VPS supports H4 Dual options. Prices remain locked to rules. */
  stance: z.enum(['play', 'wait', 'avoid']).optional(),
  choice: z.string().min(1).max(64).nullable().optional(),
});
export type CodexOpinion = z.infer<typeof opinionSchema>;
export type CodexAnswer<T> = {value: T; model: string; modelId: string; effort: string; seconds: number; requestId: string};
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
const asking = new Map<string, Promise<{data: Record<string, unknown>; seconds: number; requestId: string}>>();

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
        if (needsDual && !(Array.isArray(status.goldStrategies) && status.goldStrategies.includes('h4-dual'))) {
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
        return {data, seconds: Math.max(1, Math.round((Date.now() - started) / 1000)), requestId};
      })().finally(() => asking.delete(key));
      asking.set(key, pending);
    }
    return pending;
  })();
}

const DUAL_RULE_LITERALS = new Set(['0.15', '0.25', '0.5', '1', '1.5', '2', '5', '10', '14', '20', '30', '50']);
const DUAL_STRIP_IDENTIFIERS = /(?<![\d.,๐-๙])(?:H4|H1|D1|W1|M(?:1|5|15|30)|1D|4H|1H|1W|EMA\s*(?:20|50)|ATR\s*\(?14\)?|TP\s*2R)(?![\d.,๐-๙])/gi;
const DUAL_PRICE_RANGE = /\d[\d,]*(?:\.\d+)?\s*(?:[-–—~/]|ถึง|\bto\b)\s*\d[\d,]*(?:\.\d+)?/i;
const DUAL_PRICE_CUE = /(?:\$\s*\d|\d[\d,]*(?:\.\d+)?\s*(?:USD|\$|ดอลลาร์|เหรียญ)|(?:ราคา|เข้า(?:ที่)?|จุดเข้า|ระดับ|แนว|ที่|SL|TP|เป้า(?:หมาย)?)\s*[:=]?\s*\d[\d,]*(?:\.\d+)?(?!\s*(?:ATR|R\b|แท่ง|ช่อง|ปี|เท่า|แผน|ฝั่ง|หน่วย)))/i;

/** Client-side mirror of opinion.mjs: h4-dual AI text must never contain price numbers, only rule names/constants. */
export function verifyDualOpinionText(opinion: CodexOpinion, plan: GoldPlan): boolean {
  const allowSell = Array.isArray(plan.options) && plan.options.some(opt => opt.side === 'short');
  const blocked = allowSell
    ? /[<>]|https?:|การันตี|รับประกันว่า|กำไรแน่/i
    : /[<>]|https?:|\bsell\b|\bshort\b|การันตี|รับประกันว่า|กำไรแน่/i;
  const check = (text: string) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean || blocked.test(clean)) return false;
    const normalized = clean.replace(/[๐-๙]/g, digit => String('๐๑๒๓๔๕๖๗๘๙'.indexOf(digit)));
    const plain = normalized.replace(DUAL_STRIP_IDENTIFIERS, ' ');
    if (DUAL_PRICE_RANGE.test(plain) || DUAL_PRICE_CUE.test(plain)) return false;
    return (plain.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).every(found => !found.includes(',') && DUAL_RULE_LITERALS.has(found));
  };
  return check(opinion.headline)
    && check(opinion.summary)
    && check(opinion.caution)
    && opinion.reasons.every(check)
    && opinion.watch.every(check);
}

export async function askGold(plan: GoldPlan): Promise<CodexAnswer<CodexOpinion>> {
  const {data, seconds, requestId} = await send({kind: 'gold', plan});
  const opinion = opinionSchema.safeParse(data.opinion);
  if (!opinion.success) throw new CodexError('unverified_answer', undefined, requestId);
  const isDual = plan.strategy === 'h4-dual';
  if (isDual) {
    // Reject old-VPS responses that lack H4 Dual stance/choice so old-rule prose never overlays the new plan.
    if (!opinion.data.stance || opinion.data.choice === undefined) {
      throw new CodexError('vps_outdated', undefined, requestId);
    }
    const opts = plan.options ?? [];
    const choice = opinion.data.choice;
    const picked = choice === null ? null : opts.find(opt => opt.id === choice);
    if (choice !== null && !picked) throw new CodexError('unverified_answer', undefined, requestId);
    if (opinion.data.stance === 'play' && (!picked || picked.status !== 'ready')) {
      throw new CodexError('unverified_answer', undefined, requestId);
    }
    // Re-verify client-side: reject any AI prose containing price numbers or disallowed Sell/promises.
    if (!verifyDualOpinionText(opinion.data, plan)) {
      throw new CodexError('unverified_answer', undefined, requestId);
    }
  } else {
    const choice = opinion.data.choice;
    if (choice && plan.options?.length && !plan.options.some(opt => opt.id === choice)) {
      throw new CodexError('unverified_answer', undefined, requestId);
    }
  }
  return {
    value: opinion.data,
    model: String(data.model ?? ''),
    modelId: String(data.modelId),
    effort: String(data.effort),
    seconds,
    requestId,
  };
}

export async function askZone(input: MagicInput): Promise<CodexAnswer<MagicReading>> {
  const {data, seconds, requestId} = await send({kind: 'zone', input});
  const reading = magicReadingSchema.safeParse(data.reading);
  if (!reading.success || reading.data.source !== 'ai') throw new CodexError('unverified_answer', undefined, requestId);
  return {
    value: reading.data,
    model: String(data.model ?? ''),
    modelId: String(data.modelId),
    effort: String(data.effort),
    seconds,
    requestId,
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
export function goldQuestion(plan: MagicEdge, known: {h4: readonly MagicBar[]; forming?: MagicBar}, replayAt?: number) {
  const {levels} = plan, price = known.forming?.close ?? known.h4.at(-1)?.close;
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
