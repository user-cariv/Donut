'use strict';

const cachePrefix = 'donut-attendance-shell-';
const cacheName = cachePrefix + '16';
const shell = [
  'attendance/', 'attendance.html', 'clean-route.js', 'site-motion.css', 'attendance.css',
  'attendance-desktop.css', 'account.css', 'scroll-progress.css', 'donut-ai.css',
  'theme-sync.js', 'attendance-sync.js', 'attendance.js', 'attendance-timetable.mjs', 'supabase-config.js',
  'vendor/supabase-js-2.119.2.js', 'account.js', 'scroll-progress.js', 'donut-ai.js',
  'attendance.webmanifest', 'donut-attendance-icon-192.png',
  'donut-attendance-icon-180.png', 'donut-attendance-icon-512.png'
].map(path => new URL(path, self.location.href).href);
const shellURLs = new Set(shell);

self.addEventListener('install', function (event) {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(shell.map(url => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', function (event) {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  url.search = '';
  if (!shellURLs.has(url.href)) return;
  event.respondWith((async () => {
    try {
      const response = await fetch(req);
      if (response.ok) return response;
      const cached = await caches.match(url.href, { cacheName });
      return cached || response;
    } catch (error) {
      const cached = await caches.match(url.href, { cacheName });
      if (cached) return cached;
      throw error;
    }
  })());
});

self.addEventListener('push', function (event) {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : '' };
  }
  const title = payload.title || 'Donut Attendance';
  const options = {
    body: payload.body || 'Tap to mark your class attendance.',
    icon: new URL('donut-attendance-icon-192.png', self.location.href).href,
    badge: new URL('donut-attendance-icon-192.png', self.location.href).href,
    tag: payload.tag || 'donut-attendance-reminder',
    renotify: true,
    data: { url: new URL(payload.url || './attendance/#today', self.location.href).href }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  const targetUrl = event.notification.data?.url || new URL('./attendance/#today', self.location.href).href;
  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const targetPrefix = new URL('./attendance/', self.location.href).href;
    const existing = allClients.find(client => client.url.startsWith(targetPrefix));
    if (existing) {
      await existing.focus();
      if ('navigate' in existing && existing.url !== targetUrl) {
        try { await existing.navigate(targetUrl); } catch {}
      }
      return;
    }
    await self.clients.openWindow(targetUrl);
  })());
});
