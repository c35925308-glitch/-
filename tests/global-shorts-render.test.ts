// FFmpeg만으로 렌더링 단계 검사: 합성 영상 → 인물 중심 9:16 자르기 + 속도 + 말풍선 ASS → 1080×1920 30fps H.264/AAC MP4
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveTools } from '../src/global-shorts/tools';
import { probe } from '../src/global-shorts/media';
import { concatClips, renderClips, renderFinal } from '../src/global-shorts/render';
import { buildAss } from '../src/global-shorts/ass';
import { DEFAULT_SETTINGS, type BubbleCue, type EditPlan, type SourceAnalysis } from '../src/global-shorts/types';

const t = resolveTools();
const ff = spawnSync(t.ffmpeg, ['-hide_banner', '-buildconf'], { encoding: 'utf8' });
const ready = ff.status === 0 && /enable-libass/.test(ff.stdout);

describe.skipIf(!ready)('렌더링 (FFmpeg)', () => {
  it('가로 원본을 인물 중심으로 잘라 9:16 1080×1920 30fps MP4를 만들고 말풍선을 입힌다', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shorts-render-'));
    const src = join(dir, 'src.mp4');
    // 25fps 가로 영상 + 440Hz 소리 6초
    const g = spawnSync(t.ffmpeg, ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=25:d=6', '-f', 'lavfi', '-i', 'sine=f=440:d=6:sample_rate=44100', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
    expect(g.status).toBe(0);
    const pr = await probe(t, src);
    const s = { ...DEFAULT_SETTINGS };
    const source: SourceAnalysis = { index: 0, probe: pr, utterances: [], tracks: [], frames: [], sceneCuts: [], audio: { hop: 0.05, db: [] }, speechRatio: 0, wordsPerSecond: 0, warnings: [] };
    const plan: EditPlan = {
      duration: 0, targetDuration: 15, hookTitle: '', notes: [],
      style: { mood: 'funny', speed: 1.1, baseZoom: 1, punchZoom: 1.2, fadeInOut: false, accent: 'punch-zoom', maxGap: 0.35, description: '' },
      clips: [
        // 인물이 오른쪽에서 왼쪽으로 움직이는 것을 따라가는 자르기 창
        { source: 0, start: 0.5, end: 2.7, speed: 1.1, zoom: 1, role: 'hook', focusTrack: 1, outStart: 0, outEnd: 2, crop: [{ t: 0.5, x: 800, y: 0, w: 405, h: 720 }, { t: 2.7, x: 100, y: 0, w: 405, h: 720 }], layout: 'crop' },
        { source: 0, start: 3, end: 5.2, speed: 1.1, zoom: 1, role: 'ending', focusTrack: null, outStart: 2, outEnd: 4, crop: [{ t: 3, x: 0, y: 0, w: 1280, h: 720 }], layout: 'fit-blur' },
      ],
    };
    const files = await renderClips(t, plan, [source], s, dir);
    const joined = join(dir, 'joined.mp4');
    await concatClips(t, files, joined, dir);
    const cue: BubbleCue = { utteranceId: 'x', start: 0.5, end: 1.8, text: '테스트 말풍선', lines: ['테스트 말풍선'], kind: 'bubble', speakerTrack: 1, fontSize: 60,
      frames: [{ start: 0.5, end: 1.8, box: { x: 300, y: 300, w: 480, h: 140 }, tail: { side: 'bottom', at: 540, tip: { x: 560, y: 520 } }, mouth: { x: 580, y: 600 }, faces: [] }] };
    const ass = join(dir, 'subs.ass');
    writeFileSync(ass, buildAss([cue], { width: 1080, height: 1920, fontName: t.fontName, bubbleOpacity: 0, hookTitle: '후킹 제목', hookDuration: 2 }));
    const out = join(dir, 'final.mp4');
    await renderFinal(t, joined, ass, out, s);
    const o = await probe(t, out);
    expect([o.width, o.height]).toEqual([1080, 1920]);
    expect(o.fps).toBeCloseTo(30, 1);
    expect(o.videoCodec).toBe('h264'); expect(o.audioCodec).toBe('aac');
    // 2.2초 ÷ 1.1배 × 2조각 = 4초
    expect(o.duration).toBeGreaterThan(3.8); expect(o.duration).toBeLessThan(4.3);
    // 말풍선이 실제로 그려졌는지: 말풍선 안쪽 글자 자리가 원본(자막 없음)과 다름
    const px = (file: string, tm: number) => spawnSync(t.ffmpeg, ['-v', 'error', '-ss', String(tm), '-i', file, '-frames:v', '1', '-vf', 'crop=480:140:300:300,scale=48:14', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1']).stdout as Buffer;
    const a = px(joined, 1.0); const b = px(out, 1.0);
    let diff = 0; for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
    expect(diff / a.length).toBeGreaterThan(5);
    // 말이 없는 시간(2.5초)에는 말풍선이 없다
    const c = px(joined, 2.6); const d = px(out, 2.6);
    let diff2 = 0; for (let i = 0; i < c.length; i++) diff2 += Math.abs(c[i] - d[i]);
    expect(diff2 / c.length).toBeLessThan(3);
    expect(readFileSync(ass, 'utf8')).toContain('후킹 제목');
  }, 120000);
});
