import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import { StudioDb } from '../src/main/db';

describe('프로젝트 저장소 (SQLite)', () => {
  it('생성·휴지통·복구·작업 중단 표시·설정', async () => {
    const SQL = await initSqlJs();
    const dir = mkdtempSync(join(tmpdir(), 'studio-db-'));
    const db = new StudioDb(join(dir, 'studio.sqlite'));
    await db.open(SQL);
    const a = db.createProject('A', '/v/a.mp4', join(dir, 'a'), {});
    const b = db.createProject('B', '/v/b.mp4', join(dir, 'b'), {});
    expect(db.listProjects().length).toBe(2);
    db.trashProjects([a, b]);
    expect(db.listProjects().length).toBe(0);
    expect(db.listProjects(true).length).toBe(2);
    db.restoreProjects([a]);
    expect(db.listProjects().map((p) => p.id)).toEqual([a]);
    const j = db.addJob(a, 'produce', '전체 자동 제작', {});
    db.updateJob(j, { status: 'running' });
    expect(db.markInterrupted()).toBe(1);
    expect(db.getJob(j)!.status).toBe('interrupted');
    db.setSetting('x', { y: 1 });
    expect(db.getSetting('x', null)).toEqual({ y: 1 });
    db.saveNow();
    const db2 = new StudioDb(join(dir, 'studio.sqlite'));
    await db2.open(SQL);
    expect(db2.listProjects().length).toBe(1);
  });
});
