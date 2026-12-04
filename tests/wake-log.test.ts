// 호출어 바꾸기 (서버): 새 호출어로 두 단계 확인, 발음 사전 변형, 거의 호출어 기록, 잘못 깸 기록, 깨지 않을 말
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { encodeWav } from '../src/shared/wav';
import { parseCommand } from '../src/shared/commands';

const ROOT = resolve(__dirname, '..');
const wav = () => encodeWav({ sampleRate: 16000, samples: new Float32Array(16000).map((_, i) => Math.sin(i / 5) * 0.3) });

describe('호출어 바꾸기 (서버)', () => {
  let srv: JarvisServer;
  let dir: string;
  const servers: http.Server[] = [];
  const calls: string[] = [];
  let light = '', main = '';
  const PORT = 19000 + Math.floor(Math.random() * 300) * 2;
  const fake = (name: string, answer: () => string, port: number) => new Promise<void>((r) => {
    const s = http.createServer((req, res) => { if (req.url !== '/inference') return res.end('ok'); req.resume(); req.on('end', () => { calls.push(name); res.end(JSON.stringify({ text: answer() })); }); });
    servers.push(s); s.listen(port, '127.0.0.1', () => r());
  });
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-wakelog-'));
    mkdirSync(join(dir, 'models'), { recursive: true });
    writeFileSync(join(dir, 'models', 'ggml-small.bin'), 'x');
    writeFileSync(join(dir, 'models', 'ggml-base.bin'), 'x');
    await fake('main', () => main, PORT);
    await fake('light', () => light, PORT + 1);
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
      whisperUrl: `http://127.0.0.1:${PORT}`, modelsDir: join(dir, 'models'), log: () => {}, updateSchedule: false,
    });
    srv.db.updateSection('voice', { wakeWords: ['프라이데이'] });
  });
  afterAll(async () => { await srv?.close(); servers.forEach((s) => s.close()); rmSync(dir, { recursive: true, force: true }); });
  const H = () => ({ 'x-jarvis-token': srv.desktopToken });
  const stt = async () => (await fetch(`${srv.desktopUrl}/api/stt?mode=wake`, { method: 'POST', body: wav() as any, headers: { ...H(), 'content-type': 'audio/wav' } })).json();
  const api = async (path: string, method = 'GET') => (await fetch(srv.desktopUrl + path, { method, headers: { ...H(), 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined })).json();

  it('새 호출어도 가벼운 엔진 → 주 엔진 두 단계로 확인, "자비스"에는 깨지 않음', async () => {
    calls.length = 0;
    light = '프라이데이'; main = '프라이데이 날씨 알려줘';
    let r = await stt();
    expect(r.wake.found).toBe(true);
    expect(r.wake.rest).toBe('날씨 알려줘');
    expect(r.wakeStage).toBe('confirm');
    expect(calls).toEqual(['light', 'main']);
    light = main = '자비스';
    r = await stt();
    expect(r.wake.found).toBe(false);
  });

  it('발음 사전에 "브라이 데이 → 프라이데이"를 저장하면 그 발음으로도 깸', async () => {
    light = main = '브라이대 음악 틀어';
    expect((await stt()).wake.found).toBe(false);
    srv.db.addDictionary('브라이대', '프라이데이');
    const r = await stt();
    expect(r.wake.found).toBe(true);
  });

  it('호출어와 비슷했지만 인정하지 않은 말은 "거의 호출어"로 기록', async () => {
    api('/api/wake/log', 'DELETE');
    await new Promise((r) => setTimeout(r, 50));
    light = main = '프라이팬 꺼내 줘'; // "프라이데이"와 비슷하지만(0.6) 호출로 인정하지 않는 말
    const r = await stt();
    expect(r.wake.found).toBe(false);
    const log = await api('/api/wake/log');
    expect(log.map((l: any) => [l.kind, l.heard])).toEqual([['near', '프라이팬 꺼내 줘']]);
    // 전혀 다른 말은 기록하지 않음
    light = main = '오늘 저녁 뭐 먹지';
    await stt();
    expect((await api('/api/wake/log')).length).toBe(1);
  });

  it('"방금은 부른 게 아니야" → 방금 깨어난 말을 "잘못 깸"으로 기록 (한 번만)', async () => {
    expect(parseCommand('방금은 부른 게 아니야')?.intent).toBe('false_wake');
    expect(parseCommand('너 부른 거 아니야')?.intent).toBe('false_wake');
    light = main = '프라이데이';
    await stt();
    const r = await api('/api/wake/false', 'POST');
    expect(r).toEqual({ logged: true, heard: '프라이데이' });
    expect((await api('/api/wake/false', 'POST')).logged).toBe(false);
    expect((await api('/api/wake/log'))[0]).toMatchObject({ kind: 'false', heard: '프라이데이' });
  });

  it('"이 말에는 깨지 않기"로 등록한 발음은 무시', async () => {
    light = main = '브라이대';
    expect((await stt()).wake.found).toBe(true);
    srv.db.updateSection('voice', { wakeExclude: ['브라이대'] });
    // 발음 사전이 "브라이대"를 "프라이데이"로 고쳐도 깨지 않아야 함
    expect((await stt()).wake.found).toBe(false);
  });

  it('대화 기록을 지우면 호출어 기록도 지워짐 (들은 말 원문이 들어 있음)', async () => {
    expect((await api('/api/wake/log')).length).toBeGreaterThan(0);
    await fetch(srv.desktopUrl + '/api/history', { method: 'DELETE', headers: H() });
    expect(await api('/api/wake/log')).toEqual([]);
  });

  it('호출어 기록은 토큰 없이 볼 수 없음', async () => {
    expect((await fetch(srv.desktopUrl + '/api/wake/log')).status).toBe(401);
  });
});
