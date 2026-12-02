/* Custom service-worker code (bundled into /sw.js by next-pwa).
   Shows kitchen alerts even when the app is closed. */
self.addEventListener('push', (event) => {
  let msg = {};
  try { msg = event.data ? event.data.json() : {}; } catch (e) { msg = { title: 'New order', body: event.data ? event.data.text() : '' }; }
  const title = msg.title || 'New KOT';
  event.waitUntil(self.registration.showNotification(title, {
    body: msg.body || '',
    tag: msg.tag || `kot-${Date.now()}`,
    renotify: true,
    requireInteraction: true,
    silent: false,
    vibrate: msg.kind === 'late' ? [800, 300, 800, 300, 800, 300, 800] : [500, 200, 500, 200, 500],
    icon: '/icons/icon-192x192.png',
    badge: '/icons/icon-192x192.png',
    data: { url: msg.url || '/kitchen' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/kitchen';
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if (c.url.includes(url) && 'focus' in c) return c.focus();
    }
    return self.clients.openWindow(url);
  })());
});
