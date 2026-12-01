// 종료: 처리 중인 요청이 있어도 서버 종료가 끝나야 함 (프로그램이 꺼지지 않고 멈추는 문제)
import { describe, it, expect } from 'vitest';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJarvisServer } from '../src/server/server';
import { encodeWav } from '../src/shared/wav';

const ROOT = resolve(__dirname, '..');

describe('서버 종료', () => {
  it('응답을 기다리는 요청과 열린 연결이 있어도 몇 초 안에 종료', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-close-'));
    // 답하지 않는 whisper-server (인식 요청이 계속 처리 중인 상태)
    const hang = http.createServer(() => {});
    await new Promise<void>((r) => hang.listen(0, '127.0.0.1', () => r()));
    const srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
      whisperUrl: `http://127.0.0.1:${(hang.address() as any).port}`, log: () => {},
    });
    const wav = encodeWav({ sampleRate: 16000, samples: new Float32Array(16000).map((_, i) => Math.sin(i / 5) * 0.3) });
    const pending = fetch(srv.desktopUrl + '/api/stt?mode=utterance', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'audio/wav' }, body: wav as any }).catch(() => 'closed');
    // 응답 중인 요청 + 연결만 열어 둔 요청(keep-alive)
    const agent = new http.Agent({ keepAlive: true });
    await new Promise((r) => http.get(srv.desktopUrl + '/api/ping', { agent }, (res) => { res.resume(); res.on('end', r); }));
    await new Promise((r) => setTimeout(r, 300));
    const t0 = Date.now();
    await srv.close();
    const took = Date.now() - t0;
    expect(took).toBeLessThan(4000);
    expect(await pending).toBe('closed');
    agent.destroy();
    hang.closeAllConnections();
    hang.close();
    rmSync(dir, { recursive: true, force: true });
  }, 30000);
});
