// iPhone 편의 E2E (Chromium iPhone 15 에뮬레이션): 주소로 받은 질문(보내기를 눌러야 전송), 단축어 안내,
// 끊긴 이유(자비스 꺼짐 / Wi-Fi 꺼짐 / PC에 닿지 않음 / 등록 해제), 화면이 꺼졌다 켜졌을 때 마이크 다시 켜기, 가로 화면, 시작 화면
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJarvisServer, type JarvisServer } from '../src/server/server';

const ROOT = resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const ready = existsSync(CHROME) && existsSync(join(ROOT, 'dist', 'renderer', 'index.html')) && existsSync(join(ROOT, 'dist', 'renderer', 'icons', 'splash'));

describe.skipIf(!ready)('E2E: iPhone 편의', () => {
  let dir: string;
  let srv: JarvisServer;
  let ai: http.Server;
  let port = 0;
  const chats: string[] = [];
  const start = async () => {
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0,
      mobilePortOverride: port, certPortOverride: 0, whisperUrl: 'http://127.0.0.1:1', log: () => {}, updateSchedule: false,
    });
    port = srv.mobileInfo.httpsPort;
    srv.db.updateSection('ai', { ollamaUrl: `http://127.0.0.1:${(ai.address() as any).port}` });
    srv.db.updateSection('voice', { ttsEngine: 'browser' });
  };
  const desk = (path: string, init: RequestInit = {}) => fetch(srv.desktopUrl + path, { ...init, headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' } });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-iphone2-'));
    // 가짜 AI: 받은 질문을 기록하고 짧게 답함
    ai = http.createServer((req, res) => {
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] }));
      let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
        try { const m = JSON.parse(b).messages; chats.push(m[m.length - 1].content); } catch { /* */ }
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        res.end(JSON.stringify({ message: { content: '네, 알려 드릴게요.' }, done: false }) + '\n' + JSON.stringify({ message: { content: '' }, done: true }) + '\n');
      });
    });
    await new Promise<void>((r) => ai.listen(0, '127.0.0.1', () => r()));
    await start();
  });
  afterAll(async () => { await srv?.close().catch(() => {}); ai?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('질문 링크, 단축어, 끊긴 이유, 다시 켜짐, 가로 화면, 등록 해제', async () => {
    const { chromium, devices } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    const ctx = await browser.newContext({ ...devices['iPhone 15'], ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const base = () => `https://127.0.0.1:${port}`;
    const downTitle = page.locator('.down-reason');
    try {
      // 등록
      const pair = await (await desk('/api/pair/start', { method: 'POST' })).json();
      await page.goto(`${base()}/?pair=${pair.code}&noguide=1`);
      await page.getByRole('button', { name: '이 iPhone을 자비스에 등록' }).click();
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).waitFor();

      // 1) 주소로 받은 질문: 채워지기만 하고 자동으로 보내지 않음, 주소에서는 바로 지움
      await page.goto(`${base()}/?ask=${encodeURIComponent('  점심 메뉴\n추천해 줘 ')}&noguide=1&debug=1`);
      const askBox = page.getByRole('region', { name: '단축어로 받은 질문' });
      await expect.poll(() => askBox.getByLabel('보낼 질문').inputValue()).toBe('점심 메뉴 추천해 줘');
      expect(new URL(page.url()).searchParams.has('ask')).toBe(false);
      await page.waitForTimeout(2500);
      expect(chats).toEqual([]);
      expect(srv.db.historyCount()).toBe(0);
      // 새로 고침해도 질문이 다시 나오지 않음 (서비스 워커 캐시는 tests/pwa.test.ts에서 확인)
      await page.reload();
      await page.waitForTimeout(1000);
      expect(await page.getByRole('region', { name: '단축어로 받은 질문' }).count()).toBe(0); // 새로 고침해도 다시 나오지 않음
      // 고쳐서 "보내기"를 눌러야 전송
      await page.goto(`${base()}/?ask=${encodeURIComponent('점심 메뉴 추천해 줘')}&noguide=1&debug=1`);
      await askBox.getByLabel('보낼 질문').fill('저녁 메뉴 추천해 줘');
      await askBox.getByRole('button', { name: '보내기' }).click();
      await expect.poll(() => chats, { timeout: 10000 }).toEqual(['저녁 메뉴 추천해 줘']);
      expect(await askBox.count()).toBe(0);

      // 2) 단축어 안내: 이 iPhone이 쓰는 주소
      await page.getByRole('button', { name: '📲 단축어로 부르기' }).click();
      const sc = page.getByRole('dialog', { name: '단축어로 부르기' });
      await sc.getByText(`${base()}/?listen=1`).waitFor();
      await sc.getByText(/보내기.*눌러야 전송/).waitFor();
      await sc.getByRole('button', { name: '닫기' }).click();

      // 3) 화면이 꺼졌다 켜지면 마이크를 끄고 다시 켬 (iOS 정책)
      expect(await page.evaluate(() => (window as any).__jarvis.audio.micOn)).toBe(true);
      const setHidden = (h: boolean) => page.evaluate((hidden) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden }); document.dispatchEvent(new Event('visibilitychange')); }, h);
      await setHidden(true);
      expect(await page.evaluate(() => (window as any).__jarvis.audio.micOn)).toBe(false);
      await setHidden(false);
      await expect.poll(() => page.evaluate(() => (window as any).__jarvis.audio.micOn), { timeout: 5000 }).toBe(true);

      // 4) 끊긴 이유
      // 4-1) PC 자비스가 꺼짐 (바로 거절)
      await srv.close();
      await page.getByText('PC 자비스 서버에 연결할 수 없습니다').waitFor({ timeout: 20000 });
      await expect.poll(() => downTitle.textContent()).toBe('PC는 찾았지만 자비스가 꺼져 있습니다');
      await page.getByText(/자동으로 다시 시도하는 중/).waitFor();
      // 4-2) Wi-Fi 꺼짐
      await ctx.setOffline(true);
      await expect.poll(() => downTitle.textContent(), { timeout: 20000 }).toBe('iPhone이 Wi-Fi에 연결되어 있지 않습니다');
      // 4-3) PC에 닿지 않음 (응답 없이 오래 걸림: PC 꺼짐·절전·다른 Wi-Fi)
      await page.route('**/api/health', async (route) => { await new Promise((r) => setTimeout(r, 3000)); await route.abort('timedout').catch(() => {}); });
      await ctx.setOffline(false);
      await expect.poll(() => downTitle.textContent(), { timeout: 30000 }).toBe('PC에 닿지 않습니다');
      await page.getByText(/같은 Wi-Fi에 있는지/).waitFor();
      if (process.env.SHOT_DIR) await page.screenshot({ path: process.env.SHOT_DIR + '/iphone-down.png' });
      // 4-4) PC가 돌아오면 "지금 다시 연결"로 바로 연결
      await page.unroute('**/api/health');
      await start();
      await page.getByRole('button', { name: '🔄 지금 다시 연결' }).click();
      await page.getByText('PC 자비스 서버에 연결할 수 없습니다').waitFor({ state: 'hidden', timeout: 10000 });

      // 5) 가로 화면: 홀로그램은 왼쪽, 버튼은 오른쪽, 옆으로 넘치지 않음
      await page.setViewportSize({ width: 852, height: 393 });
      await page.waitForTimeout(300);
      const holo = (await page.locator('.holo-pane').boundingBox())!;
      const btn = (await page.getByRole('button', { name: '📲 단축어로 부르기' }).boundingBox())!;
      expect(holo.x + holo.width).toBeLessThanOrEqual(btn.x);
      expect(holo.height).toBeLessThanOrEqual(393);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      if (process.env.SHOT_DIR) await page.screenshot({ path: process.env.SHOT_DIR + '/iphone-landscape.png' });
      await page.setViewportSize({ width: 393, height: 852 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      // 6) 시작 화면 이미지가 실제로 제공됨 (iPhone 15 세로)
      const sp = await page.evaluate(async () => { const l = [...document.querySelectorAll('link[rel="apple-touch-startup-image"]')].find((x) => (x as HTMLLinkElement).media.includes('393px') && (x as HTMLLinkElement).media.includes('portrait')) as HTMLLinkElement; const r = await fetch(l.href); return { status: r.status, type: r.headers.get('content-type') }; });
      expect(sp).toEqual({ status: 200, type: 'image/png' });

      // 7) PC에서 등록 해제 → 큰 글씨로 이유를 알려 주고 등록 화면
      const devs = await (await desk('/api/devices')).json();
      await desk('/api/devices/' + devs[0].id, { method: 'DELETE' });
      await page.getByText('이 iPhone의 등록이 해제되었습니다').waitFor({ timeout: 10000 });
      await page.getByText('iPhone 등록').waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.screenshot({ path: join(dir, 'last.png') }).catch(() => {});
      await browser.close();
    }
  }, 180000);
});
