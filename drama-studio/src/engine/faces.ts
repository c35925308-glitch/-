// 얼굴 위치 찾기 (OpenCV.js Haar 얼굴 검출 — 무료/오픈소스, Python 없음)
// 원본을 작게 줄인 회색 화면으로 초당 몇 장씩 검사하고, 얼굴 아래쪽(입 주변)의 움직임으로 말하는 사람을 추정한다.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CancelledError, isCancelled } from './exec';

export interface FaceBox {
  /** 원본 화면 기준 0~1 비율 좌표 */
  x: number; y: number; w: number; h: number;
  /** 직전 장면 대비 입 주변 움직임 (말하는 사람 추정용) */
  mouth: number;
}
export interface FaceFrame { t: number; faces: FaceBox[] }
export interface FaceTrack { fps: number; frames: FaceFrame[]; detail: string }

type CV = any; // eslint-disable-line @typescript-eslint/no-explicit-any
let cvPromise: Promise<{ cv: CV }> | null = null;

/** opencv-js 불러오기 (처음 한 번 약 1초) */
export async function loadCv(): Promise<{ cv: CV }> {
  cvPromise ??= (async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    let cv: CV = require('@techstark/opencv-js');
    if (cv instanceof Promise) cv = await cv;
    else if (!cv.Mat) await new Promise<void>((r) => { cv.onRuntimeInitialized = () => r(); });
    // Emscripten 모듈은 then()을 가진 객체라 그대로 반환하면 Promise가 끝없이 풀린다 → 감싸서 반환
    return { cv };
  })();
  return cvPromise;
}

export function findCascade(extra: string[] = []): string | null {
  const name = 'haarcascade_frontalface_default.xml';
  const res = (process as unknown as { resourcesPath?: string }).resourcesPath;
  const cands = [...extra, join(process.cwd(), 'assets', name), join(__dirname, '..', 'assets', name), res ? join(res, 'assets', name) : ''];
  return cands.find((p) => p && existsSync(p)) ?? null;
}

let classifier: CV | null = null;
async function getClassifier(cascade: string): Promise<{ cv: CV; c: CV }> {
  const { cv } = await loadCv();
  if (!classifier) {
    try { cv.FS_unlink('/face.xml'); } catch { /* 처음 */ }
    cv.FS_createDataFile('/', 'face.xml', readFileSync(cascade), true, false, false);
    classifier = new cv.CascadeClassifier();
    if (!classifier.load('face.xml')) throw new Error('얼굴 검출 모델을 불러오지 못했습니다: ' + cascade);
  }
  return { cv, c: classifier };
}

/** 회색 화면 한 장에서 얼굴 찾기 */
export async function detectFacesGray(gray: Uint8Array, W: number, H: number, cascade: string): Promise<Array<{ x: number; y: number; w: number; h: number }>> {
  const { cv, c } = await getClassifier(cascade);
  const m = cv.matFromArray(H, W, cv.CV_8UC1, gray);
  const eq = new cv.Mat();
  cv.equalizeHist(m, eq);
  const r = new cv.RectVector();
  const min = Math.max(14, Math.round(H * 0.07));
  c.detectMultiScale(eq, r, 1.1, 5, 0, new cv.Size(min, min));
  const out: Array<{ x: number; y: number; w: number; h: number }> = [];
  for (let i = 0; i < r.size(); i++) { const b = r.get(i); out.push({ x: b.x, y: b.y, w: b.width, h: b.height }); }
  m.delete(); eq.delete(); r.delete();
  return out;
}

function mouthMotion(cur: Uint8Array, prev: Uint8Array | null, W: number, b: { x: number; y: number; w: number; h: number }): number {
  if (!prev) return 0;
  const x0 = Math.round(b.x + b.w * 0.25), x1 = Math.round(b.x + b.w * 0.75);
  const y0 = Math.round(b.y + b.h * 0.62), y1 = Math.round(b.y + b.h * 0.95);
  let s = 0, n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { s += Math.abs(cur[y * W + x] - prev[y * W + x]); n++; }
  return n ? s / n : 0;
}

/**
 * 영상 전체의 얼굴 위치를 초당 fps장 검사한다.
 * 결과는 원본 비율 좌표라 9:16·16:9·1:1 어느 화면 배치에도 그대로 옮겨 쓸 수 있다.
 */
export async function trackFaces(ffmpeg: string, file: string, info: { width: number; height: number; duration: number }, cascade: string | null, onProgress?: (p: number) => void): Promise<FaceTrack> {
  if (!cascade) return { fps: 0, frames: [], detail: '얼굴 검출 모델(haarcascade) 파일이 없어 얼굴 위치를 찾지 못했습니다' };
  const fps = info.duration <= 600 ? 2 : info.duration <= 1800 ? 1 : 0.5;
  const W = 320, H = Math.max(2, Math.round((W * info.height) / Math.max(1, info.width) / 2) * 2);
  const size = W * H;
  const frames: FaceFrame[] = [];
  let prev: Uint8Array | null = null;
  let idx = 0;
  const total = Math.max(1, Math.floor(info.duration * fps));
  await new Promise<void>((resolve, reject) => {
    const p = spawn(ffmpeg, ['-v', 'error', '-i', file, '-map', '0:v:0', '-vf', `fps=${fps},scale=${W}:${H},format=gray`, '-f', 'rawvideo', '-'], { windowsHide: true });
    let buf = Buffer.alloc(0);
    let chain = Promise.resolve();
    p.stdout.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= size) {
        const frame = new Uint8Array(buf.subarray(0, size));
        buf = buf.subarray(size);
        const t = idx++ / fps;
        p.stdout.pause();
        chain = chain.then(async () => {
          if (isCancelled()) { p.kill(); return; }
          const boxes = await detectFacesGray(frame, W, H, cascade);
          frames.push({ t, faces: boxes.map((b) => ({ x: b.x / W, y: b.y / H, w: b.w / W, h: b.h / H, mouth: mouthMotion(frame, prev, W, b) })) });
          prev = frame;
          if (idx % 20 === 0) onProgress?.(Math.min(1, idx / total));
        }).finally(() => p.stdout.resume());
      }
    });
    p.on('error', reject);
    p.on('close', () => { chain.then(() => (isCancelled() ? reject(new CancelledError()) : resolve()), reject); });
  });
  const withFace = frames.filter((f) => f.faces.length).length;
  return { fps, frames, detail: `얼굴 검사 ${frames.length}장 중 ${withFace}장에서 얼굴 발견 (초당 ${fps}장)` };
}

/** 구간 [a,b] 안의 얼굴 프레임 */
export function framesIn(track: FaceTrack, a: number, b: number): FaceFrame[] {
  return track.frames.filter((f) => f.t >= a - 0.26 && f.t <= b + 0.26);
}

/** 구간 동안 가장 크게(오래) 보이는 인물의 가로 중심 (인물 중심 크롭용). 얼굴이 없으면 null */
export function focusX(track: FaceTrack, a: number, b: number): number | null {
  const fs = framesIn(track, a, b).flatMap((f) => f.faces);
  if (!fs.length) return null;
  // 얼굴 크기 가중 평균 → 여럿이면 큰 얼굴 중심
  let sw = 0, sx = 0;
  for (const f of fs) { const w = f.w * f.h; sw += w; sx += (f.x + f.w / 2) * w; }
  return sx / sw;
}

/** 시각 t 근처의 말하는 사람 얼굴 (입 움직임이 가장 큰 얼굴). 얼굴이 없으면 null */
export function speakingFace(track: FaceTrack, a: number, b: number): FaceBox | null {
  const fs = framesIn(track, a, b);
  if (!fs.length) return null;
  // 비슷한 위치의 얼굴끼리 묶어 입 움직임을 더한다
  const groups: Array<{ cx: number; cy: number; boxes: FaceBox[]; motion: number }> = [];
  for (const f of fs) for (const b of f.faces) {
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    const g = groups.find((q) => Math.abs(q.cx - cx) < 0.12 && Math.abs(q.cy - cy) < 0.15);
    if (g) { g.boxes.push(b); g.motion += b.mouth; } else groups.push({ cx, cy, boxes: [b], motion: b.mouth });
  }
  if (!groups.length) return null;
  groups.sort((x, y) => y.motion / Math.sqrt(y.boxes.length) - x.motion / Math.sqrt(x.boxes.length) || y.boxes.length - x.boxes.length);
  const g = groups[0];
  const avg = (k: 'x' | 'y' | 'w' | 'h') => g.boxes.reduce((s, b) => s + b[k], 0) / g.boxes.length;
  return { x: avg('x'), y: avg('y'), w: avg('w'), h: avg('h'), mouth: g.motion / g.boxes.length };
}

/** 말풍선 위치 추적: 구간 시작과 끝의 얼굴 위치 (인물이 움직이면 말풍선도 따라간다) */
export function faceMotion(track: FaceTrack, a: number, b: number): { from: FaceBox; to: FaceBox } | null {
  const sp = speakingFace(track, a, b);
  if (!sp) return null;
  const near = (t0: number, t1: number) => {
    const bs = framesIn(track, t0, t1).flatMap((f) => f.faces).filter((x) => Math.abs(x.x + x.w / 2 - (sp.x + sp.w / 2)) < 0.15);
    if (!bs.length) return sp;
    const n = bs.length;
    return { x: bs.reduce((s, q) => s + q.x, 0) / n, y: bs.reduce((s, q) => s + q.y, 0) / n, w: bs.reduce((s, q) => s + q.w, 0) / n, h: bs.reduce((s, q) => s + q.h, 0) / n, mouth: 0 };
  };
  return { from: near(a, a + 0.5), to: near(Math.max(a, b - 0.5), b) };
}
