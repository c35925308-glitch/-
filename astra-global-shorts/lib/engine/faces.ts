// 얼굴 검출(YuNet ONNX) + 얼굴 추적 + 입 움직임 측정 + 화면 움직임
// ONNX Runtime Node.js 로 로컬 실행 (무료, 오프라인). 모델: OpenCV Zoo YuNet 2023mar (MIT)
import { ffmpegPath, faceModel } from './config.ts';
import { streamChunks } from './exec.ts';
import type { FaceBox, FaceTrack, MediaInfo } from './types.ts';

const IN = 640;
type Ort = typeof import('onnxruntime-node');
type Session = import('onnxruntime-node').InferenceSession;

let ortMod: Ort | null = null;
let session: Session | null = null;
let sessionPath = '';

async function getSession(): Promise<{ ort: Ort; s: Session }> {
  const p = faceModel();
  if (!p) throw new Error('얼굴 인식 모델(face_detection_yunet_2023mar.onnx)이 없습니다. npm run models 를 실행하세요.');
  if (!ortMod) ortMod = (await import('onnxruntime-node')) as unknown as Ort;
  if (!session || sessionPath !== p) {
    session = await ortMod.InferenceSession.create(p, { executionProviders: ['cpu'], graphOptimizationLevel: 'all' });
    sessionPath = p;
  }
  return { ort: ortMod, s: session };
}

/** 분석용 축소 크기 (긴 변 640, 짝수) */
export function analysisSize(w: number, h: number): { w: number; h: number } {
  if (w >= h) return { w: IN, h: Math.max(2, Math.round((IN * h) / w / 2) * 2) };
  return { w: Math.max(2, Math.round((IN * w) / h / 2) * 2), h: IN };
}

/** rgb24 프레임 → YuNet 입력(BGR, 0~255, 640x640 좌상단 정렬, 나머지 0) */
export function toTensorData(rgb: Buffer, w: number, h: number): Float32Array {
  const plane = IN * IN;
  const data = new Float32Array(3 * plane);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = (y * w + x) * 3; const di = y * IN + x;
      data[di] = rgb[si + 2]; data[plane + di] = rgb[si + 1]; data[2 * plane + di] = rgb[si];
    }
  }
  return data;
}

interface RawFace { x: number; y: number; w: number; h: number; score: number; lm: number[] }

export function decodeYunet(out: Record<string, { data: ArrayLike<number> }>, threshold = 0.6): RawFace[] {
  const faces: RawFace[] = [];
  for (const stride of [8, 16, 32]) {
    const cls = out[`cls_${stride}`].data; const obj = out[`obj_${stride}`].data;
    const bbox = out[`bbox_${stride}`].data; const kps = out[`kps_${stride}`].data;
    const cols = IN / stride; const rows = IN / stride;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const cs = Math.min(1, Math.max(0, cls[i])); const os = Math.min(1, Math.max(0, obj[i]));
        const score = Math.sqrt(cs * os);
        if (score < threshold) continue;
        const cx = (c + bbox[i * 4]) * stride; const cy = (r + bbox[i * 4 + 1]) * stride;
        const w = Math.exp(bbox[i * 4 + 2]) * stride; const h = Math.exp(bbox[i * 4 + 3]) * stride;
        const lm: number[] = [];
        for (let k = 0; k < 5; k++) lm.push((kps[i * 10 + 2 * k] + c) * stride, (kps[i * 10 + 2 * k + 1] + r) * stride);
        faces.push({ x: cx - w / 2, y: cy - h / 2, w, h, score, lm });
      }
    }
  }
  return nms(faces, 0.3);
}

export function iou(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): number {
  const x1 = Math.max(a.x, b.x); const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w); const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const u = a.w * a.h + b.w * b.h - inter;
  return u > 0 ? inter / u : 0;
}

function nms(faces: RawFace[], thr: number): RawFace[] {
  const sorted = [...faces].sort((a, b) => b.score - a.score);
  const keep: RawFace[] = [];
  for (const f of sorted) if (!keep.some((k) => iou(k, f) > thr)) keep.push(f);
  return keep.slice(0, 20);
}

// ---------- 입 움직임 ----------
const PW = 16; const PH = 12;

function gray(rgb: Buffer, w: number, x: number, y: number): number {
  const i = (y * w + x) * 3;
  return 0.299 * rgb[i] + 0.587 * rgb[i + 1] + 0.114 * rgb[i + 2];
}

/** 영역을 16x12 로 샘플링하고 평균 0, 표준편차 1 로 정규화 (조명 변화에 강하게) */
export function patch(rgb: Buffer, w: number, h: number, cx: number, cy: number, pw: number, ph: number): Float32Array | null {
  const x0 = cx - pw / 2; const y0 = cy - ph / 2;
  if (pw < 4 || ph < 3 || x0 < 0 || y0 < 0 || x0 + pw > w || y0 + ph > h) return null;
  const out = new Float32Array(PW * PH);
  let sum = 0;
  for (let j = 0; j < PH; j++) for (let i = 0; i < PW; i++) {
    const v = gray(rgb, w, Math.min(w - 1, Math.round(x0 + ((i + 0.5) * pw) / PW)), Math.min(h - 1, Math.round(y0 + ((j + 0.5) * ph) / PH)));
    out[j * PW + i] = v; sum += v;
  }
  const mean = sum / out.length;
  let sq = 0; for (let k = 0; k < out.length; k++) { out[k] -= mean; sq += out[k] * out[k]; }
  const sd = Math.sqrt(sq / out.length);
  if (sd < 2) { out.fill(0); return out; }
  for (let k = 0; k < out.length; k++) out[k] /= sd;
  return out;
}

export function patchDiff(a: Float32Array, b: Float32Array): number {
  let s = 0; for (let k = 0; k < a.length; k++) s += Math.abs(a[k] - b[k]);
  return s / a.length;
}

/** 얼굴의 입 영역과 기준 영역(눈 사이) 좌표 - 분석 크기 좌표 */
export function mouthRegions(f: RawFace) {
  const [rex, rey, lex, ley, , , rmx, rmy, lmx, lmy] = f.lm;
  const mw = Math.max(f.w * 0.32, Math.hypot(lmx - rmx, lmy - rmy));
  const mcx = (rmx + lmx) / 2; const mcy = (rmy + lmy) / 2 + mw * 0.12;
  const ecx = (rex + lex) / 2; const ecy = (rey + ley) / 2;
  return { mouth: { cx: mcx, cy: mcy, w: mw * 1.5, h: mw * 0.95 }, ref: { cx: ecx, cy: ecy, w: mw * 1.5, h: mw * 0.95 } };
}

// ---------- 추적 ----------
interface LiveTrack { track: FaceTrack; last: RawFace; lastT: number; mouthPatch: Float32Array | null; refPatch: Float32Array | null }

export interface FramePassResult { tracks: FaceTrack[]; motion: { step: number; values: number[] }; sampleFps: number; frames: number; facesFound: number }

/**
 * 영상 전체를 sampleFps 로 읽어 얼굴 추적 + 입 움직임 + 화면 움직임을 한 번에 계산한다.
 * cuts: 장면 전환 시각 (전환을 넘어서는 추적을 끊기 위해)
 */
export async function framePass(media: MediaInfo, cuts: number[], opts: { sampleFps?: number; onProgress?: (t: number) => void; signal?: AbortSignal } = {}): Promise<FramePassResult> {
  const sampleFps = opts.sampleFps ?? 6;
  const { w, h } = analysisSize(media.width, media.height);
  const scale = media.width / w;
  const { ort, s } = await getSession();
  const live: LiveTrack[] = [];
  const done: FaceTrack[] = [];
  let nextId = 1;
  let prevSmall: Float32Array | null = null;
  const motion: number[] = [];
  let facesFound = 0;
  const maxGap = 1.0;

  const frames = await streamChunks(ffmpegPath(), ['-v', 'error', '-i', media.path, '-an', '-vf', `fps=${sampleFps},scale=${w}:${h}:flags=area`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], w * h * 3,
    async (rgb, idx) => {
      const t = idx / sampleFps;
      // 화면 움직임 (32x24 회색조 차이)
      const small = new Float32Array(32 * 24);
      for (let j = 0; j < 24; j++) for (let i = 0; i < 32; i++) small[j * 32 + i] = gray(rgb, w, Math.floor(((i + 0.5) * w) / 32), Math.floor(((j + 0.5) * h) / 24));
      let mv = 0;
      if (prevSmall) { for (let k = 0; k < small.length; k++) mv += Math.abs(small[k] - prevSmall[k]); mv /= small.length * 255; }
      motion.push(Number(mv.toFixed(4)));
      prevSmall = small;

      const tensor = new ort.Tensor('float32', toTensorData(rgb, w, h), [1, 3, IN, IN]);
      const out = await s.run({ input: tensor }) as unknown as Record<string, { data: ArrayLike<number> }>;
      const faces = decodeYunet(out).filter((f) => f.w >= 18 && f.x < w && f.y < h);
      facesFound += faces.length;
      const cutBetween = (a: number, b: number) => cuts.some((c) => c > a && c <= b);

      // 기존 추적과 연결 (IoU 큰 순서)
      const pairs: Array<{ li: number; fi: number; v: number }> = [];
      live.forEach((lt, li) => {
        if (t - lt.lastT > maxGap || cutBetween(lt.lastT, t)) return;
        faces.forEach((f, fi) => {
          const v = iou(lt.last, f);
          const dist = Math.hypot(lt.last.x + lt.last.w / 2 - (f.x + f.w / 2), lt.last.y + lt.last.h / 2 - (f.y + f.h / 2));
          if (v > 0.2 || dist < Math.max(lt.last.w, f.w) * 0.5) pairs.push({ li, fi, v: v + (1 - dist / (w + h)) * 0.1 });
        });
      });
      pairs.sort((a, b) => b.v - a.v);
      const usedL = new Set<number>(); const usedF = new Set<number>();
      const assign = new Map<number, number>();
      for (const p of pairs) { if (usedL.has(p.li) || usedF.has(p.fi)) continue; usedL.add(p.li); usedF.add(p.fi); assign.set(p.fi, p.li); }

      faces.forEach((f, fi) => {
        const reg = mouthRegions(f);
        const mp = patch(rgb, w, h, reg.mouth.cx, reg.mouth.cy, reg.mouth.w, reg.mouth.h);
        const rp = patch(rgb, w, h, reg.ref.cx, reg.ref.cy, reg.ref.w, reg.ref.h);
        let lt: LiveTrack;
        if (assign.has(fi)) lt = live[assign.get(fi)!];
        else {
          lt = { track: { id: nextId++, start: t, end: t, samples: [] }, last: f, lastT: t, mouthPatch: null, refPatch: null };
          live.push(lt);
        }
        let mouth = -1;
        if (mp && lt.mouthPatch && t - lt.lastT <= 0.5) {
          const md = patchDiff(mp, lt.mouthPatch);
          const rd = rp && lt.refPatch ? patchDiff(rp, lt.refPatch) : 0;
          mouth = Math.max(0, md - 0.6 * rd);
        }
        const box: FaceBox = {
          x: f.x * scale, y: f.y * scale, w: f.w * scale, h: f.h * scale, score: Number(f.score.toFixed(3)),
          lm: f.lm.map((v) => Math.round(v * scale * 10) / 10),
        };
        box.x = Math.round(box.x * 10) / 10; box.y = Math.round(box.y * 10) / 10; box.w = Math.round(box.w * 10) / 10; box.h = Math.round(box.h * 10) / 10;
        lt.track.samples.push({ t: Number(t.toFixed(3)), box, mouth: Number(mouth.toFixed(4)) });
        lt.track.end = t; lt.last = f; lt.lastT = t; lt.mouthPatch = mp; lt.refPatch = rp;
      });
      // 오래 안 보인 추적 종료
      for (let i = live.length - 1; i >= 0; i--) {
        if (t - live[i].lastT > maxGap) { done.push(live[i].track); live.splice(i, 1); }
      }
      if (idx % sampleFps === 0) opts.onProgress?.(t);
    }, { signal: opts.signal });

  for (const lt of live) done.push(lt.track);
  // 너무 짧은 추적(오검출) 제거: 0.5초 미만 + 샘플 3개 미만
  const tracks = done.filter((tr) => tr.samples.length >= 3 && tr.end - tr.start >= 0.3).sort((a, b) => a.start - b.start);
  return { tracks, motion: { step: 1 / sampleFps, values: motion }, sampleFps, frames, facesFound };
}

/** 단일 이미지(rgb24) 얼굴 검출 - 썸네일/테스트용 */
export async function detectFaces(rgb: Buffer, w: number, h: number): Promise<RawFace[]> {
  const { ort, s } = await getSession();
  const out = await s.run({ input: new ort.Tensor('float32', toTensorData(rgb, w, h), [1, 3, IN, IN]) }) as unknown as Record<string, { data: ArrayLike<number> }>;
  return decodeYunet(out);
}

export { trackBoxAt } from './geom.ts';
