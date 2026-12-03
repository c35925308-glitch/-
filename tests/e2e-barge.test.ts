// 말하는 중 끼어들기 E2E (실제 Chromium + 가짜 마이크 + 실제 whisper.cpp + espeak 음성 답변)
// 1) 가짜 마이크에 자비스 답변 소리를 그대로 넣음(스피커 메아리 흉내, "자비스"가 들어 있음) → 끊기지 않음
// 2) 사람 목소리 "자비스 그만"을 섞음 → 바로 멈추고 듣기, 호출어 기록에 "말하는 중 멈춤"
// 3) 기본 설정(이어폰일 때만)에서 이어폰이 아니면 "자비스 그만"에도 끊지 않음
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
// 자비스 답변: 같은 문장 여러 번 (메아리가 언제 들려도 "지금 하는 말"과 같도록), "자비스"가 들어 있음
const SENTENCE = '네 자비스가 오늘 일정을 알려 드리겠습니다.';
const REPLY = Array.from({ length: 5 }, () => SENTENCE).join(' ');

describe.skipIf(!ready || !hasEspeak)('E2E: 말하는 중 끼어들기 (실제 음성 인식)', () => {
  let srv: JarvisServer;
  let ollama: http.Server;
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-e2e-barge-'));
    ollama = http.createServer((req, res) => {
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] }));
      req.resume(); req.on('end', () => res.end(JSON.stringify({ message: { content: REPLY }, done: true }) + '\n'));
    });
    await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', () => r()));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
      whisperUrl: 'http://127.0.0.1:18183', log: () => {}, updateSchedule: false,
    });
    srv.db.updateSection('ai', { ollamaUrl: `http://127.0.0.1:${(ollama.address() as any).port}`, maxSentences: 10 });
    // 답변을 실제 소리(espeak)로 내야 말하는 시간이 생김
    srv.db.updateSection('voice', { ttsEngine: 'espeak', bargeIn: 'always' });
    srv.db.addDictionary('차비수', '자비스');
    srv.db.addDictionary('차비스', '자비스');
    await srv.whisper.ensureRunning();
    const say = (t: string) => { const f = join(dir, 'w.wav'); execFileSync('espeak-ng', ['-v', 'ko', '-s', '130', '-a', '170', '-w', f, t]); return resample(decodeWav(readFileSync(f)), 48000).samples; };
    const sil = (s: number) => new Float32Array(48000 * s);
    const build = (parts: Float32Array[], file: string) => {
      const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
      let o = 0;
      for (const p of parts) { all.set(p, o); o += p.length; }
      writeFileSync(join(dir, file), encodeWav({ sampleRate: 48000, samples: all.map((x) => x + (Math.random() - 0.5) * 0.002) }));
    };
    // 메아리: 답변 문장이 계속 다시 들림
    build([sil(1), say(SENTENCE), sil(1)], 'echo.wav');
    // 사람: 조용하다가 "자비스 그만"
    build([sil(4), say('자비스 그만'), sil(30)], 'stop.wav');
  }, 120000);
  afterAll(async () => { await srv?.close(); ollama?.close(); rmSync(dir, { recursive: true, force: true }); });

  const run = async (mic: string, bargeIn: 'always' | 'earphones') => {
    srv.db.updateSection('voice', { bargeIn });
    const { chromium, devices } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, mic)}`, '--autoplay-policy=no-user-gesture-required'] });
    const page = await (await browser.newContext({ ...devices['iPhone 15'], ignoreHTTPSErrors: true })).newPage();
    const pair = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken } })).json();
    await page.goto(`https://127.0.0.1:${srv.mobileInfo.httpsPort}/?pair=${pair.code}&debug=1&noguide=1`);
    await page.getByRole('button', { name: '이 iPhone을 자비스에 등록' }).click();
    await page.getByRole('button', { name: /탭하여 자비스 시작/ }).click();
    await page.waitForFunction((b) => (window as any).__jarvis?.settings?.voice?.bargeIn === b, bargeIn);
    // 사건 기록: 상태 변화(시각), 끼어들기, 메아리 무시
    await page.evaluate(() => {
      const w = window as any; w.__ev = [];
      const t0 = performance.now();
      w.__jarvis.on('state', (s: any) => w.__ev.push({ t: Math.round(performance.now() - t0), k: 'state', v: s.state }));
      w.__jarvis.on('barge', (b: any) => w.__ev.push({ t: Math.round(performance.now() - t0), k: 'barge', v: b.heard }));
      w.__jarvis.on('ignored', (i: any) => w.__ev.push({ t: Math.round(performance.now() - t0), k: 'ignored', v: i.text + ' / ' + i.reason }));
      void w.__jarvis.ask('일정 알려줘');
    });
    return { browser, page, events: () => page.evaluate(() => (window as any).__ev as Array<{ t: number; k: string; v: string }>) };
  };
  const speakingTime = (ev: Array<{ t: number; k: string; v: string }>) => {
    const s = ev.find((e) => e.k === 'state' && e.v === 'speaking');
    const end = s && ev.find((e) => e.k === 'state' && e.t > s.t && e.v !== 'speaking');
    return s && end ? end.t - s.t : null;
  };

  it('자비스 답변이 마이크로 다시 들어와도(메아리, "자비스" 포함) 끊기지 않음', async () => {
    const { browser, events } = await run('echo.wav', 'always');
    try {
      // 답변이 끝날 때까지 기다림 (말하기 → 듣기)
      await expect.poll(async () => speakingTime(await events()), { timeout: 90000, interval: 1000 }).not.toBeNull();
      const ev = await events();
      console.log('메아리 시험:', JSON.stringify(ev.filter((e) => e.k !== 'state').slice(0, 6)), '말한 시간(ms):', speakingTime(ev));
      expect(ev.filter((e) => e.k === 'barge')).toEqual([]);
      expect(speakingTime(ev)!).toBeGreaterThan(10000); // 다섯 문장을 끝까지 말함
      expect(srv.db.listWakeLog().filter((l) => l.kind === 'barge')).toHaveLength(0);
    } finally { await browser.close(); }
  }, 150000);

  it('사람 목소리 "자비스 그만" → 바로 멈추고 듣기, 기록에 남음', async () => {
    const before = srv.db.listWakeLog().filter((l) => l.kind === 'barge').length;
    const { browser, events } = await run('stop.wav', 'always');
    try {
      await expect.poll(async () => (await events()).some((e) => e.k === 'barge'), { timeout: 60000, interval: 500 }).toBe(true);
      const ev = await events();
      console.log('끼어들기 시험:', JSON.stringify(ev.filter((e) => e.k !== 'state')), '말한 시간(ms):', speakingTime(ev));
      expect(speakingTime(ev)!).toBeLessThan(20000); // 끝까지 말하지 않고 멈춤
      // 엔진은 듣기 상태로 바꾼 뒤 끼어들기를 알림 → 끼어든 시점의 상태(그 직전 마지막 상태 변화)가 "듣기"여야 함
      const bargeAt = ev.find((x) => x.k === 'barge')!.t;
      const stateAtBarge = ev.filter((e) => e.k === 'state' && e.t <= bargeAt).at(-1);
      expect(stateAtBarge?.v).toBe('listening');
      await expect.poll(() => srv.db.listWakeLog().filter((l) => l.kind === 'barge').length).toBe(before + 1);
    } finally { await browser.close(); }
  }, 150000);

  it('기본(이어폰일 때만) + 이어폰 아님 → "자비스 그만"에도 끊지 않음', async () => {
    const { browser, page, events } = await run('stop.wav', 'earphones');
    try {
      expect(await page.evaluate(() => (window as any).__jarvis.headphones)).toBe(false);
      await expect.poll(async () => speakingTime(await events()), { timeout: 90000, interval: 1000 }).not.toBeNull();
      const ev = await events();
      expect(ev.filter((e) => e.k === 'barge')).toEqual([]);
      expect(speakingTime(ev)!).toBeGreaterThan(10000);
    } finally { await browser.close(); }
  }, 150000);
});
