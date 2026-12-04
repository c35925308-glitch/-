// 시작 마법사: 단계·판정, PC 마이크 설정, 진행 상태 API (처음 실행에만 자동으로 열림, "나중에", 이미 쓰던 사용자, PC 전용)
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SETUP_STEPS, SETUP_TEXT, wakeTestVerdict } from '../src/shared/setup';
import { DEFAULT_SETTINGS, mergeSection } from '../src/shared/settings';
import { createJarvisServer, type JarvisServer } from '../src/server/server';

const ROOT = resolve(__dirname, '..');

describe('단계와 판정', () => {
  it('다섯 단계, 단계마다 제목과 설명 한 줄', () => {
    expect([...SETUP_STEPS]).toEqual(['mic', 'wake', 'voice', 'ai', 'iphone']);
    for (const k of SETUP_STEPS) { expect(SETUP_TEXT[k].title).toBeTruthy(); expect(SETUP_TEXT[k].line.split('\n')).toHaveLength(1); }
  });
  it('"자비스" 세 번: 3번 중 2번 이상이면 다음으로, 1번 이하는 다시', () => {
    expect(wakeTestVerdict([true, true])).toMatchObject({ done: false });
    expect(wakeTestVerdict([true, true, true])).toEqual({ done: true, message: '세 번 모두 알아들었습니다.' });
    expect(wakeTestVerdict([true, false, true]).done).toBe(true);
    expect(wakeTestVerdict([false, false, true])).toMatchObject({ done: false, message: expect.stringMatching(/호출어 등록/) });
  });
});

describe('PC 마이크 설정', () => {
  it('기본은 Windows 기본 마이크, 이상한 값은 정리', () => {
    expect(DEFAULT_SETTINGS.desktop.micDeviceId).toBe('');
    const m = (p: any) => mergeSection('desktop', DEFAULT_SETTINGS.desktop, p);
    expect(m({ micDeviceId: 'abc123', micLabel: '헤드셋 마이크' })).toMatchObject({ micDeviceId: 'abc123', micLabel: '헤드셋 마이크' });
    expect(m({ micDeviceId: 5, micLabel: null })).toMatchObject({ micDeviceId: '', micLabel: '' });
    expect(m({ micDeviceId: 'x'.repeat(500) }).micDeviceId).toHaveLength(200);
  });
});

describe('진행 상태 API', () => {
  const dirs: string[] = [];
  const servers: JarvisServer[] = [];
  const make = async (setupWizard: boolean, dir = mkdtempSync(join(tmpdir(), 'jarvis-setup-'))) => {
    dirs.push(dir);
    const srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
      whisperUrl: 'http://127.0.0.1:1', log: () => {}, updateSchedule: false, setupWizard,
    });
    servers.push(srv);
    const call = async (method = 'GET', body?: any) => (await fetch(srv.desktopUrl + '/api/setup', { method, headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
    return { srv, dir, call };
  };
  afterEach(async () => { while (servers.length) await servers.pop()!.close(); while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

  it('처음 실행이면 자동으로 열림, 진행을 저장하고 끝내면 다시 안 열림', async () => {
    const { call } = await make(true);
    expect(await call()).toMatchObject({ autoOpen: true, current: 'mic', steps: {}, finishedAt: null });
    await call('PUT', { steps: { mic: 'done', wake: 'skipped', voice: 'bogus', nope: 'done' }, current: 'voice' });
    const w = await call();
    expect(w.steps).toEqual({ mic: 'done', wake: 'skipped' });
    expect(w.current).toBe('voice');
    expect(w.autoOpen).toBe(true);
    await call('PUT', { current: 'hacker' });
    expect((await call()).current).toBe('voice');
    await call('PUT', { finished: true });
    expect((await call()).autoOpen).toBe(false);
    await call('PUT', { restart: true });
    expect(await call()).toMatchObject({ autoOpen: true, current: 'mic', finishedAt: null });
  });

  it('"나중에"를 누르면 이번에는 안 열리고, 다시 켜면 열림', async () => {
    const a = await make(true);
    await a.call('PUT', { later: true });
    expect((await a.call()).autoOpen).toBe(false);
    await a.srv.close(); servers.pop();
    await new Promise((r) => setTimeout(r, 5));
    const b = await make(true, a.dir);
    expect((await b.call()).autoOpen).toBe(true);
  });

  it('이미 쓰던 사용자(대화 기록 있음)는 업데이트 뒤 자동으로 열지 않음', async () => {
    const a = await make(true);
    a.srv.db.addHistory('user', '안녕', 'desktop');
    a.srv.db.setMeta('setupWizard', ''); // 마법사 기록이 없는 예전 버전처럼
    await a.srv.close(); servers.pop();
    const b = await make(true, a.dir);
    expect((await b.call()).autoOpen).toBe(false);
  });

  it('시험 서버처럼 꺼 두면 자동으로 열지 않음, 토큰 없으면 거부', async () => {
    const { srv, call } = await make(false);
    expect((await call()).autoOpen).toBe(false);
    const start = await (await fetch(srv.desktopUrl + '/api/setup', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"finished":true}' })).status;
    expect(start).toBe(401);
  });
});
