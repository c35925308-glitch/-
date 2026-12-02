// 오래 켜 두기: 엔진이 갑자기 꺼지면 알리고 다시 켬, AI(Ollama)가 꺼졌다 켜지면 알림, 절전 해제 후 다시 준비, 상태 화면
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import WebSocket from 'ws';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { encodeWav } from '../src/shared/wav';

const ROOT = resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';

// 가짜 whisper-server: 진짜처럼 --port로 HTTP를 열고 /inference에 답함 (Node 스크립트)
const FAKE_WHISPER = `#!/usr/bin/env node
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
require('node:http').createServer((req, res) => {
  if (req.url !== '/inference') return res.end('ok');
  req.resume(); req.on('end', () => res.end(JSON.stringify({ text: '안녕하세요' })));
}).listen(port, '127.0.0.1');
`;

describe.skipIf(process.platform === 'win32')('엔진 멈춤·절전 해제 복구', () => {
  let srv: JarvisServer;
  let ai: http.Server;
  let aiPort = 0;
  let dir: string;
  const msgs: any[] = [];
  let ws: WebSocket;
  const aiHandler: http.RequestListener = (req, res) => { req.resume(); res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] })); };
  const startAi = () => new Promise<void>((r) => { ai = http.createServer(aiHandler); ai.listen(aiPort, '127.0.0.1', () => { aiPort = (ai.address() as any).port; r(); }); });
  const stopAi = () => new Promise<void>((r) => { ai.closeAllConnections(); ai.close(() => r()); });
  const waitMsg = (pred: (m: any) => boolean, ms = 15000) => expect.poll(() => msgs.some(pred), { timeout: ms, interval: 100 }).toBe(true);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-recovery-'));
    mkdirSync(join(dir, 'tools', 'whisper'), { recursive: true });
    mkdirSync(join(dir, 'models'));
    const bin = join(dir, 'tools', 'whisper', 'whisper-server');
    writeFileSync(bin, FAKE_WHISPER);
    chmodSync(bin, 0o755);
    writeFileSync(join(dir, 'models', 'ggml-small.bin'), 'fake');
    await startAi();
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
      whisperUrl: 'http://127.0.0.1:18760', toolsDir: join(dir, 'tools'), modelsDir: join(dir, 'models'), log: () => {}, updateSchedule: false, aiWatchMs: 300,
    });
    srv.db.updateSection('ai', { ollamaUrl: `http://127.0.0.1:${aiPort}` });
    ws = new WebSocket(srv.desktopUrl.replace('http', 'ws') + '/ws?token=' + srv.desktopToken);
    ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
    await new Promise((r) => ws.once('open', r));
  });
  afterAll(async () => { ws?.close(); await srv?.close(); ai?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('음성 인식 엔진이 갑자기 꺼지면 화면에 알리고 다시 켬', async () => {
    await srv.whisper.ensureRunning();
    const pid = srv.whisper.pid!;
    expect(pid).toBeGreaterThan(0);
    process.kill(pid, 'SIGKILL');
    await waitMsg((m) => m.type === 'notice' && m.level === 'warn' && /음성 인식 엔진이 멈춰서/.test(m.message));
    await waitMsg((m) => m.type === 'notice' && m.level === 'info' && /음성 인식 엔진을 다시 켰습니다/.test(m.message));
    expect(srv.whisper.crashes).toBe(1);
    expect(srv.whisper.pid).toBeGreaterThan(0);
    expect(srv.whisper.pid).not.toBe(pid);
    // 다시 켠 엔진으로 인식이 됨
    const r = await fetch(`${srv.desktopUrl}/api/stt?mode=utterance`, { method: 'POST', body: encodeWav({ sampleRate: 16000, samples: new Float32Array(16000) }), headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'audio/wav' } });
    expect(r.status).toBe(200);
  }, 30000);

  it('서버가 직접 끈 경우(종료)는 멈춤으로 세지 않음', async () => {
    const before = srv.whisper.crashes;
    srv.whisper.stop(); // 모델 바꾸기 등으로 직접 끄고 다시 켬
    await new Promise((r) => setTimeout(r, 500));
    await srv.whisper.ensureRunning();
    expect(srv.whisper.crashes).toBe(before);
    expect(msgs.filter((m) => m.type === 'notice' && /멈춰서/.test(m.message))).toHaveLength(1);
  });

  it('AI(Ollama)가 꺼지면 알리고, 다시 켜지면 다시 알림', async () => {
    await stopAi();
    await waitMsg((m) => m.type === 'notice' && /AI 엔진\(Ollama\)이 꺼졌습니다/.test(m.message));
    await startAi();
    await waitMsg((m) => m.type === 'notice' && /다시 연결되었습니다/.test(m.message));
    const h = await (await fetch(`${srv.desktopUrl}/api/health`, { headers: { 'x-jarvis-token': srv.desktopToken } })).json();
    expect(h.runtime.aiDowns).toBe(1);
  }, 30000);

  it('절전 해제: /api/resume이 꺼진 엔진을 다시 켬', async () => {
    process.kill(srv.whisper.pid!, 'SIGKILL');
    // 멈춤 알림 뒤 자동으로 다시 켜기 전에 바로 요청해도 준비됨
    const r = await (await fetch(`${srv.desktopUrl}/api/resume`, { method: 'POST', body: '{}', headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' } })).json();
    expect(r).toEqual({ ok: true, stt: true });
    await expect.poll(() => srv.whisper.pid ?? 0, { timeout: 10000 }).toBeGreaterThan(0);
    expect(await fetch(`${srv.desktopUrl}/api/resume`, { method: 'POST', body: '{}' }).then((x) => x.status)).toBe(401);
  }, 30000);

  it('상태: 켜진 시간, 메모리, 재시작·멈춤 횟수, 최근 알림', async () => {
    await expect.poll(async () => (await (await fetch(`${srv.desktopUrl}/api/health`, { headers: { 'x-jarvis-token': srv.desktopToken } })).json()).runtime.stt.crashes, { timeout: 10000 }).toBe(2);
    const h = await (await fetch(`${srv.desktopUrl}/api/health`, { headers: { 'x-jarvis-token': srv.desktopToken } })).json();
    expect(h.runtime.uptimeSec).toBeGreaterThanOrEqual(0);
    expect(h.runtime.memoryMB.rss).toBeGreaterThan(10);
    expect(h.runtime.stt.running).toBe(true);
    expect(h.runtime.clients).toBe(1);
    expect(h.runtime.notices.length).toBeGreaterThanOrEqual(3);
    expect(h.runtime.notices.length).toBeLessThanOrEqual(5);
  }, 20000);

  it.skipIf(!existsSync(CHROME) || !existsSync(join(ROOT, 'dist', 'renderer', 'panel.html')))('제어판: 멈춤 알림이 뜨고, 📊 상태에서 횟수를 봄', async () => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${srv.desktopUrl}/panel.html#token=${srv.desktopToken}`);
      await page.getByText('서버 연결됨').waitFor();
      process.kill(srv.whisper.pid!, 'SIGKILL');
      await page.getByText(/음성 인식 엔진이 멈춰서 다시 켜는 중/).first().waitFor({ timeout: 15000 });
      await page.getByRole('button', { name: '상태 자세히 보기' }).click();
      const dlg = page.getByRole('dialog', { name: '상태' });
      await dlg.getByText(/갑자기 멈춤 3번/).first().waitFor({ timeout: 15000 });
      await dlg.getByText('켜진 시간').waitFor();
      await dlg.getByRole('rowheader', { name: 'AI 엔진' }).waitFor();
      await dlg.getByText(/꺼진 횟수 1번/).waitFor();
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  }, 60000);
});
