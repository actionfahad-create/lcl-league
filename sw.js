// Legendary Cricket League — service worker (scope /lcl-league/)
// Shows push notifications (also when the website is closed), opens the right page on tap,
// and shows a friendly page when there is no internet. It does not cache the website itself,
// so updates appear immediately.
const V = 'lcl-sw-3';
const SCOPE = self.registration.scope;               // https://lcl-league.github.io/lcl-league/
const A = p => new URL(p, SCOPE).href;
const OFFLINE = A('offline.html');

self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll([OFFLINE, A('data/app/icon-192.png'), A('data/app/badge-96.png')])).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== V) await caches.delete(k);
    await self.clients.claim();
  })());
});
// pages: always from the network; offline page when there is no connection
self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(async () => (await caches.match(OFFLINE)) || Response.error()));
});

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    await self.registration.showNotification(d.title || 'Legendary Cricket League', {
      body: d.body || '',
      icon: A('data/app/icon-192.png'),
      badge: A('data/app/badge-96.png'),
      tag: 'lcl-' + (d.id || Date.now()),
      data: { url: d.url || A('account.html?tab=alerts'), id: d.id },
      vibrate: [120, 60, 120],
      timestamp: Date.now()
    });
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    wins.forEach(w => w.postMessage({ type: 'lcl-push', id: d.id }));
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || 'account.html?tab=alerts', SCOPE).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (w.url.startsWith(SCOPE) && 'focus' in w) {
        await w.focus();
        try { await w.navigate(url); } catch (_) { w.postMessage({ type: 'lcl-open', url }); }
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
