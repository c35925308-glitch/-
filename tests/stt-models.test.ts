// 추천 교정 API, 음성 인식 모델 정보/추천/내려받기/변경 (실제 whisper.cpp 모델 전환 포함)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { mkdtempSync, existsSync, rmSync, mkdirSync, symlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createJarvisServer, type JarvisServer } from '../src/server/server';

const ROOT = resolve(__dirname, '..');
const MODEL = process.env.WHISPER_MODEL;
const hasWhisper = !!(process.env.WHISPER_SERVER_BIN && MODEL && existsSync(MODEL));
const TURBO = MODEL ? join(dirname(MODEL), 'ggml-large-v3-turbo-q5_0.bin') : '';
const hasEspeak = (() => { try { execFileSync('espeak-ng', ['--version']); return true; } catch { return false; } })();

let srv: JarvisServer;
let dir: string;
let fakeHf: http.Server;
const api = (path: string, init: RequestInit = {}) => fetch(srv.desktopUrl + path, { ...init, headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' } });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jarvis-models-'));
  const modelsDir = join(dir, 'models');
  mkdirSync(modelsDir, { recursive: true });
  // 실제 모델 파일은 복사 대신 링크
  if (hasWhisper) {
    symlinkSync(MODEL!, join(modelsDir, 'ggml-small.bin'));
    if (existsSync(TURBO)) symlinkSync(TURBO, join(modelsDir, 'ggml-large-v3-turbo-q5_0.bin'));
  }
  // 가짜 Hugging Face (내려받기 테스트용, 51MB)
  const blob = Buffer.alloc(51 * 1048576, 1);
  fakeHf = http.createServer((req, res) => {
    if (req.url === '/ggml-base.bin') { res.writeHead(200, { 'content-length': blob.length }); res.end(blob); } else { res.statusCode = 404; res.end(); }
  });
  await new Promise<void>((r) => fakeHf.listen(0, '127.0.0.1', () => r()));
  process.env.WHISPER_MODEL_BASE_URL = `http://127.0.0.1:${(fakeHf.address() as any).port}`;
  const savedModel = process.env.WHISPER_MODEL;
  delete process.env.WHISPER_MODEL; // models 폴더 안의 모델만 쓰도록
  srv = await createJarvisServer({
    dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
    wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
    whisperUrl: 'http://127.0.0.1:18180', modelsDir, log: () => {},
  });
  process.env.WHISPER_MODEL = savedModel;
}, 120000);

afterAll(async () => { await srv?.close(); fakeHf?.close(); delete process.env.WHISPER_MODEL_BASE_URL; rmSync(dir, { recursive: true, force: true }); });

describe('추천 교정 API', () => {
  it('반복해서 다시 말한 기록에서 교정을 추천하고, 사전에 있는 것은 제외', async () => {
    srv.db.logRecognition('오늘 날시 알려줘', '오늘 날시 알려줘');
    srv.db.logRecognition('오늘 날씨 알려줘', '오늘 날씨 알려줘');
    let s = await (await api('/api/suggestions')).json();
    expect(s[0]).toMatchObject({ heard: '날시', intended: '날씨', count: 1 });
    await api('/api/dictionary', { method: 'POST', body: JSON.stringify({ heard: '날시', intended: '날씨' }) });
    s = await (await api('/api/suggestions')).json();
    expect(s).toEqual([]);
  });
});

describe('음성 인식 모델', () => {
  it('모델 정보와 추천', async () => {
    const m = await (await api('/api/stt/models')).json();
    expect(m.catalog.map((x: any) => x.file)).toContain('ggml-large-v3-turbo-q5_0.bin');
    expect(m.hardware.cpus).toBeGreaterThan(0);
    expect(m.recommendation.reason.length).toBeGreaterThan(5);
  });
  it('모델 내려받기 (진행률 → 완료 → 설치 목록)', async () => {
    const r = await api('/api/stt/download', { method: 'POST', body: JSON.stringify({ model: 'ggml-base.bin' }) });
    expect(r.status).toBe(200);
    await expect.poll(async () => (await (await api('/api/stt/models')).json()).download?.done, { timeout: 20000 }).toBe(true);
    const m = await (await api('/api/stt/models')).json();
    expect(m.download.error).toBe('');
    expect(m.installed.map((x: any) => x.file)).toContain('ggml-base.bin');
  });
  it('알 수 없는 모델은 거부', async () => {
    expect((await api('/api/stt/download', { method: 'POST', body: JSON.stringify({ model: '../../evil.bin' }) })).status).toBe(400);
    expect((await api('/api/stt/model', { method: 'POST', body: JSON.stringify({ model: 'nope.bin' }) })).status).toBe(400);
  });

  it.skipIf(!hasWhisper || !existsSync(TURBO) || !hasEspeak)('실제 모델 전환 + 모델별 속도 측정', async () => {
    const wav = () => { const f = join(dir, 'a.wav'); execFileSync('espeak-ng', ['-v', 'ko', '-s', '130', '-w', f, '안녕하세요, 반갑습니다']); return readFileSync(f); };
    await srv.whisper.switchModel('ggml-small.bin');
    for (let i = 0; i < 3; i++) expect((await api('/api/stt', { method: 'POST', body: wav() })).status).toBe(200);
    const sw = await api('/api/stt/model', { method: 'POST', body: JSON.stringify({ model: 'ggml-large-v3-turbo-q5_0.bin' }) });
    expect(sw.status).toBe(200);
    expect(srv.whisper.runningModel).toBe('ggml-large-v3-turbo-q5_0.bin');
    expect(srv.db.getSettings().voice.whisperModel).toBe('ggml-large-v3-turbo-q5_0.bin');
    for (let i = 0; i < 3; i++) {
      const j = await (await api('/api/stt', { method: 'POST', body: wav() })).json();
      expect(j.text).toMatch(/안녕/);
    }
    const m = await (await api('/api/stt/models')).json();
    const stats = Object.fromEntries(m.stats.map((s: any) => [s.model, s]));
    expect(stats['ggml-small.bin'].count).toBe(3);
    expect(stats['ggml-large-v3-turbo-q5_0.bin'].count).toBe(3);
    console.log('모델 속도(처리 시간 ÷ 음성 길이):', m.stats.map((s: any) => `${s.model} ${s.avgRtf.toFixed(2)}`).join(', '), '| 추천:', m.recommendation.model, m.recommendation.reason);
  }, 240000);
});
