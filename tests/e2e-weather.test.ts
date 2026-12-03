// 날씨 E2E: 꺼져 있을 때 말로 물으면 "꺼져 있습니다", 제어판에서 안내를 보고 동의해야 켜짐(취소하면 그대로), 켜면 실제 자료로 답함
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

describe.skipIf(!ready)('E2E: 날씨', () => {
  let srv: JarvisServer;
  let weather: http.Server;
  let dir: string;
  let hits = 0;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-e2e-weather-'));
    weather = http.createServer((req, res) => {
      hits++;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ current: { temperature_2m: 21, apparent_temperature: 21, weather_code: 2 }, daily: { time: ['a', 'b', 'c'], weather_code: [2, 63, 0], temperature_2m_max: [24, 19, 22], temperature_2m_min: [15, 13, 12], precipitation_probability_max: [0, 80, 5] } }));
    });
    await new Promise<void>((r) => weather.listen(0, '127.0.0.1', () => r()));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
      whisperUrl: 'http://127.0.0.1:1', log: () => {}, updateSchedule: false, weatherApiBase: `http://127.0.0.1:${(weather.address() as any).port}`,
    });
    srv.db.updateSection('voice', { ttsEngine: 'browser' });
    writeFileSync(join(dir, 'silence.wav'), encodeWav({ sampleRate: 48000, samples: new Float32Array(48000 * 3) }));
  });
  afterAll(async () => { await srv?.close(); weather?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('꺼짐 → 동의 화면(취소/동의) → 켜면 실제 날씨로 답함', async () => {
    const { chromium, devices } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, 'silence.wav')}`, '--autoplay-policy=no-user-gesture-required'] });
    try {
      // iPhone: 꺼져 있으면 지어내지 않고 꺼져 있다고 (Ollama가 없어도 바로 답함)
      const ip = await (await browser.newContext({ ...devices['iPhone 15'], ignoreHTTPSErrors: true })).newPage();
      const pair = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken } })).json();
      await ip.goto(`https://127.0.0.1:${srv.mobileInfo.httpsPort}/?pair=${pair.code}&debug=1&noguide=1`);
      await ip.getByRole('button', { name: '이 iPhone을 자비스에 등록' }).click();
      await ip.getByRole('button', { name: /탭하여 자비스 시작/ }).click();
      await ip.waitForFunction(() => (window as any).__jarvis?.settings?.voice?.ttsEngine === 'browser');
      const say = (t: string) => ip.evaluate((x) => (window as any).__jarvis.handleUtterance(x), t);
      await say('오늘 날씨 어때');
      await ip.getByText('날씨 기능이 꺼져 있습니다. 제어판에서 켤 수 있습니다.').first().waitFor({ timeout: 10000 });
      expect(hits).toBe(0);

      // PC 제어판: 켜기 → 안내 → 취소하면 그대로 꺼짐
      const pc = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
      await pc.goto(`${srv.desktopUrl}/panel.html#token=${srv.desktopToken}`);
      await pc.getByLabel('지역').selectOption('gwangju');
      await pc.getByRole('button', { name: '날씨 켜기' }).click();
      const dlg = pc.getByRole('dialog', { name: '날씨 켜기' });
      await dlg.getByText(/위도·경도\(소수 둘째 자리\)를 날씨 서비스 Open-Meteo/).waitFor();
      await dlg.getByText(/음성, 대화 내용, 기기 정보는 보내지 않습니다/).waitFor();
      await dlg.getByText('광주').waitFor();
      await dlg.getByRole('button', { name: '취소' }).click();
      expect((await (await fetch(srv.desktopUrl + '/api/weather/settings', { headers: { 'x-jarvis-token': srv.desktopToken } })).json()).enabled).toBe(false);
      expect(hits).toBe(0);
      // 동의하고 켜기
      await pc.getByRole('button', { name: '날씨 켜기' }).click();
      await dlg.getByRole('button', { name: '동의하고 켜기' }).click();
      await pc.getByText('켜짐 · 광주').waitFor();
      await pc.getByRole('button', { name: '지금 날씨 보기' }).click();
      await pc.getByText('광주는 지금 구름 조금, 기온 21도입니다. 오늘은 구름 조금, 최고 24도, 최저 15도, 비 올 확률 0%입니다.').waitFor();

      // iPhone: 이제 실제 자료로 (30분 안이라 다시 보내지 않음)
      await say('내일 비 와?');
      await ip.getByText('내일 광주에 비 올 확률은 80%입니다. 우산을 챙기세요.').first().waitFor({ timeout: 10000 });
      expect(hits).toBe(1);
    } finally {
      await browser.close();
    }
  }, 90000);
});
