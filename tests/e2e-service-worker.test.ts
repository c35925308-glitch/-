// 서비스 워커를 실제 Chromium에서 확인: ?ask=·?pair= 주소가 캐시에 남지 않음, PC가 꺼져도 저장된 화면이 열려 연결 안내를 보여 줌
// iPhone 서버는 자체 서명 인증서라 Chromium이 서비스 워커를 막는다 → 같은 화면을 보안 출처로 인정되는 http://127.0.0.1(PC 서버)에서 연다
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJarvisServer, type JarvisServer } from '../src/server/server';

const ROOT = resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const ready = existsSync(CHROME) && existsSync(join(ROOT, 'dist', 'renderer', 'index.html')) && existsSync(join(ROOT, 'dist', 'renderer', 'sw.js'));

describe.skipIf(!ready)('E2E: 서비스 워커 (실제 브라우저)', () => {
  let srv: JarvisServer;
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-e2e-sw-'));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
      whisperUrl: 'http://127.0.0.1:1', log: () => {}, updateSchedule: false,
    });
  });
  afterAll(async () => { await srv?.close().catch(() => {}); rmSync(dir, { recursive: true, force: true }); });

  it('질문·연결 코드가 캐시에 남지 않고, PC가 꺼져도 화면이 열림', async () => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME });
    try {
      const page = await (await browser.newContext()).newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const base = srv.desktopUrl;
      // 등록된 기기처럼 토큰을 넣어 둠 (이 시험 서버는 iPhone 서버를 끄고 열었으므로 DB에 직접 등록)
      const token = randomBytes(32).toString('hex');
      srv.db.addDevice('test-iphone', '시험 iPhone', createHash('sha256').update(token).digest('hex'));

      // 1) 첫 방문: 서비스 워커 등록·활성화
      await page.goto(`${base}/index.html?noguide=1`);
      await page.evaluate((t) => localStorage.setItem('jarvis-token', t), token);
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      await page.reload();
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 10000 }).toBe(true);
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).waitFor();

      // 2) 질문·연결 코드가 붙은 주소로 들어와도 캐시에는 ? 뒤가 없는 주소만
      await page.goto(`${base}/index.html?ask=${encodeURIComponent('비밀 질문입니다')}&noguide=1`);
      await page.getByRole('region', { name: '단축어로 받은 질문' }).waitFor();
      await page.goto(`${base}/index.html?pair=123456`);
      await page.getByText('iPhone 등록').waitFor();
      await page.waitForTimeout(500); // 캐시 저장은 응답 뒤에 비동기로 일어남
      const cached = await page.evaluate(async () => { const out: string[] = []; for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) out.push(r.url); return out; });
      expect(cached.length).toBeGreaterThan(2);
      expect(cached.filter((u) => u.includes('?'))).toEqual([]);
      expect(cached.some((u) => /비밀|ask=|pair=/.test(decodeURIComponent(u)))).toBe(false);

      // 3) PC(서버)가 꺼짐 → 저장된 화면이 열리고 "연결할 수 없습니다"와 이유를 보여 줌
      await srv.close();
      await page.goto(`${base}/index.html?noguide=1`);
      await page.getByText('PC 자비스 서버에 연결할 수 없습니다').waitFor({ timeout: 20000 });
      await page.getByText('PC는 찾았지만 자비스가 꺼져 있습니다').waitFor();
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 90000);
});
