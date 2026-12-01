// 음성 인식 차례 관리: 연결이 끊긴(화면이 닫힌) 요청은 인식하지 않고 건너뛴다
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { encodeWav } from '../src/shared/wav';

const ROOT = resolve(__dirname, '..');
let srv: JarvisServer;
let whisper: http.Server;
let dir: string;
const processed: number[] = [];
const bodies: string[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jarvis-sttq-'));
  // 가짜 whisper-server: 한 번에 하나씩, 600ms 걸림. 받은 음성 길이로 요청을 구분
  let busy = Promise.resolve();
  whisper = http.createServer((req, res) => {
    if (req.url !== '/inference') { res.end('ok'); return; }
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      busy = busy.then(() => new Promise<void>((done) => setTimeout(() => {
        const size = Buffer.concat(chunks).length;
        bodies.push(Buffer.concat(chunks).toString('latin1'));
        processed.push(size);
        res.end(JSON.stringify({ text: '안녕하세요' }));
        done();
      }, 600)));
    });
  });
  await new Promise<void>((r) => whisper.listen(0, '127.0.0.1', () => r()));
  srv = await createJarvisServer({
    dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
    wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
    whisperUrl: `http://127.0.0.1:${(whisper.address() as any).port}`, log: () => {},
  });
});
afterAll(async () => { await srv?.close(); whisper?.close(); rmSync(dir, { recursive: true, force: true }); });

const wav = (seconds: number) => encodeWav({ sampleRate: 16000, samples: new Float32Array(16000 * seconds).map((_, i) => Math.sin(i / 5) * 0.3) });
const stt = (body: Uint8Array, signal?: AbortSignal) => fetch(srv.desktopUrl + '/api/stt?mode=utterance', { method: 'POST', body: body as any, headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'audio/wav' }, signal });

describe('음성 인식 차례 관리', () => {
  it('끊긴 요청은 건너뛰고 다음 요청을 바로 처리', async () => {
    const a = stt(wav(1));
    await new Promise((r) => setTimeout(r, 100));
    const ac = new AbortController();
    const b = stt(wav(2), ac.signal).catch((e) => e.name);
    await new Promise((r) => setTimeout(r, 100));
    ac.abort(); // 화면을 닫은 것과 같음 (A를 처리하는 동안)
    const c = stt(wav(3));
    const t0 = Date.now();
    const [ra, rb, rc] = await Promise.all([a, b, c]);
    expect(ra.status).toBe(200);
    expect(rb).toBe('AbortError');
    expect(rc.status).toBe(200);
    expect((await rc.json()).text).toBe('안녕하세요');
    // whisper는 A와 C만 처리 (B는 건너뜀) → 약 1.2초 (B까지 처리했다면 1.8초 이상)
    expect(processed).toHaveLength(2);
    expect(Date.now() - t0).toBeLessThan(1700);
  });

  it('온도 대체는 후보 1개로만 (반복 환각 회복 + 잡음에서 빠르게)', () => {
    expect(bodies.length).toBeGreaterThan(0);
    for (const b of bodies) {
      expect(/name="temperature_inc"\r\n\r\n0\.2\r\n/.test(b), 'temperature_inc=0.2').toBe(true);
      expect(/name="best_of"\r\n\r\n1\r\n/.test(b), 'best_of=1').toBe(true);
    }
  });
});

describe('whisper 힌트(prompt)', () => {
  it('호출어 확인에는 힌트 없음, 일반 인식 힌트에는 "자비스"를 넣지 않음 (반복 환각 방지)', async () => {
    srv.db.addDictionary('날시', '날씨');
    srv.db.addDictionary('차비수', '자비스');
    const wav = encodeWav({ sampleRate: 16000, samples: new Float32Array(16000).map((_, i) => Math.sin(i / 5) * 0.3) });
    const post = (mode: string) => fetch(srv.desktopUrl + '/api/stt?mode=' + mode, { method: 'POST', body: wav as any, headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'audio/wav' } });
    const n0 = bodies.length;
    await (await post('wake')).json();
    expect(bodies[n0]).not.toContain('name="prompt"');
    await (await post('utterance')).json();
    const m = bodies[n0 + 1].match(/name="prompt"\r\n\r\n([^\r]*)\r\n/);
    expect(m).not.toBeNull();
    const prompt = Buffer.from(m![1], 'latin1').toString('utf8');
    expect(prompt).toContain('날씨');
    expect(prompt).not.toContain('자비스');
  });
});
