// iPhone 연결 E2E (Chromium iPhone 에뮬레이션): PC 꺼짐 안내 → 자동 재연결, PC↔iPhone 동기화, 연결 해제 즉시 차단
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJarvisServer, type JarvisServer } from '../src/server/server';

const ROOT = resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const ready = existsSync(CHROME) && existsSync(join(ROOT, 'dist', 'renderer', 'index.html'));

describe.skipIf(!ready)('E2E: iPhone 연결 / 재연결 / 동기화 / 해제', () => {
  let dir: string;
  let srv: JarvisServer;
  let port = 0;
  const start = async () => {
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0,
      mobilePortOverride: port, certPortOverride: 0, whisperUrl: 'http://127.0.0.1:1', log: () => {},
    });
    port = srv.mobileInfo.httpsPort;
  };
  const desk = (path: string, init: RequestInit = {}) => fetch(srv.desktopUrl + path, { ...init, headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' } });

  beforeAll(async () => { dir = mkdtempSync(join(tmpdir(), 'jarvis-iphone-')); await start(); });
  afterAll(async () => { await srv?.close().catch(() => {}); rmSync(dir, { recursive: true, force: true }); });

  it('연결 흐름 전체', async () => {
    const { chromium, devices } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    const ctx = await browser.newContext({ ...devices['iPhone 15'], ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    // 화면에 실제로 보이는 홀로그램 캔버스를 캡처해서 밝은 픽셀이 충분한지 확인
    const hologramDrawn = async () => {
      await page.waitForTimeout(800);
      const png = (await page.locator('canvas').first().screenshot()).toString('base64');
      return page.evaluate(async (b64) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + b64;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width; c.height = img.height;
        const g = c.getContext('2d')!;
        g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        let lit = 0;
        // 위쪽 상태 글씨를 빼고 가운데(링과 삼각형 코어) 영역만 검사
        for (let y = Math.floor(c.height * 0.25); y < c.height * 0.85; y += 2)
          for (let x = Math.floor(c.width * 0.2); x < c.width * 0.8; x += 2) { const i = (y * c.width + x) * 4; if (d[i + 2] > 120) lit++; }
        return lit > 300;
      }, png);
    };
    try {
      const base = () => `https://127.0.0.1:${port}`;
      // 1) 등록 전: 등록 안내 화면
      await page.goto(base() + '/');
      await page.getByText('iPhone 등록').waitFor();
      // 2) QR 코드로 등록
      const pair = await (await desk('/api/pair/start', { method: 'POST' })).json();
      await page.goto(`${base()}/?pair=${pair.code}&noguide=1`);
      await page.getByRole('button', { name: '이 iPhone을 자비스에 등록' }).click();
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).waitFor();

      // 3) PC → iPhone 동기화: 발음 사전, 대화 기록
      await desk('/api/dictionary', { method: 'POST', body: JSON.stringify({ heard: '날시', intended: '날씨' }) });
      srv.broadcast({ type: 'history', row: srv.db.addHistory('assistant', '동기화 확인용 답변입니다.', 'desktop') });
      await page.getByText('동기화 확인용 답변입니다.').waitFor({ timeout: 5000 });
      await page.getByRole('button', { name: /발음 사전/ }).click();
      await page.getByRole('cell', { name: '날시' }).waitFor({ timeout: 5000 });
      await page.getByRole('button', { name: '닫기' }).click();

      // 4) iPhone → PC 동기화: 음성 속도 변경
      await page.getByRole('button', { name: /음성·디자인 설정/ }).click();
      await page.getByRole('radio', { name: '높음 (작은 목소리)' }).click();
      await expect.poll(() => srv.db.getSettings().voice.micSensitivity, { timeout: 5000 }).toBe('high');
      await page.getByRole('button', { name: '닫기' }).click();

      if (process.env.SHOT_DIR) await page.locator('canvas').first().screenshot({ path: process.env.SHOT_DIR + '/before.png' });
      expect(await hologramDrawn()).toBe(true); // 기준: 끊기기 전에는 그려짐
      // 5) PC 꺼짐 → 연결 불가 안내
      await srv.close();
      await page.getByText('PC 자비스 서버에 연결할 수 없습니다').waitFor({ timeout: 20000 });
      // 6) PC 다시 켜짐 → 자동 재연결 (같은 데이터 폴더 = 기기 등록 유지)
      await start();
      await page.getByText('PC 자비스 서버에 연결할 수 없습니다').waitFor({ state: 'hidden', timeout: 30000 });
      // 재연결 후 홀로그램 캔버스가 실제로 그려지는지 (빈 캔버스 아님)
      if (process.env.SHOT_DIR) await page.locator('canvas').first().screenshot({ path: process.env.SHOT_DIR + '/after.png' });
      expect(await hologramDrawn()).toBe(true);

      // 7) PC에서 연결 해제 → 즉시 차단, 등록 화면으로
      const devs = await (await desk('/api/devices')).json();
      expect(devs).toHaveLength(1);
      await desk('/api/devices/' + devs[0].id, { method: 'DELETE' });
      await page.getByText('iPhone 등록').waitFor({ timeout: 10000 });
      expect(await page.evaluate(() => localStorage.getItem('jarvis-token'))).toBeNull();
    } finally {
      await page.screenshot({ path: join(dir, 'last.png') }).catch(() => {});
      await browser.close();
    }
  }, 120000);
});
