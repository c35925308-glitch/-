// 호출어 두 단계 확인: 가벼운 엔진(base) 먼저, 애매하면 주 엔진(small)으로 다시 확인
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { encodeWav, decodeWav, resample } from '../src/shared/wav';

const ROOT = resolve(__dirname, '..');
const wav = (sec = 1) => encodeWav({ sampleRate: 16000, samples: new Float32Array(16000 * sec).map((_, i) => Math.sin(i / 5) * 0.3) });

describe('두 단계 호출어 확인 (가짜 whisper 2개)', () => {
  let srv: JarvisServer;
  let dir: string;
  const servers: http.Server[] = [];
  const calls: string[] = [];
  let lightAnswer = '';
  let mainAnswer = '자비스';
  const PORT = 18400 + Math.floor(Math.random() * 400) * 2;
  const fake = (name: string, answer: () => string, port: number) => new Promise<void>((r) => {
    const s = http.createServer((req, res) => {
      if (req.url !== '/inference') return res.end('ok');
      req.on('data', () => {}); req.on('end', () => { calls.push(name); res.end(JSON.stringify({ text: answer() })); });
    });
    servers.push(s);
    s.listen(port, '127.0.0.1', () => r());
  });
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-2stage-'));
    mkdirSync(join(dir, 'models'), { recursive: true });
    writeFileSync(join(dir, 'models', 'ggml-small.bin'), 'x');
    writeFileSync(join(dir, 'models', 'ggml-base.bin'), 'x'); // 가벼운 모델이 설치된 상태
    await fake('main', () => mainAnswer, PORT);
    await fake('light', () => lightAnswer, PORT + 1);
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
      whisperUrl: `http://127.0.0.1:${PORT}`, modelsDir: join(dir, 'models'), log: () => {},
    });
  });
  afterAll(async () => { await srv?.close(); servers.forEach((s) => s.close()); rmSync(dir, { recursive: true, force: true }); });

  const stt = async (mode: string) => (await fetch(`${srv.desktopUrl}/api/stt?mode=${mode}`, { method: 'POST', body: wav() as any, headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'audio/wav' } })).json();

  it('분명히 다른 말은 가벼운 엔진만 사용 (대기 중 대부분의 소리)', async () => {
    calls.length = 0;
    lightAnswer = '오늘 저녁 메뉴는 뭐야';
    const r = await stt('wake');
    expect(r.wake.found).toBe(false);
    expect(r.wakeStage).toBe('light');
    expect(calls).toEqual(['light']);
  });
  it('가벼운 엔진이 호출어로 들어도 주 엔진이 확인해야 깨움 (오감지 방지)', async () => {
    calls.length = 0;
    lightAnswer = '자비스';
    let r = await stt('wake');
    expect(calls).toEqual(['light', 'main']);
    expect(r.wakeStage).toBe('confirm');
    expect(r.wake.found).toBe(true);
    // 주 엔진이 다른 말로 들으면 깨우지 않음 ("서비스"를 base가 "자비스"로 잘못 들은 경우)
    mainAnswer = '서비스 센터에 전화했어';
    r = await stt('wake');
    expect(r.wake.found).toBe(false);
    mainAnswer = '자비스';
  });
  it('짧게 부른 호출어를 주 엔진이 비슷하게만 들어도 인정, 긴 문장은 인정 안 함', async () => {
    lightAnswer = '자비스';
    mainAnswer = '잘 비쓰.'; // 느리고 낮게 부른 "자비스"
    expect((await stt('wake')).wake.found).toBe(true);
    mainAnswer = '소비수 씨는 포에라가 되었죠'; // 비슷한 소리가 섞인 긴 문장
    expect((await stt('wake')).wake.found).toBe(false);
    mainAnswer = '서비스'; // 짧지만 덜 비슷함
    expect((await stt('wake')).wake.found).toBe(false);
    mainAnswer = '자비스';
  });
  it('애매한 소리("자미수")는 주 엔진으로 다시 확인해서 놓치지 않음', async () => {
    calls.length = 0;
    lightAnswer = '자미수';
    const r = await stt('wake');
    expect(calls).toEqual(['light', 'main']);
    expect(r.wakeStage).toBe('confirm');
    expect(r.wake.found).toBe(true);
  });
  it('일반 대화 인식은 항상 주 엔진', async () => {
    calls.length = 0;
    await stt('utterance');
    expect(calls).toEqual(['main']);
  });
  it('설정 "same"이면 호출어 확인도 주 엔진만', async () => {
    srv.db.updateSection('voice', { wakeModel: 'same' });
    calls.length = 0;
    const r = await stt('wake');
    expect(calls).toEqual(['main']);
    expect(r.wakeStage).toBe('main');
    srv.db.updateSection('voice', { wakeModel: 'auto' });
  });
  it('모델 정보에 호출어 엔진 상태 표시', async () => {
    const m = await (await fetch(`${srv.desktopUrl}/api/stt/models`, { headers: { 'x-jarvis-token': srv.desktopToken } })).json();
    expect(m.wake.light).toBe(true);
    expect(m.wake.mode).toBe('auto');
    expect(m.wake.installed).toBe(true);
    expect(m.wake.stats.light).toBeGreaterThan(0);
  });
});

// 실제 whisper.cpp base + small 모델 (CI와 로컬에서 모델이 있을 때)
const MODEL = process.env.WHISPER_MODEL;
const BASE = MODEL ? join(dirname(MODEL), 'ggml-base.bin') : '';
const hasEspeak = (() => { try { execFileSync('espeak-ng', ['--version']); return true; } catch { return false; } })();
const ready = !!(process.env.WHISPER_SERVER_BIN && MODEL && existsSync(MODEL) && existsSync(BASE) && hasEspeak && process.platform !== 'win32');

describe.skipIf(!ready)('두 단계 호출어 확인 (실제 whisper.cpp base + small)', () => {
  let srv: JarvisServer;
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-2stage-real-'));
    mkdirSync(join(dir, 'models'), { recursive: true });
    symlinkSync(MODEL!, join(dir, 'models', 'ggml-small.bin'));
    symlinkSync(BASE, join(dir, 'models', 'ggml-base.bin'));
    const saved = process.env.WHISPER_MODEL;
    delete process.env.WHISPER_MODEL;
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
      whisperUrl: 'http://127.0.0.1:18230', modelsDir: join(dir, 'models'), log: () => {},
    });
    process.env.WHISPER_MODEL = saved;
    // 목소리 등록으로 저장된 발음 (espeak의 "자비스"는 "차비스"처럼 들림)
    srv.db.addDictionary('차비스', '자비스');
    srv.db.addDictionary('차비수', '자비스');
    await srv.whisper.ensureRunning();
    await srv.wakeEngine.ensureRunning();
  }, 180000);
  afterAll(async () => { await srv?.close(); rmSync(dir, { recursive: true, force: true }); });

  const say = (text: string, speed = 130, pitch = 50) => {
    const f = join(dir, 'x.wav');
    execFileSync('espeak-ng', ['-v', 'ko', '-s', String(speed), '-p', String(pitch), '-a', '160', '-w', f, text]);
    return encodeWav(resample(decodeWav(require('node:fs').readFileSync(f)), 16000));
  };
  const check = async (body: Uint8Array) => (await fetch(`${srv.desktopUrl}/api/stt?mode=wake`, { method: 'POST', body: body as any, headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'audio/wav' } })).json();

  it('호출어는 모두 감지, 다른 말은 감지하지 않음, 다른 말은 대부분 가벼운 엔진에서 끝남', async () => {
    const pos = [say('자비스'), say('자비스', 110, 40), say('자비스', 160, 60), say('자비스야')];
    const neg = [say('서비스 센터에 전화했어'), say('오늘 날씨 정말 좋다'), say('자전거 타러 가자'), say('뉴스를 전해 드리겠습니다', 150)];
    const rp = [];
    for (const w of pos) rp.push(await check(w));
    const rn = [];
    for (const w of neg) rn.push(await check(w));
    console.log('두 단계 결과:', [...rp, ...rn].map((r) => `${r.text}:${r.wake.found ? '감지' : '-'}:${r.wakeStage}`).join(' | '));
    expect(rp.every((r) => r.wake.found)).toBe(true);
    expect(rn.some((r) => r.wake.found)).toBe(false);
    // 호출어는 주 모델이 확인하고, 다른 말은 대부분 가벼운 엔진에서 걸러져 주 모델까지 가지 않음
    expect(rp.every((r) => r.wakeStage === 'confirm')).toBe(true);
    expect(rn.filter((r) => r.wakeStage === 'light').length).toBeGreaterThanOrEqual(2);
  }, 180000);
});
