// 개인 기억 E2E: 실제 대화 엔진에 인식된 문장을 넣어 음성 명령과 "기억해 둘까요?" 흐름을 검증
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

describe.skipIf(!ready)('E2E: 개인 기억', () => {
  let srv: JarvisServer;
  let ollama: http.Server;
  let dir: string;
  const sys: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-e2e-mem-'));
    ollama = http.createServer((req, res) => {
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] }));
      let b = ''; req.on('data', (c) => (b += c));
      req.on('end', () => { sys.push(JSON.parse(b).messages[0].content); res.end(JSON.stringify({ message: { content: '잘 다녀오세요.' }, done: true }) + '\n'); });
    });
    await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', () => r()));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
      whisperUrl: 'http://127.0.0.1:1', log: () => {},
    });
    srv.db.updateSection('ai', { ollamaUrl: `http://127.0.0.1:${(ollama.address() as any).port}` });
    srv.db.updateSection('voice', { ttsEngine: 'browser' });
    writeFileSync(join(dir, 'silence.wav'), encodeWav({ sampleRate: 48000, samples: new Float32Array(48000 * 5) }));
  });
  afterAll(async () => { await srv?.close(); ollama?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('음성으로 기억 저장·조회·삭제, 대화 속 자기 이야기는 물어본 뒤에만 저장', async () => {
    const { chromium, devices } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, 'silence.wav')}`] });
    const ctx = await browser.newContext({ ...devices['iPhone 15'], ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    const logs: string[] = [];
    page.on('console', (m) => logs.push(m.type() + ': ' + m.text()));
    page.on('pageerror', (e) => logs.push('pageerror: ' + e.message));
    try {
      const pair = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken } })).json();
      // 등록 링크에 debug=1을 붙여 등록이 끝날 때까지 같은 페이지에서 기다린다 (등록 직후 다른 주소로 이동하면 토큰 저장 전에 떠날 수 있음)
      await page.goto(`https://127.0.0.1:${srv.mobileInfo.httpsPort}/?pair=${pair.code}&debug=1&noguide=1`);
      await page.getByRole('button', { name: '이 iPhone을 자비스에 등록' }).click();
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).click();
      await page.waitForFunction(() => (window as any).__jarvis?.settings?.voice?.ttsEngine === 'browser');
      const say = (t: string) => page.evaluate((x) => (window as any).__jarvis.handleUtterance(x), t);
      const texts = () => srv.db.listMemories().map((m) => m.text);

      // 1) 명령으로 저장 → AI가 알게 됨
      await say('내 이름은 동준이라고 기억해');
      await page.getByText('알겠습니다. 기억해 두겠습니다. 내 이름은 동준').waitFor({ timeout: 5000 });
      expect(texts()).toEqual(['내 이름은 동준']);
      await say('오늘 기분이 어때');
      expect(sys.at(-1)).toContain('- 사용자의 이름은 동준');

      // 2) 대화 속 자기 이야기: 답변 후 물어보고, "아니"면 저장 안 함
      await say('나 내일 병원 가');
      await page.getByText('방금 말씀하신 내용을 기억해 둘까요?').waitFor({ timeout: 5000 });
      await say('아니');
      await page.getByText('알겠습니다. 취소했습니다.').waitFor({ timeout: 5000 });
      expect(texts()).toEqual(['내 이름은 동준']);
      // "응"이면 저장 (중요도 1)
      await say('나 모레 치과 예약 있어');
      await page.getByText('방금 말씀하신 내용을 기억해 둘까요?').waitFor({ timeout: 5000 });
      await say('응');
      await page.getByText('기억해 두겠습니다.').first().waitFor({ timeout: 5000 });
      expect(srv.db.listMemories().map((m) => [m.text, m.importance])).toEqual([['내 이름은 동준', 2], ['나 모레 치과 예약 있어', 1]]);

      // 3) 조회와 삭제 (확인 후)
      await say('내 기억 알려줘');
      await page.getByText(/^2가지를 기억하고 있습니다\./).waitFor({ timeout: 5000 });
      await say('치과 기억 지워');
      await page.getByText('"나 모레 치과 예약 있어" 기억을 지울까요?').waitFor({ timeout: 5000 });
      await say('응');
      await expect.poll(texts).toEqual(['내 이름은 동준']);
      await say('기억 다 지워');
      await page.getByText('기억 1개를 모두 지울까요?').waitFor({ timeout: 5000 });
      await say('응');
      await expect.poll(texts).toEqual([]);

      // 4) iPhone 화면의 기억 목록이 동기화됨
      await page.evaluate(() => (window as any).__jarvis.api.addMemory('우리 강아지 이름은 초코야'));
      await page.getByRole('button', { name: /자비스의 기억 \(1\)/ }).waitFor({ timeout: 5000 });
    } catch (e) { console.log(logs.slice(-15).join('\n')); throw e; } finally { await browser.close(); }
  }, 90000);
});
