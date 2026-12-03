// 홈 화면 앱(PWA): 매니페스트, 아이콘, 시작 화면, 서비스 워커가 질문을 캐시에 남기지 않음
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PNG } from 'pngjs';

const ROOT = resolve(__dirname, '..');
const PUB = join(ROOT, 'src', 'renderer', 'public');
const png = (p: string) => PNG.sync.read(readFileSync(p));
const html = readFileSync(join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');

describe('매니페스트', () => {
  const m = JSON.parse(readFileSync(join(PUB, 'manifest.webmanifest'), 'utf8'));
  it('홈 화면 앱으로 열리고 가로 화면도 허용', () => {
    expect(m.display).toBe('standalone');
    expect(m.short_name).toBe('자비스');
    expect(m.orientation).toBe('any');
    expect(m.background_color).toBe('#020617');
    expect(m.start_url).toMatch(/^\.\//);
  });
  it('아이콘 파일이 있고 크기가 맞음', () => {
    for (const i of m.icons) {
      const p = png(join(PUB, i.src));
      expect(`${p.width}x${p.height}`, i.src).toBe(i.sizes);
    }
    expect(m.icons.some((i: any) => i.purpose === 'maskable')).toBe(true);
  });
  it('바로 가기는 자동 전송이 없는 주소만', () => {
    for (const s of m.shortcuts ?? []) expect(s.url).not.toMatch(/ask=/);
  });
});

describe('iPhone 아이콘', () => {
  it('apple-touch-icon은 180×180, 모서리까지 불투명 (투명하면 iOS가 검게 채움)', () => {
    expect(html).toMatch(/rel="apple-touch-icon" href="\.\/icons\/JARVIS_APPLE_TOUCH_ICON\.png"/);
    const p = png(join(PUB, 'icons', 'JARVIS_APPLE_TOUCH_ICON.png'));
    expect([p.width, p.height]).toEqual([180, 180]);
    for (const [x, y] of [[0, 0], [179, 0], [0, 179], [179, 179], [90, 90]]) expect(p.data[(y * 180 + x) * 4 + 3], `${x},${y}`).toBe(255);
  });
  it('홈 화면 앱 설정 (전체 화면, 상태 표시줄, 이름, 노치 영역)', () => {
    expect(html).toMatch(/apple-mobile-web-app-capable" content="yes"/);
    expect(html).toMatch(/apple-mobile-web-app-title" content="자비스"/);
    expect(html).toMatch(/viewport-fit=cover/);
  });
});

describe('시작 화면 (apple-touch-startup-image)', () => {
  const links = [...html.matchAll(/<link rel="apple-touch-startup-image" media="([^"]+)" href="\.\/([^"]+)"/g)].map((m) => ({ media: m[1], href: m[2] }));
  it('기기마다 세로·가로 모두 있음', () => {
    expect(links.length).toBeGreaterThanOrEqual(18);
    const key = (l: { media: string }) => l.media.replace(/ and \(orientation: \w+\)/, '');
    const by = new Map<string, Set<string>>();
    for (const l of links) { const o = /orientation: (\w+)/.exec(l.media)![1]; by.set(key(l), (by.get(key(l)) ?? new Set()).add(o)); }
    for (const [k, v] of by) expect([...v].sort(), k).toEqual(['landscape', 'portrait']);
    // 최근 기기 포함 (iPhone 15/16, SE)
    for (const w of ['393px', '402px', '440px', '375px']) expect(links.some((l) => l.media.includes(`device-width: ${w}`)), w).toBe(true);
  });
  it('이미지 크기가 기기 화면(점 × 배율)과 같고, 배경이 앱 배경색, 가운데 로고가 보임', () => {
    for (const l of links) {
      const f = join(PUB, l.href);
      expect(existsSync(f), l.href).toBe(true);
      const w = Number(/device-width: (\d+)px/.exec(l.media)![1]), h = Number(/device-height: (\d+)px/.exec(l.media)![1]);
      const r = Number(/pixel-ratio: (\d+)/.exec(l.media)![1]);
      const land = l.media.includes('landscape');
      const p = png(f);
      expect([p.width, p.height], l.href).toEqual(land ? [h * r, w * r] : [w * r, h * r]);
      const at = (x: number, y: number) => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 3)];
      // 모서리: #020617 근처 (색 단계를 줄여 ±8)
      for (const [a, b] of at(2, 2).map((v, i) => [v, [2, 6, 23][i]])) expect(Math.abs(a - b), l.href).toBeLessThanOrEqual(8);
      // 가운데 근처에 밝은 로고 픽셀이 있음
      let lit = 0;
      for (let y = Math.floor(p.height * 0.35); y < p.height * 0.65; y += 4) for (let x = Math.floor(p.width * 0.35); x < p.width * 0.65; x += 4) if (p.data[(y * p.width + x) * 4 + 2] > 150) lit++;
      expect(lit, l.href).toBeGreaterThan(50);
    }
  });
  it('전체 크기가 너무 크지 않음 (오프라인 꾸러미·EXE에 들어감)', () => {
    const total = links.reduce((a, l) => a + readFileSync(join(PUB, l.href)).length, 0);
    expect(total).toBeLessThan(3 * 1024 * 1024);
  });
});

describe('서비스 워커 (실제 sw.js를 가짜 브라우저 환경에서 실행)', () => {
  const ORIGIN = 'https://192.168.0.10:8443';
  // 가짜 self/caches/fetch로 sw.js를 실행하고 fetch 처리기를 직접 부름
  function loadSw(online: boolean) {
    const store = new Map<string, Response>();
    const handlers: Record<string, (e: any) => void> = {};
    const cache = { put: async (r: Request, res: Response) => { store.set(r.url, res); }, match: async (r: Request | string) => store.get(typeof r === 'string' ? new URL(r, ORIGIN + '/').href : r.url), addAll: async () => {} };
    const caches = { open: async () => cache, match: async (r: Request | string) => cache.match(r), keys: async () => ['jarvis'], delete: async () => true };
    const fakeFetch = async (r: Request) => { if (!online) throw new TypeError('offline'); return new Response('page:' + new URL(r.url).pathname, { status: 200 }); };
    const self = { addEventListener: (t: string, h: any) => (handlers[t] = h), skipWaiting() {}, clients: { claim: async () => {} } };
    new Function('self', 'caches', 'fetch', 'location', 'Request', 'Response', 'URL', readFileSync(join(PUB, 'sw.js'), 'utf8'))(self, caches, fakeFetch, new URL(ORIGIN + '/'), Request, Response, URL);
    const run = async (url: string, opts: { mode?: string; method?: string } = {}) => {
      let p = null as Promise<Response> | null;
      const req = Object.assign(new Request(url, { method: opts.method ?? 'GET' }), {});
      Object.defineProperty(req, 'mode', { value: opts.mode ?? 'no-cors' });
      handlers.fetch({ request: req, respondWith: (x: Promise<Response>) => (p = x) });
      if (!p) return null;
      const r = await p; await new Promise((ok) => setTimeout(ok, 0)); return r;
    };
    return { store, run };
  }
  it('화면 주소는 ?뒤(질문·연결 코드)를 빼고 하나로 저장', async () => {
    const sw = loadSw(true);
    await sw.run(ORIGIN + '/?ask=%EB%B9%84%EB%B0%80%20%EC%A7%88%EB%AC%B8', { mode: 'navigate' });
    await sw.run(ORIGIN + '/?pair=123456', { mode: 'navigate' });
    await sw.run(ORIGIN + '/assets/app.js?v=1');
    expect([...sw.store.keys()].sort()).toEqual([ORIGIN + '/', ORIGIN + '/assets/app.js']);
  });
  it('API·WebSocket·POST는 가로채지 않음 (항상 PC로)', async () => {
    const sw = loadSw(true);
    expect(await sw.run(ORIGIN + '/api/health')).toBeNull();
    expect(await sw.run(ORIGIN + '/ws?token=x')).toBeNull();
    expect(await sw.run(ORIGIN + '/api/chat', { method: 'POST' })).toBeNull();
    expect(sw.store.size).toBe(0);
  });
  it('PC가 꺼져 있어도 저장된 화면을 열어 연결 안내를 보여 줌', async () => {
    const on = loadSw(true);
    await on.run(ORIGIN + '/', { mode: 'navigate' });
    const off = loadSw(false);
    for (const [k, v] of on.store) off.store.set(k, v);
    const r = await off.run(ORIGIN + '/?ask=x', { mode: 'navigate' });
    expect(await r!.text()).toBe('page:/');
  });
});
