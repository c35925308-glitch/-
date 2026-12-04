// ASTRA DRAMA STUDIO: DB, 영상 등록, 손상 검사, 원본 보호 (실제 FFmpeg로 만든 파일 사용)
import { describe, it, expect, beforeAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { StudioDB } from '../src/studio/db';
import { collectVideos, checkMedia, needsProxy } from '../src/studio/media';
import { assertNotSource } from '../src/shorts/pipeline';
import { jobArgs, safeName, DEFAULT_SETTINGS } from '../src/studio/types';

const require = createRequire(import.meta.url);
const WASM = require.resolve('sql.js/dist/sql-wasm.wasm');
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const dir = mkdtempSync(join(tmpdir(), 'studio-test-'));

beforeAll(() => {
  mkdirSync(join(dir, 'in', 'sub'), { recursive: true });
  if (hasFfmpeg) {
    const mk = (f: string, extra: string[]) => spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:d=40:r=30', '-f', 'lavfi', '-i', 'sine=f=440:d=40', '-shortest', ...extra, f]);
    mk(join(dir, 'in', 'a.mp4'), ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);
    mk(join(dir, 'in', 'sub', 'b.mkv'), ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);
    mk(join(dir, 'in', 'c.avi'), ['-c:v', 'mpeg4', '-c:a', 'mp3']);
    // 뒷부분이 잘린 손상 파일 (moov 없음)
    const good = readFileSync(join(dir, 'in', 'a.mp4'));
    writeFileSync(join(dir, 'in', 'broken.mp4'), good.subarray(0, Math.floor(good.length / 2)));
  }
  writeFileSync(join(dir, 'in', 'note.txt'), 'x');
  writeFileSync(join(dir, 'in', 'empty.mov'), '');
});

describe('영상 등록', () => {
  it('폴더(하위 포함)에서 MP4/MOV/MKV/AVI만 모으고 빈 파일·다른 형식은 제외', () => {
    const r = collectVideos([join(dir, 'in'), join(dir, 'in', 'note.txt')]);
    const names = r.files.map((f) => f.split(/[\\/]/).pop());
    if (hasFfmpeg) expect(names).toEqual(expect.arrayContaining(['a.mp4', 'b.mkv', 'c.avi', 'broken.mp4']));
    expect(names).not.toContain('note.txt');
    expect(r.skipped.map((s) => s.reason).join()).toMatch(/빈 파일/);
    expect(r.skipped.map((s) => s.reason).join()).toMatch(/지원하지 않는 형식/);
    expect(collectVideos([join(dir, 'in'), join(dir, 'in')]).files.length).toBe(r.files.length);
  });
});

describe.skipIf(!hasFfmpeg)('손상 검사와 정보 확인', () => {
  it('정상 파일: 길이·해상도·코덱', async () => {
    const c = await checkMedia('ffmpeg', 'ffprobe', join(dir, 'in', 'a.mp4'));
    expect(c.status).toBe('ok');
    expect(c.info?.width).toBe(640);
    expect(c.info?.height).toBe(360);
    expect(Math.round(c.info!.duration)).toBe(40);
    expect(c.info?.hasAudio).toBe(true);
  });
  it('잘린 파일은 손상으로 판정', async () => {
    const c = await checkMedia('ffmpeg', 'ffprobe', join(dir, 'in', 'broken.mp4'));
    expect(c.status).toBe('broken');
  });
  it('AVI(mpeg4)는 미리보기 사본이 필요, H.264 MP4는 바로 재생', async () => {
    const avi = await checkMedia('ffmpeg', 'ffprobe', join(dir, 'in', 'c.avi'));
    expect(avi.status).toBe('ok');
    expect(needsProxy(avi.info!, join(dir, 'in', 'c.avi'))).toBe(true);
    const mp4 = await checkMedia('ffmpeg', 'ffprobe', join(dir, 'in', 'a.mp4'));
    expect(needsProxy(mp4.info!, join(dir, 'in', 'a.mp4'))).toBe(false);
  });
});

describe('스튜디오 데이터베이스', () => {
  it('영상·권한·작업·기록·설정 저장 후 다시 열기', async () => {
    const f = join(dir, 'db', 'studio.sqlite');
    const db = await StudioDB.open(f, WASM);
    const v = db.upsertVideo({ path: '/x/drama.mp4', name: 'drama.mp4', size: 10, mtime: 1 });
    expect(v.check_status).toBe('pending');
    db.setMedia(v.id, { status: 'ok', detail: '정상', info: { duration: 100, width: 1920, height: 1080, fps: 30, hasAudio: true, videoCodec: 'h264', audioCodec: 'aac', container: 'mp4' } });
    db.setRights(v.id, 'licensed', '작품 1화');
    const j = db.addJob(v.id, '/out', { a: 1 });
    db.updateJob(j.id, { status: 'running', step: 3, progress: 0.2 });
    db.log(j.id, '로그 한 줄');
    db.saveSettings({ duration: 45 });
    db.flush();
    const db2 = await StudioDB.open(f, WASM);
    const v2 = db2.video(v.id)!;
    expect(v2.rights).toBe('licensed');
    expect(v2.width).toBe(1920);
    // 종료 중 멈춘 작업은 중단됨 처리
    expect(db2.job(j.id)!.status).toBe('cancelled');
    expect(db2.logs(j.id)[0].line).toBe('로그 한 줄');
    expect(db2.settings().duration).toBe(45);
    expect(db2.settings().ollamaUrl).toBe(DEFAULT_SETTINGS.ollamaUrl);
    // 같은 파일(크기·시각 동일)은 다시 검사하지 않음, 바뀌면 다시 검사
    expect(db2.upsertVideo({ path: '/x/drama.mp4', name: 'drama.mp4', size: 10, mtime: 1 }).check_status).toBe('ok');
    expect(db2.upsertVideo({ path: '/x/drama.mp4', name: 'drama.mp4', size: 11, mtime: 2 }).check_status).toBe('pending');
    db2.removeVideo(v.id);
    expect(db2.videos().length).toBe(0);
  });
});

describe('원본 보호와 작업 옵션', () => {
  it('출력 경로가 원본과 같으면 중단', () => {
    expect(() => assertNotSource('/a/b.mp4', ['/a/c.mp4'])).not.toThrow();
    expect(() => assertNotSource('/a/b.mp4', ['/a/x/../b.mp4'])).toThrow(/원본/);
  });
  it('설정 → 파이프라인 인자', () => {
    const a = jobArgs({ ...DEFAULT_SETTINGS, useAi: false, bgm: '/m.mp3', bgmLicense: 'CC0' }, { rights: 'own', credit: '원작' }, '/out', '/tools');
    expect(a).toMatchObject({ out: '/out', rights: 'own', credit: '원작', 'no-ai': true, bgm: '/m.mp3', 'bgm-license': 'CC0', 'tools-dir': '/tools', duration: '60' });
    expect(safeName('드라마 1화 (최종).mp4')).toBe('드라마_1화_최종_');
  });
  it('원본 파일은 테스트 후에도 그대로', () => { if (hasFfmpeg) expect(existsSync(join(dir, 'in', 'a.mp4'))).toBe(true); });
});
