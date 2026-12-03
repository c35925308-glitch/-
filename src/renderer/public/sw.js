// 서비스 워커: 앱 화면은 캐시하되, API는 항상 PC 서버로 (오프라인이면 연결 불가를 정확히 안내)
// 화면 주소는 질문(?ask=)·연결 코드(?pair=)가 붙어도 하나("./")로 저장한다 → 질문이나 코드가 iPhone 캐시에 남지 않음
const CACHE = 'jarvis-v20';
const SHELL = './';
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll([SHELL, './manifest.webmanifest', './icons/JARVIS_ICON_192.png', './icons/JARVIS_APPLE_TOUCH_ICON.png']).catch(() => {}))); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname === '/ws' || e.request.method !== 'GET') return;
  // 화면 자체(내비게이션)는 주소의 ?뒤를 빼고 하나로 저장
  const key = e.request.mode === 'navigate' ? new Request(new URL(SHELL, location.href).href) : new Request(u.origin + u.pathname);
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(key, copy)); } return r; }).catch(() => caches.match(key).then((r) => r || caches.match(SHELL))));
});
