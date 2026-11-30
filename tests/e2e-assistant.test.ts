// 비서 기능 E2E: 실제 대화 엔진에 인식된 문장을 넣어 날짜/시간, 메모, 타이머 알림, 확인 후 프로그램 열기를 검증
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

describe.skipIf(!ready)('E2E: 비서 기능 (AI 없이 즉시 처리)', () => {
  let srv: JarvisServer;
  let ollama: http.Server;
  let dir: string;
  const chats: string[] = [];
  const launched: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-assist-'));
    ollama = http.createServer((req, res) => {
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] }));
      let b = ''; req.on('data', (c) => (b += c));
      req.on('end', () => { chats.push(JSON.parse(b).messages.at(-1).content); res.end(JSON.stringify({ message: { content: 'AI 답변' }, done: true }) + '\n'); });
    });
    await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', () => r()));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
      whisperUrl: 'http://127.0.0.1:1', log: () => {}, appLauncher: (cmd) => { launched.push(cmd); },
    });
    srv.db.updateSection('ai', { ollamaUrl: `http://127.0.0.1:${(ollama.address() as any).port}` });
    srv.db.updateSection('voice', { ttsEngine: 'browser' });
    writeFileSync(join(dir, 'silence.wav'), encodeWav({ sampleRate: 48000, samples: new Float32Array(48000 * 5) }));
  });
  afterAll(async () => { await srv?.close(); ollama?.close(); rmSync(dir, { recursive: true, force: true }); });

  const launch = async () => {
    const { chromium, devices } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, 'silence.wav')}`, '--autoplay-policy=no-user-gesture-required'] });
    return { browser, ctx: await browser.newContext({ ...devices['iPhone 15'], ignoreHTTPSErrors: true }) };
  };

  it('iPhone: 시간 질문, 메모, 타이머 알림, PC 전용 기능 안내', async () => {
    const { browser, ctx } = await launch();
    const page = await ctx.newPage();
    try {
      const pair = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken } })).json();
      // 등록 링크에 debug=1을 붙여 등록이 끝날 때까지 같은 페이지에서 기다린다 (등록 직후 다른 주소로 이동하면 토큰 저장 전에 떠날 수 있음)
      await page.goto(`https://127.0.0.1:${srv.mobileInfo.httpsPort}/?pair=${pair.code}&debug=1&noguide=1`);
      await page.getByRole('button', { name: '이 iPhone을 자비스에 등록' }).click();
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).click();
      await page.waitForFunction(() => (window as any).__jarvis?.settings?.voice?.ttsEngine === 'browser');
      const say = (t: string) => page.evaluate((x) => (window as any).__jarvis.handleUtterance(x), t);

      await say('지금 몇 시야');
      await page.getByText(/^지금은 오[전후] \d+시/).waitFor({ timeout: 5000 });
      await say('오늘 무슨 요일이야');
      await page.getByText(/^오늘은 .요일입니다\.$/).waitFor({ timeout: 5000 });

      await say('우유 사기 메모해줘');
      await expect.poll(() => srv.db.listMemos().map((m) => m.text)).toEqual(['우유 사기']);
      await say('메모 읽어줘');
      await page.getByText('메모가 1개 있습니다. 1번, 우유 사기.').waitFor({ timeout: 5000 });
      await say('메모 다 지워줘');
      await page.getByText('메모 1개를 모두 지울까요?').waitFor({ timeout: 5000 });
      await say('응');
      await expect.poll(() => srv.db.listMemos().length).toBe(0);

      await say('3초 뒤에 물 마시기 알려줘');
      await page.getByText('3초 뒤에 "물 마시기" 알림을 드리겠습니다.').waitFor({ timeout: 5000 });
      // 알림 시각이 되면 iPhone 화면에 알림 + 음성
      await page.getByText('알림입니다. 물 마시기').waitFor({ timeout: 10000 });

      await say('메모장 열어줘');
      await page.getByText('프로그램 열기는 PC에서 말씀해 주세요.').waitFor({ timeout: 5000 });
      expect(launched).toEqual([]);
      // 여기까지 AI(Ollama)는 한 번도 호출되지 않음
      expect(chats).toEqual([]);
      await say('양자역학을 쉽게 설명해줘');
      await expect.poll(() => chats).toEqual(['양자역학을 쉽게 설명해줘']);
    } finally { await browser.close(); }
  }, 90000);

  it('PC: "메모장 열어줘" → 확인 질문 → "응"이면 열기, "아니"면 취소', async () => {
    const { browser, ctx } = await launch();
    // PC 화면처럼: 데스크톱 토큰 + 데스크톱 브리지
    await ctx.addInitScript(({ token }) => {
      localStorage.setItem('jarvis-token', token);
      (window as any).jarvisDesktop = { token, isDesktop: true, send() {}, invoke: async () => null, on: () => () => {} };
    }, { token: srv.desktopToken });
    const page = await ctx.newPage();
    try {
      await page.goto(`${srv.desktopUrl}/index.html?debug=1&noguide=1`);
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).click();
      await page.waitForFunction(() => (window as any).__jarvis?.settings?.voice?.ttsEngine === 'browser');
      const say = (t: string) => page.evaluate((x) => (window as any).__jarvis.handleUtterance(x), t);
      launched.length = 0;
      await say('계산기 켜줘');
      await page.getByText('계산기를 열까요?').waitFor({ timeout: 5000 });
      expect(launched).toEqual([]); // 확인 전에는 열지 않음
      await say('아니');
      await page.getByText('알겠습니다. 취소했습니다.').waitFor({ timeout: 5000 });
      expect(launched).toEqual([]);
      await say('메모장 열어줘');
      await page.getByText('메모장을 열까요?').waitFor({ timeout: 5000 });
      await say('응');
      await page.getByText('메모장을 열었습니다.').waitFor({ timeout: 5000 });
      expect(launched).toEqual(['notepad.exe']);
    } finally { await browser.close(); }
  }, 60000);
});
