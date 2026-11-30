// 알람/타이머 스케줄러, 메모, 허용된 프로그램 실행 (서버)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import https from 'node:https';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import WebSocket from 'ws';
import { createJarvisServer, type JarvisServer } from '../src/server/server';

const ROOT = resolve(__dirname, '..');
let dir: string;
let srv: JarvisServer;
const launched: Array<{ cmd: string; args: string[] }> = [];
const start = () => createJarvisServer({
  dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
  wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
  whisperUrl: 'http://127.0.0.1:1', log: () => {}, appLauncher: (cmd, args) => { launched.push({ cmd, args }); },
});
const api = (path: string, init: RequestInit = {}) => fetch(srv.desktopUrl + path, { ...init, headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' } });

beforeAll(async () => { dir = mkdtempSync(join(tmpdir(), 'jarvis-rem-')); srv = await start(); });
afterAll(async () => { await srv?.close(); rmSync(dir, { recursive: true, force: true }); });

describe('알람/타이머', () => {
  it('정해진 시간에 실시간 알림 (WebSocket)', async () => {
    const ws = new WebSocket(srv.desktopUrl.replace('http', 'ws') + '/ws?token=' + srv.desktopToken);
    const fired = new Promise<any>((r) => ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.type === 'reminder') r(m); }));
    await new Promise((r) => ws.once('open', r));
    const t0 = Date.now();
    const r = await (await api('/api/reminders', { method: 'POST', body: JSON.stringify({ kind: 'timer', label: '물 마시기', ms: 1500 }) })).json();
    expect(r.label).toBe('물 마시기');
    expect((await (await api('/api/reminders')).json())).toHaveLength(1);
    const m = await fired;
    expect(m.reminder.label).toBe('물 마시기');
    expect(m.missed).toBe(false);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1400);
    expect((await (await api('/api/reminders')).json())).toHaveLength(0);
    ws.close();
  });
  it('취소', async () => {
    const r = await (await api('/api/reminders', { method: 'POST', body: JSON.stringify({ kind: 'alarm', label: '회의', due: Date.now() + 3600000 }) })).json();
    await api('/api/reminders/' + r.id, { method: 'DELETE' });
    expect(await (await api('/api/reminders')).json()).toEqual([]);
  });
  it('잘못된 시간 거부', async () => {
    expect((await api('/api/reminders', { method: 'POST', body: JSON.stringify({ kind: 'alarm', due: Date.now() - 86400000 }) })).status).toBe(400);
    expect((await api('/api/reminders', { method: 'POST', body: JSON.stringify({ kind: 'alarm', due: 'abc' }) })).status).toBe(400);
  });
  it('PC가 꺼져 있는 동안 지난 알림은 다시 켜면 "놓친 알림"으로 알림', async () => {
    srv.db.addReminder('alarm', '약 먹기', Date.now() - 5 * 60000, 'desktop'); // 5분 전 (꺼져 있던 동안)
    srv.db.addReminder('alarm', '아주 오래된 알림', Date.now() - 24 * 3600000, 'desktop'); // 하루 전 → 조용히 정리
    srv.db.addReminder('alarm', '미래 알림', Date.now() + 3600000, 'desktop');
    srv.db.flush();
    await srv.close();
    srv = await start();
    const ws = new WebSocket(srv.desktopUrl.replace('http', 'ws') + '/ws?token=' + srv.desktopToken);
    const got: any[] = [];
    ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.type === 'reminder') got.push(m); });
    await new Promise((r) => ws.once('open', r));
    await new Promise((r) => setTimeout(r, 1500));
    expect(got.map((g) => [g.reminder.label, g.missed])).toEqual([['약 먹기', true]]);
    expect((await (await api('/api/reminders')).json()).map((r: any) => r.label)).toEqual(['미래 알림']);
    ws.close();
  });
});

describe('메모', () => {
  it('추가/목록/삭제/전체 삭제', async () => {
    await api('/api/memos', { method: 'POST', body: JSON.stringify({ text: '우유 사기' }) });
    const m2 = await (await api('/api/memos', { method: 'POST', body: JSON.stringify({ text: '병원 예약' }) })).json();
    expect((await (await api('/api/memos')).json()).map((m: any) => m.text)).toEqual(['우유 사기', '병원 예약']);
    await api('/api/memos/' + m2.id, { method: 'DELETE' });
    expect((await (await api('/api/memos')).json())).toHaveLength(1);
    await api('/api/memos', { method: 'DELETE' });
    expect(await (await api('/api/memos')).json()).toEqual([]);
    expect((await api('/api/memos', { method: 'POST', body: JSON.stringify({ text: '   ' }) })).status).toBe(400);
  });
});

describe('PC 프로그램 열기 (안전)', () => {
  it('허용 목록의 고정 명령만 실행', async () => {
    launched.length = 0;
    const r = await (await api('/api/apps/open', { method: 'POST', body: JSON.stringify({ app: 'calc' }) })).json();
    expect(r.label).toBe('계산기');
    expect(launched).toEqual([{ cmd: 'calc.exe', args: [] }]);
  });
  it('목록 밖이나 명령 주입은 거부', async () => {
    launched.length = 0;
    for (const app of ['cmd', 'notepad.exe & del C:\\*', '../calc', 'powershell']) {
      expect((await api('/api/apps/open', { method: 'POST', body: JSON.stringify({ app }) })).status).toBe(400);
    }
    expect(launched).toEqual([]);
  });
  it('iPhone에서는 PC 프로그램을 열 수 없음', async () => {
    const pair = await (await api('/api/pair/start', { method: 'POST' })).json();
    const req = (path: string, body: any, token?: string) => new Promise<number>((res, rej) => {
      const r = https.request({ host: '127.0.0.1', port: srv.mobileInfo.httpsPort, path, method: 'POST', rejectUnauthorized: false, headers: { 'content-type': 'application/json', ...(token ? { 'x-jarvis-token': token } : {}) } }, (x) => { let b = ''; x.on('data', (c) => (b += c)); x.on('end', () => { (req as any).body = b; res(x.statusCode!); }); });
      r.on('error', rej); r.end(JSON.stringify(body));
    });
    const tokenRes = await new Promise<any>((res) => {
      const r = https.request({ host: '127.0.0.1', port: srv.mobileInfo.httpsPort, path: '/api/pair', method: 'POST', rejectUnauthorized: false, headers: { 'content-type': 'application/json' } }, (x) => { let b = ''; x.on('data', (c) => (b += c)); x.on('end', () => res(JSON.parse(b))); });
      r.end(JSON.stringify({ code: pair.code, name: 'iPhone' }));
    });
    launched.length = 0;
    expect(await req('/api/apps/open', { app: 'notepad' }, tokenRes.token)).toBe(403);
    expect(launched).toEqual([]);
  });
});
