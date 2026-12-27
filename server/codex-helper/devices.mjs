/**
 * Device pairing & revocation store for VPS private access.
 * Uses ECDSA P-256 public keys (from browser non-extractable Web Crypto keys).
 * Never stores plaintext pairing codes, bearer tokens, or private keys on disk.
 */
import {createHash, createPublicKey, randomBytes, timingSafeEqual, verify as cryptoVerify} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const DEFAULT_TTL_MS = 10 * 60 * 1000;
const LAST_SEEN_STEP_MS = 60_000;
const CLOCK_SKEW_MS = 60_000;
const NONCE_TTL_MS = 120_000;

export const normalizeCode = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const hashSecret = value => createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) return false;
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function cleanLabel(value, fallback = 'Mobile') {
  const cleaned = String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 48);
  return cleaned || fallback;
}

function parsePublicKey(spkiBase64Url) {
  const raw = String(spkiBase64Url ?? '').trim();
  if (raw.length < 64 || raw.length > 512) return null;
  try {
    const der = Buffer.from(raw, 'base64url');
    const key = createPublicKey({key: der, format: 'der', type: 'spki'});
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
    return key;
  } catch {
    return null;
  }
}

function storePath(dataDir) {
  return join(dataDir, 'devices.json');
}

function loadStore(dataDir) {
  const file = storePath(dataDir);
  if (!existsSync(file)) return {version: 2, pending: [], devices: []};
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return {
      version: 2,
      pending: Array.isArray(parsed?.pending) ? parsed.pending : [],
      devices: Array.isArray(parsed?.devices) ? parsed.devices : [],
    };
  } catch {
    return {version: 2, pending: [], devices: []};
  }
}

function saveStore(dataDir, store) {
  const file = storePath(dataDir);
  mkdirSync(dirname(file), {recursive: true});
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', {mode: 0o600});
  renameSync(tmp, file);
}

function generateCode() {
  const bytes = randomBytes(10);
  let raw = '';
  for (let i = 0; i < 10; i++) raw += ALPHABET[bytes[i] % ALPHABET.length];
  return raw.slice(0, 5) + '-' + raw.slice(5);
}

export function createPairingCode(dataDir, {label = 'Mobile', ttlMs = DEFAULT_TTL_MS, now = Date.now} = {}) {
  const at = now();
  const store = loadStore(dataDir);
  store.pending = store.pending.filter(item => item && Number(item.expiresAt) > at);
  const code = generateCode();
  const entry = {
    id: 'pair_' + randomBytes(4).toString('hex'),
    label: cleanLabel(label, 'Mobile'),
    codeHash: hashSecret(normalizeCode(code)),
    createdAt: at,
    expiresAt: at + Math.max(60_000, Math.min(30 * 60_000, ttlMs)),
  };
  store.pending.push(entry);
  saveStore(dataDir, store);
  return {id: entry.id, code, label: entry.label, expiresAt: entry.expiresAt};
}

export function exchangePairingCode(dataDir, {code, deviceName, publicKey, now = Date.now} = {}) {
  const normalized = normalizeCode(code);
  if (normalized.length < 8) return {ok: false, error: 'invalid_pair_code'};
  const parsedKey = parsePublicKey(publicKey);
  if (!parsedKey) return {ok: false, error: 'invalid_public_key'};
  const at = now();
  const store = loadStore(dataDir);
  const targetHash = hashSecret(normalized);
  const activePending = [];
  let matched = null;
  for (const item of store.pending) {
    if (!item || Number(item.expiresAt) <= at) continue;
    if (!matched && safeEqualHex(item.codeHash, targetHash)) {
      matched = item;
    } else {
      activePending.push(item);
    }
  }
  store.pending = activePending;
  if (!matched) {
    saveStore(dataDir, store);
    return {ok: false, error: 'invalid_pair_code'};
  }
  const deviceId = 'dev_' + randomBytes(4).toString('hex');
  const label = cleanLabel(deviceName || matched.label, 'Mobile');
  store.devices.push({
    id: deviceId,
    label,
    publicKey: String(publicKey).trim(),
    status: 'active',
    createdAt: at,
    lastSeenAt: at,
    revokedAt: null,
  });
  saveStore(dataDir, store);
  return {ok: true, deviceId, label};
}

/** Tracks seen nonces per server instance to stop replay within the timestamp window. */
export function createNonceCache() {
  const seen = new Map();
  return {
    use(key, at) {
      for (const [k, exp] of seen) if (exp <= at) seen.delete(k);
      if (seen.has(key)) return false;
      seen.set(key, at + NONCE_TTL_MS);
      return true;
    },
  };
}

export function verifyDeviceSignature(dataDir, {deviceId, timestamp, nonce, signature, method, path, bodyHash, now = Date.now, nonces} = {}) {
  const id = String(deviceId ?? '').trim();
  const ts = Number(timestamp);
  const cleanNonce = String(nonce ?? '').trim();
  const sig = String(signature ?? '').trim();
  if (!/^dev_[a-f0-9]{8}$/.test(id) || !Number.isFinite(ts) || cleanNonce.length < 16 || cleanNonce.length > 64 || sig.length < 32) {
    return {ok: false, error: 'device_unauthorized'};
  }
  const at = now();
  if (Math.abs(at - ts) > CLOCK_SKEW_MS) return {ok: false, error: 'device_unauthorized', deviceId: id};
  const store = loadStore(dataDir);
  const device = store.devices.find(item => item && item.id === id);
  if (!device) return {ok: false, error: 'device_unauthorized'};
  if (device.status !== 'active') return {ok: false, error: 'device_revoked', deviceId: device.id};
  const key = parsePublicKey(device.publicKey);
  if (!key) return {ok: false, error: 'device_unauthorized', deviceId: device.id};
  const canonical = `${String(method ?? 'GET').toUpperCase()}\n${String(path ?? '')}\n${ts}\n${cleanNonce}\n${String(bodyHash ?? '')}`;
  let valid = false;
  try {
    valid = cryptoVerify('sha256', Buffer.from(canonical, 'utf8'), {key, dsaEncoding: 'ieee-p1363'}, Buffer.from(sig, 'base64url'));
  } catch {
    valid = false;
  }
  if (!valid) return {ok: false, error: 'device_unauthorized', deviceId: device.id};
  if (nonces && !nonces.use(`${id}:${cleanNonce}`, at)) return {ok: false, error: 'device_unauthorized', deviceId: device.id};
  if (!device.lastSeenAt || at - Number(device.lastSeenAt) >= LAST_SEEN_STEP_MS) {
    device.lastSeenAt = at;
    saveStore(dataDir, store);
  }
  return {ok: true, deviceId: device.id, label: device.label};
}

export function listDevices(dataDir, {now = Date.now} = {}) {
  const at = now();
  const store = loadStore(dataDir);
  return {
    pendingCount: store.pending.filter(item => item && Number(item.expiresAt) > at).length,
    devices: store.devices.map(({id, label, status, createdAt, lastSeenAt, revokedAt}) => ({
      id, label, status, createdAt, lastSeenAt, revokedAt,
    })),
  };
}

export function revokeDevice(dataDir, {deviceId, all = false, now = Date.now} = {}) {
  const at = now();
  const store = loadStore(dataDir);
  let revoked = 0;
  for (const device of store.devices) {
    if (!device || device.status === 'revoked') continue;
    if (all || device.id === deviceId) {
      device.status = 'revoked';
      device.revokedAt = at;
      revoked++;
    }
  }
  if (all) store.pending = [];
  saveStore(dataDir, store);
  return {revoked};
}

function main() {
  const [dataDirArg, action, ...rest] = process.argv.slice(2);
  if (!dataDirArg || !action) {
    console.error('usage: node devices.mjs <dataDir> <pair|list|revoke|revoke-all> [arg]');
    process.exit(1);
  }
  const dataDir = resolve(dataDirArg);
  if (action === 'pair') {
    const label = rest[0] || 'Mobile';
    const created = createPairingCode(dataDir, {label});
    console.log(JSON.stringify(created));
    return;
  }
  if (action === 'list') {
    console.log(JSON.stringify(listDevices(dataDir), null, 2));
    return;
  }
  if (action === 'revoke') {
    const deviceId = rest[0];
    if (!deviceId) { console.error('deviceId required'); process.exit(1); }
    console.log(JSON.stringify(revokeDevice(dataDir, {deviceId})));
    return;
  }
  if (action === 'revoke-all') {
    console.log(JSON.stringify(revokeDevice(dataDir, {all: true})));
    return;
  }
  console.error('unknown action: ' + action);
  process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
