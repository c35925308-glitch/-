import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storyMood, moodOf, pickMusic } from '../src/shorts/music';
import { parseQa, setThumbnail, cleanCache, exportCapcut, qaHelp } from '../src/studio/results';
import { download } from '../src/studio/installer';
import { watermarkFilter } from '../src/shorts/render';

const tmp = () => mkdtempSync(join(tmpdir(), 'astra-x-'));

describe('음원 폴더', () => {
  it('대사로 분위기 판단', () => {
    expect(storyMood('미안해 울지 마 눈물이 나 떠나지 마')).toBe('sad');
    expect(storyMood('축하해 정말 행복해 고마워 웃어')).toBe('bright');
    expect(storyMood('누가 거짓말을 했어? 증거 있어!')).toBe('tense');
    expect(storyMood('')).toBe('tense');
  });
  it('폴더·파일 이름 태그로 고르고 라이선스를 읽음', () => {
    const d = tmp();
    mkdirSync(join(d, '슬픔'));
    writeFileSync(join(d, '슬픔', 'a.mp3'), 'x'); writeFileSync(join(d, '슬픔', 'b.mp3'), 'x');
    writeFileSync(join(d, '슬픔', '라이선스.txt'), 'CC0 테스트');
    writeFileSync(join(d, 'tense_drum.wav'), 'x'); writeFileSync(join(d, 'tense_drum.txt'), 'CC-BY 작곡가');
    writeFileSync(join(d, 'plain.mp3'), 'x'); writeFileSync(join(d, 'note.doc'), 'x');
    expect(moodOf('슬픔/a.mp3')).toBe('sad');
    const s0 = pickMusic(d, 'sad', 0)!, s1 = pickMusic(d, 'sad', 1)!;
    expect(s0.mood).toBe('sad'); expect(s0.file).not.toBe(s1.file);
    expect(s0.license).toBe('CC0 테스트');
    const t = pickMusic(d, 'tense')!;
    expect(t.file.endsWith('tense_drum.wav')).toBe(true); expect(t.license).toBe('CC-BY 작곡가');
    expect(pickMusic(d, 'bright')!.file.endsWith('plain.mp3')).toBe(true); // 태그 없는 곡으로 대신
    expect(pickMusic(tmp(), 'sad')).toBeNull();
  });
});

describe('결과 화면', () => {
  it('검사 보고서를 표로', () => {
    const rows = parseQa('[영상]\n  [통과] 재생 가능: 정상\n  [확인 필요] 목표 길이: 24초\n[자막]\n  [?] 자막 싱크: 측정할 대사가 없어 검사하지 못함\n');
    expect(rows).toEqual([
      { group: '영상', name: '재생 가능', status: 'pass', detail: '정상' },
      { group: '영상', name: '목표 길이', status: 'fail', detail: '24초' },
      { group: '자막', name: '자막 싱크', status: 'unknown', detail: '측정할 대사가 없어 검사하지 못함' },
    ]);
    expect(qaHelp('자막 싱크')).toContain('whisper');
  });
  it('썸네일 고르기와 CapCut 폴더', () => {
    const o = tmp();
    mkdirSync(join(o, 'thumbnail_candidates'));
    writeFileSync(join(o, 'thumbnail_candidates', 'thumb_2.jpg'), 'T2');
    setThumbnail(o, 2);
    expect(readFileSync(join(o, 'thumbnail.jpg'), 'utf8')).toBe('T2');
    expect(() => setThumbnail(o, 3)).toThrow();
    expect(() => setThumbnail(o, 7)).toThrow();
    mkdirSync(join(o, 'highlight_clips')); writeFileSync(join(o, 'highlight_clips', '01_hook.mp4'), 'c');
    writeFileSync(join(o, 'subtitles.srt'), 's');
    const dir = exportCapcut(o);
    expect(existsSync(join(dir, '1_클립', '01_hook.mp4'))).toBe(true);
    expect(existsSync(join(dir, '2_자막.srt'))).toBe(true);
    expect(existsSync(join(dir, '4_썸네일.jpg'))).toBe(true);
  });
  it('캐시 정리는 결과물과 진행 중 작업을 지우지 않음', () => {
    const cache = tmp(), out = tmp();
    writeFileSync(join(cache, 'p.jpg'), Buffer.alloc(2 * 1048576));
    for (const j of ['job1', 'job2']) { mkdirSync(join(out, j, '_work'), { recursive: true }); writeFileSync(join(out, j, '_work', 'tmp.mp4'), 'w'); writeFileSync(join(out, j, 'shorts_9x16.mp4'), 'R'); }
    const r = cleanCache(cache, out, [join(out, 'job2')]);
    expect(r.freedMB).toBe(2); expect(r.removed).toBe(2);
    expect(existsSync(join(cache, 'p.jpg'))).toBe(false);
    expect(existsSync(join(out, 'job1', '_work'))).toBe(false);
    expect(existsSync(join(out, 'job1', 'shorts_9x16.mp4'))).toBe(true);
    expect(existsSync(join(out, 'job2', '_work', 'tmp.mp4'))).toBe(true);
  });
});

describe('AI 도구 내려받기', () => {
  const body = Buffer.from('모델 파일 내용'.repeat(1000));
  const sha = createHash('sha256').update(body).digest('hex');
  const srv = createServer((req, res) => {
    const etag = req.url === '/good' ? sha : req.url === '/bad' ? 'f'.repeat(64) : '';
    res.writeHead(200, { 'content-length': body.length, ...(etag ? { 'x-linked-etag': `"${etag}"` } : {}) });
    res.end(body);
  });
  const ready = new Promise<number>((r) => srv.listen(0, '127.0.0.1', () => r((srv.address() as { port: number }).port)));
  afterAll(() => srv.close());
  it('배포처 SHA-256이 맞으면 저장', async () => {
    const d = tmp(), port = await ready, prog: string[] = [];
    const r = await download(`http://127.0.0.1:${port}/good`, join(d, 'm.bin'), 'x', (p) => prog.push(p.text));
    expect(r).toEqual({ sha256: sha, verified: true });
    expect(readFileSync(join(d, 'm.bin')).equals(body)).toBe(true);
    expect(prog.at(-1)).toBe('SHA-256 확인 완료');
  });
  it('SHA-256이 다르면 버림', async () => {
    const d = tmp(), port = await ready;
    await expect(download(`http://127.0.0.1:${port}/bad`, join(d, 'm.bin'), 'x', () => {})).rejects.toThrow('SHA-256');
    expect(existsSync(join(d, 'm.bin'))).toBe(false); expect(existsSync(join(d, 'm.bin.part'))).toBe(false);
  });
  it('SHA-256을 안 주면 크기만 확인', async () => {
    const d = tmp(), port = await ready;
    expect((await download(`http://127.0.0.1:${port}/plain`, join(d, 'm.bin'), 'x', () => {})).verified).toBe(false);
  });
});

describe('워터마크', () => {
  it('위치·투명도', () => {
    const f = watermarkFilter('[v]', 3, { pos: 'tl', opacity: 0.5, size: 0.15 }, [1080, 1920]);
    expect(f).toContain('[3:v]scale=162:-2');
    expect(f).toContain('aa=0.50');
    expect(f).toMatch(/overlay=38:134:/);
    expect(watermarkFilter('[v]', 2, { pos: 'br', opacity: 5, size: 0.15 }, [1920, 1080])).toMatch(/aa=1\.00.*overlay=W-w-67:H-h-67/);
  });
});
