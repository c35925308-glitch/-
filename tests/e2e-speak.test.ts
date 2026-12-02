// 긴 안내 말하기: 문장마다 음성을 만들어 첫 문장부터 바로 말하고, 말하는 동안 다음 문장을 미리 만든다
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { encodeWav } from '../src/shared/wav';

const ROOT = resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const hasEspeak = (() => { try { execFileSync('espeak-ng', ['--version']); return true; } catch { return false; } })();
const ready = existsSync(CHROME) && existsSync(join(ROOT, 'dist', 'renderer', 'index.html')) && hasEspeak && process.platform !== 'win32';

describe.skipIf(!ready)('E2E: 긴 안내 말하기', () => {
  let srv: JarvisServer;
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-e2e-speak-'));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
      whisperUrl: 'http://127.0.0.1:1', log: () => {},
    });
    srv.db.updateSection('voice', { ttsEngine: 'espeak', pitchMethod: 'psola' });
    writeFileSync(join(dir, 'silence.wav'), encodeWav({ sampleRate: 48000, samples: new Float32Array(48000 * 5) }));
  });
  afterAll(async () => { await srv?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('문장마다 음성을 요청하고, 마지막 문장을 만들기 전에 첫 문장을 말하기 시작 (자막은 전체 문장 그대로)', async () => {
    const { chromium, devices } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, 'silence.wav')}`, '--autoplay-policy=no-user-gesture-required'] });
    const ctx = await browser.newContext({ ...devices['iPhone 15'], ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    const events: string[] = [];
    page.on('request', (r) => { if (r.url().endsWith('/api/tts')) events.push('tts:' + JSON.parse(r.postData() ?? '{}').text); });
    try {
      const pair = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken } })).json();
      await page.goto(`https://127.0.0.1:${srv.mobileInfo.httpsPort}/?pair=${pair.code}&debug=1&noguide=1`);
      await page.getByRole('button', { name: '이 iPhone을 자비스에 등록' }).click();
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).click();
      await page.waitForFunction(() => (window as any).__jarvis?.settings?.voice?.pitchMethod === 'psola');
      await page.exposeFunction('__mark', (m: string) => events.push(m));
      await page.evaluate(() => { const w = window as any; w.__jarvis.on('speaking', (t: string) => w.__mark('speak:' + t)); });
      events.length = 0;
      const text = '오늘 일정을 알려 드리겠습니다. 오전 열 시에 팀 회의가 있습니다. 오후 세 시에는 병원 예약이 있습니다. 저녁에는 비가 오니 우산을 챙기세요.';
      await page.evaluate((t) => (window as any).__jarvis.speak(t), text);
      const tts = events.filter((e) => e.startsWith('tts:'));
      expect(tts).toEqual(['tts:오늘 일정을 알려 드리겠습니다.', 'tts:오전 열 시에 팀 회의가 있습니다.', 'tts:오후 세 시에는 병원 예약이 있습니다.', 'tts:저녁에는 비가 오니 우산을 챙기세요.']);
      // 첫 문장을 말하기 시작한 시점에는 아직 마지막 문장을 요청하지 않음 (한 번에 전부 만들지 않음)
      const firstSpeak = events.indexOf('speak:' + text); // 화면에는 처음부터 전체 문장
      const lastTts = events.indexOf('tts:저녁에는 비가 오니 우산을 챙기세요.');
      expect(firstSpeak).toBeGreaterThanOrEqual(0);
      expect(firstSpeak).toBeLessThan(lastTts);
      expect(events.filter((e) => e.startsWith('speak:'))).toEqual(['speak:' + text]);
    } finally {
      await browser.close();
    }
  }, 120000);
});
