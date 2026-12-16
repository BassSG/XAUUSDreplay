import { z } from 'zod';
import {decodeChunk} from './bundled-chunk.ts';
import {drawingKinds, maxFibLevels, strokeMax} from './drawing-definitions.ts';
import type { Bar, Session } from './engine';
import type { Dataset } from './types';
import type {LiveLayoutFile} from './live-layouts.ts';
import type {JournalSnapshot} from './journal-stats.ts';
import {defaultMarketSymbol, type MarketSymbol} from './market-symbol.ts';
import {appendDeskHistoryRecord, deskHistoryContextKey, parseDeskHistoryStore,
  type DeskHistoryRecord, type DeskHistorySaveInput} from './desk-history.ts';

/** Every browser owns its journal. No account, token or remote writes are used. */
export const DATABASE_NAME = 'xau-replay-v1';
const DATABASE_VERSION = 1;
const MAX_WINDOW = 100000;
const safeId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
const uuid = z.string().uuid();
const barSchema = z.object({
 time: z.number().int().min(1e9), open: z.number().positive(), high: z.number().positive(),
 low: z.number().positive(), close: z.number().positive(), volume: z.number().nonnegative(),
 spread: z.number().nonnegative().optional(),
}).refine(b => b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close) && b.high >= b.low, 'OHLC ไม่ถูกต้อง');
const datasetSchema = z.object({
 id: safeId, name: z.string().trim().min(1).max(120), timeframe: z.number().int().min(60).max(86400),
 calendar: z.enum(['utc', 'eightcap']).default('utc'), count: z.number().int().nonnegative(),
 start: z.number().int().nonnegative(), end: z.number().int().nonnegative(), source: z.string().max(500),
 status: z.enum(['ready', 'uploading']), created: z.number().nonnegative(),
});
const chunkSchema = z.object({
 file: z.string().regex(/^data\/[a-zA-Z0-9._/-]+\.json(?:\.gz)?$/).refine(s => !s.split('/').includes('..')),
 start: z.number().int().min(1e9), end: z.number().int().min(1e9), count: z.number().int().positive().max(100000),
 sha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
 contentSha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
});
const bundledSchema = datasetSchema.extend({ chunks: z.array(chunkSchema).min(1).max(10000) });
const settingsSchema = z.object({
 balance: z.number().positive().max(1e9), contractSize: z.number().positive().max(1e6),
 spread: z.number().nonnegative().max(1000), commission: z.number().nonnegative().max(10000), slippage: z.number().nonnegative().max(1000),
});
const commandSchema = z.object({
 id: uuid, at: z.number().int().positive(), type: z.enum(['open', 'close', 'stop', 'protect', 'cancel', 'modify']), side: z.enum(['long', 'short']).optional(),
 lots: z.number().positive().max(10000).optional(), sl: z.number().positive().optional(), tp: z.number().positive().optional(),
 tradeId: uuid.optional(), orderId: uuid.optional(), fraction: z.number().positive().max(1).optional(), orderType: z.enum(['market','limit','stop']).optional(), entry: z.number().positive().optional(),
}).superRefine((v, ctx) => {
 if (v.type === 'open' && (!v.side || !v.lots || !v.sl || !v.tp)) ctx.addIssue({ code: 'custom', message: 'ออเดอร์ไม่สมบูรณ์' });
 if (v.type === 'close' && !v.tradeId) ctx.addIssue({ code: 'custom', message: 'ไม่พบ Position' });
 if ((v.type === 'stop' || v.type === 'protect') && (!v.tradeId || (!v.sl && !v.tp))) ctx.addIssue({ code: 'custom', message: 'ไม่พบ Position หรือ SL/TP' });
 if ((v.type === 'cancel' || v.type === 'modify') && !v.orderId) ctx.addIssue({ code: 'custom', message: 'ไม่พบ Pending order' });
 if (v.type === 'open' && (v.orderType === 'limit' || v.orderType === 'stop') && !v.entry) ctx.addIssue({ code: 'custom', message: 'Pending order ต้องมี Entry' });
});
export const indicatorSchema=z.object({id:safeId,name:z.string().trim().min(1).max(120),source:z.string().max(250000),enabled:z.boolean(),builtinId:z.string().optional(),inputs:z.record(z.union([z.string(),z.number(),z.boolean()])).optional()});
const drawingColor = z.string().regex(/^#[0-9a-f]{6}$/i);
const drawingStyle = z.object({
 width:z.number().int().min(1).max(8),line:z.enum(['solid','dashed','dotted']),
 opacity:z.number().min(0).max(1),fillOpacity:z.number().min(0).max(1),
 extendLeft:z.boolean(),extendRight:z.boolean(),middle:z.boolean(),closed:z.boolean(),
 showText:z.boolean(),textSize:z.number().int().min(8).max(30),
 textAlign:z.enum(['start','center','end']),bold:z.boolean(),italic:z.boolean(),
}).partial();
const drawingFib = z.object({
 levels:z.array(z.object({value:z.number().finite().min(-1000000).max(1000000),enabled:z.boolean(),
  color:drawingColor.optional(),opacity:z.number().min(0).max(1).optional(),text:z.string().max(120).optional()})).max(maxFibLevels),
 reverse:z.boolean().optional(),showPrice:z.boolean().optional(),format:z.enum(['ratio','percent','none']).optional(),
 showTrend:z.boolean().optional(),
 labelPosition:z.enum(['left','center','right']).optional(),backgroundOpacity:z.number().min(0).max(1).optional(),
});
const seenPrice = z.object({time: z.number().int().positive().max(8640000000), price: z.number().finite().positive()});
const forwardPlan = z.object({
 side: z.enum(['long','short']), entry: z.number().finite().positive(),
 tp: z.number().finite().positive(), sl: z.number().finite().positive(),
}).refine(p => p.side === 'long' ? p.sl < p.entry && p.entry < p.tp : p.tp < p.entry && p.entry < p.sl);
const forwardTest = z.object({
 plan: forwardPlan, approach: z.enum(['above','below','at']).nullable(),
 after: z.number().int().positive().max(8640000000).nullable(),
 entry: seenPrice.nullable(), exit: seenPrice.extend({kind:z.enum(['tp','sl'])}).nullable(),
}).refine(test => !test.exit || !!test.entry && test.exit.time > test.entry.time);
export const drawingSchema=z.object({
 id:uuid,kind:z.enum(drawingKinds),points:z.array(z.object({time:z.number().int().positive(),price:z.number().finite(),screen:z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1)}).optional()})).min(1).max(strokeMax),
 locked:z.boolean().optional(),hidden:z.boolean().optional(),group:z.string().max(80).optional(),pane:z.string().max(128).optional(),scope:z.enum(['chart','layout','global']).optional(),chartPeriod:z.enum(['1m','5m','15m','1h','4h','1d']).optional(),image:z.string().max(40000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/).optional(),link:z.string().url().max(1000).optional(),text:z.string().max(1000).optional(),color:z.string().max(40).optional(),
 fillColor:drawingColor.optional(),textColor:drawingColor.optional(),style:drawingStyle.optional(),
 size:z.object({lots:z.number().positive().max(1000),contract:z.number().positive().max(100000)}).optional(),
 visiblePeriods:z.array(z.enum(['1m','5m','15m','1h','4h','1d'])).max(6).optional(),fib:drawingFib.optional(),forwardTest:forwardTest.optional(),
});
const sessionSchema = z.object({
 id: uuid, name: z.string().trim().min(1).max(120), dataset: safeId, from: z.number().int().positive(),
 cursor: z.number().int().min(0).max(999999), furthest: z.number().int().min(0).max(999999),
 commands: z.array(commandSchema).max(10000), settings: settingsSchema, parent: uuid.optional(),
 notes: z.record(z.string().max(5000)).refine(v => Object.keys(v).length <= 10000), setups: z.record(z.string().max(120)).refine(v => Object.keys(v).length <= 10000).optional(), pine: z.string().max(250000),
 windowStart:z.number().int().positive().optional(),
 indicatorEnabled: z.boolean(), timeframe: z.number().int().min(60).max(86400), revision: z.number().int().min(0), engineVersion: z.literal(1), indicators:z.array(indicatorSchema).optional(), drawings:z.array(drawingSchema.refine(d=>Boolean(d.pane)||d.points.every(point=>point.price>0))).max(500).optional(),
}).refine(s => s.cursor <= s.furthest, 'ตำแหน่ง Replay ไม่ถูกต้อง')
 .refine(s => new Set(s.commands.map(c => c.id)).size === s.commands.length, 'คำสั่งซ้ำ');
type BundledDataset = z.infer<typeof bundledSchema>;
type StoredDataset = Dataset & { kind: 'custom' };
type StoredSession = { id: string; payload: Session; revision: number; updated: number; importedSignature?: string };
type StoredChunk = { key: string; dataset: string; chunkId?: string; kind: 'custom' | 'bundled'; start: number; end: number; count: number; bars: Bar[] };
let database: Promise<IDBDatabase> | undefined;
let catalogRequest: Promise<BundledDataset[]> | undefined;
export class StorageError extends Error {
 status: number;
 constructor(message: string, status = 400) { super(message); this.name = 'StorageError'; this.status = status; }
}
function friendly(error: unknown): Error {
 if (error instanceof StorageError) return error;
 if (error instanceof z.ZodError) return new StorageError('ข้อมูลไม่ถูกต้อง กรุณาตรวจไฟล์และค่าที่กรอก');
 if (error instanceof SyntaxError) return new StorageError('อ่านไฟล์ JSON ไม่สำเร็จ กรุณาตรวจว่าไฟล์สมบูรณ์และเป็นไฟล์ของ Replay');
 if (error instanceof Error && error.name === 'QuotaExceededError') return new StorageError('พื้นที่เครื่องไม่พอ กรุณาสำรองรอบก่อน แล้วเพิ่มพื้นที่ว่างหรือเลือกข้อมูลช่วงที่สั้นลง', 507);
 if (error instanceof Error && (error.name === 'SecurityError' || error.name === 'InvalidStateError')) return new StorageError('เบราว์เซอร์ไม่อนุญาตให้บันทึกข้อมูล กรุณาเปิดแอปในโหมดปกติและอนุญาตพื้นที่เว็บไซต์', 503);
 return error instanceof Error ? error : new StorageError('บันทึกข้อมูลไม่สำเร็จ กรุณาลองใหม่');
}
function request<T>(r: IDBRequest<T>): Promise<T> {
 return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
}
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
function equivalent(a: unknown, b: unknown): boolean { return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b)); }
function openDatabase(): Promise<IDBDatabase> {
 if (!database) database = new Promise((resolve, reject) => {
  if (typeof indexedDB === 'undefined') { reject(new StorageError('เครื่องนี้ไม่รองรับการบันทึกในเบราว์เซอร์', 503)); return; }
  const r = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
  r.onupgradeneeded = () => {
   const db = r.result;
   db.createObjectStore('datasets', { keyPath: 'id' });
   const chunks = db.createObjectStore('chunks', { keyPath: 'key' }); chunks.createIndex('dataset', 'dataset');
   db.createObjectStore('sessions', { keyPath: 'id' }); db.createObjectStore('meta', { keyPath: 'key' });
  };
  r.onsuccess = () => { const db = r.result; db.onversionchange = () => { db.close(); database = undefined; }; resolve(db); };
  r.onerror = () => { database = undefined; reject(friendly(r.error)); };
  r.onblocked = () => reject(new StorageError('กรุณาปิดแท็บ Replay อื่นแล้วเปิดใหม่ เพื่อปรับพื้นที่บันทึก', 503));
 });
 return database;
}
async function transaction<T>(names: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => Promise<T>): Promise<T> {
 const db = await openDatabase(); const tx = db.transaction(names, mode);
 const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error || new StorageError('ยกเลิกการบันทึกแล้ว')); tx.onerror = () => {}; });
 // Attach immediately: validation can abort before callers await completion.
 done.catch(() => {});
 try { const result = await work(tx); await done; return result; }
 catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw friendly(error); }
}
export async function resetStorageConnection() { const db = await database?.catch(() => undefined); db?.close(); database = undefined; catalogRequest = undefined; }

// Magic-button history is a separate local-only record in the existing IndexedDB
// meta store. It never touches Journal sessions/commands and is never uploaded.
const deskHistoryKeyPrefix = 'desk-history/';
function deskHistoryKey(contextKey: string) {
  if (!contextKey || contextKey.length > 400) throw new StorageError('รหัสบริบทประวัติปุ่มวิเศษไม่ถูกต้อง', 400);
  return deskHistoryKeyPrefix + contextKey;
}
export async function loadDeskHistoryValue(contextKey: string): Promise<unknown> {
  const key = deskHistoryKey(contextKey);
  return transaction(['meta'], 'readonly', async tx => {
    const row = await request<{key: string; value?: unknown} | undefined>(tx.objectStore('meta').get(key));
    return row?.value;
  });
}
export async function saveDeskHistoryValue(contextKey: string, value: unknown): Promise<void> {
  const key = deskHistoryKey(contextKey);
  let size = 0;
  try { size = JSON.stringify(value)?.length ?? 0; } catch { throw new StorageError('ข้อมูลประวัติปุ่มวิเศษไม่สามารถบันทึกได้', 400); }
  if (size > 2_000_000) throw new StorageError('ประวัติปุ่มวิเศษในบริบทนี้มีขนาดใหญ่เกินไป', 413);
  return transaction(['meta'], 'readwrite', async tx => {
    await request(tx.objectStore('meta').put({key, value, saved: Date.now()}));
  });
}
/** One readwrite transaction per context: validate existing rows, assign ordinal, merge and put. */
export async function saveDeskHistoryRecord(inputRecord: DeskHistorySaveInput): Promise<{record: DeskHistoryRecord; records: DeskHistoryRecord[]}> {
  const key = deskHistoryKey(deskHistoryContextKey(inputRecord.context));
  return transaction(['meta'], 'readwrite', async tx => {
    const store = tx.objectStore('meta');
    const row = await request<{key: string; value?: unknown} | undefined>(store.get(key));
    const parsed = parseDeskHistoryStore(row?.value);
    const savedAt = Date.now();
    const {record, records} = appendDeskHistoryRecord(parsed.records, inputRecord, savedAt);
    let size = 0;
    try { size = JSON.stringify(records)?.length ?? 0; } catch { throw new StorageError('ข้อมูลประวัติปุ่มวิเศษไม่สามารถบันทึกได้', 400); }
    if (size > 2_000_000) throw new StorageError('ประวัติปุ่มวิเศษในบริบทนี้มีขนาดใหญ่เกินไป', 413);
    await request(store.put({key, value: records, saved: savedAt}));
    return {record, records};
  });
}

const journalSummarySchema = z.object({
 trades: z.number().int().nonnegative(), wins: z.number().int().nonnegative(), losses: z.number().int().nonnegative(),
 breakeven: z.number().int().nonnegative(), winRate: z.number().finite().min(0).max(100),
 averageWin: z.number().finite().nonnegative(), averageLoss: z.number().finite().nonnegative(),
 profitFactor: z.number().finite().nonnegative().nullable(), expectancy: z.number().finite(), expectancyR: z.number().finite(),
 totalR: z.number().finite(), totalPnl: z.number().finite(), grossProfit: z.number().finite().nonnegative(),
 grossLoss: z.number().finite().nonnegative(), bestTrade: z.number().finite(), worstTrade: z.number().finite(),
 firstTime: z.number().int().positive().nullable(), lastTime: z.number().int().positive().nullable(),
});
const journalGroupSchema = z.object({key: z.string().max(200), label: z.string().max(200), summary: journalSummarySchema});
const journalSnapshotSchema = z.object({
 version: z.literal(1), sessionId: uuid, computedAt: z.number().int().nonnegative(), signature: z.string().regex(/^[a-f0-9]{8}$/),
 summary: journalSummarySchema, bySetup: z.array(journalGroupSchema).max(200), bySession: z.array(journalGroupSchema).max(20),
 curve: z.array(z.object({time: z.number().int().positive(), pnl: z.number().finite(), r: z.number().finite()})).max(100000),
});
const journalPrefix = 'journal-stats/';
/** Cached derived statistics. Session commands remain the single source of truth. */
export function saveJournalStats(snapshot: JournalSnapshot): Promise<void> {
 try {
  const row = journalSnapshotSchema.parse(snapshot);
  return transaction(['meta'], 'readwrite', async tx => {
   await request(tx.objectStore('meta').put({...row, key: journalPrefix + row.sessionId}));
  });
 } catch (error) { return Promise.reject(friendly(error)); }
}
export function loadJournalStats(sessionId: string): Promise<JournalSnapshot | null> {
 try {
  const id = uuid.parse(sessionId);
  return transaction(['meta'], 'readonly', async tx => {
   const row = await request<{key: string} | undefined>(tx.objectStore('meta').get(journalPrefix + id));
   if (!row) return null;
   const {key, ...snapshot} = row;
   return journalSnapshotSchema.parse(snapshot) as JournalSnapshot;
  });
 } catch (error) { return Promise.reject(friendly(error)); }
}

export type SavedLayout = {id: string; revision: number; updated: number; file: LiveLayoutFile; isAutoSave?: boolean};
type LayoutRevision = Pick<SavedLayout, 'id' | 'revision'>;
const layoutPrefix = 'live-layout/';
const autoSaveId = '00000000-0000-4000-8000-000000000001';
const btcAutoSaveId = '00000000-0000-4000-8000-000000000002';
const cryptoAutoSavePrefix = 'crypto-auto-save-';
function autoSaveIdFor(symbol: MarketSymbol) {
 return symbol === defaultMarketSymbol ? autoSaveId : symbol === 'BTCUSDT' ? btcAutoSaveId : cryptoAutoSavePrefix + symbol;
}
export function listLiveLayouts(symbol?: MarketSymbol): Promise<SavedLayout[]> {
 return transaction(['meta'], 'readonly', async tx => {
  const range = IDBKeyRange.bound(layoutPrefix, layoutPrefix + '\uffff');
  const records: SavedLayout[] = await request(tx.objectStore('meta').getAll(range));
  return records.filter(row => !symbol || (row.file.symbol ?? defaultMarketSymbol) === symbol)
    .sort((a, b) => b.updated - a.updated);
 });
}
export function saveLiveAutoSave(file: LiveLayoutFile): Promise<SavedLayout> {
 const id = autoSaveIdFor(file.symbol ?? defaultMarketSymbol);
 return transaction(['meta'], 'readwrite', async tx => {
  const store = tx.objectStore('meta');
  const previous: SavedLayout | undefined = await request(store.get(layoutPrefix + id));
  const row: SavedLayout = {id, revision: (previous?.revision ?? 0) + 1, updated: Date.now(), file, isAutoSave: true};
  await request(store.put({...row, key: layoutPrefix + row.id}));
  return row;
 }).then(row => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('xau-live-layouts-changed'));
  return row;
 });
}
async function checkLayoutRevision(store: IDBObjectStore, previous: LayoutRevision) {
 const row: SavedLayout | undefined = await request(store.get(layoutPrefix + previous.id));
 if (!row || row.revision !== previous.revision) throw new StorageError('เลย์เอาต์นี้เปลี่ยนไปแล้ว กรุณาเปิดรายการล่าสุด', 409);
 return row;
}
export function saveLiveLayout(file: LiveLayoutFile, previous?: LayoutRevision): Promise<SavedLayout> {
 return transaction(['meta'], 'readwrite', async tx => {
  const store = tx.objectStore('meta');
  if (previous) {
   const current = await checkLayoutRevision(store, previous);
   if ((current.file.symbol ?? defaultMarketSymbol) !== (file.symbol ?? defaultMarketSymbol)) {
    throw new StorageError('เลย์เอาต์เป็นของคนละ Symbol', 409);
   }
  }
  const row = {id: previous?.id ?? crypto.randomUUID(), revision: (previous?.revision ?? 0) + 1, updated: Date.now(), file};
  await request(store.put({...row, key: layoutPrefix + row.id}));
  return row;
 });
}
export function deleteLiveLayout(previous: LayoutRevision) {
 return transaction(['meta'], 'readwrite', async tx => {
  if (previous.id === autoSaveId || previous.id === btcAutoSaveId || previous.id.startsWith(cryptoAutoSavePrefix)) throw new StorageError('บันทึกอัตโนมัติลบจากรายการนี้ไม่ได้');
  const store = tx.objectStore('meta');
  await checkLayoutRevision(store, previous);
  await request(store.delete(layoutPrefix + previous.id));
 });
}
function baseURL() { return (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'; }
async function cachedCatalog() {
 return transaction(['meta'], 'readonly', async tx => (await request<{ key: string; datasets: BundledDataset[] } | undefined>(tx.objectStore('meta').get('catalog')))?.datasets);
}
async function loadCatalog(): Promise<BundledDataset[]> {
 if (catalogRequest) return catalogRequest;
 catalogRequest = (async () => {
  try {
   let response = await fetch(baseURL() + 'data/catalog-v2.json', { cache: 'no-cache' });
   if(response.status===404)response=await fetch(baseURL()+'data/catalog.json',{cache:'no-cache'});
   if (!response.ok) throw new Error('โหลดรายการข้อมูลไม่สำเร็จ');
   const value: unknown = await response.json();
   const rows = z.array(bundledSchema).max(1000).parse(Array.isArray(value) ? value : (value as { datasets?: unknown })?.datasets);
   if (new Set(rows.map(d => d.id)).size !== rows.length) throw new StorageError('รายการชุดข้อมูลมีรหัสซ้ำ');
   for (const ds of rows) {
    if (ds.status !== 'ready' || ds.count !== ds.chunks.reduce((n, c) => n + c.count, 0) || ds.start !== ds.chunks[0].start || ds.end !== ds.chunks.at(-1)!.end) throw new StorageError('รายการข้อมูลราคาไม่สมบูรณ์');
    let end = 0; for (const c of ds.chunks) { if (c.start <= end || c.end < c.start) throw new StorageError('ช่วงข้อมูลราคาซ้ำหรือไม่เรียงเวลา'); end = c.end; }
   }
   await transaction(['meta'], 'readwrite', async tx => { await request(tx.objectStore('meta').put({ key: 'catalog', datasets: rows, saved: Date.now() })); });
   return rows;
  } catch (error) {
   const cached = await cachedCatalog(); if (cached) return z.array(bundledSchema).parse(cached);
   if (error instanceof StorageError || error instanceof z.ZodError) throw friendly(error);
   throw new StorageError('ยังไม่มีรายการข้อมูลในเครื่อง กรุณาเชื่อมต่ออินเทอร์เน็ตแล้วเปิดแอปครั้งแรก', 503);
  }
 })();
 try { return await catalogRequest; } finally { catalogRequest = undefined; }
}
function datasetMetadata(ds: BundledDataset | StoredDataset): Dataset { const { id, name, timeframe, calendar, count, start, end, source, status, created } = ds; return { id, name, timeframe, calendar, count, start, end, source, status, created }; }
async function findDataset(id: string): Promise<BundledDataset | StoredDataset> {
 safeId.parse(id);
 const custom = await transaction(['datasets'], 'readonly', tx => request<StoredDataset | undefined>(tx.objectStore('datasets').get(id)));
 if (custom) return custom;
 const bundled = (await loadCatalog()).find(d => d.id === id);
 if (!bundled) throw new StorageError('ไม่พบชุดข้อมูลที่รอบนี้ใช้ กรุณานำเข้าข้อมูลหรือเชื่อมต่ออินเทอร์เน็ต', 404);
 return bundled;
}
function parseBars(value: unknown): Bar[] {
 const bars = z.array(barSchema).min(1).max(100000).parse(value);
 let previous = 0; for (const b of bars) { if (b.time <= previous) throw new StorageError('เวลาในข้อมูลซ้ำหรือไม่เรียงจากอดีตไปปัจจุบัน'); previous = b.time; }
 return bars;
}
async function loadBundledChunk(ds: BundledDataset, descriptor: z.infer<typeof chunkSchema>): Promise<Bar[]> {
 const key = 'bundle:' + descriptor.file + ':' + (descriptor.sha256 || descriptor.start + ':' + descriptor.end + ':' + descriptor.count);
 const cached = await transaction(['chunks'], 'readonly', tx => request<StoredChunk | undefined>(tx.objectStore('chunks').get(key)));
 if (cached) return cached.bars;
 let bytes: ArrayBuffer;
 try { const response = await fetch(baseURL() + descriptor.file); if (!response.ok) throw new Error(String(response.status)); bytes = await response.arrayBuffer(); }
 catch { throw new StorageError('ข้อมูลช่วงนี้ยังไม่ได้เก็บในเครื่อง กรุณาเชื่อมต่ออินเทอร์เน็ตเพื่อดาวน์โหลดก่อนใช้งานออฟไลน์', 503); }
 let text: string;
 try {
  text=await decodeChunk(bytes,descriptor);
 } catch(e) { throw new StorageError(e instanceof Error?e.message:'อ่านไฟล์ราคาไม่สำเร็จ',503); }
 const value: unknown = JSON.parse(text); const bars = parseBars(Array.isArray(value) ? value : (value as { bars?: unknown })?.bars);
 if (bars.length !== descriptor.count || bars[0].time !== descriptor.start || bars.at(-1)!.time !== descriptor.end) throw new StorageError('ข้อมูลราคาไม่ตรงกับรายการชุดข้อมูล กรุณาลองใหม่', 503);
 // A full disk should not prevent an online replay. Custom data and sessions never silently skip saving.
 try { await transaction(['chunks'], 'readwrite', async tx => { await request(tx.objectStore('chunks').put({ key, dataset: ds.id, kind: 'bundled', start: descriptor.start, end: descriptor.end, count: bars.length, bars } satisfies StoredChunk)); }); }
 catch (error) { if (!(error instanceof StorageError && error.status === 507)) throw error; }
 return bars;
}
export async function getLocalData(query: string): Promise<any> {
 try {
  const p = new URLSearchParams(query); const action = p.get('action');
  if (action === 'catalog') {
   const bundled = await loadCatalog();
   return transaction(['datasets', 'sessions'], 'readonly', async tx => {
    const custom = await request<StoredDataset[]>(tx.objectStore('datasets').getAll()); const sessions = await request<StoredSession[]>(tx.objectStore('sessions').getAll());
    return { datasets: [...bundled.map(datasetMetadata), ...custom.filter(d => d.status === 'ready').map(datasetMetadata)], sessions: sessions.sort((a, b) => b.updated - a.updated).map(s => ({ id: s.id, name: s.payload.name, dataset: s.payload.dataset, updated: s.updated, revision: s.revision })) };
   });
  }
  if (action === 'session') return transaction(['sessions'], 'readonly', async tx => {
   const row = await request<StoredSession | undefined>(tx.objectStore('sessions').get(uuid.parse(p.get('id'))));
   if (!row) throw new StorageError('ไม่พบรอบทดสอบในเครื่องนี้', 404); return { ...row.payload, revision: row.revision };
  });
  if (action === 'bars') {
   const ds = await findDataset(safeId.parse(p.get('id'))); if (ds.status !== 'ready') throw new StorageError('ข้อมูลยังนำเข้าไม่เสร็จ');
   const start = Math.max(ds.start, Number(p.get('from') || ds.start)); const limit = Number(p.get('limit') || 30000);
   if (!Number.isFinite(start) || !Number.isInteger(limit) || limit < 1 || limit > MAX_WINDOW) throw new StorageError('ช่วงข้อมูลต้องอยู่ระหว่าง 1–100,000 แท่ง');
   const bars: Bar[] = [];
   const append = (values: Bar[]) => { for (const bar of values) { if (bar.time >= start) bars.push(bar); if (bars.length >= limit) break; } };
   if ('chunks' in ds) { for (const c of ds.chunks) { if (c.end < start) continue; append(await loadBundledChunk(ds, c)); if (bars.length >= limit) break; } }
   else {
    const chunks = await transaction(['chunks'], 'readonly', tx => request<StoredChunk[]>(tx.objectStore('chunks').index('dataset').getAll(ds.id)));
    for (const chunk of chunks.filter(c => c.kind === 'custom' && c.end >= start).sort((a, b) => a.start - b.start)) { append(chunk.bars); if (bars.length >= limit) break; }
   }
   return { bars, dataset: datasetMetadata(ds), hasMore: bars.length > 0 && bars.at(-1)!.time < ds.end };
  }
  throw new StorageError('ไม่พบคำสั่ง', 404);
 } catch (error) { throw friendly(error); }
}
function validateSessionDataset(s: Session, ds: Dataset) {
 if (ds.status !== 'ready') throw new StorageError('ชุดข้อมูลยังไม่พร้อม');
 if (s.timeframe < ds.timeframe || s.timeframe % ds.timeframe !== 0) throw new StorageError('Timeframe กราฟต้องไม่น้อยกว่าชุดข้อมูล และต้องหารลงตัว');
 if (s.from < ds.start || s.from > ds.end) throw new StorageError('จุดเริ่มต้นอยู่นอกชุดข้อมูล');
 if (s.commands.some(c => c.at < s.from || c.at > ds.end)) throw new StorageError('เวลาคำสั่งอยู่นอกชุดข้อมูล');
}
export async function localRequest(action: string, input: any = {}): Promise<any> {
 try {
  if (action === 'createDataset') {
   const v = datasetSchema.pick({ id: true, name: true, timeframe: true, calendar: true, source: true }).parse(input);
   const bundled = await loadCatalog(); if (bundled.some(d => d.id === v.id)) throw new StorageError('รหัสชุดข้อมูลซ้ำกับข้อมูลของแอป');
   return transaction(['datasets'], 'readwrite', async tx => {
    if (await request(tx.objectStore('datasets').get(v.id))) throw new StorageError('ชุดข้อมูลนี้มีอยู่แล้ว');
    await request(tx.objectStore('datasets').add({ ...v, count: 0, start: 0, end: 0, status: 'uploading', created: Date.now(), kind: 'custom' })); return { id: v.id };
   });
  }
  if (action === 'uploadChunk') {
   const id = safeId.parse(input.id); const chunkId = uuid.parse(input.chunkId); const bars = parseBars(input.bars);
   if (bars.length > 10000) throw new StorageError('นำเข้าได้ครั้งละไม่เกิน 10,000 แท่ง');
   return transaction(['datasets', 'chunks'], 'readwrite', async tx => {
    const ds = await request<StoredDataset | undefined>(tx.objectStore('datasets').get(id)); if (!ds) throw new StorageError('ไม่พบชุดข้อมูล', 404); if (ds.status !== 'uploading') throw new StorageError('ชุดข้อมูลถูกล็อกแล้ว');
    const key = 'custom:' + id + ':' + chunkId; const existing = await request<StoredChunk | undefined>(tx.objectStore('chunks').get(key));
    if (existing) { if (!equivalent(existing.bars, bars)) throw new StorageError('รหัสช่วงข้อมูลซ้ำแต่ราคาแตกต่าง'); return { ok: true, count: existing.count }; }
    if (ds.end && bars[0].time <= ds.end) throw new StorageError('เวลาในไฟล์ซ้ำหรือไม่เรียงเก่าไปใหม่ กรุณาเรียงข้อมูลและนำเข้าใหม่');
    await request(tx.objectStore('chunks').add({ key, dataset: id, chunkId, kind: 'custom', start: bars[0].time, end: bars.at(-1)!.time, count: bars.length, bars } satisfies StoredChunk));
    await request(tx.objectStore('datasets').put({ ...ds, count: ds.count + bars.length, start: ds.start || bars[0].time, end: bars.at(-1)!.time })); return { count: bars.length };
   });
  }
  if (action === 'finishDataset') return transaction(['datasets'], 'readwrite', async tx => {
   const id = safeId.parse(input.id); const ds = await request<StoredDataset | undefined>(tx.objectStore('datasets').get(id)); if (!ds) throw new StorageError('ไม่พบชุดข้อมูล', 404); if (!ds.count) throw new StorageError('ไม่มีแท่งราคาในชุดข้อมูล');
   await request(tx.objectStore('datasets').put({ ...ds, status: 'ready' })); return { id, count: ds.count, start: ds.start, end: ds.end };
  });
  if (action === 'discardDataset') return transaction(['datasets', 'chunks'], 'readwrite', async tx => {
   const id = safeId.parse(input.id); const ds = await request<StoredDataset | undefined>(tx.objectStore('datasets').get(id)); if (!ds || ds.status !== 'uploading') throw new StorageError('ลบได้เฉพาะข้อมูลที่นำเข้าไม่สำเร็จ');
   const chunks = await request<StoredChunk[]>(tx.objectStore('chunks').index('dataset').getAll(id)); for (const c of chunks) await request(tx.objectStore('chunks').delete(c.key)); await request(tx.objectStore('datasets').delete(id)); return { ok: true };
  });
  if (action === 'saveSession') {
   const s = sessionSchema.parse(input.session) as Session; if (JSON.stringify(s).length > 24000000) throw new StorageError('Source และข้อมูลของรอบใหญ่เกิน 24 MB กรุณาปิดและนำอินดิเคเตอร์ที่ไม่ได้ใช้เก็บแยกไว้');
   const ds = await findDataset(s.dataset); validateSessionDataset(s, ds);
   return transaction(['sessions'], 'readwrite', async tx => {
    const store = tx.objectStore('sessions'); const previous = await request<StoredSession | undefined>(store.get(s.id));
    if (previous) {
     if (previous.payload.dataset !== s.dataset || previous.payload.from !== s.from || !equivalent(previous.payload.settings, s.settings)) throw new StorageError('ข้อมูลราคาและกติกาของรอบถูกล็อกไว้แล้ว');
     if (previous.revision !== s.revision) throw new StorageError('รอบนี้ถูกแก้ไขจากอีกหน้าต่าง กรุณาสำรองงานในหน้านี้แล้วโหลดรอบล่าสุด', 409);
    } else if (s.revision !== 0) throw new StorageError('ไม่พบรอบเดิม กรุณาเปิดใหม่จากรายการ', 409);
    const revision = s.revision + 1; await request(store.put({ id: s.id, payload: { ...s, revision }, revision, updated: Date.now() } satisfies StoredSession)); return { revision };
   });
  }
  if (!Object.keys(input).length) return getLocalData('action=' + encodeURIComponent(action));
  throw new StorageError('ไม่พบคำสั่ง', 404);
 } catch (error) { throw friendly(error); }
}
const backupSchema = z.object({
 format: z.literal('alphasense-replay-backup'), version: z.literal(1), exported: z.number(),
 bundledDatasetIds: z.array(safeId), datasets: z.array(datasetSchema.extend({ kind: z.literal('custom') })).max(1000),
 chunks: z.array(z.object({ key: z.string().max(300), dataset: safeId, chunkId: uuid, kind: z.literal('custom'), start: z.number(), end: z.number(), count: z.number().int().positive().max(10000), bars: z.array(barSchema).min(1).max(10000) })).max(10000),
 sessions: z.array(z.object({ id: uuid, payload: sessionSchema, revision: z.number().int().positive(), updated: z.number(), importedSignature: z.string().regex(/^[a-f0-9]{64}$/).optional() })).max(10000),
});
export async function exportBackup(override?: Session): Promise<string> {
 const catalog = await loadCatalog();
 const current = override ? sessionSchema.parse(override) as Session : undefined;
 if (current) validateSessionDataset(current, await findDataset(current.dataset));
 return transaction(['datasets', 'chunks', 'sessions'], 'readonly', async tx => {
  const datasets = await request<StoredDataset[]>(tx.objectStore('datasets').getAll()); const chunks = await request<StoredChunk[]>(tx.objectStore('chunks').getAll()); const sessions = await request<StoredSession[]>(tx.objectStore('sessions').getAll());
  const ready = datasets.filter(d => d.status === 'ready'); const ids = new Set(ready.map(d => d.id));
  if (current) {
   // A failed save must never block a downloadable copy of the work still on screen.
   // Revision zero is a valid new draft; the portable backup represents it as its first saved version.
   const revision = Math.max(1, current.revision); const row: StoredSession = { id: current.id, payload: { ...current, revision }, revision, updated: Date.now() };
   const index = sessions.findIndex(s => s.id === current.id); if (index < 0) sessions.push(row); else sessions[index] = row;
  }
  return JSON.stringify({ format: 'alphasense-replay-backup', version: 1, exported: Date.now(), bundledDatasetIds: catalog.map(d => d.id), datasets: ready, chunks: chunks.filter(c => c.kind === 'custom' && ids.has(c.dataset)), sessions });
 });
}
export async function restoreBackup(file: Blob | string): Promise<{ sessions: number; datasets: number; skipped: number }> {
 try {
  if (typeof file !== 'string' && file.size > 250 * 1024 * 1024) throw new StorageError('ไฟล์สำรองใหญ่เกิน 250 MB กรุณานำเข้ารอบกับข้อมูลแยกกัน');
  const backup = backupSchema.parse(JSON.parse(typeof file === 'string' ? file : await file.text()));
  const bundled = await loadCatalog(); const datasetMap = new Map<string, Dataset>([...bundled, ...backup.datasets].map(d => [d.id, d]));
  if (new Set(backup.datasets.map(d => d.id)).size !== backup.datasets.length || new Set(backup.sessions.map(s => s.id)).size !== backup.sessions.length || new Set(backup.chunks.map(c => c.key)).size !== backup.chunks.length) throw new StorageError('ไฟล์สำรองมีรหัสซ้ำ');
  if (backup.datasets.some(d => bundled.some(b => b.id === d.id))) throw new StorageError('ชุดข้อมูลสำรองใช้รหัสซ้ำกับข้อมูลของแอป');
  const customIds = new Set(backup.datasets.map(d => d.id));
  if (backup.chunks.some(c => !customIds.has(c.dataset) || c.key !== 'custom:' + c.dataset + ':' + c.chunkId)) throw new StorageError('ช่วงข้อมูลสำรองไม่มีชุดข้อมูลที่ตรงกัน');
  for (const ds of backup.datasets) {
   const chunks = backup.chunks.filter(c => c.dataset === ds.id).sort((a, b) => a.start - b.start); let end = 0; let count = 0;
   for (const c of chunks) { const bars = parseBars(c.bars); if (c.start <= end || c.count !== bars.length || c.start !== bars[0].time || c.end !== bars.at(-1)!.time) throw new StorageError('ไฟล์สำรองมีช่วงราคาผิดรูปแบบ'); end = c.end; count += c.count; }
   if (ds.status !== 'ready' || !chunks.length || ds.count !== count || ds.start !== chunks[0].start || ds.end !== end) throw new StorageError('ชุดข้อมูลสำรองไม่สมบูรณ์');
  }
  for (const row of backup.sessions) {
   if (row.id !== row.payload.id || row.revision !== row.payload.revision) throw new StorageError('รอบในไฟล์สำรองมีรหัสหรือรุ่นไม่ตรงกัน');
   const ds = datasetMap.get(row.payload.dataset); if (!ds) throw new StorageError('ไฟล์สำรองอ้างอิงข้อมูลที่ไม่มีในแอป'); validateSessionDataset(row.payload as Session, ds);
  }
  const signatures = new Map<string, string>();
  for (const row of backup.sessions) {
   const bytes = new TextEncoder().encode(JSON.stringify(canonical(row.payload)));
   signatures.set(row.id, Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join(''));
  }
  // Read conflict checks and all writes are in one transaction: a failed restore adds nothing.
  return transaction(['datasets', 'chunks', 'sessions'], 'readwrite', async tx => {
   let skipped = 0; let datasets = 0; let sessions = 0;
   for (const ds of backup.datasets) {
    const old = await request<StoredDataset | undefined>(tx.objectStore('datasets').get(ds.id));
    if (old && !equivalent(old, ds)) throw new StorageError('ชุดข้อมูลนี้มีอยู่แล้วแต่ต่างจากไฟล์สำรอง กรุณานำเข้าในเครื่องใหม่เพื่อเก็บทั้งสองชุด', 409);
    if (!old) { await request(tx.objectStore('datasets').add(ds)); datasets++; }
   }
   for (const c of backup.chunks) {
    const old = await request<StoredChunk | undefined>(tx.objectStore('chunks').get(c.key));
    if (old && !equivalent(old, c)) throw new StorageError('ราคาที่บันทึกไว้ต่างจากไฟล์สำรอง การนำเข้าถูกยกเลิก', 409);
    if (!old) await request(tx.objectStore('chunks').add(c));
   }
   const existing = await request<StoredSession[]>(tx.objectStore('sessions').getAll());
   const mappedIds = new Map<string, string>(); const planned: { row: StoredSession; cloned: boolean }[] = [];
   for (const s of backup.sessions) {
    const old = existing.find(row => row.id === s.id); const signature = signatures.get(s.id)!;
    const imported = existing.find(row => row.importedSignature === signature);
    if (old && equivalent(old.payload, s.payload)) { mappedIds.set(s.id, old.id); skipped++; }
    else if (imported) { mappedIds.set(s.id, imported.id); skipped++; }
    else if (old) {
     const id = crypto.randomUUID(); mappedIds.set(s.id, id);
     planned.push({ row: { id, payload: { ...s.payload, id, name: s.payload.name.slice(0, 100) + ' · imported', revision: 1 } as Session, revision: 1, updated: Date.now(), importedSignature: signature }, cloned: true });
    } else { mappedIds.set(s.id, s.id); planned.push({ row: s as StoredSession, cloned: false }); }
   }
   for (const { row, cloned } of planned) {
    // Copies preserve the relationship between backed-up branches even when the parent was copied.
    if (row.payload.parent && mappedIds.has(row.payload.parent)) row.payload.parent = mappedIds.get(row.payload.parent);
    await request(tx.objectStore('sessions').add(row)); sessions++;
   }
   return { sessions, datasets, skipped };
  });
 } catch (error) { throw friendly(error); }
}
