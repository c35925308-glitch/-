// 얼굴 인식 → 9:16 세로 화면을 얼굴 중심으로 맞추기
// ONNX Runtime Node.js + Ultra-Light-Fast-Generic-Face-Detector (RFB-640, MIT 라이선스, 1.6MB). 모두 로컬 처리.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import type { MediaInfo, TimelineItem } from './types';

export const IN_W = 640, IN_H = 480;

export interface Face { cx: number; cy: number; w: number; h: number; score: number }
export interface FaceSample { s: number; faces: Face[] }
/** 완성 조각 안의 시각(t, 초)과 화면 중심 x (원본 가로 0~1) */
export interface FaceKey { t: number; x: number }

type Ort = typeof import('onnxruntime-node');
export interface FaceDetector { detect(rgb: Uint8Array, info: Pick<MediaInfo, 'width' | 'height'>): Promise<Face[]>; detail: string }

/** 모델 파일 찾기 (개발: assets/models, 설치본: resources/models) */
export function findFaceModel(extra: string[] = []): string | null {
  const name = 'face_rfb640.onnx';
  const dirs = [...extra, join(process.cwd(), 'assets', 'models'), join(__dirname, 'models'), join(__dirname, '..', 'assets', 'models'),
    ...((process as { resourcesPath?: string }).resourcesPath ? [join((process as { resourcesPath?: string }).resourcesPath!, 'models')] : [])];
  for (const d of dirs) if (existsSync(join(d, name))) return join(d, name);
  return null;
}

/** 원본을 640x480 안에 비율 유지로 넣었을 때의 위치 (가운데 정렬 여백) */
export function letterbox(info: Pick<MediaInfo, 'width' | 'height'>) {
  const k = Math.min(IN_W / info.width, IN_H / info.height);
  const sw = Math.round((info.width * k) / 2) * 2, sh = Math.round((info.height * k) / 2) * 2;
  return { sw, sh, ox: (IN_W - sw) / 2, oy: (IN_H - sh) / 2 };
}

export async function loadFaceDetector(modelPath: string | null): Promise<FaceDetector | { error: string }> {
  if (!modelPath) return { error: '얼굴 인식 모델(face_rfb640.onnx)을 찾지 못했습니다' };
  let ort: Ort;
  try { ort = createRequire(__filename)('onnxruntime-node') as Ort; } catch (e) { return { error: 'ONNX Runtime을 불러오지 못했습니다: ' + String((e as Error).message ?? e).split('\n')[0] }; }
  try {
    const session = await ort.InferenceSession.create(modelPath, { logSeverityLevel: 3, intraOpNumThreads: 2 });
    const input = new Float32Array(3 * IN_W * IN_H);
    return {
      detail: 'ONNX Runtime ' + (ort.env?.versions?.common ?? '') + ' / ' + modelPath.split(/[\\/]/).pop(),
      async detect(rgb, info) {
        const N = IN_W * IN_H;
        for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) input[c * N + i] = (rgb[i * 3 + c] - 127) / 128;
        const r = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, IN_H, IN_W]) });
        return decodeFaces(r.scores.data as Float32Array, r.boxes.data as Float32Array, info);
      },
    };
  } catch (e) {
    return { error: '얼굴 인식 모델을 열지 못했습니다: ' + String((e as Error).message ?? e).split('\n')[0] };
  }
}

/** 점수·상자 → 원본 기준(0~1) 얼굴 목록 (겹침 제거 포함) */
export function decodeFaces(scores: ArrayLike<number>, boxes: ArrayLike<number>, info: Pick<MediaInfo, 'width' | 'height'>, threshold = 0.75): Face[] {
  const L = letterbox(info);
  const cand: Array<{ x1: number; y1: number; x2: number; y2: number; score: number }> = [];
  for (let i = 0; i < scores.length / 2; i++) {
    const sc = scores[i * 2 + 1];
    if (sc < threshold) continue;
    cand.push({ x1: boxes[i * 4] * IN_W, y1: boxes[i * 4 + 1] * IN_H, x2: boxes[i * 4 + 2] * IN_W, y2: boxes[i * 4 + 3] * IN_H, score: sc });
  }
  cand.sort((a, b) => b.score - a.score);
  const keep: typeof cand = [];
  const iou = (a: (typeof cand)[0], b: (typeof cand)[0]) => {
    const w = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)), h = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    const inter = w * h;
    return inter / ((a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter + 1e-9);
  };
  for (const c of cand) if (keep.every((k) => iou(k, c) < 0.3)) keep.push(c);
  return keep.map((c) => {
    const cx = ((c.x1 + c.x2) / 2 - L.ox) / L.sw, cy = ((c.y1 + c.y2) / 2 - L.oy) / L.sh;
    return { cx, cy, w: (c.x2 - c.x1) / L.sw, h: (c.y2 - c.y1) / L.sh, score: c.score };
  }).filter((f) => f.cx > 0 && f.cx < 1 && f.cy > 0 && f.cy < 1 && f.w > 0.015);
}

/** 원본 구간에서 초당 fps장씩 640x480 RGB 프레임을 뽑는다 */
export function sampleFrames(ffmpeg: string, src: string, info: Pick<MediaInfo, 'width' | 'height'>, start: number, end: number, fps: number,
  onFrame: (s: number, rgb: Uint8Array) => Promise<void>): Promise<void> {
  const L = letterbox(info);
  const size = IN_W * IN_H * 3;
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ['-v', 'error', '-ss', start.toFixed(3), '-t', Math.max(0.1, end - start).toFixed(3), '-i', src, '-map', '0:v:0',
      '-vf', `fps=${fps},scale=${L.sw}:${L.sh},pad=${IN_W}:${IN_H}:${L.ox}:${L.oy}:black`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { windowsHide: true });
    let buf = Buffer.alloc(0);
    let n = 0;
    let chain = Promise.resolve();
    let err = '';
    p.stderr.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-2000); });
    p.stdout.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= size) {
        const frame = new Uint8Array(buf.subarray(0, size));
        buf = buf.subarray(size);
        const s = start + n++ / fps;
        chain = chain.then(() => onFrame(s, frame));
      }
    });
    p.on('error', reject);
    p.on('close', (code) => { chain.then(() => (code === 0 ? resolve() : reject(new Error('얼굴 분석용 프레임 추출 실패: ' + err.trim().split('\n').pop())))).catch(reject); });
  });
}

/**
 * 시간별 얼굴 목록 → 부드러운 카메라 경로 (원본 시간 기준 중심 x)
 * - 주인공 얼굴: 크고 확실한 얼굴, 직전 위치와 가까울수록 우선 (화면이 이리저리 튀지 않게)
 * - 장면 전환(컷)에서는 바로 옮기고, 같은 장면 안에서는 천천히 따라간다
 */
export function planCamera(samples: FaceSample[], cuts: number[], opts: { maxSpeed?: number; window?: number } = {}): Array<{ s: number; x: number; face: boolean }> {
  const maxSpeed = opts.maxSpeed ?? 0.25; // 초당 화면 가로의 25%까지만 이동
  const win = opts.window ?? 2;
  const raw: Array<{ s: number; x: number | null }> = [];
  let prev: number | null = null;
  let prevS = -1;
  for (const smp of samples) {
    if (prevS >= 0 && cuts.some((c) => c > prevS && c <= smp.s)) prev = null; // 컷 넘어가면 연속성 초기화
    let best: Face | null = null, bestScore = -1;
    for (const f of smp.faces) {
      const area = f.w * f.h;
      const near = prev === null ? 1 : 1 - Math.min(1, Math.abs(f.cx - prev) * 2);
      const sc = Math.sqrt(area) * f.score * (0.5 + near);
      if (sc > bestScore) { bestScore = sc; best = f; }
    }
    // 두 사람이 비슷한 크기로 가까이 있으면 둘 사이를 비춘다
    if (best) {
      const pair = smp.faces.find((f) => f !== best && Math.abs(f.cx - best!.cx) < 0.3 && f.w > best!.w * 0.7);
      raw.push({ s: smp.s, x: pair ? (best.cx + pair.cx) / 2 : best.cx });
      prev = raw[raw.length - 1].x;
    } else raw.push({ s: smp.s, x: null });
    prevS = smp.s;
  }
  // 장면(컷) 단위로 나눠 빈 곳 채우기 + 이동 평균 + 속도 제한
  const out: Array<{ s: number; x: number; face: boolean }> = [];
  let i = 0;
  while (i < raw.length) {
    let j = i + 1;
    while (j < raw.length && !cuts.some((c) => c > raw[j - 1].s && c <= raw[j].s)) j++;
    const seg = raw.slice(i, j);
    const known = seg.filter((r) => r.x !== null) as Array<{ s: number; x: number }>;
    const fill = (k: number) => {
      if (seg[k].x !== null) return seg[k].x!;
      if (!known.length) return 0.5;
      return known.reduce((a, b) => (Math.abs(b.s - seg[k].s) < Math.abs(a.s - seg[k].s) ? b : a)).x;
    };
    const xs = seg.map((_r, k) => fill(k));
    const sm = xs.map((_x, k) => { const a = xs.slice(Math.max(0, k - win), k + win + 1); return a.reduce((p, q) => p + q, 0) / a.length; });
    for (let k = 0; k < seg.length; k++) {
      let x = sm[k];
      if (k > 0) { const lim = maxSpeed * (seg[k].s - seg[k - 1].s); const p = out[out.length - 1].x; x = Math.max(p - lim, Math.min(p + lim, x)); }
      out.push({ s: seg[k].s, x, face: seg[k].x !== null });
    }
    i = j;
  }
  return out;
}

/** 원본 시간 경로 → 완성 조각 시간(t) 키프레임 */
export function itemKeys(it: Pick<TimelineItem, 'srcStart' | 'srcEnd' | 'speed' | 'freeze' | 'outDuration'>, path: Array<{ s: number; x: number }>): FaceKey[] {
  const inside = path.filter((p) => p.s >= it.srcStart - 0.01 && p.s <= it.srcEnd + 0.01);
  if (!inside.length) return [];
  const keys = inside.map((p) => ({ t: +(it.freeze + (p.s - it.srcStart) / it.speed).toFixed(3), x: +p.x.toFixed(4) }));
  // 정지 화면 구간은 첫 위치 유지
  if (it.freeze > 0.01) keys.unshift({ t: 0, x: keys[0].x });
  return keys;
}

/** FFmpeg crop의 x 식: 키프레임 사이를 직선으로 잇는다. w=확대된 가로, cw=잘라낼 가로 */
export function cropXExpr(keys: FaceKey[], cw: number): string {
  const clamp = (e: string) => `max(0,min(in_w-${cw},(${e})*in_w-${cw / 2}))`;
  if (!keys.length) return `(in_w-${cw})/2`;
  if (keys.length === 1) return clamp(String(keys[0].x));
  // 너무 촘촘하면 식이 길어지므로 0.5초 간격으로 줄인다
  const ks: FaceKey[] = [];
  for (const k of keys) if (!ks.length || k.t - ks[ks.length - 1].t >= 0.5) ks.push(k);
  if (ks[ks.length - 1] !== keys[keys.length - 1]) ks.push(keys[keys.length - 1]);
  let e = String(ks[ks.length - 1].x);
  for (let i = ks.length - 2; i >= 0; i--) {
    const a = ks[i], b = ks[i + 1];
    const d = Math.max(0.001, b.t - a.t);
    e = `if(lt(t,${b.t}),${a.x}+(${(b.x - a.x).toFixed(4)})*(t-${a.t})/${d.toFixed(3)},${e})`;
  }
  e = `if(lt(t,${ks[0].t}),${ks[0].x},${e})`;
  return clamp(e);
}

/** 타임라인 조각마다 얼굴을 찾아 faceKeys를 채운다. 반환: 얼굴이 보인 비율(0~1) */
export async function trackFaces(o: {
  ffmpeg: string; src: string; info: Pick<MediaInfo, 'width' | 'height'>; items: TimelineItem[]; cuts: number[]; detector: FaceDetector; fps?: number;
  progress?: (f: number) => void; cancelled?: () => boolean;
}): Promise<{ coverage: number; samples: number }> {
  const fps = o.fps ?? 3;
  let total = 0, withFace = 0, done = 0;
  for (const it of o.items) {
    if (o.cancelled?.()) throw new Error('중단');
    const samples: FaceSample[] = [];
    await sampleFrames(o.ffmpeg, o.src, o.info, it.srcStart, it.srcEnd, fps, async (s, rgb) => { samples.push({ s, faces: await o.detector.detect(rgb, o.info) }); });
    total += samples.length;
    withFace += samples.filter((x) => x.faces.length).length;
    it.faceKeys = itemKeys(it, planCamera(samples, o.cuts));
    o.progress?.(++done / o.items.length);
  }
  return { coverage: total ? withFace / total : 0, samples: total };
}
