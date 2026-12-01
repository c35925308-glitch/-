// 보안 점검 공격 시도 테스트: 모든 공격은 "실패해야 정상"
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { mkdtempSync, existsSync, rmSync, statSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import WebSocket from 'ws';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { encodeWav } from '../src/shared/wav';
import { isOwnUrl } from '../src/shared/security';
import { ALLOWED_APPS } from '../src/shared/assistant';

const ROOT = resolve(__dirname, '..');
let srv: JarvisServer;
let dir: string;
let whisper: http.Server;
const launched: Array<{ cmd: string; args: string[] }> = [];

/** 원하는 Host 헤더와 경로를 그대로 보내는 요청 (fetch는 경로를 정리하고 Host를 바꾸지 못함) */
function raw(port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: Buffer | string } = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolveP, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: opts.headers ?? {} }, (r) => {
      let b = '';
      r.on('data', (c) => (b += c));
      r.on('end', () => resolveP({ status: r.statusCode ?? 0, headers: r.headers, body: b }));
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}
const port = () => Number(new URL(srv.desktopUrl).port);
const auth = { 'x-jarvis-token': '' };
const agent = new https.Agent({ rejectUnauthorized: false });
function mobile(path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
  return new Promise<{ status: number; body: any }>((resolveP, reject) => {
    const req = https.request({ host: '127.0.0.1', port: srv.mobileInfo.httpsPort, path, method: init.method ?? 'GET', agent, headers: { 'content-type': 'application/json', ...(init.headers ?? {}) } }, (r) => {
      let b = '';
      r.on('data', (c) => (b += c));
      r.on('end', () => { let body: any = b; try { body = JSON.parse(b); } catch { /* */ } resolveP({ status: r.statusCode ?? 0, body }); });
    });
    req.on('error', reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}
const wsOpen = (url: string, headers: Record<string, string> = {}) => new Promise<string>((r) => {
  const ws = new WebSocket(url, { headers, rejectUnauthorized: false });
  ws.on('message', () => { ws.close(); r('열림'); });
  ws.on('error', () => r('거부'));
  ws.on('unexpected-response', () => r('거부'));
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jarvis-sec-'));
  whisper = http.createServer((req, res) => { req.resume(); req.on('end', () => res.end(JSON.stringify({ text: '안녕하세요' }))); });
  await new Promise<void>((r) => whisper.listen(0, '127.0.0.1', () => r()));
  srv = await createJarvisServer({
    dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
    wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
    whisperUrl: `http://127.0.0.1:${(whisper.address() as any).port}`, log: () => {},
    appLauncher: (cmd, args) => launched.push({ cmd, args }),
  });
  auth['x-jarvis-token'] = srv.desktopToken;
});
afterAll(async () => { await srv?.close(); whisper?.close(); rmSync(dir, { recursive: true, force: true }); });

describe('로컬 서버: 토큰', () => {
  it('토큰 없음 / 틀린 토큰 / 길이만 같은 토큰 / 아주 긴 토큰은 모두 거부', async () => {
    const wrong = srv.desktopToken.slice(0, -1) + (srv.desktopToken.endsWith('a') ? 'b' : 'a');
    for (const t of [undefined, 'x', wrong, 'a'.repeat(5000)]) {
      const r = await raw(port(), '/api/settings', { headers: t ? { 'x-jarvis-token': t } : {} });
      expect(r.status, String(t).slice(0, 10)).toBe(401);
    }
  });
  it('주소(?token=)에 넣은 토큰은 HTTP API에서 받지 않음 (기록·공유로 새는 것 방지)', async () => {
    expect((await raw(port(), '/api/settings?token=' + srv.desktopToken)).status).toBe(401);
    expect((await raw(port(), '/api/settings', { headers: auth })).status).toBe(200);
  });
});

describe('로컬 서버: 경로 탈출', () => {
  const attempts = ['/../../../../etc/passwd', '/%2e%2e/%2e%2e/%2e%2e/etc/passwd', '/assets-brand/..%2f..%2fpackage.json', '/..%5c..%5cpackage.json', '/%2e%2e%2fpackage.json', '/panel.html%00.png', '/%E0%A4%A'];
  for (const a of attempts) {
    it(`${a} → 파일을 내주지 않음`, async () => {
      const r = await raw(port(), a);
      expect(r.status).not.toBe(200);
      expect(r.body).not.toContain('root:');
      expect(r.body).not.toContain('"devDependencies"');
    });
  }
  it('정상 파일은 열림 (비교 기준)', async () => {
    expect((await raw(port(), '/panel.html')).status).toBe(200);
  });
});

describe('로컬 서버: 요청 크기 제한', () => {
  it('1MB 넘는 JSON은 거부', async () => {
    const big = JSON.stringify({ text: 'a'.repeat(2 * 1024 * 1024) });
    const r = await fetch(srv.desktopUrl + '/api/memos', { method: 'POST', headers: auth, body: big }).catch(() => null);
    expect(r === null || r.status >= 400).toBe(true);
  });
  it('12MB 넘는 음성은 거부', async () => {
    const r = await fetch(srv.desktopUrl + '/api/stt?mode=utterance', { method: 'POST', headers: { ...auth, 'content-type': 'audio/wav' }, body: new Uint8Array(13 * 1024 * 1024) as any }).catch(() => null);
    expect(r === null || r.status >= 400).toBe(true);
  });
  it('WebSocket 메시지는 64KB까지만', async () => {
    const closed = await new Promise<number>((r) => {
      const ws = new WebSocket(srv.desktopUrl.replace('http', 'ws') + '/ws?token=' + srv.desktopToken);
      ws.on('open', () => ws.send('x'.repeat(100 * 1024)));
      ws.on('close', (code) => r(code));
    });
    expect(closed).toBe(1009); // Message too big
    // 서버는 계속 동작
    expect((await raw(port(), '/api/ping')).status).toBe(200);
    expect(await wsOpen(srv.desktopUrl.replace('http', 'ws') + '/ws?token=' + srv.desktopToken)).toBe('열림');
  });
});

describe('로컬 서버: WebSocket 인증', () => {
  const url = () => srv.desktopUrl.replace('http', 'ws') + '/ws';
  it('토큰 없음/틀린 토큰은 연결 거부, 올바른 토큰만 연결', async () => {
    expect(await wsOpen(url())).toBe('거부');
    expect(await wsOpen(url() + '?token=nope')).toBe('거부');
    expect(await wsOpen(url() + '?token=' + srv.desktopToken)).toBe('열림');
  });
});

describe('로컬 서버: 다른 웹사이트에서 호출 (CORS/CSRF, DNS 리바인딩)', () => {
  it('다른 사이트(Origin)에서 온 요청에 허용 헤더를 주지 않고, 토큰 없이는 아무것도 못 함', async () => {
    const r = await raw(port(), '/api/emergency-stop', { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'text/plain' }, body: '{}' });
    expect(r.status).toBe(401);
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    const pre = await raw(port(), '/api/settings', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'PUT', 'access-control-request-headers': 'x-jarvis-token' } });
    expect(pre.headers['access-control-allow-origin']).toBeUndefined();
    expect(pre.headers['access-control-allow-headers']).toBeUndefined();
  });
  it('다른 주소(Host)로 들어온 요청은 거부 (DNS 리바인딩)', async () => {
    expect((await raw(port(), '/panel.html', { headers: { host: 'evil.example:' + port() } })).status).toBe(403);
    expect((await raw(port(), '/api/ping', { headers: { host: 'attacker.test' } })).status).toBe(403);
    expect((await raw(port(), '/api/ping', { headers: { host: '127.0.0.1:' + port() } })).status).toBe(200);
    expect((await raw(port(), '/api/ping', { headers: { host: 'localhost:' + port() } })).status).toBe(200);
  });
  it('다른 주소(Host)로 온 WebSocket은 토큰이 맞아도 거부', async () => {
    expect(await wsOpen(srv.desktopUrl.replace('http', 'ws') + '/ws?token=' + srv.desktopToken, { host: 'evil.example' })).toBe('거부');
  });
  it('데스크톱 서버는 127.0.0.1에서만 열림', () => {
    expect(new URL(srv.desktopUrl).hostname).toBe('127.0.0.1');
  });
});

describe('iPhone 연결', () => {
  it('연결 코드는 6자리, 5번 틀리면 코드가 폐기되어 맞는 코드도 안 됨', async () => {
    const start = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: auth })).json();
    expect(start.code).toMatch(/^\d{6}$/);
    for (let i = 0; i < 5; i++) expect((await mobile('/api/pair', { method: 'POST', body: JSON.stringify({ code: String(100000 + i) }) })).status).toBe(403);
    expect((await mobile('/api/pair', { method: 'POST', body: JSON.stringify({ code: start.code }) })).status).toBe(429);
    expect((await mobile('/api/pair', { method: 'POST', body: JSON.stringify({ code: start.code }) })).status).toBe(410);
  });
  it('연결 코드가 없을 때 추측은 모두 실패, 숫자가 아닌 값·배열·객체도 실패', async () => {
    const start = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: auth })).json();
    for (const code of [Number(start.code), [start.code], { code: start.code }, start.code + ' ']) {
      const r = await mobile('/api/pair', { method: 'POST', body: JSON.stringify({ code }) });
      expect(r.status, JSON.stringify(code)).not.toBe(200);
    }
  });
  it('iPhone 토큰은 해시로만 저장, 해제하면 HTTP와 WebSocket 모두 즉시 차단', async () => {
    const start = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: auth })).json();
    const paired = await mobile('/api/pair', { method: 'POST', body: JSON.stringify({ code: start.code, name: '테스트폰' }) });
    expect(paired.status).toBe(200);
    const token = paired.body.token as string;
    const dbFile = require('node:fs').readFileSync(join(dir, 'jarvis.db'));
    expect(dbFile.includes(Buffer.from(token))).toBe(false); // 원래 토큰은 저장하지 않음
    expect((await mobile('/api/settings', { headers: { 'x-jarvis-token': token } })).status).toBe(200);
    // WebSocket 연결해 둔 상태에서 PC가 해제
    const ws = new WebSocket(`wss://127.0.0.1:${srv.mobileInfo.httpsPort}/ws?token=${token}`, { rejectUnauthorized: false });
    await new Promise((r) => ws.once('message', r));
    const closed = new Promise<number>((r) => ws.on('close', (c) => r(c)));
    await fetch(srv.desktopUrl + '/api/devices/' + paired.body.id, { method: 'DELETE', headers: auth });
    expect(await closed).toBe(4001);
    expect((await mobile('/api/settings', { headers: { 'x-jarvis-token': token } })).status).toBe(401);
    expect(await wsOpen(`wss://127.0.0.1:${srv.mobileInfo.httpsPort}/ws?token=${token}`)).toBe('거부');
  });
  it('등록된 iPhone도 PC 전용 기능은 못 씀 (프로그램 실행, 모델 변경, 연결 코드 만들기, PC 설정)', async () => {
    const start = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: auth })).json();
    const token = (await mobile('/api/pair', { method: 'POST', body: JSON.stringify({ code: start.code, name: 'p2' }) })).body.token;
    const h = { 'x-jarvis-token': token };
    expect((await mobile('/api/apps/open', { method: 'POST', headers: h, body: JSON.stringify({ app: ALLOWED_APPS[0].id }) })).status).toBe(403);
    expect((await mobile('/api/stt/model', { method: 'POST', headers: h, body: JSON.stringify({ model: 'ggml-base.bin' }) })).status).toBe(403);
    expect((await mobile('/api/pair/start', { method: 'POST', headers: h })).status).toBe(403);
    const before = (await mobile('/api/settings', { headers: h })).body;
    await mobile('/api/settings', { method: 'PUT', headers: h, body: JSON.stringify({ desktop: { autoLaunch: !before.desktop.autoLaunch }, ai: { ollamaUrl: 'http://evil.example' } }) });
    const after = (await mobile('/api/settings', { headers: h })).body;
    expect(after.desktop).toEqual(before.desktop);
    expect(after.ai.ollamaUrl).toBe(before.ai.ollamaUrl);
    expect(launched).toHaveLength(0);
  });
  it('PC 화면(panel/overlay)은 iPhone 서버에서 열리지 않음', async () => {
    expect((await mobile('/panel.html')).status).toBe(404);
    expect((await mobile('/overlay.html')).status).toBe(404);
  });
  it('인증서 개인 키 파일은 본인만 읽기 가능 (Windows는 사용자 폴더 권한으로 보호)', () => {
    const certDir = join(dir, 'certs');
    const keys = readdirSync(certDir).filter((f) => /key/i.test(f));
    expect(keys.length).toBeGreaterThan(0);
    if (process.platform !== 'win32') for (const k of keys) expect(statSync(join(certDir, k)).mode & 0o077, k).toBe(0);
  });
});

describe('PC 프로그램 열기', () => {
  it('허용 목록 밖의 이름·명령어·경로는 실행 불가', async () => {
    for (const app of ['cmd', 'powershell', 'calc.exe & del C:\\*', '../../Windows/System32/cmd.exe', '__proto__', 'constructor']) {
      const r = await fetch(srv.desktopUrl + '/api/apps/open', { method: 'POST', headers: auth, body: JSON.stringify({ app }) });
      expect(r.status, app).toBe(400);
    }
    expect(launched).toHaveLength(0);
  });
  it('허용된 프로그램은 고정된 실행 파일과 인수로만 실행 (요청 값이 명령에 섞이지 않음)', async () => {
    const app = ALLOWED_APPS[0];
    await fetch(srv.desktopUrl + '/api/apps/open', { method: 'POST', headers: auth, body: JSON.stringify({ app: app.id, args: ['/c', 'del'], cmd: 'cmd.exe' }) });
    expect(launched).toEqual([{ cmd: app.win.cmd, args: [...app.win.args] }]);
    launched.length = 0;
  });
  it('기본 실행기는 셸을 쓰지 않음', () => {
    const src = require('node:fs').readFileSync(join(ROOT, 'src', 'server', 'server.ts'), 'utf8');
    expect(src).toMatch(/spawn\(cmd, args, \{[^}]*shell: false/);
    expect(src).not.toMatch(/\bexec\(|execSync\(|shell: true/);
  });
});

describe('설정 값으로 다른 파일 가리키기', () => {
  it('음성 인식 모델 이름에 폴더 경로를 넣어도 무시', async () => {
    for (const bad of ['../../../etc/passwd', '..\\..\\x.bin', '/abs/ggml-small.bin', 'ggml-x.bin/../../y']) {
      const r = await (await fetch(srv.desktopUrl + '/api/settings', { method: 'PUT', headers: auth, body: JSON.stringify({ voice: { whisperModel: bad } }) })).json();
      expect(r.voice.whisperModel, bad).toMatch(/^ggml-[\w.-]+\.bin$/);
    }
    const r = await fetch(srv.desktopUrl + '/api/stt/model', { method: 'POST', headers: auth, body: JSON.stringify({ model: '../jarvis.db' }) });
    expect(r.status).toBe(400);
  });
});

describe('개인정보', () => {
  const wav = encodeWav({ sampleRate: 16000, samples: new Float32Array(16000).map((_, i) => Math.sin(i / 5) * 0.3) });
  const stt = () => fetch(srv.desktopUrl + '/api/stt?mode=utterance', { method: 'POST', headers: { ...auth, 'content-type': 'audio/wav' }, body: wav as any });
  it('동의하지 않으면 음성 녹음 파일을 만들지 않음, 동의하면 PC 데이터 폴더에만 저장', async () => {
    await (await stt()).json();
    expect(existsSync(join(dir, 'recordings'))).toBe(false);
    await fetch(srv.desktopUrl + '/api/settings', { method: 'PUT', headers: auth, body: JSON.stringify({ voice: { saveRecordingsConsent: true } }) });
    await (await stt()).json();
    expect(readdirSync(join(dir, 'recordings')).length).toBeGreaterThan(0);
    await fetch(srv.desktopUrl + '/api/settings', { method: 'PUT', headers: auth, body: JSON.stringify({ voice: { saveRecordingsConsent: false } }) });
  });
  it('서버 로그에 대화 내용이 남지 않음', async () => {
    const lines: string[] = [];
    const d2 = mkdtempSync(join(tmpdir(), 'jarvis-sec-log-'));
    const s2 = await createJarvisServer({
      dataDir: d2, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
      whisperUrl: `http://127.0.0.1:${(whisper.address() as any).port}`, log: (...a) => lines.push(a.join(' ')),
    });
    const h = { 'x-jarvis-token': s2.desktopToken };
    await (await fetch(s2.desktopUrl + '/api/stt?mode=utterance', { method: 'POST', headers: { ...h, 'content-type': 'audio/wav' }, body: wav as any })).json();
    await fetch(s2.desktopUrl + '/api/memos', { method: 'POST', headers: h, body: JSON.stringify({ text: '비밀메모내용' }) });
    await fetch(s2.desktopUrl + '/api/chat', { method: 'POST', headers: h, body: JSON.stringify({ text: '비밀질문내용' }) }).then((r) => r.text()).catch(() => '');
    await s2.close();
    rmSync(d2, { recursive: true, force: true });
    const all = lines.join('\n');
    expect(all).not.toContain('안녕하세요');
    expect(all).not.toContain('비밀메모내용');
    expect(all).not.toContain('비밀질문내용');
  });
  it('대화 기록을 지우면 음성 인식 기록(들은 말 원문)도 지워짐', async () => {
    await (await stt()).json();
    expect(srv.db.recentRecognitions(10).length).toBeGreaterThan(0);
    await fetch(srv.desktopUrl + '/api/history', { method: 'DELETE', headers: auth });
    expect(srv.db.recentRecognitions(10)).toHaveLength(0);
  });
  it('음성 인식 기록은 최근 500개까지만 보관', () => {
    for (let i = 0; i < 520; i++) srv.db.logRecognition('r' + i, 'c' + i);
    const all = srv.db.recentRecognitions(1000);
    expect(all.length).toBeLessThanOrEqual(501);
    expect(all[0].raw).toBe('r519');
  });
});

describe('Electron 화면 주소 검사', () => {
  const base = 'http://127.0.0.1:1234';
  it('자비스 화면만 허용 (포트가 비슷한 다른 로컬 페이지, 다른 사이트, 이상한 주소는 거부)', () => {
    expect(isOwnUrl('http://127.0.0.1:1234/panel.html', base)).toBe(true);
    expect(isOwnUrl('http://127.0.0.1:1234/', base)).toBe(true);
    for (const u of ['http://127.0.0.1:12345/panel.html', 'http://127.0.0.1:1234.evil.example/', 'http://127.0.0.1:1234@evil.example/', 'https://127.0.0.1:1234/', 'http://localhost:1234/', 'file:///C:/Windows/', 'javascript:alert(1)', '', undefined, 'not a url']) {
      expect(isOwnUrl(u as any, base), String(u)).toBe(false);
    }
  });
  it('Electron 창 보안 설정과 IPC 검사가 코드에 있음', () => {
    const src = require('node:fs').readFileSync(join(ROOT, 'src', 'main', 'main.ts'), 'utf8');
    expect(src).toContain('contextIsolation: true');
    expect(src).toContain('nodeIntegration: false');
    expect(src).toContain('sandbox: true');
    expect(src).toContain('webSecurity: true');
    expect(src).not.toMatch(/startsWith\(srv\.desktopUrl/);
    const ipc = src.slice(src.indexOf('function registerIpc'));
    // desktop:token(자체 검사) 외의 모든 채널은 own() 검사를 거치는 on/handle로 등록
    expect((ipc.slice(0, ipc.indexOf('\n}\n')).match(/ipcMain\.(on|handle)\('/g) ?? []).length).toBe(1);
    const pre = require('node:fs').readFileSync(join(ROOT, 'src', 'main', 'preload.ts'), 'utf8');
    // ipcRenderer 자체를 화면에 넘기지 않고, 허용 목록에 있는 채널만 보냄
    expect(pre).not.toMatch(/exposeInMainWorld\([^,]+,\s*ipcRenderer\s*\)|ipcRenderer\s*:\s*ipcRenderer|\{\s*ipcRenderer\s*\}\s*\)/);
    expect(pre).toMatch(/SEND\.has\(channel\)/);
    expect(pre).toMatch(/INVOKE\.has\(channel\)/);
  });
});

describe('대기 서버 포트에 이상한 데이터', () => {
  it('HTTP가 아닌 데이터를 보내도 서버가 죽지 않음', async () => {
    await new Promise<void>((r) => { const s = net.connect(port(), '127.0.0.1', () => { s.write(Buffer.from([0, 1, 2, 255, 13, 10, 13, 10])); setTimeout(() => { s.destroy(); r(); }, 200); }); s.on('error', () => r()); });
    expect((await raw(port(), '/api/ping')).status).toBe(200);
  });
});
