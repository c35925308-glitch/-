// "혹시 ○○라고 하셨나요?" 확인 대화 E2E (실제 iPhone 화면 + 실제 대화 엔진, 인식 결과만 직접 주입)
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

describe.skipIf(!ready)('E2E: 잘못 들었을 때 확인 질문', () => {
  let srv: JarvisServer;
  let ollama: http.Server;
  let dir: string;
  const chats: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-confirm-'));
    ollama = http.createServer((req, res) => {
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] }));
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => { chats.push(JSON.parse(b).messages.at(-1).content); res.end(JSON.stringify({ message: { content: '네, 알려드리겠습니다.' }, done: true }) + '\n'); });
    });
    await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', () => r()));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
      whisperUrl: 'http://127.0.0.1:1', log: () => {},
    });
    srv.db.updateSection('ai', { ollamaUrl: `http://127.0.0.1:${(ollama.address() as any).port}` });
    // 브라우저 음성으로 대체 (테스트를 빠르게), 마이크는 무음 파일
    srv.db.updateSection('voice', { ttsEngine: 'browser' });
    writeFileSync(join(dir, 'silence.wav'), encodeWav({ sampleRate: 48000, samples: new Float32Array(48000 * 5) }));
  });
  afterAll(async () => { await srv?.close(); ollama?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('같은 말을 다시 하면 확인 질문 → "응"이면 발음 사전 저장 후 답변, "아니"면 다시 요청', async () => {
    const { chromium, devices } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, 'silence.wav')}`] });
    const ctx = await browser.newContext({ ...devices['iPhone 15'], ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    try {
      const pair = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken } })).json();
      // 등록 링크에 debug=1을 붙여 등록이 끝날 때까지 같은 페이지에서 기다린다 (등록 직후 다른 주소로 이동하면 토큰 저장 전에 떠날 수 있음)
      await page.goto(`https://127.0.0.1:${srv.mobileInfo.httpsPort}/?pair=${pair.code}&debug=1&noguide=1`);
      await page.getByRole('button', { name: '이 iPhone을 자비스에 등록' }).click();
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).click();
      await page.waitForFunction(() => (window as any).__jarvis?.settings?.voice?.ttsEngine === 'browser');
      const say = (t: string) => page.evaluate((x) => (window as any).__jarvis.handleUtterance(x), t);

      // 1) 첫 번째: 잘못 들음 → 그대로 AI에 질문
      await say('오늘 뉴수 알려줘');
      expect(chats).toEqual(['오늘 뉴수 알려줘']);
      // 2) 같은 말을 다시 함 → AI로 보내지 않고 확인 질문
      await say('오늘 뉴스 알려줘');
      await page.getByText('혹시 오늘 뉴스 알려줘라고 하셨나요?').waitFor({ timeout: 5000 });
      expect(chats).toHaveLength(1);
      // 3) "응" → 발음 사전 저장 + 확인된 문장으로 답변
      await say('응');
      await expect.poll(() => srv.db.listDictionary().map((d) => `${d.heard}→${d.intended}`)).toContain('뉴수→뉴스');
      expect(chats.at(-1)).toBe('오늘 뉴스 알려줘');

      // 4) 다른 경우: "아니" → 저장하지 않고 다시 말해 달라고 함
      await say('음악 트러줘');
      await say('음악 틀어줘');
      await page.getByText('혹시 음악 틀어줘라고 하셨나요?').waitFor({ timeout: 5000 });
      await say('아니');
      await page.getByText('천천히 한 번만 더 말씀해 주시겠어요?').waitFor({ timeout: 5000 });
      expect(srv.db.listDictionary().map((d) => d.heard)).not.toContain('트러줘');

      // 5) 다른 질문(오늘→내일)은 확인 질문 없이 바로 답변
      const n = chats.length;
      await say('내일 점심은 뭐 먹지');
      await say('모레 점심은 뭐 먹지');
      expect(chats.slice(n)).toEqual(['내일 점심은 뭐 먹지', '모레 점심은 뭐 먹지']);
    } finally {
      await browser.close();
    }
  }, 90000);
});
