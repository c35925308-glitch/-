import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { AppDb, importBundle, seedSample } from '../src/main/db';
import { computeStats, exportReports } from '../src/main/reports';

const require = createRequire(import.meta.url);
const wasm = require.resolve('sql.js/dist/sql-wasm.wasm');

describe('SQLite 데이터베이스', () => {
  it('표 생성, 예시 데이터는 SAMPLE로 구분, 저장 후 다시 열기', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dai-'));
    const file = join(dir, 'a.sqlite');
    const db = await AppDb.open(file, wasm);
    expect(seedSample(db)).toBe(true);
    expect(seedSample(db)).toBe(false); // 두 번 넣지 않음
    expect(db.grounds().every((g) => g.source === 'SAMPLE')).toBe(true);
    expect(db.monsters().length).toBeGreaterThan(10);
    const did = db.upsertDigimon({ name: '테스트몬', level: 30, targetLevel: 60, active: true });
    db.upsertDigimon({ name: '둘째', level: 10, active: true });
    expect(db.digimons().filter((d) => d.active).map((d) => d.name)).toEqual(['둘째']);
    db.setSetting('x', { a: 1 });
    db.logDecision({ at: 1, priority: 1, category: 'safety', action: 'pause', message: 'm', by: 'rule' });
    db.logError('t', new Error('err'));
    db.close();
    const db2 = await AppDb.open(file, wasm);
    expect(db2.getSetting<{ a: number }>('x')).toEqual({ a: 1 });
    expect(db2.digimons().find((d) => d.id === did)?.name).toBe('테스트몬');
    expect(db2.recentErrors().length).toBe(1);
    db2.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('손상된 DB 파일은 보관하고 새로 만든다 (오류 복구)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dai-'));
    const file = join(dir, 'b.sqlite');
    writeFileSync(file, 'this is not sqlite');
    const db = await AppDb.open(file, wasm);
    expect(db.grounds()).toEqual([]);
    db.close();
    expect(readFileSync(file).subarray(0, 15).toString()).toBe('SQLite format 3');
    rmSync(dir, { recursive: true, force: true });
  });

  it('확인된 자료 가져오기는 예시 데이터를 대체', async () => {
    const db = await AppDb.open(null, wasm);
    seedSample(db);
    const n = importBundle(db, {
      huntingGrounds: [{ name: '실제 사냥터', minLevel: 30, maxLevel: 40, monsters: [{ name: '실제몬', level: 33, exp: 2500 }] }],
      expTable: [{ level: 30, requiredExp: 1000 }],
    });
    expect(n).toMatchObject({ grounds: 1, monsters: 1, expLevels: 1 });
    expect(db.grounds().map((g) => [g.name, g.source])).toEqual([['실제 사냥터', 'USER_VERIFIED']]);
    expect(db.monsters().map((m) => m.name)).toEqual(['실제몬']); // 예시 몬스터는 사냥터와 함께 삭제
    expect(db.quests().every((q) => q.source === 'SAMPLE')).toBe(true); // 퀘스트는 가져오지 않았으므로 유지
    expect(() => importBundle(db, { quests: [{ name: 'q', minLevel: Number.NaN, expReward: 1, estMinutes: 1 }] })).toThrow();
    expect(db.quests().length).toBeGreaterThan(0); // 실패 시 롤백
  });

  it('통계와 CSV·JSON 보고서', async () => {
    const db = await AppDb.open(null, wasm);
    const now = new Date(2026, 11, 1, 12, 0).getTime();
    for (let i = 0; i <= 20; i++) db.logExp(now - (20 - i) * 60_000, 1, i < 15 ? 30 : 31, i < 15 ? 50 + i * 3 : (i - 15) * 3, '숲', '숲몬', 'GAME_OCR');
    db.logItem(now, '희귀 칩셋', 'evolution', true, '숲', 'GAME_OCR');
    db.logPotion(now - 60_000, 50); db.logPotion(now - 30_000, 45); db.logPotion(now, 100);
    const s = computeStats(db, 'day', now);
    expect(s.levelUps).toBe(1);
    expect(s.huntMinutes).toBe(20);
    expect(s.potionsUsed).toBe(5); // 보충(45→100)은 소비로 세지 않음
    expect(s.rareItems).toBe(1);
    expect(s.byGround[0].ground).toBe('숲');
    expect(s.sources).toEqual({ GAME_OCR: 21 });
    const dir = mkdtempSync(join(tmpdir(), 'dai-rep-'));
    const files = exportReports(db, dir, 'week', now);
    expect(files.length).toBe(5);
    expect(files.every(existsSync)).toBe(true);
    const json = JSON.parse(readFileSync(files[0], 'utf8'));
    expect(json.levelUps).toBe(1);
    expect(readFileSync(files[1], 'utf8')).toContain('레벨');
    rmSync(dir, { recursive: true, force: true });
  });
});
