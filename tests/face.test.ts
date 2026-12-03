// 얼굴 중심 세로 화면: 얼굴 검출(실제 ONNX 모델) · 카메라 경로 · FFmpeg crop 식
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cropXExpr, decodeFaces, findFaceModel, itemKeys, letterbox, loadFaceDetector, planCamera, sampleFrames, IN_W, IN_H, type FaceSample } from '../src/shorts/face';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const model = findFaceModel();
const face = (cx: number, w = 0.1) => ({ cx, cy: 0.4, w, h: w * 1.3, score: 0.95 });

describe('얼굴 좌표 변환', () => {
  it('16:9 원본은 위아래 여백을 빼고 원본 기준 0~1로 바꾼다', () => {
    const L = letterbox({ width: 1920, height: 1080 });
    expect(L.sw).toBe(IN_W);
    expect(L.oy).toBe(60);
    // 화면 정중앙 상자 하나 + 낮은 점수 상자 하나
    const scores = [0, 0.99, 0.9, 0.1];
    const b = [0.45, 0.45, 0.55, 0.55, 0, 0, 0.1, 0.1];
    const f = decodeFaces(scores, b, { width: 1920, height: 1080 });
    expect(f.length).toBe(1);
    expect(f[0].cx).toBeCloseTo(0.5, 3);
    expect(f[0].cy).toBeCloseTo(0.5, 3);
  });
  it('겹친 상자는 하나만 남긴다', () => {
    const f = decodeFaces([0, 0.99, 0, 0.98], [0.4, 0.4, 0.5, 0.5, 0.405, 0.4, 0.505, 0.5], { width: 1920, height: 1080 });
    expect(f.length).toBe(1);
  });
});

describe('카메라 경로', () => {
  it('장면 전환(컷)에서는 바로 옮기고, 같은 장면에서는 속도 제한', () => {
    const samples: FaceSample[] = [];
    for (let i = 0; i < 12; i++) samples.push({ s: i / 3, faces: [face(i < 6 ? 0.2 : 0.8)] });
    const cutPath = planCamera(samples, [2.0]);
    expect(cutPath[5].x).toBeCloseTo(0.2, 2);
    expect(cutPath[6].x).toBeCloseTo(0.8, 2); // 컷 직후 즉시 이동
    const slow = planCamera(samples, []);
    for (let i = 1; i < slow.length; i++) expect(Math.abs(slow[i].x - slow[i - 1].x)).toBeLessThanOrEqual(0.25 / 3 + 1e-9);
  });
  it('얼굴이 잠깐 안 보여도 가까운 위치 유지, 얼굴이 전혀 없으면 가운데', () => {
    const p = planCamera([{ s: 0, faces: [face(0.3)] }, { s: 0.33, faces: [] }, { s: 0.66, faces: [face(0.3)] }], []);
    expect(p[1].x).toBeCloseTo(0.3, 2);
    expect(p[1].face).toBe(false);
    expect(planCamera([{ s: 0, faces: [] }], [])[0].x).toBe(0.5);
  });
  it('주인공 유지: 작은 얼굴이 반대편에 잠깐 나와도 큰 얼굴을 따라간다', () => {
    const p = planCamera([{ s: 0, faces: [face(0.3, 0.2)] }, { s: 0.33, faces: [face(0.3, 0.2), face(0.9, 0.06)] }], []);
    expect(p[1].x).toBeLessThan(0.4);
  });
  it('원본 시간 → 조각 시간 (속도·정지 화면 반영)', () => {
    const k = itemKeys({ srcStart: 10, srcEnd: 12, speed: 1.2, freeze: 0.5, outDuration: 2.2 }, [{ s: 10, x: 0.3 }, { s: 11.2, x: 0.4 }, { s: 13, x: 0.9 }]);
    expect(k[0]).toEqual({ t: 0, x: 0.3 });
    expect(k[2].t).toBeCloseTo(0.5 + 1.2 / 1.2, 3);
    expect(k.length).toBe(3);
  });
  it('crop 식: 키프레임 수가 많아도 0.5초 간격으로 줄이고 화면 밖으로 나가지 않게 제한', () => {
    const keys = Array.from({ length: 30 }, (_v, i) => ({ t: i / 3, x: i / 30 }));
    const e = cropXExpr(keys, 1080);
    expect(e.startsWith('max(0,min(in_w-1080,')).toBe(true);
    expect((e.match(/if\(/g) ?? []).length).toBeLessThanOrEqual(22);
    expect(cropXExpr([], 1080)).toBe('(in_w-1080)/2');
  });
});

describe.skipIf(!hasFfmpeg || !model)('실제 얼굴 검출 (ONNX Runtime + 공개 사진)', () => {
  it('1920x1080 화면 오른쪽의 얼굴 위치를 찾는다', async () => {
    const det = await loadFaceDetector(model);
    if ('error' in det) throw new Error(det.error);
    const dir = mkdtempSync(join(tmpdir(), 'face-'));
    const vid = join(dir, 'f.mp4');
    // 사진(256px, 얼굴 중심은 사진 안 약 x=0.47)을 x=1300에 520px로 배치 → 얼굴 중심 ≈ (1300+0.47*520)/1920
    const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x202833:s=1920x1080:d=2:r=10', '-loop', '1', '-i', 'tests/fixtures/face_astronaut_pd.jpg',
      '-filter_complex', '[1:v]scale=520:520[f];[0:v][f]overlay=1300:250:shortest=1,format=yuv420p', '-c:v', 'libx264', '-t', '2', vid]);
    expect(r.status).toBe(0);
    const found: number[] = [];
    await sampleFrames('ffmpeg', vid, { width: 1920, height: 1080 }, 0, 2, 2, async (_s, rgb) => {
      expect(rgb.length).toBe(IN_W * IN_H * 3);
      const f = await det.detect(rgb, { width: 1920, height: 1080 });
      if (f[0]) found.push(f[0].cx);
    });
    expect(found.length).toBeGreaterThanOrEqual(3);
    for (const cx of found) expect(Math.abs(cx - (1300 + 0.47 * 520) / 1920)).toBeLessThan(0.04);
    expect(existsSync(vid) && readFileSync(vid).length > 0).toBe(true);
  }, 60000);
});
