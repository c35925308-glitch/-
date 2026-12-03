// 여러 편 만들기: 앞 편 구간 제외, 편수·길이 검사
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { overlapsUsed, usedRanges, buildBeats, scoreBeats, selectBeats } from '../src/shorts/story';
import { StudioDB } from '../src/studio/db';
import { JobQueue } from '../src/studio/jobs';
import type { Analysis } from '../src/shorts/types';

const require = createRequire(import.meta.url);

describe('앞 편 구간 제외', () => {
  it('30% 넘게 겹치면 제외, 살짝 닿는 것은 허용', () => {
    const used: Array<[number, number]> = [[10, 20]];
    expect(overlapsUsed(used, 12, 18)).toBe(true);
    expect(overlapsUsed(used, 18, 30)).toBe(false); // 2초/12초 겹침
    expect(overlapsUsed(used, 15, 25)).toBe(true);
    expect(overlapsUsed([], 0, 5)).toBe(false);
  });
  it('편집 구성들 → 후킹과 장면 구간 모두', () => {
    expect(usedRanges([{ hook: { start: 1, end: 3 }, scenes: [{ start: 5, end: 9 }] }, { hook: { start: 40, end: 42 }, scenes: [] }])).toEqual([[1, 3], [5, 9], [40, 42]]);
  });
  it('앞 편 장면을 빼면 2편은 겹치지 않는 장면만 고른다', () => {
    const segments = Array.from({ length: 30 }, (_v, i) => ({ start: i * 6 + 1, end: i * 6 + 3, text: `대사 ${i}` }));
    const a: Analysis = { duration: 180, width: 1920, height: 1080, fps: 30, hasAudio: true, scenes: [], loudness: Array(360).fill(-25), silences: [], segments, dialogueSource: 't' };
    const beats = scoreBeats(a, buildBeats(a));
    const ep1 = selectBeats(beats, 40, a.duration);
    const used = ep1.map((b) => [b.start, b.end] as [number, number]);
    const ep2 = selectBeats(beats.filter((b) => !overlapsUsed(used, b.start, b.end)), 40, a.duration);
    expect(ep2.length).toBeGreaterThan(0);
    for (const b of ep2) expect(overlapsUsed(used, b.start, b.end)).toBe(false);
  });
});

describe('편수·길이 검사', () => {
  it('범위 밖이거나 원본이 짧으면 작업을 만들지 않는다', async () => {
    const db = await StudioDB.open(join(mkdtempSync(join(tmpdir(), 'series-')), 's.sqlite'), require.resolve('sql.js/dist/sql-wasm.wasm'));
    const v = db.upsertVideo({ path: '/없는/영상.mp4', name: '영상.mp4', size: 1, mtime: 1 });
    db.setMedia(v.id, { status: 'ok', detail: '', info: { duration: 100, width: 1920, height: 1080, fps: 30, hasAudio: true, videoCodec: 'h264', audioCodec: 'aac', container: 'mp4' } });
    db.setRights(v.id, 'own', '');
    const q = new JobQueue(db, { toolsDir: '/t', defaultOutputRoot: '/o', notify: () => {} });
    expect(() => q.enqueueSeries(v.id, 6, 60)).toThrow(/1~5편/);
    expect(() => q.enqueueSeries(v.id, 2, 10)).toThrow(/15~180/);
    expect(() => q.enqueueSeries(v.id, 3, 60)).toThrow(/짧습니다/);
    expect(() => q.enqueueSeries(v.id, 1, 60)).toThrow(/원본 파일이 사라졌습니다/); // 검사 통과 후 파일 확인까지 도달
    expect(db.jobs().length).toBe(0);
  });
});
