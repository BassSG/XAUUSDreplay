import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdtemp, mkdir, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import vm from 'node:vm';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const origin = 'https://basssg.github.io';
const base = '/XAUUSDreplay/';
let fixture, worker, shell, release;

before(async () => {
  fixture = await mkdtemp(path.join(tmpdir(), 'xau-replay-pwa-tests-'));
  await mkdir(path.join(fixture, 'dist/assets'), {recursive: true});
  await mkdir(path.join(fixture, 'dist/data/m1'), {recursive: true});
  await writeFile(path.join(fixture, 'dist/index.html'), '<head></head><main>offline replay shell</main>');
  await writeFile(path.join(fixture, 'dist/assets/app-abc.js'), 'console.log("replay");');
  await writeFile(path.join(fixture, 'dist/data/catalog.json'), '{"datasets":[]}');
  await writeFile(path.join(fixture, 'dist/data/catalog-v2.json'), '{"version":2,"datasets":[]}');
  await writeFile(path.join(fixture, 'dist/data/m1/000.json.gz'), 'lazy market data');
  await run(process.execPath, [path.join(root, 'scripts/build-sw.mjs')], {cwd: fixture});
  worker = await readFile(path.join(fixture, 'dist/sw.js'), 'utf8');
  shell = await readFile(path.join(fixture, 'dist/index.html'), 'utf8');
  release = shell.match(/name="ebw-release" content="([a-f0-9]{12})"/)[1];
});

after(async () => {
  if (fixture) await rm(fixture, {recursive: true, force: true});
});

function harness(network = async request => new Response('network: ' + key(request)), installResponse) {
  const handlers = new Map(), stores = new Map(), calls = [], precached = [];
  const counters = {skipWaiting: 0, claim: 0};
  const cache = name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const entries = stores.get(name);
    return {
      async match(request) { return entries.get(key(request))?.clone(); },
      async put(request, response) { entries.set(key(request), response.clone()); },
    };
  };
  const caches = {
    async open(name) { return cache(name); },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); },
  };
  const notifications = [], opened = [];
  const self = {
    location: {origin},
    registration: {async showNotification(title, options) {notifications.push({title, options});}},
    clients: {async claim() { counters.claim++; }, async matchAll() {return [];}, async openWindow(url) {opened.push(url);}},
    skipWaiting() { counters.skipWaiting++; return Promise.resolve(); },
    addEventListener(type, callback) { handlers.set(type, callback); },
  };
  vm.runInNewContext(worker, {
    self, caches, URL, Response, AbortController, setTimeout, clearTimeout,
    fetch: async (req, options = {}) => {
      if (options.cache === 'reload') {
        precached.push(req);
        return installResponse?.(req) ?? new Response(req.endsWith('index.html') ? shell : 'cached: ' + req);
      }
      calls.push({request: req, options});
      return network(req, options);
    },
  });
  return {
    stores, counters, calls, precached, notifications, opened,
    async dispatch(type, details = {}) {
      const waits = [];
      let response;
      handlers.get(type)({...details, waitUntil(value) {waits.push(value);}, respondWith(value) {response = value;}});
      await Promise.all(waits);
      return response === undefined ? undefined : await response;
    },
  };
}

function key(request) {
  return new URL(typeof request === 'string' ? request : request.url, origin).href;
}
function request(url, options = {}) {
  return {url: new URL(url, origin).href, method: 'GET', mode: 'cors', ...options};
}

test('install completes a scoped, matching shell before taking over and leaves history lazy', async () => {
  const h = harness();
  await h.dispatch('install');
  assert.equal(h.counters.skipWaiting, 1);
  assert.equal(h.counters.claim, 0);
  assert.ok(h.precached.includes(base + 'index.html'));
  assert.ok(h.precached.includes(base + 'data/catalog.json'));
  assert.ok(h.precached.includes(base + 'data/catalog-v2.json'));
  assert.ok(h.precached.includes(base + 'assets/app-abc.js'));
  assert.ok(h.precached.every(url => url.startsWith(base)));
  assert.ok(!h.precached.some(url => url.endsWith('.json.gz')));
  const response = await h.dispatch('fetch', {request: request(base + 'assets/app-abc.js')});
  assert.match(await response.text(), /cached:/);
  assert.equal(h.calls.length, 0);
});

test('a 204 data chunk is not cached and its retry can reach the network', async () => {
  const h = harness(async request => {
    const url = String(request.url || request);
    return url.includes('retry=1')
      ? new Response('chunk', {status: 200, headers: {'content-type': 'application/octet-stream'}})
      : new Response(null, {status: 204});
  });
  await h.dispatch('install');
  const [cacheName] = h.stores.keys();
  const url = base + 'data/eightcap-1m-1be8bee7c560/009.json.gz';
  const first = await h.dispatch('fetch', {request: request(url)});
  assert.equal(first.status, 204);
  assert.ok(!h.stores.get(cacheName).has(key(url)), 'a 204 must not poison the data cache');
  const retry = await h.dispatch('fetch', {request: request(url + '?retry=1')});
  assert.equal(retry.status, 200);
  assert.equal(await retry.text(), 'chunk');
});

test('an incomplete or mixed release never replaces the active document', async () => {
  for (const fixtureResponse of [
    url => url.endsWith('index.html') ? new Response('<head></head>old HTML') : undefined,
    url => url.endsWith('app-abc.js') ? new Response(null, {status: 204}) : undefined,
    url => url.endsWith('app-abc.js') ? new Response('wrong', {headers: {'content-type':'text/html'}}) : undefined,
  ]) {
    const h = harness(undefined, fixtureResponse);
    await assert.rejects(h.dispatch('install'), /Incomplete app release/);
    assert.equal(h.counters.skipWaiting, 0);
    assert.equal(h.stores.size, 0);
  }
});

test('a 204 navigation falls back to the cached application shell', async () => {
  const h = harness(async () => new Response(null, {status: 204}));
  await h.dispatch('install');
  const response = await h.dispatch('fetch', {request: request(base, {mode: 'navigate'})});
  assert.equal(response.status, 200);
  assert.equal(await response.text(), shell);
});

test('a window can identify the controlling release and the legacy update action is still accepted', async () => {
  const h = harness();
  const replies = [];
  await h.dispatch('message', {data: 'EBW_CHECK_RELEASE', source: {postMessage: message => replies.push(message)}});
  assert.equal(replies[0].type, 'EBW_WORKER_RELEASE');
  assert.equal(replies[0].release, release);
  await h.dispatch('message', {data: 'unrelated'});
  assert.equal(h.counters.skipWaiting, 0);
  await h.dispatch('message', {data: 'SKIP_WAITING'});
  assert.equal(h.counters.skipWaiting, 1);
});

test('activation retains older app bundles and offline history for open tabs without touching other apps', async () => {
  const h = harness();
  await h.dispatch('install');
  const [activeCache] = h.stores.keys();
  const oldBundle = base + 'assets/app-old.js';
  const oldHistory = base + 'data/m1/000.json.gz';
  h.stores.set('xau-replay-0123456789ab', new Map([
    [key(oldBundle), new Response('old bundle')],
    [key(oldHistory), new Response('downloaded history')],
  ]));
  h.stores.set('another-app-assets', new Map([[key(base + 'assets/app-unrelated.js'), new Response('wrong app')]]));
  await h.dispatch('activate');
  assert.ok(h.stores.has(activeCache));
  assert.ok(h.stores.has('xau-replay-0123456789ab'));
  assert.ok(h.stores.has('another-app-assets'));
  assert.equal(h.counters.claim, 1);
  assert.equal(await (await h.dispatch('fetch', {request: request(oldBundle)})).text(), 'old bundle');
  assert.equal(await (await h.dispatch('fetch', {request: request(oldHistory)})).text(), 'downloaded history');
  assert.equal(h.calls.length, 0);
  assert.match(await (await h.dispatch('fetch', {request: request(base + 'assets/app-unrelated.js')})).text(), /^network:/);
});

test('offline and failed navigations open the cached application shell at nested app URLs', async () => {
  for (const network of [async () => {throw new TypeError('offline');}, async () => new Response('unavailable', {status: 503})]) {
    const h = harness(network);
    await h.dispatch('install');
    const response = await h.dispatch('fetch', {request: request(base + 'rounds/example', {mode: 'navigate'})});
    assert.equal(response.status, 200);
    assert.equal(await response.text(), shell);
  }
});

test('navigation opens the installed shell without waiting for the network', async () => {
  const h = harness(() => new Promise(() => {}));
  await h.dispatch('install');
  const response = await h.dispatch('fetch', {request: request(base, {mode: 'navigate'})});
  assert.equal(await response.text(), shell);
  assert.equal(h.calls.length, 0);
});

test('without an installed shell, navigation accepts only the HTML of the controlling release', async () => {
  let document = shell;
  const h = harness(async () => new Response(document));
  const response = await h.dispatch('fetch', {request: request(base, {mode: 'navigate'})});
  assert.equal(h.calls[0].options.cache, 'no-cache');
  assert.equal(await response.text(), shell);
  document = shell.replace(release, 'aaaaaaaaaaaa');
  assert.equal((await h.dispatch('fetch', {request: request(base, {mode: 'navigate'})})).type, 'error');
});

test('the worker ignores external requests, other apps on the same origin, and writes', async () => {
  const h = harness();
  for (const r of [
    request('https://example.com' + base + 'data/catalog.json'),
    request('/another-app/index.html', {mode: 'navigate'}),
    request('/XAUUSDreplay-other/index.html', {mode: 'navigate'}),
    request(base + 'anything', {method: 'POST'}),
  ]) {
    assert.equal(await h.dispatch('fetch', {request: r}), undefined);
  }
  assert.equal(h.calls.length, 0);
  assert.equal(h.stores.size, 0);
});

test('history chunks are cached only when requested and successful, then remain usable offline', async () => {
  let offline = false;
  const h = harness(async () => {
    if (offline) throw new TypeError('offline');
    return new Response('market bars');
  });
  const dataRequest = request(base + 'data/m1/000.json.gz');
  assert.equal(await (await h.dispatch('fetch', {request: dataRequest})).text(), 'market bars');
  offline = true;
  assert.equal(await (await h.dispatch('fetch', {request: dataRequest})).text(), 'market bars');
  assert.equal(h.calls.length, 1);

  const broken = harness(async () => new Response('not found', {status: 404}));
  await broken.dispatch('fetch', {request: dataRequest});
  await broken.dispatch('fetch', {request: dataRequest});
  assert.equal(broken.calls.length, 2);
});

test('install identity and icons resolve within the GitHub Pages app scope', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'public/manifest.webmanifest'), 'utf8'));
  const manifestUrl = new URL(base + 'manifest.webmanifest', origin);
  for (const field of ['id', 'start_url', 'scope']) {
    assert.equal(new URL(manifest[field], manifestUrl).href, origin + base);
  }
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.some(icon => icon.sizes === '192x192' && icon.purpose === 'any'));
  assert.ok(manifest.icons.some(icon => icon.sizes === '512x512' && icon.purpose === 'any'));
  assert.ok(manifest.icons.some(icon => icon.sizes === '512x512' && icon.purpose === 'maskable'));
  for (const icon of manifest.icons) {
    assert.ok(new URL(icon.src, manifestUrl).pathname.startsWith(base + 'icons/'));
    assert.equal(icon.type, 'image/png');
  }
  const html = await readFile(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /rel="manifest" href="%BASE_URL%manifest\.webmanifest\?v=ebw"/);
  assert.match(html, /rel="apple-touch-icon" href="%BASE_URL%icons\/apple-touch-icon\.png"/);
});

test('a push can display with every page closed and opens the alerts panel when tapped', async () => {
  const sw = harness();
  await sw.dispatch('push', {data: {json: () => ({title:'EBW · XAUUSD',body:'Bid ถึงเป้า',tag:'rule-1'})}});
  assert.equal(sw.notifications.length, 1);
  assert.equal(sw.notifications[0].title, 'EBW · XAUUSD');
  assert.equal(sw.notifications[0].options.tag, 'rule-1');
  let closed = false;
  await sw.dispatch('notificationclick', {notification:{data: sw.notifications[0].options.data, close() {closed = true;}}});
  assert.equal(closed, true);
  assert.deepEqual(sw.opened,[base+'?mode=live&panel=alerts']);
});

test('the installed app follows the phone portrait lock instead of the tilt sensor', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'public/manifest.webmanifest'), 'utf8'));
  // Chromium maps manifest orientation "any" to Android SCREEN_ORIENTATION_FULL_SENSOR,
  // which rotates an installed PWA even while the phone's rotation lock is on.
  assert.equal(manifest.orientation, 'portrait');
});

test('the runtime never reads motion sensors or forces an orientation by script', async () => {
  const files = (await readdir(path.join(root, 'src'), {recursive: true}))
    .filter(file => /\.(ts|tsx|css|html)$/.test(file))
    .map(file => path.join('src', file));
  files.push('index.html');
  const forbidden = /\bDeviceOrientationEvent\b|\bdeviceorientation\b|\bdevicemotion\b|screen\.orientation\.lock|requestFullscreen/;
  for (const file of files) {
    const text = await readFile(path.join(root, file), 'utf8');
    assert.doesNotMatch(text, forbidden, `${file} must not rotate the app by itself`);
  }
});

test('installed identity is EBW XAUUSD and its updated maskable icon resolves to a real asset', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'public/manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.name, 'EBW XAUUSD');
  const icon = manifest.icons.find(icon => icon.purpose === 'maskable');
  assert.notEqual(icon.src, 'icons/icon-maskable-512.png');
  assert.ok((await readFile(path.join(root, 'public', icon.src))).length > 1000);
});

test('the generated release is repeatable and changes when the application bytes change', async () => {
  const output = file => readFile(path.join(fixture, 'dist', file), 'utf8');
  const build = () => run(process.execPath, [path.join(root, 'scripts/build-sw.mjs')], {cwd: fixture});
  await build();
  assert.equal(await output('sw.js'), worker);
  assert.equal(await output('index.html'), shell);
  await writeFile(path.join(fixture, 'dist/assets/app-abc.js'), 'console.log("new release");');
  await build();
  const updated = (await output('index.html')).match(/name="ebw-release" content="([a-f0-9]{12})"/)[1];
  assert.notEqual(updated, release);
  assert.match(await output('sw.js'), new RegExp('RELEASE = "' + updated + '"'));
});

test('HTML that names a deleted bundle reloads once, then offers a manual retry', async () => {
  const html = await readFile(path.join(root, 'index.html'), 'utf8');
  const code = html.match(/<script data-ebw-recover>([\s\S]*?)<\/script>/)[1].replaceAll('%BASE_URL%', base);
  const saved = new Map();
  async function open(node, {mounted = false, storage = true, online = true} = {}) {
    const listeners = {}, fetched = [], buttons = [];
    let reloads = 0;
    const box = {removeAttribute() {}, appendChild(button) {buttons.push(button);}};
    vm.runInNewContext(code, {
      location: {origin, href: origin + base, reload() {reloads++;}},
      document: {getElementById: () => ({firstChild: mounted ? {} : null}), querySelector: () => box, createElement: () => ({})},
      sessionStorage: {
        getItem(name) {if (!storage) throw Error('blocked'); return saved.get(name) ?? null;},
        setItem(name, value) {saved.set(name, value);},
      },
      fetch: async (url, options) => {fetched.push([url, options.cache]); if (!online) throw Error('offline');},
      addEventListener(type, callback, capture) {listeners[type] = callback; if (type === 'error') assert.equal(capture, true);},
    });
    listeners.error({target: node});
    listeners.error({target: node});
    await new Promise(resolve => setImmediate(resolve));
    return {reloads, fetched, buttons, retry: async () => {buttons[0].onclick(); await new Promise(resolve => setImmediate(resolve)); return reloads;}};
  }
  const old = {tagName: 'SCRIPT', src: origin + base + 'assets/index-old.js'};
  const first = await open(old);
  assert.equal(first.reloads, 1);
  assert.deepEqual(first.fetched, [[origin + base, 'reload']]);
  assert.equal(first.buttons.length, 0);

  const second = await open(old);
  assert.equal(second.reloads, 0, 'the same missing file never loops');
  assert.equal(second.buttons.length, 1);
  assert.equal(await second.retry(), 1);

  assert.equal((await open({tagName: 'LINK', rel: 'stylesheet', href: origin + base + 'assets/index-old.css'}, {online: false})).reloads, 1);
  const blocked = await open(old, {storage: false});
  assert.deepEqual([blocked.reloads, blocked.buttons.length], [0, 1]);
  for (const [node, options] of [
    [{tagName: 'IMG', src: origin + base + 'icons/x.png'}],
    [{tagName: 'SCRIPT', src: 'https://example.com/a.js'}],
    [{tagName: 'SCRIPT', src: origin + base + 'assets/other.js'}, {mounted: true}],
  ]) assert.equal((await open(node, options)).reloads, 0);
});
