// 종단 간 음성 대화 테스트 (iPhone PWA 화면, 실제 Chromium + 가짜 마이크 + 실제 whisper.cpp)
// 흐름: QR 코드 등록 → 시작 → "자비스" 호출 → 인사 음성 → 질문 인식 → AI 답변 → 음성 답변 → 기록 저장
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { mkdtempSync, existsSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { decodeWav, encodeWav, resample } from '../src/shared/wav';

const ROOT = resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const ready = !!(process.env.WHISPER_SERVER_BIN && process.env.WHISPER_MODEL && existsSync(CHROME) && existsSync(join(ROOT, 'dist', 'renderer', 'index.html')));
const hasEspeak = (() => { try { execFileSync('espeak-ng', ['--version']); return true; } catch { return false; } })();

describe.skipIf(!ready || !hasEspeak)('E2E: iPhone 화면에서 실제 음성 대화', () => {
  let srv: JarvisServer;
  let ollama: http.Server;
  let dir: string;
  const chats: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-e2e-'));
    ollama = http.createServer((req, res) => {
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] }));
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        const body = JSON.parse(b);
        chats.push(body.messages.at(-1).content);
        res.end(JSON.stringify({ message: { content: '오늘은 맑고 포근합니다. 좋은 하루 보내세요.' }, done: true }) + '\n');
      });
    });
    await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', () => r()));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
      whisperUrl: 'http://127.0.0.1:18179', log: () => {},
    });
    srv.db.updateSection('ai', { ollamaUrl: `http://127.0.0.1:${(ollama.address() as any).port}` });
    // espeak의 "자비스"는 "차비수"처럼 들린다 → 사용자가 발음 맞춤으로 등록한 상황
    srv.db.addDictionary('차비수', '자비스');
    srv.db.addDictionary('차비스', '자비스');
    await srv.whisper.ensureRunning();

    // 가짜 마이크 오디오: 무음 → "자비스" → 무음 → 질문(안녕하세요: espeak 한국어 중 whisper가 정확히 알아듣는 문장) → 긴 무음 (Chrome이 반복 재생)
    const say = (t: string) => { const f = join(dir, 'w.wav'); execFileSync('espeak-ng', ['-v', 'ko', '-s', '130', '-a', '160', '-w', f, t]); return resample(decodeWav(readFileSync(f)), 48000).samples; };
    const sil = (s: number) => new Float32Array(48000 * s);
    const noise = (a: Float32Array) => a.map((x) => x + (Math.random() - 0.5) * 0.002);
    const build = (parts: Float32Array[], file: string) => {
      const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
      let o = 0;
      for (const p of parts) { all.set(p, o); o += p.length; }
      writeFileSync(join(dir, file), encodeWav({ sampleRate: 48000, samples: noise(all) }));
    };
    build([sil(1.5), say('자비스'), sil(9), say('안녕하세요'), sil(25)], 'mic.wav');
    // "자비스" 직후 1.2초 만에 바로 이어서 질문 (호출어 확인 중에 한 말도 놓치지 않아야 함)
    build([sil(1.5), say('자비스'), sil(1.2), say('안녕하세요'), sil(40)], 'mic-quick.wav');
    // "자비스"와 질문을 쉬지 않고 한 숨에 (2.5초 넘는 한 덩어리: 호출어 확인은 앞부분만, 처리는 전체로)
    build([sil(1.5), say('자비스 안녕하세요 안녕하세요'), sil(40)], 'mic-breath.wav');
  }, 120000);

  afterAll(async () => { await srv?.close(); ollama?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('호출 → 인사 → 질문 인식 → AI 답변 → 음성 답변', async () => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({
      executablePath: CHROME,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, 'mic.wav')}`, '--autoplay-policy=no-user-gesture-required'],
    });
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, permissions: ['microphone'], viewport: { width: 430, height: 932 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const logs: string[] = [];
    page.on('console', (m) => logs.push(m.text()));
    const base = `https://127.0.0.1:${srv.mobileInfo.httpsPort}`;
    try {
      // 1) QR 코드로 등록
      const pair = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken } })).json();
      await page.goto(`${base}/?pair=${pair.code}&debug=1&noguide=1`);
      await page.getByRole('button', { name: '이 iPhone을 자비스에 등록' }).click();
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).waitFor({ timeout: 15000 });
      expect(srv.db.listDevices()).toHaveLength(1);
      // 2) 시작 (iOS처럼 탭 필요)
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).click();
      await page.getByText('대기 중').first().waitFor({ timeout: 10000 });
      // 실패 시 원인을 알 수 있도록 엔진 이벤트 기록
      await page.evaluate(() => {
        const w = window as any; w.__trace = [];
        for (const ev of ['state', 'transcript', 'error', 'ignored', 'user-text', 'reply-sentence']) w.__jarvis.on(ev, (p: any) => w.__trace.push(`${(performance.now() / 1000).toFixed(1)}s ${ev}: ${JSON.stringify(p)?.slice(0, 160)}`));
      });
      // 3) 호출어 인식 → 인사 음성
      // 호출어 인식 → 등장. (PC가 느려 호출어 인식 중에 사용자가 이미 질문을 했다면 인사 없이 바로 답한다)
      await expect.poll(() => page.evaluate(() => ((window as any).__trace ?? []).some((l: string) => l.includes('"waking"'))), { timeout: 60000, interval: 500 }).toBe(true);
      // 4) 질문 인식 → AI → 답변 음성
      await page.getByText('오늘은 맑고 포근합니다.').first().waitFor({ timeout: 90000 });
      const trace: string[] = await page.evaluate(() => (window as any).__trace);
      const greeted = trace.some((l) => l.includes('네, 자비스입니다'));
      const answeredWithoutGreeting = trace.some((l) => l.includes('user-text'));
      expect(greeted || answeredWithoutGreeting).toBe(true);
      expect(chats.length).toBeGreaterThan(0);
      expect(chats.some((c) => /안녕/.test(c))).toBe(true);
      expect(chats.every((c) => c.replace(/[\s,.!?]/g, '') !== '자비스')).toBe(true); // 이름만 부른 것은 AI로 보내지 않음
      const hist = srv.db.recentHistory(10);
      expect(hist.map((h) => h.role)).toEqual(['user', 'assistant']);
      expect(hist[0].source).toBe('iphone:내 iPhone');
      await page.screenshot({ path: join(ROOT, 'docs', 'screenshot-iphone.png') }).catch(() => {});
    } catch (e) {
      console.log('엔진 이벤트:\n' + (await page.evaluate(() => ((window as any).__trace ?? []).join('\n')).catch(() => '')));
      console.log('브라우저 로그:\n' + logs.slice(-30).join('\n'));
      await page.screenshot({ path: join(dir, 'fail.png') }).catch(() => {});
      throw e;
    } finally {
      await browser.close();
    }
  }, 240000);

  const runQuick = async (micFile: string, expected = /안녕/) => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({
      executablePath: CHROME,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, micFile)}`, '--autoplay-policy=no-user-gesture-required'],
    });
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, permissions: ['microphone'], viewport: { width: 430, height: 932 } });
    const page = await ctx.newPage();
    const before = chats.length;
    try {
      const pair = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken } })).json();
      await page.goto(`https://127.0.0.1:${srv.mobileInfo.httpsPort}/?pair=${pair.code}&debug=1&noguide=1`);
      await page.getByRole('button', { name: '이 iPhone을 자비스에 등록' }).click();
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).click();
      await page.getByText('대기 중').first().waitFor({ timeout: 10000 });
      await page.evaluate(() => {
        const w = window as any; w.__trace = [];
        for (const ev of ['state', 'transcript', 'error', 'ignored', 'user-text', 'user-speaking']) w.__jarvis.on(ev, (p: any) => w.__trace.push(`${(performance.now() / 1000).toFixed(1)}s ${ev}: ${JSON.stringify(p)?.slice(0, 160)}`));
      });
      // 오디오가 한 번 재생되는 동안(약 45초) 안에 질문이 AI에 전달되어야 한다
      await expect.poll(() => chats.slice(before).some((c) => expected.test(c)), { timeout: 40000, interval: 500 }).toBe(true);
      // 진단: 통과해도 음성 인식 시간 기록을 남겨 느린 환경(CI)과 비교할 수 있게 한다
      console.log('음성 인식 기록(통과): ' + JSON.stringify(srv.whisper.recent.map((r) => ({ ms: r.ms, sec: +r.audioSeconds.toFixed(2), text: r.text, waitMs: r.waitMs, load: [r.loadStart, r.loadEnd], restarts: r.restarts }))));
    } catch (err) {
      console.log('엔진 이벤트:\n' + (await page.evaluate(() => ((window as any).__trace ?? []).join('\n')).catch(() => '')) + '\nAI 요청: ' + JSON.stringify(chats.slice(before)) + '\n음성 인식 기록(서버): ' + JSON.stringify(srv.whisper.recent.map((r) => ({ ms: r.ms, sec: +r.audioSeconds.toFixed(2), prompt: r.promptChars, timedOut: r.timedOut, retried: r.retried, text: r.text, waitMs: r.waitMs, load: [r.loadStart, r.loadEnd], restarts: r.restarts }))) + '\n엔진: ' + JSON.stringify({ restarts: srv.whisper.restarts, timeouts: srv.whisper.timeouts, cancelledInFlight: srv.whisper.cancelledInFlight }) + '\nwhisper-server 출력(끝): ' + srv.whisper.serverLog.slice(-800));
      throw err;
    } finally { await browser.close(); }
  };

  it('"자비스" 직후 바로 이어서 말해도 질문을 놓치지 않는다', () => runQuick('mic-quick.wav'), 120000);
  it('"자비스 안녕하세요…"를 한 숨에 길게 말해도 질문을 처리한다', () => runQuick('mic-breath.wav', /안.하세요/), 120000); // espeak 음성이라 "안영하세요"로 들릴 수 있음
});
