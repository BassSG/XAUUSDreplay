// SCOPE, RELEASE and SHELL are injected by build-sw.mjs.
const CACHE = 'xau-replay-shell-' + RELEASE;
const HISTORY = 'xau-replay-history-v1';
const INDEX = SCOPE + 'index.html';
const MANIFEST = SCOPE + 'manifest.webmanifest';
const STAMP = '<meta name="ebw-release" content="' + RELEASE + '">';
const RELEASE_CACHE = /^xau-replay-(?:shell-)?[a-f0-9]{12}$/;

async function isCurrentShell(response) {
  return response.status === 200 && (await response.clone().text()).includes(STAMP);
}

self.addEventListener('install', event => event.waitUntil((async () => {
  // Pages may briefly serve the worker, HTML and bundles from different deployments.
  // Complete and validate the shell before taking control of any navigation.
  const entries = await Promise.all(SHELL.map(async url => {
    const response = await fetch(url, {cache: 'reload'});
    if (response.status !== 200 ||
        (url.startsWith(SCOPE + 'assets/') && response.headers.get('content-type')?.includes('text/html')) ||
        (url === INDEX && !await isCurrentShell(response))) {
      throw Error('Incomplete app release: ' + url);
    }
    return [url, response];
  }));
  const cache = await caches.open(CACHE);
  try {
    await Promise.allSettled(entries.map(async ([url, response]) => cache.put(url, response))).then(writes => {
      const failed = writes.find(write => write.status === 'rejected');
      if (failed) throw failed.reason;
    });
  } catch (error) {
    await caches.delete(CACHE);
    throw error;
  }
  // A previous Live build has no update UI. Activate for the next navigation,
  // but leave the document in every existing tab alone.
  await self.skipWaiting();
})()));

self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
  if (event.data === 'EBW_CHECK_RELEASE') event.source?.postMessage({type: 'EBW_WORKER_RELEASE', release: RELEASE});
});

self.addEventListener('push', event => event.waitUntil((async () => {
  let item;
  try { item = event.data?.json(); } catch {}
  if (!item || typeof item.title !== 'string' || typeof item.body !== 'string') return;
  await self.registration.showNotification(item.title.slice(0, 128), {
    body: item.body.slice(0, 200), tag: typeof item.tag === 'string' ? item.tag.slice(0, 128) : 'ebw-xauusd-alert',
    icon: SCOPE + 'icons/ebw-192.png', data: {ebwAlert: true},
  });
})()));

self.addEventListener('notificationclick', event => {
  if (!event.notification.data?.ebwAlert) return;
  event.notification.close();
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    const existing = clients.find(client => {
      const url = new URL(client.url);
      return url.pathname.startsWith(SCOPE) && url.searchParams.get('mode') !== 'replay';
    });
    if (existing) {
      await existing.focus();
      existing.postMessage('EBW_OPEN_ALERTS');
    } else {
      await self.clients.openWindow(SCOPE + '?mode=live&panel=alerts');
    }
  })());
});

async function navigate(request) {
  // Only this release's HTML is ever accepted, so the installed copy is the same page without the wait.
  // New releases still arrive through registration.update() and the in-app notice.
  const installed = await (await caches.open(CACHE)).match(INDEX);
  if (installed) return installed;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetch(request, {cache: 'no-cache', signal: controller.signal});
    if (await isCurrentShell(response)) return response;
  } catch {
    // Offline, timed out or the origin has not finished publishing this release.
  } finally {
    clearTimeout(timer);
  }
  return Response.error();
}

async function previousAsset(request) {
  // Open tabs can still import hashed bundles after a different worker claims them.
  // Legacy caches also hold the history that was previously downloaded for offline use.
  for (const name of (await caches.keys()).filter(name => name !== CACHE && RELEASE_CACHE.test(name))) {
    const match = await (await caches.open(name)).match(request);
    if (match) return match;
  }
}

async function asset(request, url) {
  const active = await caches.open(CACHE);
  if (url.pathname === MANIFEST) {
    try {
      const response = await fetch(request, {cache: 'no-cache'});
      if (response.status === 200) return response;
    } catch {}
    return await active.match(MANIFEST) ?? Response.error();
  }
  if (SHELL.includes(url.pathname)) return await active.match(url.pathname) ?? fetch(request);

  if (url.pathname.startsWith(SCOPE + 'assets/')) return await previousAsset(request) ?? fetch(request);
  if (!url.pathname.startsWith(SCOPE + 'data/')) return fetch(request);

  // Bundled history paths include the dataset hash and can be reused across releases.
  const history = await caches.open(HISTORY);
  const cached = await history.match(request) ?? await previousAsset(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.status === 200) await history.put(request, response.clone()).catch(() => {});
  return response;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE)) return;
  event.respondWith(request.mode === 'navigate' ? navigate(request) : asset(request, url));
});
