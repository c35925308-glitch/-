// 서버 통합 테스트: 실제 whisper.cpp(설치된 경우) + 가짜 Ollama + 실제 SQLite + WebSocket
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import WebSocket from 'ws';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { decodeWav } from '../src/shared/wav';

const ROOT = resolve(__dirname, '..');
const WHISPER_BIN = process.env.WHISPER_SERVER_BIN;
const WHISPER_MODEL = process.env.WHISPER_MODEL;
const hasWhisper = !!(WHISPER_BIN && WHISPER_MODEL && existsSync(WHISPER_BIN) && existsSync(WHISPER_MODEL));
const hasEspeak = (() => { try { execFileSync('espeak-ng', ['--version']); return true; } catch { return false; } })();

let srv: JarvisServer;
let ollama: http.Server;
let dataDir: string;
let lastOllamaBody: any = null;

function speak(text: string): Buffer {
  const f = join(dataDir, `say-${Date.now()}.wav`);
  execFileSync('espeak-ng', ['-v', 'ko', '-s', '140', '-w', f, text]);
  return readFileSync(f);
}

async function api(path: string, init: RequestInit = {}) {
  const r = await fetch(srv.desktopUrl + path, { ...init, headers: { 'x-jarvis-token': srv.desktopToken, ...(init.headers ?? {}) } });
  return r;
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'jarvis-test-'));
  // 가짜 Ollama: 스트리밍 NDJSON
  ollama = http.createServer((req, res) => {
    if (req.url === '/api/tags') { res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] })); return; }
    if (req.url === '/api/chat') {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        lastOllamaBody = JSON.parse(b);
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        const parts = ['오늘 서울은 ', '맑습니다. ', '기온은 3.5도', '입니다! 우산은 ', '필요 없어요'];
        for (const p of parts) res.write(JSON.stringify({ message: { content: p }, done: false }) + '\n');
        res.end(JSON.stringify({ message: { content: '' }, done: true }) + '\n');
      });
      return;
    }
    res.statusCode = 404; res.end();
  });
  await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', () => r()));
  const ollamaPort = (ollama.address() as any).port;

  srv = await createJarvisServer({
    dataDir,
    staticDir: join(ROOT, 'src', 'renderer'),
    assetsDir: join(ROOT, 'assets'),
    configDir: join(dataDir, 'config'),
    wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'),
    desktopPort: 0,
    mobilePortOverride: 0,
    certPortOverride: 0,
    whisperUrl: 'http://127.0.0.1:18178',
    log: () => {},
  });
  await api('/api/settings', { method: 'PUT', body: JSON.stringify({ ai: { ollamaUrl: `http://127.0.0.1:${ollamaPort}` } }) });
});

afterAll(async () => {
  await srv?.close();
  ollama?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('보안', () => {
  it('토큰 없으면 거부', async () => {
    const r = await fetch(srv.desktopUrl + '/api/settings');
    expect(r.status).toBe(401);
  });
  it('데스크톱 서버는 127.0.0.1에만 열린다', () => {
    expect(srv.desktopUrl.startsWith('http://127.0.0.1:')).toBe(true);
  });
  it('경로 탈출 차단', async () => {
    const r = await fetch(srv.desktopUrl + '/..%2f..%2fpackage.json');
    expect([403, 404]).toContain(r.status);
  });
});

describe('설정 (SQLite + JSON 자동 저장)', () => {
  it('기본값과 저장', async () => {
    const s = await (await api('/api/settings')).json();
    expect(s.voice.pauseSeconds).toBe(10);
    expect(s.theme.color).toBe('#38bdf8');
    const u = await (await api('/api/settings', { method: 'PUT', body: JSON.stringify({ voice: { speed: 1.2 } }) })).json();
    expect(u.voice.speed).toBe(1.2);
    const f = JSON.parse(readFileSync(join(dataDir, 'config', 'VOICE_SETTINGS.json'), 'utf8'));
    expect(f.speed).toBe(1.2);
    srv.db.flush();
    expect(existsSync(join(dataDir, 'jarvis.db'))).toBe(true);
  });
  it('기본 설정 복원', async () => {
    const s = await (await api('/api/settings/reset', { method: 'POST' })).json();
    expect(s.voice.speed).toBe(1.0);
    await api("/api/settings", { method: "PUT", body: JSON.stringify({ ai: { ollamaUrl: `http://127.0.0.1:${(ollama.address() as any).port}` } }) });
  });
});

describe('AI 대화 (Ollama 스트리밍)', () => {
  it('문장 단위로 스트리밍하고 기록을 저장', async () => {
    const r = await api('/api/chat', { method: 'POST', body: JSON.stringify({ text: '점심 메뉴 추천해 줘?' }) });
    expect(r.status).toBe(200);
    const lines = (await r.text()).trim().split('\n').map((l) => JSON.parse(l));
    const sentences = lines.filter((l) => l.type === 'sentence').map((l) => l.text);
    expect(sentences).toEqual(['오늘 서울은 맑습니다.', '기온은 3.5도입니다!', '우산은 필요 없어요']);
    expect(lines.at(-1).type).toBe('done');
    expect(lastOllamaBody.messages[0].role).toBe('system');
    expect(lastOllamaBody.model).toBe('exaone3.5:7.8b');
    // 이전 대화 기억: 두 번째 요청에 첫 대화가 포함됨
    await (await api('/api/chat', { method: 'POST', body: JSON.stringify({ text: '내일은?' }) })).text();
    const contents = lastOllamaBody.messages.map((m: any) => m.content);
    expect(contents).toContain('점심 메뉴 추천해 줘?');
    const hist = await (await api('/api/history')).json();
    expect(hist.length).toBe(4);
  });
  it('Ollama가 꺼져 있으면 정확히 안내', async () => {
    await api('/api/settings', { method: 'PUT', body: JSON.stringify({ ai: { ollamaUrl: 'http://127.0.0.1:1' } }) });
    const r = await api('/api/chat', { method: 'POST', body: JSON.stringify({ text: '안녕' }) });
    expect(r.status).toBe(503);
    expect((await r.json()).error).toContain('Ollama가 실행되고 있지 않습니다');
    await api('/api/settings', { method: 'PUT', body: JSON.stringify({ ai: { ollamaUrl: `http://127.0.0.1:${(ollama.address() as any).port}` } }) });
  });
});

describe('iPhone 연결 (QR 코드 + 기기 등록 + WebSocket 동기화)', () => {
  it('등록 전에는 거부, 코드로 등록 후 허용, 해제 후 다시 거부', async () => {
    expect(srv.mobileInfo.running).toBe(true);
    const agent = new https.Agent({ rejectUnauthorized: false });
    const mobile = (path: string, init: any = {}) =>
      new Promise<{ status: number; body: any }>((res, rej) => {
        const req = https.request({ host: '127.0.0.1', port: srv.mobileInfo.httpsPort, path, method: init.method ?? 'GET', agent, headers: { 'content-type': 'application/json', ...(init.headers ?? {}) } }, (r) => {
          let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => res({ status: r.statusCode!, body: b ? JSON.parse(b) : null }));
        });
        req.on('error', rej);
        if (init.body) req.write(init.body);
        req.end();
      });
    expect((await mobile('/api/settings')).status).toBe(401);
    const start = await (await api('/api/pair/start', { method: 'POST' })).json();
    expect(start.qr).toContain('<svg');
    expect(start.url).toContain('/?pair=' + start.code);
    expect((await mobile('/api/pair', { method: 'POST', body: JSON.stringify({ code: '000000', name: 'x' }) })).status).toBe(403);
    const paired = await mobile('/api/pair', { method: 'POST', body: JSON.stringify({ code: start.code, name: '내 iPhone' }) });
    expect(paired.status).toBe(200);
    const token = paired.body.token;
    // 한 번 쓴 코드는 재사용 불가
    expect((await mobile('/api/pair', { method: 'POST', body: JSON.stringify({ code: start.code }) })).status).toBe(410);
    expect((await mobile('/api/settings', { headers: { 'x-jarvis-token': token } })).status).toBe(200);
    // iPhone은 PC 시스템 명령 불가
    expect((await mobile('/api/command', { method: 'POST', headers: { 'x-jarvis-token': token }, body: JSON.stringify({ cmd: 'wallpaper-apply' }) })).status).toBe(403);

    // WebSocket 동기화: iPhone이 발음 사전을 추가하면 PC에 실시간 반영
    const wsDesk = new WebSocket(srv.desktopUrl.replace('http', 'ws') + '/ws?token=' + srv.desktopToken);
    const got = new Promise<any>((resolveP) => wsDesk.on('message', (d) => { const m = JSON.parse(String(d)); if (m.type === 'dictionary') resolveP(m); }));
    await new Promise((r) => wsDesk.once('open', r));
    await mobile('/api/dictionary', { method: 'POST', headers: { 'x-jarvis-token': token }, body: JSON.stringify({ heard: '날시', intended: '날씨' }) });
    const m = await got;
    expect(m.dictionary.some((d: any) => d.heard === '날시')).toBe(true);
    wsDesk.close();

    // 연결 해제
    await api('/api/devices/' + paired.body.id, { method: 'DELETE' });
    expect((await mobile('/api/settings', { headers: { 'x-jarvis-token': token } })).status).toBe(401);
  });
  it('인증서 안내 페이지와 CA 인증서 제공', async () => {
    const r = await fetch(`http://127.0.0.1:${srv.mobileInfo.certPort}/`);
    expect(await r.text()).toContain('인증서 신뢰 설정');
    const c = await fetch(`http://127.0.0.1:${srv.mobileInfo.certPort}/JARVIS_CA.crt`);
    expect(c.headers.get('content-type')).toContain('x509');
  });
});

describe.skipIf(!hasEspeak)('한국어 음성 합성 (espeak-ng, 남성 중저음 변환)', () => {
  it('WAV 생성, 24kHz, 중저음 프리셋은 원음보다 피치가 낮다', async () => {
    const r = await api('/api/tts', { method: 'POST', body: JSON.stringify({ text: '네, 자비스입니다.' }) });
    expect(r.status).toBe(200);
    const wav = decodeWav(new Uint8Array(await r.arrayBuffer()));
    expect(wav.sampleRate).toBe(24000);
    expect(wav.samples.length).toBeGreaterThan(24000 * 0.5);
    const r2 = await api('/api/tts', { method: 'POST', body: JSON.stringify({ text: '네, 자비스입니다.', preview: { pitchPreset: 'natural' } }) });
    const wav2 = decodeWav(new Uint8Array(await r2.arrayBuffer()));
    // 같은 속도 설정이면 길이는 비슷해야 한다 (속도는 유지, 피치만 변경)
    expect(Math.abs(wav.samples.length - wav2.samples.length) / wav2.samples.length).toBeLessThan(0.15);
    expect(zeroCrossRate(wav.samples)).toBeLessThan(zeroCrossRate(wav2.samples));
  });
});

function zeroCrossRate(s: Float32Array) { let z = 0; for (let i = 1; i < s.length; i++) if ((s[i - 1] < 0) !== (s[i] < 0)) z++; return z / s.length; }

describe.skipIf(!hasWhisper || !hasEspeak)('실제 음성 인식 (whisper.cpp) + 개인 발음 맞춤', () => {
  beforeAll(async () => {
    process.env.WHISPER_SERVER_BIN = WHISPER_BIN;
    process.env.WHISPER_MODEL = WHISPER_MODEL;
    await srv.whisper.ensureRunning();
  }, 120000);

  it('한국어 음성을 인식하고 상태를 보고', async () => {
    const h = await (await api('/api/health')).json();
    expect(h.stt.ok).toBe(true);
    const r = await api('/api/stt', { method: 'POST', body: speak('안녕하세요') });
    const j = await r.json();
    expect(r.status).toBe(200);
    expect(j.text.length).toBeGreaterThan(0);
  });

  it('부정확한 발음의 호출어를 발음 사전 등록 후 인식', async () => {
    const audio = speak('자비스, 오늘 날씨 알려줘');
    const before = await (await api('/api/stt', { method: 'POST', body: audio })).json();
    const heardWake = before.raw.split(/[\s,.]+/)[0];
    if (!before.wake.found) {
      // 사용자가 "이 말은 자비스입니다"라고 확인 → 사전에 등록
      await api('/api/dictionary', { method: 'POST', body: JSON.stringify({ heard: heardWake, intended: '자비스' }) });
      const after = await (await api('/api/stt', { method: 'POST', body: audio })).json();
      expect(after.wake.found).toBe(true);
      expect(after.text.startsWith('자비스')).toBe(true);
    } else {
      expect(before.wake.found).toBe(true);
    }
  });
});
