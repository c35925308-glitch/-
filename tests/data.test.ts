// 내 데이터 관리: 확인 없이는 지우지 않음, 백업에서도 지우기, 보관 개수, 내보내기·가져오기, 초기화
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readdirSync, readFileSync, existsSync, copyFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import initSqlJs from 'sql.js';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { RESET_CONFIRM } from '../src/server/data';

const ROOT = resolve(__dirname, '..');
const WASM = join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
let srv: JarvisServer;
let dir: string;
const H = () => ({ 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' });
const api = (path: string, init: RequestInit = {}) => fetch(srv.desktopUrl + path, { ...init, headers: { ...H(), ...(init.headers ?? {}) } });
const backupDir = () => join(dir, 'backup');
/** 백업 파일 안의 대화 수 */
async function historyIn(file: string) {
  const SQL = await initSqlJs({ wasmBinary: readFileSync(WASM) as any });
  const d = new SQL.Database(readFileSync(file));
  const n = Number(d.exec('SELECT COUNT(*) FROM history')[0].values[0][0]);
  d.close();
  return n;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jarvis-data-'));
  const start = () => createJarvisServer({ dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null, wasmPath: WASM, desktopPort: 0, enableMobile: false, whisperUrl: 'http://127.0.0.1:1', log: () => {} });
  // 대화가 있는 상태로 한 번 껐다 켜서 자동 백업(오늘 날짜)을 만든다
  srv = await start();
  srv.db.addHistory('user', '비밀 대화 하나', 'desktop');
  srv.db.addHistory('assistant', '비밀 답변 하나', 'desktop');
  await srv.close();
  srv = await start();
  // 옛날 날짜 백업 4개 (오늘 백업을 복사)
  const today = readdirSync(backupDir()).find((f) => /^jarvis-\d{4}-\d{2}-\d{2}\.db$/.test(f))!;
  for (const d of ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04']) copyFileSync(join(backupDir(), today), join(backupDir(), `jarvis-${d}.db`));
}, 60000);
afterAll(async () => { await srv?.close(); rmSync(dir, { recursive: true, force: true }); });

describe('내 데이터 요약', () => {
  it('데이터 폴더, 개수, 백업 목록을 보여 줌', async () => {
    srv.db.addMemory('나는 김치찌개를 좋아한다');
    srv.db.addMemo('우유 사기');
    const s = await (await api('/api/data/summary')).json();
    expect(s.dataDir).toBe(dir);
    expect(s.counts.history).toBe(2);
    expect(s.counts.memories).toBe(1);
    expect(s.counts.memos).toBe(1);
    expect(s.backups.length).toBe(5);
    expect(s.backupKeep).toBe(0); // 기본: 모두 보관
  });
  it('iPhone(기기 토큰)이나 토큰 없이는 볼 수 없음', async () => {
    expect((await fetch(srv.desktopUrl + '/api/data/summary')).status).toBe(401);
  });
});

describe('백업 보관 개수', () => {
  it('줄이면 지워질 파일을 먼저 보여 주고, 확인 없이는 지우지 않음', async () => {
    const pre = await (await api('/api/data/backups/preview?keep=2')).json();
    expect(pre.files).toEqual(['jarvis-2026-01-03.db', 'jarvis-2026-01-02.db', 'jarvis-2026-01-01.db']);
    const r = await api('/api/data/backups/keep', { method: 'POST', body: JSON.stringify({ keep: 2 }) });
    expect(r.status).toBe(409);
    expect((await r.json()).files).toHaveLength(3);
    expect(readdirSync(backupDir())).toHaveLength(5);
  });
  it('확인하면 오래된 자동 백업만 지우고, 설정이 저장됨', async () => {
    writeFileSync(join(backupDir(), 'jarvis-before-reset-x.db'), 'x'); // 수동 백업은 정리 대상 아님
    const r = await (await api('/api/data/backups/keep', { method: 'POST', body: JSON.stringify({ keep: 2, confirm: true }) })).json();
    expect(r.deleted).toHaveLength(3);
    const left = readdirSync(backupDir()).sort();
    expect(left).toContain('jarvis-before-reset-x.db');
    expect(left.filter((f) => /^jarvis-\d{4}/.test(f))).toHaveLength(2);
    expect((await (await api('/api/data/summary')).json()).backupKeep).toBe(2);
    // 다시 모두 보관으로
    await api('/api/data/backups/keep', { method: 'POST', body: JSON.stringify({ keep: 0 }) });
    rmSync(join(backupDir(), 'jarvis-before-reset-x.db'));
  });
});

describe('대화 기록 지우기', () => {
  it('기본: 지금 대화만 지우고 백업은 그대로', async () => {
    srv.db.setMeta('historySummary', '예전 대화 요약');
    const r = await (await api('/api/history', { method: 'DELETE' })).json();
    expect(r.backups).toBeNull();
    expect(srv.db.historyCount()).toBe(0);
    expect(srv.db.getMeta('historySummary')).toBeUndefined(); // 대화 요약도 함께 지움
    const daily = readdirSync(backupDir()).filter((f) => /^jarvis-\d{4}/.test(f));
    for (const f of daily) expect(await historyIn(join(backupDir(), f))).toBe(2);
  });
  it('"이전 백업에서도 지우기"는 확인이 있어야 하고, 하면 백업 안의 대화도 사라짐 (파일은 남음)', async () => {
    expect((await api('/api/history', { method: 'DELETE', body: JSON.stringify({ backups: true }) })).status).toBe(409);
    const files = readdirSync(backupDir());
    const r = await (await api('/api/history', { method: 'DELETE', body: JSON.stringify({ backups: true, confirm: true }) })).json();
    expect(r.backups.files).toBe(files.length);
    expect(r.backups.removed).toBeGreaterThanOrEqual(2);
    expect(readdirSync(backupDir())).toEqual(files);
    for (const f of files) {
      expect(await historyIn(join(backupDir(), f))).toBe(0);
      expect(readFileSync(join(backupDir(), f)).includes(Buffer.from('비밀 대화 하나'))).toBe(false);
    }
  });
});

describe('내보내기 → 가져오기', () => {
  let exported: any;
  it('내보내기에는 설정·사전·기억·메모가 있고 대화 기록·기기 토큰·연결 설정은 없음', async () => {
    srv.db.addDictionary('차비스', '자비스');
    srv.db.updateSection('voice', { speed: 1.3 });
    srv.db.addHistory('user', '내보내면 안 되는 대화', 'desktop');
    const r = await api('/api/data/export');
    expect(r.headers.get('content-disposition')).toMatch(/attachment; filename="jarvis-data-\d{4}-\d{2}-\d{2}\.json"/);
    exported = await r.json();
    expect(exported.format).toBe('astra-jarvis-data');
    expect(exported.dictionary).toEqual([{ heard: '차비스', intended: '자비스', confirmed: true }]);
    expect(exported.memories.map((m: any) => m.text)).toEqual(['나는 김치찌개를 좋아한다']);
    expect(exported.memos.map((m: any) => m.text)).toEqual(['우유 사기']);
    expect(exported.settings.voice.speed).toBe(1.3);
    expect(exported.settings.mobile).toBeUndefined();
    expect(exported.recordings).toBeUndefined(); // 고르지 않으면 녹음 없음
    const text = JSON.stringify(exported);
    expect(text).not.toContain('내보내면 안 되는 대화');
    expect(text).not.toMatch(/token/i);
  });
  it('미리 보기: 들어올 개수와 새 항목 수', async () => {
    srv.db.deleteDictionary(srv.db.listDictionary()[0].id!);
    const pv = await (await api('/api/data/import/preview', { method: 'POST', body: JSON.stringify(exported) })).json();
    expect(pv.incoming).toMatchObject({ dictionary: 1, memories: 1, memos: 1, recordings: 0 });
    expect(pv.merge.newDictionary).toBe(1);
    expect(pv.merge.newMemories).toBe(0);
  });
  it('확인 없이는 가져오지 않음', async () => {
    const r = await api('/api/data/import?mode=merge', { method: 'POST', body: JSON.stringify(exported) });
    expect(r.status).toBe(409);
    expect(srv.db.listDictionary()).toHaveLength(0);
  });
  it('바꾸기: 다른 PC처럼 비운 뒤 가져오면 내보낸 내용과 같아지고, 바꾸기 전 상태는 백업됨', async () => {
    await api('/api/data/reset', { method: 'POST', body: JSON.stringify({ confirm: RESET_CONFIRM }) });
    expect(srv.db.listMemories()).toHaveLength(0);
    const r = await (await api('/api/data/import?mode=replace&confirm=1', { method: 'POST', body: JSON.stringify(exported) })).json();
    expect(r.backup).toMatch(/^jarvis-before-import-/);
    expect(existsSync(join(backupDir(), r.backup))).toBe(true);
    const again = await (await api('/api/data/export')).json();
    for (const k of ['dictionary', 'memos', 'profile']) expect(again[k]).toEqual(exported[k]);
    expect(again.memories.map((m: any) => m.text)).toEqual(exported.memories.map((m: any) => m.text));
    expect(again.settings.voice).toEqual(exported.settings.voice);
  });
  it('합치기: 지금 것은 그대로 두고 더함, 같은 항목은 중복되지 않음, 설정은 바꾸지 않음', async () => {
    srv.db.addMemory('새로 생긴 기억');
    srv.db.updateSection('voice', { speed: 0.8 });
    await api('/api/data/import?mode=merge&confirm=1', { method: 'POST', body: JSON.stringify(exported) });
    expect(srv.db.listMemories().map((m) => m.text).sort()).toEqual(['나는 김치찌개를 좋아한다', '새로 생긴 기억']);
    expect(srv.db.listMemos()).toHaveLength(1);
    expect(srv.db.getSettings().voice.speed).toBe(0.8);
  });
  it('녹음 포함 내보내기·가져오기는 고른 경우에만, 기존 파일은 덮어쓰지 않음', async () => {
    mkdirSync(join(dir, 'recordings'), { recursive: true });
    writeFileSync(join(dir, 'recordings', 'a.wav'), 'RIFF-a');
    const withRec = await (await api('/api/data/export?recordings=1')).json();
    expect(withRec.recordings).toEqual([{ name: 'a.wav', data: Buffer.from('RIFF-a').toString('base64') }]);
    rmSync(join(dir, 'recordings', 'a.wav'));
    await api('/api/data/import?mode=merge&confirm=1', { method: 'POST', body: JSON.stringify(withRec) });
    expect(existsSync(join(dir, 'recordings', 'a.wav'))).toBe(false); // 녹음 가져오기를 고르지 않음
    const r = await (await api('/api/data/import?mode=merge&confirm=1&recordings=1', { method: 'POST', body: JSON.stringify(withRec) })).json();
    expect(r.recordings).toBe(1);
    writeFileSync(join(dir, 'recordings', 'a.wav'), 'MINE');
    await api('/api/data/import?mode=merge&confirm=1&recordings=1', { method: 'POST', body: JSON.stringify(withRec) });
    expect(readFileSync(join(dir, 'recordings', 'a.wav'), 'utf8')).toBe('MINE');
  });
});

describe('잘못된 파일은 거부', () => {
  const bad: Array<[string, any]> = [
    ['JSON 아님', 'hello'],
    ['다른 형식', { format: 'other', version: 1 }],
    ['버전 다름', { format: 'astra-jarvis-data', version: 99 }],
    ['배열', [1, 2]],
    ['사전이 배열 아님', { format: 'astra-jarvis-data', version: 1, dictionary: 'x' }],
    ['항목이 너무 많음', { format: 'astra-jarvis-data', version: 1, memos: Array.from({ length: 6000 }, (_, i) => ({ text: 'm' + i })) }],
  ];
  for (const [name, body] of bad) {
    it(name, async () => {
      const r = await api('/api/data/import/preview', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
      expect(r.status).toBe(400);
      expect((await r.json()).error).toMatch(/가져올 수 없는 파일/);
    });
  }
  it('녹음 이름으로 폴더 밖에 파일을 쓰지 못함', async () => {
    const evil = { format: 'astra-jarvis-data', version: 1, recordings: [{ name: '../../evil.wav', data: 'eA==' }, { name: '..\\x.wav', data: 'eA==' }, { name: '.hidden.wav', data: 'eA==' }] };
    const r = await (await api('/api/data/import?mode=merge&confirm=1&recordings=1', { method: 'POST', body: JSON.stringify(evil) })).json();
    expect(r.recordings).toBe(0);
    expect(existsSync(join(dir, '..', 'evil.wav'))).toBe(false);
  });
  it('너무 큰 파일(64MB 초과)은 거부', async () => {
    const r = await api('/api/data/import/preview', { method: 'POST', body: new Uint8Array(65 * 1024 * 1024).fill(32) as any }).catch(() => null);
    expect(r === null || r.status >= 400).toBe(true);
  });
  it('이상한 값은 걸러 냄 (빈 글자, 너무 긴 글자, 숫자)', async () => {
    const body = { format: 'astra-jarvis-data', version: 1, dictionary: [{ heard: '', intended: 'x' }, { heard: 'a'.repeat(200), intended: 'b' }, { heard: 1, intended: 2 }, { heard: '정상', intended: '정상값' }] };
    const pv = await (await api('/api/data/import/preview', { method: 'POST', body: JSON.stringify(body) })).json();
    expect(pv.incoming.dictionary).toBe(1);
  });
});

describe('모든 데이터 초기화', () => {
  it('확인 문구가 없거나 다르면 아무것도 지우지 않음', async () => {
    const before = srv.db.counts();
    for (const confirm of [undefined, true, '초기화', 'yes']) {
      expect((await api('/api/data/reset', { method: 'POST', body: JSON.stringify({ confirm }) })).status).toBe(409);
    }
    expect(srv.db.counts()).toEqual(before);
  });
  it('확인하면 직전 상태를 백업하고 모두 지움, 녹음은 고른 경우에만', async () => {
    srv.db.addHistory('user', '초기화 전 대화', 'desktop');
    const r = await (await api('/api/data/reset', { method: 'POST', body: JSON.stringify({ confirm: RESET_CONFIRM }) })).json();
    expect(r.backup).toMatch(/^jarvis-before-reset-/);
    expect(await historyIn(join(backupDir(), r.backup))).toBeGreaterThan(0);
    const c = srv.db.counts();
    expect(c).toMatchObject({ history: 0, memories: 0, memos: 0, dictionary: 0, devices: 0 });
    expect(srv.db.getSettings().voice.speed).toBe(1);
    expect(existsSync(join(dir, 'recordings', 'a.wav'))).toBe(true);
    await api('/api/data/reset', { method: 'POST', body: JSON.stringify({ confirm: RESET_CONFIRM, recordings: true }) });
    expect(existsSync(join(dir, 'recordings', 'a.wav'))).toBe(false);
  });
});

describe('보관 개수는 다음 실행에도 적용', () => {
  it('보관 개수를 정하면 시작할 때 오래된 자동 백업만 정리', async () => {
    for (const d of ['2025-05-01', '2025-05-02', '2025-05-03']) writeFileSync(join(backupDir(), `jarvis-${d}.db`), 'x');
    const now = Date.now() / 1000;
    for (const f of readdirSync(backupDir())) utimesSync(join(backupDir(), f), now, now);
    await api('/api/data/backups/keep', { method: 'POST', body: JSON.stringify({ keep: 1, confirm: true }) });
    writeFileSync(join(backupDir(), 'jarvis-2025-04-01.db'), 'x');
    expect(srv.data.applyBackupKeep()).toEqual(['jarvis-2025-04-01.db']);
    expect(readdirSync(backupDir()).filter((f) => /^jarvis-\d{4}/.test(f))).toHaveLength(1);
  });
});
