// 절전·잠금 해제 후 화면 쪽 복구 E2E: 오른쪽 아래 자비스(overlay)에 'resume' 명령 → 마이크를 껐다 다시 켜고 /api/resume 호출
// (Electron은 powerMonitor 'resume'·'unlock-screen'에서 같은 명령을 보냄 → scripts/check-smoke.mjs에서 확인)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJarvisServer, type JarvisServer } from '../src/server/server';

const ROOT = resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const ready = existsSync(CHROME) && existsSync(join(ROOT, 'dist', 'renderer', 'overlay.html'));

describe.skipIf(!ready)('E2E: 절전 해제 후 화면 쪽 복구', () => {
  let srv: JarvisServer;
  let whisper: http.Server;
  let dir: string;
  const savedEnv = { bin: process.env.WHISPER_SERVER_BIN, model: process.env.WHISPER_MODEL };
  beforeAll(async () => {
    delete process.env.WHISPER_SERVER_BIN; delete process.env.WHISPER_MODEL;
    dir = mkdtempSync(join(tmpdir(), 'jarvis-e2e-resume-'));
    whisper = http.createServer((req, res) => { req.resume(); req.on('end', () => res.end(req.url === '/inference' ? JSON.stringify({ text: '' }) : 'ok')); });
    await new Promise<void>((r) => whisper.listen(0, '127.0.0.1', () => r()));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
      whisperUrl: `http://127.0.0.1:${(whisper.address() as any).port}`, log: () => {}, updateSchedule: false,
    });
    srv.db.updateSection('voice', { ttsEngine: 'browser' });
  });
  afterAll(async () => {
    await srv?.close(); whisper?.close(); rmSync(dir, { recursive: true, force: true });
    if (savedEnv.bin) process.env.WHISPER_SERVER_BIN = savedEnv.bin;
    if (savedEnv.model) process.env.WHISPER_MODEL = savedEnv.model;
  });

  it("'resume' 명령: 켜져 있던 마이크는 다시 열고, 꺼져 있던 마이크는 그대로 두고, 둘 다 서버 엔진을 확인", async () => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
    try {
      const page = await (await browser.newContext()).newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      // 마이크를 몇 번 열었는지, 지금 열린 마이크가 살아 있는지 기록
      await page.addInitScript(() => {
        const w = window as any;
        w.__streams = [];
        const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (c) => { const s = await orig(c); w.__streams.push(s); return s; };
      });
      let resumes = 0;
      page.on('request', (r) => { if (r.url().endsWith('/api/resume') && r.method() === 'POST') resumes++; });
      const mic = () => page.evaluate(() => (window as any).__streams.map((s: MediaStream) => s.getAudioTracks()[0]?.readyState));
      const command = (cmd: string) => fetch(srv.desktopUrl + '/api/command', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' }, body: JSON.stringify({ cmd }) });

      await page.goto(`${srv.desktopUrl}/overlay.html?noguide=1#token=${srv.desktopToken}`);
      await expect.poll(mic, { timeout: 15000 }).toEqual(['live']);
      await expect.poll(() => page.locator('#state').textContent(), { timeout: 10000 }).toMatch(/대기 중/);

      // 1) 마이크가 켜져 있을 때: 껐다가 새로 열고(이전 마이크는 끝남), 서버 엔진 확인
      await command('resume');
      await expect.poll(mic, { timeout: 10000 }).toEqual(['ended', 'live']);
      await expect.poll(() => resumes).toBe(1);
      await expect.poll(() => page.locator('#state').textContent(), { timeout: 10000 }).toMatch(/대기 중/);

      // 2) 사용자가 마이크를 꺼 둔 경우: 절전 해제로 마음대로 켜지 않음
      await command('mic-off');
      await expect.poll(mic).toEqual(['ended', 'ended']);
      await command('resume');
      await expect.poll(() => resumes).toBe(2);
      await page.waitForTimeout(500);
      expect(await mic()).toEqual(['ended', 'ended']);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 60000);
});
