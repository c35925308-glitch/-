// "잠시만요": 첫 문장이 늦을 때만 먼저 말하고, 설정을 끄면 말하지 않음
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { encodeWav } from '../src/shared/wav';

const ROOT = resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const ready = existsSync(CHROME) && existsSync(join(ROOT, 'dist', 'renderer', 'index.html'));

describe.skipIf(!ready)('E2E: 답이 늦으면 "잠시만요"', () => {
  let srv: JarvisServer;
  let ollama: http.Server;
  let dir: string;
  let delay = 1500;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-e2e-wait-'));
    ollama = http.createServer((req, res) => {
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] }));
      req.resume();
      req.on('end', () => { res.writeHead(200, { 'content-type': 'application/x-ndjson' }); setTimeout(() => res.end(JSON.stringify({ message: { content: '오늘은 맑습니다.' }, done: false }) + '\n' + JSON.stringify({ message: { content: '' }, done: true }) + '\n'), delay); });
    });
    await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', () => r()));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
      whisperUrl: 'http://127.0.0.1:1', log: () => {},
    });
    srv.db.updateSection('ai', { ollamaUrl: `http://127.0.0.1:${(ollama.address() as any).port}`, waitPhraseMs: 500 });
    srv.db.updateSection('voice', { ttsEngine: 'browser' });
    writeFileSync(join(dir, 'silence.wav'), encodeWav({ sampleRate: 48000, samples: new Float32Array(48000 * 5) }));
  });
  afterAll(async () => { await srv?.close(); ollama?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('늦으면 답보다 먼저 "네, 잠시만요." / 빠르면 말하지 않음 / 끄면 말하지 않음', async () => {
    const { chromium, devices } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, 'silence.wav')}`] });
    const page = await (await browser.newContext({ ...devices['iPhone 15'], ignoreHTTPSErrors: true })).newPage();
    try {
      const pair = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken } })).json();
      await page.goto(`https://127.0.0.1:${srv.mobileInfo.httpsPort}/?pair=${pair.code}&debug=1&noguide=1`);
      await page.getByRole('button', { name: '이 iPhone을 자비스에 등록' }).click();
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).click();
      await page.waitForFunction(() => (window as any).__jarvis?.settings?.ai?.waitPhraseMs === 500);
      const askAndTrace = () => page.evaluate(async () => {
        const w = window as any; const ev: string[] = [];
        const off1 = w.__jarvis.on('wait-phrase', (t: string) => ev.push('wait:' + t));
        const off2 = w.__jarvis.on('reply-sentence', (t: string) => ev.push('reply:' + t));
        await w.__jarvis.ask('점심 메뉴 추천해 줘');
        off1?.(); off2?.();
        return ev;
      });
      delay = 1500;
      expect(await askAndTrace()).toEqual(['wait:네, 잠시만요.', 'reply:오늘은 맑습니다.']);
      delay = 50;
      expect(await askAndTrace()).toEqual(['reply:오늘은 맑습니다.']);
      srv.db.updateSection('ai', { waitPhraseMs: 0 });
      await page.evaluate(() => (window as any).__jarvis.applySettings({ ...(window as any).__jarvis.settings, ai: { ...(window as any).__jarvis.settings.ai, waitPhraseMs: 0 } }));
      delay = 1500;
      expect(await askAndTrace()).toEqual(['reply:오늘은 맑습니다.']);
    } finally {
      await browser.close();
    }
  }, 120000);
});
