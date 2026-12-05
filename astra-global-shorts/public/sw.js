// ASTRA 서비스 워커: 화면(앱 껍데기)만 캐시. API·영상은 항상 컴퓨터에서 직접 받음.
const CACHE = 'astra-shell-v5';
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/manifest.webmanifest', '/icons/icon-192.png'])).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  // 네트워크 우선, 실패하면 캐시 (컴퓨터가 꺼져 있을 때 안내 화면이라도 보이도록)
  e.respondWith(fetch(e.request).then((r) => { if (r.ok && (u.pathname.startsWith('/_next/static/') || u.pathname.startsWith('/icons/'))) { const cp = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, cp)); } return r; })
    .catch(() => caches.match(e.request).then((m) => m || caches.match('/'))));
});
