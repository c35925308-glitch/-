// 음성 인식 감시: whisper가 멈추면(반복 환각 등) 제한 시간 뒤 엔진을 다시 시작해 다음 인식이 막히지 않게 한다
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WhisperEngine } from '../src/server/stt';
import { postProcessTranscript, detectWakeWord } from '../src/shared/korean';
import { encodeWav } from '../src/shared/wav';

const isWin = process.platform === 'win32';

describe.skipIf(isWin)('음성 인식 감시 (가짜 whisper-server 실행)', () => {
  let dir: string;
  let engine: WhisperEngine;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-wd-'));
    const marker = join(dir, 'hung-once');
    // 가짜 whisper-server: 처음 실행된 프로세스는 /inference에 응답하지 않음(멈춤), 다시 시작된 프로세스는 정상 응답
    const fake = `#!/usr/bin/env node
const http = require('http'); const fs = require('fs');
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const hang = !fs.existsSync(${JSON.stringify(marker)});
if (hang) fs.writeFileSync(${JSON.stringify(marker)}, 'x');
http.createServer((req, res) => {
  if (req.url !== '/inference') return res.end('ok');
  let body = ''; req.on('data', (c) => { body += c.toString('latin1'); });
  req.on('end', () => { if (!hang) res.end(JSON.stringify({ text: body.includes('name="prompt"') ? '힌트있음' : '자비스' })); });
}).listen(port, '127.0.0.1');
`;
    const bin = join(dir, 'whisper', 'whisper-server');
    require('node:fs').mkdirSync(join(dir, 'whisper'), { recursive: true });
    require('node:fs').mkdirSync(join(dir, 'models'), { recursive: true });
    writeFileSync(bin, fake);
    chmodSync(bin, 0o755);
    writeFileSync(join(dir, 'models', 'ggml-small.bin'), 'x');
    engine = new WhisperEngine({ url: 'http://127.0.0.1:18191', toolsDir: dir, modelsDir: join(dir, 'models'), model: 'ggml-small.bin', autoStart: true });
    engine.minBudgetMs = 1500;
  });
  afterAll(() => { engine?.stop(); rmSync(dir, { recursive: true, force: true }); });

  it('멈춘 인식은 제한 시간 뒤 엔진을 다시 시작하고 힌트 없이 한 번 다시 인식', async () => {
    const wav = encodeWav({ sampleRate: 16000, samples: new Float32Array(16000) });
    const t0 = Date.now();
    // 첫 엔진은 멈춤 → 1.5초 뒤 재시작 → 힌트 없이 다시 인식해서 결과를 돌려준다 (사용자의 "자비스"를 잃지 않음)
    expect(await engine.transcribe(wav, '자비스', 0.2)).toBe('자비스');
    expect(Date.now() - t0).toBeLessThan(8000);
    expect(engine.timeouts).toBe(1);
    expect(existsSync(join(dir, 'hung-once'))).toBe(true);
    // 다시 시작된 엔진은 바로 응답
    const t1 = Date.now();
    expect(await engine.transcribe(wav, '', 0.2)).toBe('자비스');
    expect(Date.now() - t1).toBeLessThan(3000);
    // 음성 길이가 소수(예: 1.6593초)여도 제한 시간 계산이 오류 없이 동작
    expect(await engine.transcribe(wav, '', 1.6593)).toBe('자비스');
  }, 30000);
});

describe('반복 환각 정리 (CI에서 본 실제 출력)', () => {
  it('"자비스" 반복 + 잘린 글자 → 호출만 남고 질문으로 보내지 않음', () => {
    const raw = Array(30).fill('자비스').join(' ') + ' 자�';
    const { text } = postProcessTranscript(raw);
    expect(text).not.toContain('�');
    const w = detectWakeWord(text);
    expect(w.found).toBe(true);
    expect(w.rest.replace(/\s/g, '').length).toBeLessThan(2); // 인사 후 듣기 (질문으로 처리하지 않음)
  });
});

describe.skipIf(isWin)('처리 중에 연결이 끊긴 요청 (가짜 whisper-server 실행)', () => {
  let dir: string;
  let engine: WhisperEngine;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-cancel-'));
    const marker = join(dir, 'slow-once');
    // 처음 실행된 프로세스는 한 번 인식에 4초 (취소 불가), 다시 시작된 프로세스는 즉시 응답
    const fake = `#!/usr/bin/env node
const http = require('http'); const fs = require('fs');
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const slow = !fs.existsSync(${JSON.stringify(marker)});
if (slow) fs.writeFileSync(${JSON.stringify(marker)}, 'x');
let busyUntil = 0;
http.createServer((req, res) => {
  if (req.url !== '/inference') return res.end('ok');
  req.on('data', () => {}); req.on('end', () => {
    const start = Math.max(Date.now(), busyUntil); const dur = slow ? 4000 : 50; busyUntil = start + dur;
    setTimeout(() => { try { res.end(JSON.stringify({ text: '자비스' })); } catch {} }, busyUntil - Date.now());
  });
}).listen(port, '127.0.0.1');
`;
    require('node:fs').mkdirSync(join(dir, 'whisper'), { recursive: true });
    require('node:fs').mkdirSync(join(dir, 'models'), { recursive: true });
    writeFileSync(join(dir, 'whisper', 'whisper-server'), fake);
    chmodSync(join(dir, 'whisper', 'whisper-server'), 0o755);
    writeFileSync(join(dir, 'models', 'ggml-small.bin'), 'x');
    engine = new WhisperEngine({ url: 'http://127.0.0.1:18192', toolsDir: dir, modelsDir: join(dir, 'models'), model: 'ggml-small.bin', autoStart: true });
  });
  afterAll(() => { engine?.stop(); rmSync(dir, { recursive: true, force: true }); });

  it('처리 중에 화면이 닫히면 엔진을 다시 시작해 다음 "자비스"가 밀리지 않음', async () => {
    const wav = encodeWav({ sampleRate: 16000, samples: new Float32Array(16000) });
    await engine.ensureRunning();
    const ac = new AbortController();
    const first = engine.transcribe(wav, '', 3, ac.signal).catch((e) => e.name);
    await new Promise((r) => setTimeout(r, 300));
    ac.abort(); // 인식 도중 iPhone 화면을 닫음
    const t0 = Date.now();
    const next = await engine.transcribe(wav, '', 1);
    expect(await first).toBe('AbortError');
    expect(next).toBe('자비스');
    expect(engine.cancelledInFlight).toBe(1);
    // 다시 시작하지 않았다면 남은 약 3.7초를 기다려야 한다
    expect(Date.now() - t0).toBeLessThan(2500);
  }, 30000);
});
