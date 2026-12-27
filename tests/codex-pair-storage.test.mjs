import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';
import 'fake-indexeddb/auto';

const ORIGIN = 'https://vps-box.tailnet.ts.net:8444';
const realIdb = globalThis.indexedDB, realFetch = globalThis.fetch;
let pages = 0;
/** A fresh module instance behaves like a freshly loaded page: empty memory, same IndexedDB. */
const openPage = () => import(`../src/lib/codex-helper.ts?page=${++pages}`);

async function pairedPhone() {
  globalThis.fetch = async () => new Response(JSON.stringify({ok: true, deviceId: 'dev_11223344', label: 'Mobile',
    configuredModelId: 'gpt-6.2-sol', configuredEffort: 'high'}), {status: 200});
  const page = await openPage();
  assert.equal((await page.pairVps(ORIGIN, 'ABCDE-12345')).persistence, 'indexeddb');
}

/** The next `times` opens fail, then storage works again. */
function failOpens(times) {
  let left = times;
  globalThis.indexedDB = {open(...args) {
    if (left-- <= 0) return realIdb.open(...args);
    const request = {};
    queueMicrotask(() => request.onerror?.());
    return request;
  }};
}

const realLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
/** Node has no page storage, so tests that need it get a small one. */
function withLocalStorage() {
  const map = new Map();
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {
    getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k),
  }});
  return map;
}

afterEach(async () => {
  globalThis.indexedDB = realIdb;
  globalThis.fetch = realFetch;
  await (await openPage()).clearPairedVps();
  if (realLocalStorage) Object.defineProperty(globalThis, 'localStorage', realLocalStorage);
  else delete globalThis.localStorage;
});

test('one failed storage read does not make a paired phone look unpaired', async () => {
  await pairedPhone();
  const page = await openPage();
  failOpens(1);
  assert.equal(await page.isVpsPaired(), true);
});

test('a longer storage failure recovers on the next press without a reload', async () => {
  await pairedPhone();
  const page = await openPage();
  failOpens(1000);
  assert.equal(await page.isVpsPaired(), false);
  globalThis.indexedDB = realIdb;
  assert.equal(await page.isVpsPaired(), true);
  assert.equal((await page.loadPairedVps()).deviceId, 'dev_11223344');
});

test('two plans asking at the same time after a reload both see the pairing', async () => {
  await pairedPhone();
  const page = await openPage();
  assert.deepEqual(await Promise.all([page.isVpsPaired(), page.isVpsPaired()]), [true, true]);
});

test('a slow read cannot bring back a pairing that was cleared meanwhile', async () => {
  await pairedPhone();
  const page = await openPage();
  const reading = page.isVpsPaired();
  await page.clearPairedVps();
  await reading;
  assert.equal(await page.isVpsPaired(), false);
  assert.equal(page.getPairedVps(), null);
});

test('a browser that never paired, or has no IndexedDB, is simply not paired', async () => {
  assert.equal(await (await openPage()).isVpsPaired(), false);
  globalThis.indexedDB = undefined;
  assert.equal(await (await openPage()).isVpsPaired(), false);
});

test('a pairing removed while storage fails does not come back after a refresh', async () => {
  const kept = withLocalStorage();
  await pairedPhone();
  const page = await openPage();
  await page.loadPairedVps();
  failOpens(1000);
  const result = await page.unpairVps();
  assert.equal(result.localCleared, false);
  assert.match(result.message, /ยังลบข้อมูลที่เก็บไว้ไม่สำเร็จ/);
  assert.equal(await page.isVpsPaired(), false);
  assert.equal(await (await openPage()).isVpsPaired(), false, 'refresh while storage still fails');
  globalThis.indexedDB = realIdb;
  assert.equal(await (await openPage()).isVpsPaired(), false, 'refresh after storage works again');
  assert.equal(kept.size, 0, 'the deletion was finished, so its note is gone');
  assert.equal(await (await openPage()).isVpsPaired(), false);
});

test('pairing again after a failed removal is kept after a refresh', async () => {
  const kept = withLocalStorage();
  await pairedPhone();
  const page = await openPage();
  failOpens(1000);
  await page.clearPairedVps();
  globalThis.indexedDB = realIdb;
  await pairedPhone();
  assert.equal(kept.size, 0);
  assert.equal(await (await openPage()).isVpsPaired(), true);
});

test('without localStorage a failed removal is reported, never called done', async () => {
  await pairedPhone();
  const page = await openPage();
  await page.loadPairedVps();
  failOpens(1000);
  const result = await page.unpairVps();
  assert.equal(result.localCleared, false);
  assert.match(result.message, /อาจกลับมา/);
});

test('a pairing made while a slow read is running is kept', async () => {
  await pairedPhone();
  const page = await openPage();
  let release;
  globalThis.indexedDB = {open(...args) {
    globalThis.indexedDB = realIdb;
    const request = {};
    release = () => {
      const late = realIdb.open(...args);
      late.onsuccess = () => { request.result = late.result; request.onsuccess(); };
    };
    return request;
  }};
  const reading = page.isVpsPaired();
  globalThis.fetch = async () => new Response(JSON.stringify({ok: true, deviceId: 'dev_new', label: 'Mobile',
    configuredModelId: 'gpt-6.2-sol', configuredEffort: 'high'}), {status: 200});
  await page.pairVps(ORIGIN, 'ABCDE-12345');
  release();
  await reading;
  assert.equal(page.getPairedVps().deviceId, 'dev_new');
});

test('storage that never answers ends the wait, and the next press recovers', async t => {
  await pairedPhone();
  const page = await openPage();
  globalThis.indexedDB = {open: () => ({})};
  t.mock.timers.enable({apis: ['setTimeout']});
  let answer;
  const press = page.isVpsPaired().then(value => { answer = value; });
  for (let i = 0; i < 4 && answer === undefined; i++) {
    t.mock.timers.tick(3000);
    await new Promise(resolve => setImmediate(resolve));
  }
  t.mock.timers.reset();
  assert.equal(answer, false, 'the press must end instead of waiting forever');
  await press;
  globalThis.indexedDB = realIdb;
  assert.equal(await page.isVpsPaired(), true);
});

/** Pairs as dev_old, holds the reply to `path`, pairs again as dev_new, then releases the held reply. */
async function pairAgainDuring(path, reply, start) {
  let deviceId = 'dev_old', release, reached;
  const held = new Promise(resolve => { release = resolve; }), waiting = new Promise(resolve => { reached = resolve; });
  globalThis.fetch = async url => {
    if (String(url).endsWith(path)) { reached(); await held; return new Response(JSON.stringify(reply.body), {status: reply.status}); }
    return new Response(JSON.stringify({ok: true, deviceId, label: 'Mobile', configuredModelId: 'gpt-6.2-sol', configuredEffort: 'high'}), {status: 200});
  };
  const page = await openPage();
  await page.pairVps(ORIGIN, 'ABCDE-12345');
  const late = start(page).catch(error => error);
  await waiting;
  deviceId = 'dev_new';
  await page.pairVps(ORIGIN, 'FGHIJ-67890');
  release();
  return {page, result: await late};
}

test('a slow removal of the old pairing keeps the pairing made meanwhile', async () => {
  const {page, result} = await pairAgainDuring('/api/codex/unpair', {status: 200, body: {ok: true, revoked: true}}, p => p.unpairVps());
  assert.equal(result.vpsRevoked, true);
  assert.match(result.message, /การจับคู่ใหม่/);
  assert.equal(page.getPairedVps()?.deviceId, 'dev_new');
  assert.equal((await (await openPage()).loadPairedVps())?.deviceId, 'dev_new');
});

test('a late "revoked" answer about the old pairing keeps the pairing made meanwhile', async () => {
  const {page, result} = await pairAgainDuring('/api/codex/status', {status: 401, body: {error: 'device_revoked'}},
    p => p.askGold({state: 'wait', votes: 0, trigger: 1, lastClosedAt: 1, estimate: false}));
  assert.equal(result.code, 'device_revoked');
  assert.equal(page.getPairedVps()?.deviceId, 'dev_new');
  assert.equal((await (await openPage()).loadPairedVps())?.deviceId, 'dev_new');
});

test('a removal answered while the new pairing is still being saved keeps the new pairing', async () => {
  await pairedPhone();
  const page = await openPage();
  await page.loadPairedVps();
  let answerRemoval, finishSave, deviceId = 'dev_new';
  globalThis.fetch = async url => String(url).endsWith('/api/codex/unpair')
    ? new Promise(resolve => { answerRemoval = () => resolve(new Response(JSON.stringify({ok: true, revoked: true}), {status: 200})); })
    : new Response(JSON.stringify({ok: true, deviceId, label: 'Mobile', configuredModelId: 'gpt-6.2-sol', configuredEffort: 'high'}), {status: 200});
  const until = async ready => { while (!ready()) await new Promise(resolve => setImmediate(resolve)); };
  const removing = page.unpairVps();
  await until(() => answerRemoval);
  globalThis.indexedDB = {open(...args) {
    globalThis.indexedDB = realIdb;
    const request = {};
    finishSave = () => {
      const late = realIdb.open(...args);
      late.onsuccess = () => { request.result = late.result; request.onsuccess(); };
    };
    return request;
  }};
  const pairing = page.pairVps(ORIGIN, 'FGHIJ-67890');
  await until(() => finishSave);
  finishSave();
  answerRemoval();
  assert.equal((await pairing).persistence, 'indexeddb');
  await removing;
  assert.equal(page.getPairedVps()?.deviceId, 'dev_new');
  assert.equal((await (await openPage()).loadPairedVps())?.deviceId, 'dev_new', 'still paired after a refresh');
});

for (const [name, press, expected] of [
  ['read', page => page.isVpsPaired(), false],
  ['delete', page => page.clearPairedVps(), false],
]) test(`a storage ${name} that starts but never finishes ends the wait`, async t => {
  await pairedPhone();
  const page = await openPage();
  let aborted = 0;
  const silentDb = {close() {}, transaction: () => ({abort() { aborted++; }, objectStore: () => ({get: () => ({}), delete: () => ({})})})};
  globalThis.indexedDB = {open() {
    const request = {result: silentDb};
    queueMicrotask(() => request.onsuccess());
    return request;
  }};
  t.mock.timers.enable({apis: ['setTimeout']});
  let answer;
  press(page).then(value => { answer = value; });
  for (let i = 0; i < 6 && answer === undefined; i++) {
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(3000);
    await new Promise(resolve => setImmediate(resolve));
  }
  t.mock.timers.reset();
  assert.equal(answer, expected, 'the press must end instead of waiting forever');
  assert.ok(aborted > 0, 'the silent transaction is aborted, so it cannot act later');
});

const paired = deviceId => new Response(JSON.stringify({ok: true, deviceId, label: 'Mobile', configuredModelId: 'gpt-6.2-sol', configuredEffort: 'high'}), {status: 200});
const until = async ready => { while (!ready()) await new Promise(resolve => setImmediate(resolve)); };
const afterRefresh = async () => (await (await openPage()).loadPairedVps())?.deviceId ?? null;
/** A page paired as dev_old. Later pairings become dev_new, and the reply to a removal waits for `answer()`. */
async function oldPairing() {
  let deviceId = 'dev_old', reply;
  globalThis.fetch = async url => String(url).endsWith('/api/codex/unpair')
    ? new Promise(resolve => { reply = () => resolve(new Response(JSON.stringify({ok: true, revoked: true}), {status: 200})); })
    : paired(deviceId);
  const page = await openPage();
  await page.pairVps(ORIGIN, 'ABCDE-12345');
  deviceId = 'dev_new';
  return {page, waiting: () => until(() => reply), answer: () => reply()};
}
/** The next open waits until released, then storage works normally. */
function holdNextOpen() {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  globalThis.indexedDB = {open(...args) {
    globalThis.indexedDB = realIdb;
    const request = {};
    void gate.then(() => { const late = realIdb.open(...args); late.onsuccess = () => { request.result = late.result; request.onsuccess(); }; });
    return request;
  }};
  return release;
}

test('a refresh while a removal waits for the VPS does not bring the pairing back', async () => {
  const kept = withLocalStorage(), {page, waiting, answer} = await oldPairing();
  const removing = page.unpairVps();
  await waiting();
  assert.equal(await afterRefresh(), null);
  answer();
  assert.equal((await removing).localCleared, true);
  assert.equal(await afterRefresh(), null);
  assert.equal(kept.size, 0);
});

/** Page storage that is missing, blocked, or full. */
const noNote = {
  missing: () => {},
  blocked: () => Object.defineProperty(globalThis, 'localStorage', {configurable: true, get() { throw new Error('SecurityError'); }}),
  full: () => { withLocalStorage(); globalThis.localStorage.setItem = () => { throw new Error('QuotaExceededError'); }; },
  'full with an older note': () => {
    withLocalStorage().set('xau-codex-vps-removed', 'drop:dev_older');
    globalThis.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
  },
};
for (const [name, start] of Object.entries(noNote)) {
  test(`a refresh while a removal waits does not bring the pairing back (localStorage ${name})`, async () => {
    const {page, waiting, answer} = await oldPairing();
    start();
    const removing = page.unpairVps();
    await waiting();
    assert.equal(await afterRefresh(), null);
    answer();
    const result = await removing;
    assert.equal(result.localCleared, true);
    assert.equal(result.vpsRevoked, true, 'the VPS is still told');
    assert.equal(await afterRefresh(), null);
  });

  test(`a new pairing that cannot be saved does not bring back the old one (localStorage ${name})`, async t => {
    const {page} = await oldPairing();
    start();
    const put = t.mock.method(IDBObjectStore.prototype, 'put', () => { throw new Error('QuotaExceededError'); });
    assert.equal((await page.pairVps(ORIGIN, 'FGHIJ-67890')).persistence, 'memory');
    put.mock.restore();
    assert.equal(page.getPairedVps().deviceId, 'dev_new', 'usable until the page closes');
    assert.equal(await afterRefresh(), null);
  });
}

for (const [name, known] of [['known to the page', true], ['the page could not read', false]])
  test(`a new pairing that cannot be saved does not bring back an old one ${name}`, async () => {
    const kept = withLocalStorage(), {page: oldPage} = await oldPairing();
    failOpens(1000);
    const page = known ? oldPage : await openPage();
    assert.equal(await page.isVpsPaired(), known);
    assert.equal((await page.pairVps(ORIGIN, 'FGHIJ-67890')).persistence, 'memory');
    assert.equal(page.getPairedVps().deviceId, 'dev_new', 'usable until the page closes');
    assert.equal(await afterRefresh(), null, 'refresh while storage still fails');
    globalThis.indexedDB = realIdb;
    assert.equal(await afterRefresh(), null, 'refresh after storage works again');
    assert.deepEqual([...kept.values()], ['keep:dev_new'], 'another tab may still be saving an older pairing');
    assert.equal((await (await openPage()).pairVps(ORIGIN, 'KLMNO-13579')).persistence, 'indexeddb');
    assert.equal(kept.size, 0, 'the next saved pairing ends the note');
    assert.equal(await afterRefresh(), 'dev_new');
  });

test('a slow removal followed by a pairing that cannot be saved leaves nothing after a refresh', async () => {
  withLocalStorage();
  const {page, waiting, answer} = await oldPairing(), removing = page.unpairVps();
  await waiting();
  failOpens(1000);
  await page.pairVps(ORIGIN, 'FGHIJ-67890');
  globalThis.indexedDB = realIdb;
  answer();
  await removing;
  assert.equal(page.getPairedVps().deviceId, 'dev_new');
  assert.equal(await afterRefresh(), null);
});

test('one failed save is tried again, so the new pairing survives a refresh', async () => {
  withLocalStorage();
  const {page} = await oldPairing();
  failOpens(1);
  assert.equal((await page.pairVps(ORIGIN, 'FGHIJ-67890')).persistence, 'indexeddb');
  assert.equal(await afterRefresh(), 'dev_new');
});

for (const order of ['before', 'after', 'during']) test(`a tab that finishes an old removal ${order} the new save keeps the new pairing`, async () => {
  const kept = withLocalStorage(), {page} = await oldPairing();
  failOpens(1000);
  await page.clearPairedVps();
  globalThis.indexedDB = realIdb;
  assert.equal(kept.size, 1, 'the unfinished removal is noted');
  const other = await openPage();
  if (order === 'during') {
    await Promise.all([page.pairVps(ORIGIN, 'FGHIJ-67890'), new Promise(resolve => setTimeout(resolve)).then(() => other.isVpsPaired())]);
  } else {
    const release = holdNextOpen(), first = order === 'before' ? page.pairVps(ORIGIN, 'FGHIJ-67890') : other.isVpsPaired();
    await until(() => globalThis.indexedDB === realIdb);
    await (order === 'before' ? other.isVpsPaired() : page.pairVps(ORIGIN, 'FGHIJ-67890'));
    release();
    await first;
  }
  assert.equal(await afterRefresh(), 'dev_new');
  assert.equal(kept.size, 0);
});

for (const storage of [true, false]) test(`a slow removal in one tab keeps the pairing another tab made meanwhile (localStorage: ${storage})`, async () => {
  if (storage) withLocalStorage();
  const {page: tabA, waiting, answer} = await oldPairing(), removing = tabA.unpairVps();
  await waiting();
  const tabB = await openPage();
  await tabB.pairVps(ORIGIN, 'FGHIJ-67890');
  answer();
  assert.equal((await removing).vpsRevoked, true);
  assert.equal(tabB.getPairedVps().deviceId, 'dev_new');
  assert.equal(await afterRefresh(), 'dev_new');
});

test('a late "revoked" answer in one tab keeps the pairing another tab made meanwhile', async () => {
  withLocalStorage();
  const {page: tabA} = await oldPairing(), tabB = await openPage();
  await tabB.pairVps(ORIGIN, 'FGHIJ-67890');
  globalThis.fetch = async () => new Response(JSON.stringify({error: 'device_revoked'}), {status: 401});
  await assert.rejects(tabA.askGold({state: 'wait', votes: 0, trigger: 1, lastClosedAt: 1, estimate: false}), {code: 'device_revoked'});
  assert.equal(tabA.getPairedVps(), null);
  assert.equal(await afterRefresh(), 'dev_new');
});

test('a pairing removed while its save is still slow does not return after a refresh', async () => {
  withLocalStorage();
  const {page} = await oldPairing(), release = holdNextOpen(), pairing = page.pairVps(ORIGIN, 'FGHIJ-67890');
  await until(() => globalThis.indexedDB === realIdb);
  await page.clearPairedVps();
  release();
  assert.equal((await pairing).persistence, 'memory');
  assert.equal(page.getPairedVps(), null);
  assert.equal(await afterRefresh(), null);
});

/** Two pages; each pairing gets the id that `next` holds when the VPS answers. */
function twoTabs() {
  const vps = {next: 'dev_old', unpairs: 0};
  globalThis.fetch = async url => {
    if (String(url).endsWith('/api/codex/unpair')) { vps.unpairs++; return new Response(JSON.stringify({ok: true, revoked: true}), {status: 200}); }
    return new Response(JSON.stringify({ok: true, deviceId: vps.next, label: 'Mobile', configuredModelId: 'gpt-6.2-sol', configuredEffort: 'high'}), {status: 200});
  };
  return vps;
}
const later = () => new Promise(resolve => setTimeout(resolve, 5));

for (const storage of [true, false]) test(`a slow save never overwrites the newer pairing of another tab (localStorage: ${storage})`, async () => {
  if (storage) withLocalStorage();
  const vps = twoTabs(), tabA = await openPage(), tabB = await openPage(), release = holdNextOpen(), saving = tabA.pairVps(ORIGIN, 'ABCDE-12345');
  await until(() => globalThis.indexedDB === realIdb);
  await later();
  vps.next = 'dev_new';
  assert.equal((await tabB.pairVps(ORIGIN, 'FGHIJ-67890')).persistence, 'indexeddb');
  release();
  assert.equal((await saving).persistence, 'memory');
  assert.equal(await afterRefresh(), 'dev_new');
});

test('a clock that was set back does not block saving a new pairing', async () => {
  const vps = twoTabs(), realNow = Date.now, page = await openPage();
  try {
    Date.now = () => realNow() + 86_400_000;
    await page.pairVps(ORIGIN, 'ABCDE-12345');
  } finally { Date.now = realNow; }
  vps.next = 'dev_new';
  assert.equal((await page.pairVps(ORIGIN, 'FGHIJ-67890')).persistence, 'indexeddb');
  assert.equal(await afterRefresh(), 'dev_new');
});

test('a slow save does not store a pairing after another tab removed them all', async () => {
  withLocalStorage();
  twoTabs();
  const tabA = await openPage(), tabB = await openPage(), release = holdNextOpen(), saving = tabA.pairVps(ORIGIN, 'ABCDE-12345');
  await until(() => globalThis.indexedDB === realIdb);
  await tabB.clearPairedVps();
  release();
  await saving;
  assert.equal(await afterRefresh(), null);
  await tabB.pairVps(ORIGIN, 'FGHIJ-67890');
  assert.equal(await afterRefresh(), 'dev_old', 'pairing again still works');
});

test('one failed open without localStorage does not leave the pairing stored during a removal', async () => {
  const {page, waiting, answer} = await oldPairing();
  failOpens(1);
  const removing = page.unpairVps();
  await waiting();
  assert.equal(await afterRefresh(), null);
  answer();
  await removing;
});

test('one failed open while another tab removes the old pairing does not hide the new one', async () => {
  withLocalStorage();
  const {page: tabA, waiting, answer} = await oldPairing(), tabB = await openPage();
  await tabB.pairVps(ORIGIN, 'FGHIJ-67890');
  const removing = tabA.unpairVps();
  await waiting();
  const tabC = await openPage();
  failOpens(1);
  assert.equal(await tabC.isVpsPaired(), true);
  answer();
  await removing;
});

for (const old of ['keep:dev_older', 'keep:', 'drop:dev_older']) test(`full localStorage with the note "${old}" does not block saving a new pairing`, async () => {
  withLocalStorage().set('xau-codex-vps-removed', old);
  globalThis.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
  twoTabs();
  assert.equal((await (await openPage()).pairVps(ORIGIN, 'ABCDE-12345')).persistence, 'indexeddb');
  assert.equal(await afterRefresh(), 'dev_old');
});

for (const storage of [true, false]) test(`pressing remove again never removes what another tab paired since, and the next press finds it (localStorage: ${storage})`, async () => {
  if (storage) withLocalStorage();
  const vps = twoTabs(), tabA = await openPage(), tabB = await openPage();
  await tabA.pairVps(ORIGIN, 'ABCDE-12345');
  await tabA.unpairVps();
  vps.next = 'dev_new';
  await tabB.pairVps(ORIGIN, 'FGHIJ-67890');
  await tabA.unpairVps();
  assert.equal(vps.unpairs, 1, 'the new pairing was not revoked on the VPS');
  assert.equal(await afterRefresh(), 'dev_new');
  assert.equal(await tabA.isVpsPaired(), true, 'no refresh needed');
  assert.equal(tabA.getPairedVps().deviceId, 'dev_new');
});

test('without localStorage a removal that failed stays removed on this page, and pressing again finishes it', async () => {
  twoTabs();
  const page = await openPage();
  await page.pairVps(ORIGIN, 'ABCDE-12345');
  failOpens(1000);
  assert.equal((await page.unpairVps()).localCleared, false);
  globalThis.indexedDB = realIdb;
  assert.equal(await page.isVpsPaired(), false);
  assert.equal((await page.unpairVps()).localCleared, true);
  assert.equal(await afterRefresh(), null);
});

/** The next `times` transactions are aborted although the database opened. */
function abortTransactions(times) {
  let left = times;
  globalThis.indexedDB = {open(...args) {
    const real = realIdb.open(...args), request = {};
    real.onupgradeneeded = event => { request.result = real.result; request.onupgradeneeded?.(event); };
    real.onerror = () => request.onerror?.();
    real.onsuccess = () => {
      const db = request.result = real.result, start = db.transaction.bind(db);
      if (left-- > 0) db.transaction = (...options) => {
        const tx = start(...options);
        queueMicrotask(() => tx.abort());
        return tx;
      };
      request.onsuccess?.();
    };
    return request;
  }};
}

test('one aborted delete without localStorage does not leave the pairing stored during a removal', async () => {
  const {page, waiting, answer} = await oldPairing();
  abortTransactions(1);
  const removing = page.unpairVps();
  await waiting();
  assert.equal(await afterRefresh(), null);
  answer();
  await removing;
});

test('one aborted cleanup while another tab removes the old pairing does not hide the new one', async () => {
  withLocalStorage();
  const {page: tabA, waiting, answer} = await oldPairing(), tabB = await openPage();
  await tabB.pairVps(ORIGIN, 'FGHIJ-67890');
  const removing = tabA.unpairVps();
  await waiting();
  const tabC = await openPage();
  abortTransactions(1);
  assert.equal(await tabC.isVpsPaired(), true);
  answer();
  await removing;
});

for (const storage of [true, false]) test(`a clock set back while a new pairing is being saved does not keep the old one (localStorage: ${storage})`, async () => {
  if (storage) withLocalStorage();
  const vps = twoTabs(), realNow = Date.now, page = await openPage();
  let now = 1_800_000_005_000;
  try {
    Date.now = () => now;
    await page.pairVps(ORIGIN, 'ABCDE-12345');
    now -= 1500;
    vps.next = 'dev_new';
    const release = holdNextOpen(), saving = page.pairVps(ORIGIN, 'FGHIJ-67890');
    await until(() => globalThis.indexedDB === realIdb);
    now += 1600; // Now later than the old pairing again.
    release();
    assert.equal((await saving).persistence, 'indexeddb');
  } finally { Date.now = realNow; }
  assert.equal(await afterRefresh(), 'dev_new');
});

for (const [name, step] of [['the same time', 0], ['a clock set back in between', -2000]]) test(`a slow save never overwrites the newer pairing of another tab with ${name}`, async () => {
  withLocalStorage();
  const vps = twoTabs(), realNow = Date.now, tabA = await openPage(), tabB = await openPage();
  let now = 1_800_000_005_000;
  try {
    Date.now = () => now;
    const release = holdNextOpen(), saving = tabA.pairVps(ORIGIN, 'ABCDE-12345');
    await until(() => globalThis.indexedDB === realIdb);
    now += step;
    vps.next = 'dev_new';
    assert.equal((await tabB.pairVps(ORIGIN, 'FGHIJ-67890')).persistence, 'indexeddb');
    release();
    assert.equal((await saving).persistence, 'memory');
  } finally { Date.now = realNow; }
  assert.equal(await afterRefresh(), 'dev_new');
});

test('full localStorage with an unrelated note does not stop clearing a pairing this page has not read', async () => {
  const kept = withLocalStorage();
  twoTabs();
  await (await openPage()).pairVps(ORIGIN, 'ABCDE-12345');
  kept.set('xau-codex-vps-removed', 'drop:dev_older');
  globalThis.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
  assert.equal(await (await openPage()).clearPairedVps(), true);
  assert.equal(await afterRefresh(), null);
});

test('a failed removal is not promised for later when full localStorage only holds an unrelated note', async () => {
  const kept = withLocalStorage();
  twoTabs();
  const page = await openPage();
  await page.pairVps(ORIGIN, 'ABCDE-12345');
  kept.set('xau-codex-vps-removed', 'drop:dev_older');
  globalThis.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
  failOpens(1000);
  const result = await page.unpairVps();
  assert.equal(result.localCleared, false);
  assert.match(result.message, /อาจกลับมา/);
});

test('a refresh after a new pairing that could not be saved does not let a slow save of an older one through', async t => {
  withLocalStorage();
  const vps = twoTabs(), tabA = await openPage(), tabB = await openPage(), release = holdNextOpen(), saving = tabA.pairVps(ORIGIN, 'ABCDE-12345');
  await until(() => globalThis.indexedDB === realIdb);
  vps.next = 'dev_new';
  const put = t.mock.method(IDBObjectStore.prototype, 'put', () => { throw new Error('QuotaExceededError'); });
  assert.equal((await tabB.pairVps(ORIGIN, 'FGHIJ-67890')).persistence, 'memory');
  put.mock.restore();
  assert.equal(await afterRefresh(), null);
  release();
  await saving;
  assert.equal(await afterRefresh(), null);
});
