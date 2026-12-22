// Lets Daily open without a connection and shows its notifications. It keeps the app's own files
// only; your data is kept by the app itself (src/sync/cache.ts). Requests to /api are never touched.

const CACHE = 'daily-1';
const NETWORK_WAIT_MS = 4000;

const assetsIn = (html) => [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]);

/** Keeps a page together with the files it needs, and drops those of earlier versions. */
async function keepPage(response) {
  const html = await response.clone().text();
  const wanted = new Set(assetsIn(html));
  const cache = await caches.open(CACHE);
  const missing = [];
  for (const url of wanted) if (!(await cache.match(url))) missing.push(url);
  await cache.addAll(missing);
  await cache.put('/', response);
  for (const { url } of await cache.keys()) {
    const { pathname } = new URL(url);
    if (pathname.startsWith('/assets/') && !wanted.has(pathname)) await cache.delete(url);
  }
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(fetch('/', { cache: 'reload' }).then(keepPage));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});

/** The newest version when the server answers in time, otherwise the one kept here. */
async function openPage(event, url) {
  const kept = await caches.match('/');
  // What someone shares to Daily travels in the address, so that page never comes from the network.
  if (kept && url.search) return kept;
  const fresh = fetch(event.request).then((response) => {
    // Other addresses are files someone opened by themselves, such as an icon.
    if (response.ok && url.pathname === '/') event.waitUntil(keepPage(response.clone()).catch(() => undefined));
    return response;
  });
  if (!kept) return fresh;
  const late = new Promise((resolve) => setTimeout(resolve, NETWORK_WAIT_MS, kept));
  return Promise.race([fresh.then((response) => (response.ok ? response : kept)), late]).catch(() => kept);
}

async function openFile(request) {
  const kept = await caches.match(request);
  // Files under /assets have a hash in their name, so they never change.
  if (kept && new URL(request.url).pathname.startsWith('/assets/')) return kept;
  try {
    return await fetch(request);
  } catch (err) {
    if (kept) return kept;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith(request.mode === 'navigate' ? openPage(event, url) : openFile(request));
});

// ---------- notifications

// A push only says "there is something new" (see server/push.js); the text comes from the server.
self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      const options = { icon: '/icons/icon-192.png', badge: '/icons/icon-192.png' };
      let notices = [];
      try {
        const res = await fetch('/api/unread', { credentials: 'same-origin' });
        if (res.ok) ({ notices } = await res.json());
      } catch {
        // Offline again already; the notification below is still true.
      }
      if (!notices.length) return self.registration.showNotification('Daily', { ...options, body: 'You have a new notification.', tag: 'daily' });
      const shown = new Set((await self.registration.getNotifications()).map((n) => n.tag));
      const fresh = notices.filter((n) => !shown.has(n.id));
      // Browsers insist that every push shows something, even when it was shown before.
      for (const n of fresh.length ? fresh : notices.slice(0, 1)) {
        await self.registration.showNotification('Daily', { ...options, body: n.text, tag: n.id, data: { notice: n.id }, silent: !fresh.length });
      }
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notice = event.notification.data?.notice ?? '';
  event.waitUntil(
    (async () => {
      const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (!open) return self.clients.openWindow(`/?notice=${encodeURIComponent(notice)}`);
      await open.focus();
      open.postMessage({ type: 'open-notice', id: notice });
    })(),
  );
});
