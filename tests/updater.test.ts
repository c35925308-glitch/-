// 업데이트 알림: 가짜 릴리스 서버로 새 버전 있음/없음/검증 실패/네트워크 끊김, 누르기 전에는 아무것도 받지 않음
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createJarvisServer, type JarvisServer, VERSION } from '../src/server/server';
import { compareVersions, writeInstallerScript } from '../src/server/updater';

const ROOT = resolve(__dirname, '..');
const EXE = Buffer.from('MZ-fake-new-jarvis-exe-' + 'x'.repeat(200000));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex').toUpperCase();

let release: http.Server;
let base = '';
const reqs: Array<{ url: string; headers: http.IncomingHttpHeaders; method: string }> = [];
let mode: 'new' | 'same' | 'none' | 'badsha' | 'noasset' | 'down' = 'new';

beforeAll(async () => {
  release = http.createServer((req, res) => {
    reqs.push({ url: req.url!, headers: req.headers, method: req.method! });
    req.resume();
    if (mode === 'down') return req.socket.destroy();
    if (req.url === '/repos/c35925308-glitch/-/releases/latest') {
      if (mode === 'none') { res.statusCode = 404; return res.end('{}'); }
      const tag = mode === 'same' ? 'v' + VERSION : 'v99.1.0';
      const assets = mode === 'noasset' ? [] : [
        { name: 'ASTRA_JARVIS.exe', size: EXE.length, browser_download_url: `${base}/dl/ASTRA_JARVIS.exe` },
        { name: 'ASTRA_JARVIS.exe.sha256', size: 90, browser_download_url: `${base}/dl/ASTRA_JARVIS.exe.sha256` },
      ];
      return res.end(JSON.stringify({ tag_name: tag, body: '## 바뀐 점\n- 목소리 개선', published_at: '2026-12-01T00:00:00Z', html_url: 'https://github.com/x/releases/v99.1.0', assets }));
    }
    if (req.url === '/dl/ASTRA_JARVIS.exe') { res.setHeader('content-length', EXE.length); return res.end(EXE); }
    if (req.url === '/dl/ASTRA_JARVIS.exe.sha256') return res.end((mode === 'badsha' ? 'A'.repeat(64) : sha(EXE)) + '  ASTRA_JARVIS.exe\n');
    res.statusCode = 404; res.end();
  });
  await new Promise<void>((r) => release.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(release.address() as any).port}`;
});
afterAll(() => { release?.close(); });

describe('버전 비교', () => {
  it('주·부·수 번호 순서대로', () => {
    expect(compareVersions('15.1.0', '15.0.9')).toBeGreaterThan(0);
    expect(compareVersions('v15.0.0', '15.0.0')).toBe(0);
    expect(compareVersions('15.0.10', '15.0.9')).toBeGreaterThan(0);
    expect(compareVersions('14.9.9', '15.0.0')).toBeLessThan(0);
  });
});

describe('업데이트 알림', () => {
  let srv: JarvisServer;
  let dir: string;
  const H = () => ({ 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' });
  const api = async (path: string, body?: any) => {
    const r = await fetch(srv.desktopUrl + path, { method: body === undefined ? 'GET' : 'POST', headers: H(), body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  beforeEach(async () => {
    await srv?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(join(tmpdir(), 'jarvis-upd-'));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
      whisperUrl: 'http://127.0.0.1:1', log: () => {}, updateApiBase: base,
    });
    reqs.length = 0;
    mode = 'new';
  });
  afterAll(async () => { await srv?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('처음에는 확인 설정이 "묻기 전"이고, 사용자가 켜기 전에는 아무 요청도 보내지 않음', async () => {
    const st = (await api('/api/update/status')).body;
    expect(st.setting).toBe('unset');
    expect(st.current).toBe(VERSION);
    await srv.updater.check(); // 자동 확인
    expect(reqs).toHaveLength(0);
    await api('/api/update/setting', { enabled: false });
    await srv.updater.check();
    expect(reqs).toHaveLength(0);
  });

  it('켜면 최신 버전 정보 하나만 요청하고, 보내는 정보는 버전 확인뿐 (내려받기는 하지 않음)', async () => {
    const st = (await api('/api/update/setting', { enabled: true })).body;
    expect(st.setting).toBe('on');
    expect(st.state).toBe('available');
    expect(st.latest.version).toBe('99.1.0');
    expect(st.latest.notes).toContain('목소리 개선');
    expect(reqs.map((r) => r.url)).toEqual(['/repos/c35925308-glitch/-/releases/latest']);
    const h = reqs[0].headers;
    expect(reqs[0].method).toBe('GET');
    expect(h['user-agent']).toBe('ASTRA-JARVIS-Update-Check');
    expect(h['x-jarvis-token']).toBeUndefined();
    expect(h.cookie).toBeUndefined();
    expect(h.authorization).toBeUndefined();
    expect(existsSync(join(dir, 'updates'))).toBe(false);
  });

  it('같은 버전 / 릴리스 없음이면 "최신"', async () => {
    mode = 'same';
    expect((await api('/api/update/check', {})).body.state).toBe('latest');
    mode = 'none';
    expect((await api('/api/update/check', {})).body.state).toBe('latest');
  });

  it('"업데이트"를 누르면 데이터를 백업하고 내려받아 SHA256이 맞을 때만 준비 완료', async () => {
    await api('/api/update/check', {});
    const before = reqs.length;
    const st = (await api('/api/update/download', {})).body;
    expect(st.state).toBe('ready');
    expect(reqs.slice(before).map((r) => r.url)).toEqual(['/dl/ASTRA_JARVIS.exe.sha256', '/dl/ASTRA_JARVIS.exe']);
    expect(readFileSync(st.readyFile)).toEqual(EXE);
    expect(readdirSync(join(dir, 'backup')).some((f) => f.startsWith('jarvis-before-update-'))).toBe(true);
    expect(st.progress.received).toBe(EXE.length);
  });

  it('검증값이 다르면 파일을 버리고 설치하지 않음', async () => {
    mode = 'badsha';
    await api('/api/update/check', {});
    const st = (await api('/api/update/download', {})).body;
    expect(st.state).toBe('error');
    expect(st.error).toMatch(/검증값\(SHA256\)이 맞지 않아/);
    expect(readdirSync(join(dir, 'updates'))).toEqual([]);
    expect(st.readyFile).toBeUndefined();
  });

  it('설치 파일이나 검증값이 없는 릴리스는 알리기만 하고 내려받지 않음', async () => {
    mode = 'noasset';
    const st = (await api('/api/update/check', {})).body;
    expect(st.state).toBe('error');
    expect(st.error).toMatch(/검증값/);
    expect((await api('/api/update/download', {})).status).toBe(400);
  });

  it('네트워크가 끊겨도 오류 안내만 하고, 다시 확인할 수 있음', async () => {
    mode = 'down';
    const st = (await api('/api/update/check', {})).body;
    expect(st.state).toBe('error');
    expect(st.error).toMatch(/인터넷에 연결할 수 없어/);
    mode = 'new';
    expect((await api('/api/update/check', {})).body.state).toBe('available');
  });

  it('확인 전에 내려받기를 부르면 거부', async () => {
    expect((await api('/api/update/download', {})).status).toBe(400);
    expect(reqs).toHaveLength(0);
  });

  it('iPhone이나 토큰 없이는 업데이트 기능을 쓸 수 없음', async () => {
    expect((await fetch(srv.desktopUrl + '/api/update/status')).status).toBe(401);
  });

  it('자동 확인은 하루 한 번만, 끄면 하지 않음', async () => {
    await api('/api/update/setting', { enabled: true });
    const n = reqs.length;
    expect(await srv.updater.scheduledCheck()).toBe(false); // 방금 확인함
    expect(reqs.length).toBe(n);
    srv.db.setMeta('updateLastCheck', String(Date.now() - 25 * 3600 * 1000));
    expect(await srv.updater.scheduledCheck()).toBe(true);
    expect(reqs.length).toBe(n + 1);
    await api('/api/update/setting', { enabled: false });
    srv.db.setMeta('updateLastCheck', '0');
    expect(await srv.updater.scheduledCheck()).toBe(false);
    expect(reqs.length).toBe(n + 1);
  });
});

// Windows 설치 도우미: 교체, 정상 시작 확인, 실패 시 자동 복구, 수동 되돌리기 (Windows CI에서 실행)
describe.skipIf(process.platform !== 'win32')('Windows 설치 도우미 (PowerShell)', () => {
  const run = (args: string[]) => spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ...args], { encoding: 'utf8', timeout: 60000 });
  const setup = (newBody: string) => {
    const d = mkdtempSync(join(tmpdir(), 'jarvis-inst-'));
    const target = join(d, 'app', 'ASTRA_JARVIS.cmd');
    mkdirSync(join(d, 'app'));
    writeFileSync(target, '@echo old>"%~dp0ran-old.txt"\r\n');
    const neu = join(d, 'new.cmd');
    writeFileSync(neu, newBody.replace(/MARKER/g, join(d, 'ok.txt')));
    return { d, target, neu, script: writeInstallerScript(join(d, 'u')) };
  };
  it('새 버전이 정상 시작 표시를 남기면 교체 완료, 이전 버전은 보관', () => {
    const s = setup('@echo 15.1.0>"MARKER"\r\n@echo new>"%~dp0ran-new.txt"\r\n');
    const r = run([s.script, '-WaitPid', '0', '-Target', s.target, '-NewExe', s.neu, '-Marker', join(s.d, 'ok.txt'), '-Timeout', '20', '-Log', join(s.d, 'log.txt')]);
    expect(r.status, r.stderr + readFileSync(join(s.d, 'log.txt'), 'utf8')).toBe(0);
    expect(readFileSync(s.target, 'utf8')).toContain('15.1.0');
    expect(readdirSync(join(s.d, 'app')).some((f) => f.includes('previous'))).toBe(true);
    rmSync(s.d, { recursive: true, force: true });
  }, 60000);
  it('새 버전이 정상 시작하지 않으면 이전 버전으로 자동 복구', () => {
    const s = setup('@echo broken\r\n');
    const r = run([s.script, '-WaitPid', '0', '-Target', s.target, '-NewExe', s.neu, '-Marker', join(s.d, 'ok.txt'), '-Timeout', '5', '-Log', join(s.d, 'log.txt')]);
    expect(r.status).toBe(3);
    expect(readFileSync(s.target, 'utf8')).toContain('ran-old');
    expect(readFileSync(join(s.d, 'log.txt'), 'utf8')).toContain('되돌림');
    rmSync(s.d, { recursive: true, force: true });
  }, 60000);
  it('되돌리기: 보관한 이전 버전으로', () => {
    const s = setup('@echo 15.1.0>"MARKER"\r\n');
    run([s.script, '-WaitPid', '0', '-Target', s.target, '-NewExe', s.neu, '-Marker', join(s.d, 'ok.txt'), '-Timeout', '20']);
    expect(readFileSync(s.target, 'utf8')).toContain('15.1.0');
    const r = run([s.script, '-WaitPid', '0', '-Target', s.target, '-Mode', 'rollback']);
    expect(r.status).toBe(0);
    expect(readFileSync(s.target, 'utf8')).toContain('ran-old');
    rmSync(s.d, { recursive: true, force: true });
  }, 60000);
});

void copyFileSync; void execFileSync;
