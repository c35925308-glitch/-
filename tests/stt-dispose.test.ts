// 음성 인식 엔진 정리: 시작 준비 중에 서버를 닫아도 whisper-server 프로세스가 남지 않아야 함
// (남으면 테스트·재시작마다 수백 MB씩 메모리를 차지하다가 다른 엔진이 강제 종료됨 – CI 기록)
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { WhisperEngine } from '../src/server/stt';
import { createJarvisServer } from '../src/server/server';

const ROOT = resolve(__dirname, '..');
const alive = (marker: string) => { try { return execFileSync('pgrep', ['-f', marker]).toString().trim().split('\n').filter(Boolean).length; } catch { return 0; } };

describe.skipIf(process.platform === 'win32')('음성 인식 엔진 정리', () => {
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-dispose-'));
    const tools = join(dir, 'tools', 'whisper');
    mkdirSync(tools, { recursive: true });
    mkdirSync(join(dir, 'models'));
    writeFileSync(join(dir, 'models', 'ggml-small.bin'), 'x');
    writeFileSync(join(dir, 'models', 'ggml-base.bin'), 'x');
    // 가짜 whisper-server: 응답 없이 30초 대기 (실행 중인지만 확인)
    writeFileSync(join(tools, 'whisper-server'), '#!/bin/sh\ni=0; while [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done\n');
    chmodSync(join(tools, 'whisper-server'), 0o755);
    return dir;
  };

  it('시작 준비 중에 dispose하면 프로세스를 만들지 않음', async () => {
    const dir = setup();
    const eng = new WhisperEngine({ url: 'http://127.0.0.1:18990', toolsDir: join(dir, 'tools'), modelsDir: join(dir, 'models'), model: 'ggml-small.bin', autoStart: true });
    const p = eng.ensureRunning().catch((e) => e.message);
    eng.dispose();
    expect(await p).toMatch(/중지/);
    await new Promise((r) => setTimeout(r, 300));
    expect(alive(dir)).toBe(0);
    await expect(eng.ensureRunning()).rejects.toThrow(/중지/); // 정리 후 다시 켜지지 않음
    rmSync(dir, { recursive: true, force: true });
  });

  it('실행이 시작된 뒤 dispose하면 프로세스를 끝냄', async () => {
    const dir = setup();
    const eng = new WhisperEngine({ url: 'http://127.0.0.1:18991', toolsDir: join(dir, 'tools'), modelsDir: join(dir, 'models'), model: 'ggml-small.bin', autoStart: true });
    const p = eng.ensureRunning().catch((e) => e.message);
    await new Promise((r) => setTimeout(r, 1500)); // ping 실패 후 프로세스 시작
    expect(alive(dir)).toBe(1);
    eng.dispose();
    expect(await p).toMatch(/중지|종료/);
    await new Promise((r) => setTimeout(r, 300));
    expect(alive(dir)).toBe(0);
    rmSync(dir, { recursive: true, force: true });
  });

  it('서버를 켜자마자 닫아도 whisper 엔진(주 엔진·호출어 엔진)이 남지 않음', async () => {
    const dir = setup();
    for (let i = 0; i < 3; i++) {
      const srv = await createJarvisServer({
        dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
        wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
        whisperUrl: 'http://127.0.0.1:18992', toolsDir: join(dir, 'tools'), modelsDir: join(dir, 'models'), log: () => {},
      });
      if (i === 2) await new Promise((r) => setTimeout(r, 1500));
      await srv.close();
    }
    await new Promise((r) => setTimeout(r, 2000));
    expect(alive(dir)).toBe(0);
    rmSync(dir, { recursive: true, force: true });
  }, 30000);
});
