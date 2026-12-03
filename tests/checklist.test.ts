// 점검 도우미: 점검 목록, 결과 정리, 개인 정보 가리기, 보고서 표, 방화벽 판정, 서버 API(PC·iPhone 권한, 자동 측정, 결과 파일)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import WebSocket from 'ws';
import { CHECK_ITEMS, CHECK_GROUPS, sanitizeResult, redact, checkReport, reportFileName, firewallVerdict, type CheckResult } from '../src/shared/checklist';
import { createJarvisServer, type JarvisServer } from '../src/server/server';

const ROOT = resolve(__dirname, '..');

describe('점검 목록', () => {
  it('항목 이름이 겹치지 않고, 모두 할 일과 통과 기준이 있음', () => {
    expect(new Set(CHECK_ITEMS.map((i) => i.id)).size).toBe(CHECK_ITEMS.length);
    for (const i of CHECK_ITEMS) { expect(i.how.length, i.id).toBeGreaterThan(0); expect(i.pass, i.id).toBeTruthy(); }
  });
  it('남은 실기 점검을 모두 담음 (설치·대화·목소리·하루 켜 두기·iPhone)', () => {
    expect(CHECK_GROUPS).toEqual(['설치와 시작', '음성 대화', '목소리', '오래 켜 두기', 'iPhone 연결']);
    expect(CHECK_ITEMS.filter((i) => i.device === 'iphone').length).toBeGreaterThanOrEqual(6);
    for (const k of ['mic', 'stt', 'ai', 'voices', 'firewall', 'iphone', 'uptime']) expect(CHECK_ITEMS.some((i) => i.auto === k), k).toBe(true);
  });
  it('README의 항목 수가 실제 목록과 같음', () => {
    expect(readFileSync(join(ROOT, 'README_KR.md'), 'utf8')).toContain(`확인하지 못한 항목 ${CHECK_ITEMS.length}개`);
  });
  it('승인이 필요한 일(자동 실행, 배경화면)은 할 일에 "승인"을 적어 둠', () => {
    for (const id of ['autostart', 'wallpaper']) expect(CHECK_ITEMS.find((i) => i.id === id)!.how.join(), id).toMatch(/승인/);
  });
});

describe('결과 정리와 개인 정보 가리기', () => {
  it('없는 항목·이상한 상태는 버리고, 메모는 500자로 자름', () => {
    expect(sanitizeResult('nope', { status: 'pass' }, 'PC')).toBeNull();
    expect(sanitizeResult('wake', { status: 'great' }, 'PC')).toBeNull();
    const r = sanitizeResult('wake', { status: 'partial', note: 'a'.repeat(900) + '\u0007', measured: 5 }, 'PC')!;
    expect(r.status).toBe('partial');
    expect(r.note).toHaveLength(500);
    expect(r.measured).toBe('5');
  });
  it('IP 주소, Tailscale 주소, 사용자 폴더 이름을 가림', () => {
    expect(redact('https://192.168.0.10:8443 연결')).toBe('https://x.x.x.x:8443 연결');
    expect(redact('my-pc.tail1234.ts.net')).toBe('*.ts.net');
    expect(redact('C:\\Users\\홍길동\\AppData\\x')).toBe('C:\\Users\\***\\AppData\\x');
    expect(redact('/home/kim/jarvis')).toBe('/home/***/jarvis');
  });
  it('보고서: 묶음별 표, 개수, 고쳐야 할 것, 표가 깨지지 않음', () => {
    const at = Date.now();
    const results: Record<string, CheckResult> = {
      wake: { status: 'partial', note: '5번 중 3번 | 192.168.0.5에서', at, by: 'PC' },
      'stt-engine': { status: 'pass', note: '', measured: 'ggml-small.bin · 1초 소리 인식 900ms', at, by: 'PC' },
      'ip-talk': { status: 'fail', note: '소리가\n안 남', at, by: '내 iPhone' },
    };
    const md = checkReport(results, { version: '15.0.0', date: new Date(2026, 11, 2), device: 'win32' });
    expect(md).toMatch(/^# 자비스 실기 점검 결과 \(2026-12-02\)/);
    expect(md).toContain(`점검: 3/${CHECK_ITEMS.length} · 됨 1 · 일부 1 · 안 됨 1 · 건너뜀 0`);
    for (const g of CHECK_GROUPS) expect(md).toContain(`## ${g}`);
    expect(md).toContain('| "자비스" 호출 → 중앙 홀로그램 → 인사 | PC | ⚠ 일부 |  | 5번 중 3번 / x.x.x.x에서 |');
    expect(md).toContain('| iPhone으로 대화 | iPhone | ❌ 안 됨 |  | 소리가 안 남 |');
    expect(md).toMatch(/## 고쳐야 할 것[\s\S]*iPhone으로 대화/);
    expect(md).not.toMatch(/192\.168/);
    // 모든 표 줄의 칸 수가 같음
    for (const line of md.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| 항목'))) expect(line.split('|').length, line).toBe(7);
    expect(reportFileName(new Date(2026, 0, 5))).toBe('JARVIS_CHECK_2026-01-05.md');
  });
});

describe('방화벽 판정 (Windows PowerShell 결과)', () => {
  it('개인 네트워크만 허용이면 통과', () => {
    expect(firewallVerdict('{"n":"ASTRA_JARVIS","p":"Private","a":"Allow","e":"True"}').suggest).toBe('pass');
  });
  it('공용 네트워크 허용은 일부(경고)', () => {
    const v = firewallVerdict('[{"n":"ASTRA_JARVIS","p":"Private, Public","a":"Allow","e":"True"}]');
    expect(v.suggest).toBe('partial');
    expect(v.measured).toMatch(/공용 네트워크 허용은 권장하지 않습니다/);
    expect(firewallVerdict('[{"n":"x","p":"Any","a":"Allow","e":"True"}]').suggest).toBe('partial');
  });
  it('규칙이 없거나 막기만 있으면 안 됨, 읽지 못하면 건너뜀', () => {
    expect(firewallVerdict('').suggest).toBe('fail');
    expect(firewallVerdict('[]').suggest).toBe('fail');
    expect(firewallVerdict('[{"n":"x","p":"Private","a":"Block","e":"True"}]').suggest).toBe('fail');
    expect(firewallVerdict('not json').suggest).toBe('skip');
  });
});

describe('점검 API', () => {
  let srv: JarvisServer;
  let dir: string;
  let whisper: http.Server, ai: http.Server;
  let deviceToken = '';
  const agent = new https.Agent({ rejectUnauthorized: false });
  const desk = (path: string, init: RequestInit = {}) => fetch(srv.desktopUrl + path, { ...init, headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' } });
  const mobile = (path: string, init: { method?: string; body?: string } = {}) => new Promise<{ status: number; body: any }>((ok, no) => {
    const req = https.request({ host: '127.0.0.1', port: srv.mobileInfo.httpsPort, path, method: init.method ?? 'GET', agent, headers: { 'content-type': 'application/json', ...(deviceToken ? { 'x-jarvis-token': deviceToken } : {}) } }, (r) => {
      let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => ok({ status: r.statusCode!, body: b ? JSON.parse(b) : null }));
    });
    req.on('error', no); if (init.body) req.write(init.body); req.end();
  });

  // 전체 테스트의 실제 whisper 경로를 비워 "엔진이 꺼진 경우"를 확실히 봄
  const savedEnv = { bin: process.env.WHISPER_SERVER_BIN, model: process.env.WHISPER_MODEL };
  beforeAll(async () => {
    delete process.env.WHISPER_SERVER_BIN; delete process.env.WHISPER_MODEL;
    dir = mkdtempSync(join(tmpdir(), 'jarvis-check-'));
    whisper = http.createServer((req, res) => { req.resume(); req.on('end', () => res.end(req.url === '/inference' ? JSON.stringify({ text: '' }) : 'ok')); });
    ai = http.createServer((req, res) => { req.resume(); res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] })); });
    await Promise.all([whisper, ai].map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
      whisperUrl: `http://127.0.0.1:${(whisper.address() as any).port}`, log: () => {}, updateSchedule: false,
    });
    srv.db.updateSection('ai', { ollamaUrl: `http://127.0.0.1:${(ai.address() as any).port}` });
    const start = await (await desk('/api/pair/start', { method: 'POST' })).json();
    deviceToken = (await mobile('/api/pair', { method: 'POST', body: JSON.stringify({ code: start.code, name: '내 iPhone' }) })).body.token;
  });
  afterAll(async () => {
    await srv?.close(); whisper?.close(); ai?.close(); rmSync(dir, { recursive: true, force: true });
    if (savedEnv.bin) process.env.WHISPER_SERVER_BIN = savedEnv.bin;
    if (savedEnv.model) process.env.WHISPER_MODEL = savedEnv.model;
  });

  it('목록과 빈 결과', async () => {
    const d = await (await desk('/api/check')).json();
    expect(d.items.length).toBe(CHECK_ITEMS.length);
    expect(d.results).toEqual({});
  });

  it('PC 기록 → iPhone 화면에도 방송, 다시 켜도 남음', async () => {
    const ws = new WebSocket(`wss://127.0.0.1:${srv.mobileInfo.httpsPort}/ws?token=${deviceToken}`, { rejectUnauthorized: false });
    const got: any[] = [];
    ws.on('message', (d) => got.push(JSON.parse(String(d))));
    await new Promise((r) => ws.once('open', r));
    const r = await (await desk('/api/check/item/wake', { method: 'PUT', body: JSON.stringify({ status: 'pass', note: '5번 중 5번' }) })).json();
    expect(r.wake).toMatchObject({ status: 'pass', note: '5번 중 5번', by: 'PC' });
    await expect.poll(() => got.some((m) => m.type === 'check' && m.results.wake?.status === 'pass')).toBe(true);
    ws.close();
    expect(JSON.parse(srv.db.getMeta('checkResults')!).wake.status).toBe('pass');
  });

  it('iPhone은 iPhone 항목만 기록, 지우기·측정·결과 저장은 PC에서만', async () => {
    const ok = await mobile('/api/check/item/ip-talk', { method: 'PUT', body: JSON.stringify({ status: 'fail', note: '소리 안 남' }) });
    expect(ok.status).toBe(200);
    expect(ok.body['ip-talk']).toMatchObject({ status: 'fail', by: '내 iPhone' });
    expect((await mobile('/api/check/item/wake', { method: 'PUT', body: JSON.stringify({ status: 'fail' }) })).status).toBe(403);
    expect((await mobile('/api/check', { method: 'DELETE', body: '{"confirm":true}' })).status).toBe(403);
    expect((await mobile('/api/check/auto/ai', { method: 'POST', body: '{}' })).status).toBe(403);
    expect((await mobile('/api/check/report', { method: 'POST', body: '{}' })).status).toBe(403);
    expect((await desk('/api/check/item/nope', { method: 'PUT', body: JSON.stringify({ status: 'pass' }) })).status).toBe(404);
    expect((await desk('/api/check/item/wake', { method: 'PUT', body: JSON.stringify({ status: 'wow' }) })).status).toBe(400);
    expect((await fetch(srv.desktopUrl + '/api/check')).status).toBe(401);
  });

  it('자동 측정: 음성 인식, AI, 연결된 iPhone, 켜진 시간, 방화벽(Windows 아니면 건너뜀)', async () => {
    const auto = async (k: string) => (await desk(`/api/check/auto/${k}`, { method: 'POST', body: '{}' })).json();
    const stt = await auto('stt');
    expect(stt.suggest).toBe('pass');
    expect(stt.measured).toMatch(/1초 소리 인식 \d+ms/);
    expect(await auto('ai')).toMatchObject({ suggest: 'pass', measured: expect.stringMatching(/^연결됨 · exaone3\.5:7\.8b/) });
    expect((await auto('iphone')).suggest).toBe('fail'); // 열린 iPhone 화면 없음
    const ws = new WebSocket(`wss://127.0.0.1:${srv.mobileInfo.httpsPort}/ws?token=${deviceToken}`, { rejectUnauthorized: false });
    await new Promise((r) => ws.once('open', r));
    expect(await auto('iphone')).toEqual({ suggest: 'pass', measured: '연결됨: 내 iPhone' });
    ws.close();
    expect((await auto('uptime')).measured).toMatch(/켜진 시간 0\.0시간 · 메모리 \d+(\.\d)?MB · 갑자기 멈춤 0번/);
    if (process.platform !== 'win32') expect(await auto('firewall')).toEqual({ suggest: 'skip', measured: 'Windows가 아니라서 확인할 수 없습니다' });
    expect((await auto('mic')).suggest).toBe('skip'); // 마이크는 화면에서 잼
    // 음성 인식 엔진이 꺼져 있으면 안 됨
    whisper.close(); whisper.closeAllConnections();
    expect((await auto('stt')).suggest).toBe('fail');
  }, 30000);

  it('결과 저장: PC 데이터 폴더에 표 파일, IP 주소는 가림', async () => {
    await desk('/api/check/item/ip-reasons', { method: 'PUT', body: JSON.stringify({ status: 'partial', note: '192.168.0.10 주소에서 닿지 않음' }) });
    const r = await (await desk('/api/check/report', { method: 'POST', body: '{}' })).json();
    expect(r.file.startsWith(dir)).toBe(true);
    expect(r.file).toMatch(/JARVIS_CHECK_\d{4}-\d{2}-\d{2}\.md$/);
    expect(existsSync(r.file)).toBe(true);
    const md = readFileSync(r.file, 'utf8');
    expect(md).toBe(r.content);
    expect(md).toContain('x.x.x.x 주소에서 닿지 않음');
    expect(md).not.toMatch(/192\.168/);
    expect(md).toMatch(/\| iPhone으로 대화 \| iPhone \| ❌ 안 됨/);
  });

  it('모두 지우기는 확인이 있어야 함', async () => {
    expect((await desk('/api/check', { method: 'DELETE', body: '{}' })).status).toBe(400);
    expect((await desk('/api/check', { method: 'DELETE', body: '{"confirm":true}' })).status).toBe(200);
    expect((await (await desk('/api/check')).json()).results).toEqual({});
  });
});
