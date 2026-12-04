// 영상 분석: 얼굴 검출(YuNet, onnxruntime-node), 인물 추적, 입 움직임, 화면 움직임, 장면 전환
import type { Box, FaceBox, FrameStat, ProbeInfo, Track, TrackPoint } from './types';
import { frameGeom, readFrames, toGray, type FrameGeom } from './media';
import type { ShortsTools } from './tools';

type Ort = typeof import('onnxruntime-node');
let ortMod: Ort | null | undefined;
function loadOrt(): Ort | null {
  if (ortMod !== undefined) return ortMod;
  try { ortMod = require('onnxruntime-node') as Ort; } catch { ortMod = null; }
  return ortMod;
}

export class FaceDetector {
  private constructor(private ort: Ort, private session: import('onnxruntime-node').InferenceSession, public size: number) {}
  static async create(modelPath: string, threads = 2): Promise<FaceDetector | null> {
    const ort = loadOrt();
    if (!ort) return null;
    const session = await ort.InferenceSession.create(modelPath, { intraOpNumThreads: threads, interOpNumThreads: 1, graphOptimizationLevel: 'all' });
    const shape = (session.inputMetadata as unknown as Array<{ shape?: number[] }>)[0]?.shape;
    const size = Array.isArray(shape) && typeof shape[3] === 'number' ? shape[3] : 640;
    return new FaceDetector(ort, session, size);
  }

  /** rgb: size×size×3. 결과는 size 좌표계 */
  async detect(rgb: Uint8Array, scoreTh = 0.6, nmsTh = 0.3): Promise<FaceBox[]> {
    const S = this.size; const plane = S * S;
    const data = new Float32Array(3 * plane);
    // YuNet 입력: BGR, 0~255, NCHW
    for (let i = 0, j = 0; i < plane; i++, j += 3) { data[i] = rgb[j + 2]; data[plane + i] = rgb[j + 1]; data[2 * plane + i] = rgb[j]; }
    const input = new this.ort.Tensor('float32', data, [1, 3, S, S]);
    const out = await this.session.run({ [this.session.inputNames[0]]: input });
    return decodeYunet(out as unknown as Record<string, { data: Float32Array }>, S, scoreTh, nmsTh);
  }
}

/** OpenCV FaceDetectorYN(2023mar)과 같은 방식으로 출력 해석 */
export function decodeYunet(out: Record<string, { data: Float32Array }>, S: number, scoreTh: number, nmsTh: number): FaceBox[] {
  const faces: FaceBox[] = [];
  for (const s of [8, 16, 32]) {
    const cls = out['cls_' + s]?.data; const obj = out['obj_' + s]?.data; const bb = out['bbox_' + s]?.data; const kp = out['kps_' + s]?.data;
    if (!cls || !obj || !bb || !kp) continue;
    const cols = Math.floor(S / s); const rows = Math.floor(S / s);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
      if (score < scoreTh) continue;
      const cx = (c + bb[i * 4]) * s; const cy = (r + bb[i * 4 + 1]) * s;
      const w = Math.exp(bb[i * 4 + 2]) * s; const h = Math.exp(bb[i * 4 + 3]) * s;
      const kps: number[] = [];
      for (let k = 0; k < 5; k++) kps.push((kp[i * 10 + 2 * k] + c) * s, (kp[i * 10 + 2 * k + 1] + r) * s);
      faces.push({ x: cx - w / 2, y: cy - h / 2, w, h, score, kps });
    }
  }
  faces.sort((a, b) => b.score - a.score);
  const keep: FaceBox[] = [];
  for (const f of faces) if (keep.every((k) => iou(k, f) < nmsTh)) keep.push(f);
  return keep;
}

export function iou(a: Box, b: Box): number {
  const x1 = Math.max(a.x, b.x); const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w); const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter + 1e-9);
}

export function overlapArea(a: Box, b: Box): number {
  return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
}

function mapFace(f: FaceBox, g: FrameGeom): FaceBox {
  const k = 1 / g.scale; const ox = g.roi?.x ?? 0; const oy = g.roi?.y ?? 0;
  return { x: f.x * k + ox, y: f.y * k + oy, w: f.w * k, h: f.h * k, score: f.score, kps: f.kps.map((v, i) => v * k + (i % 2 ? oy : ox)) };
}

/** 1차 분석에서 찾은 얼굴들을 모두 담는 영역. 얼굴이 작게 나오는 영상(전신 촬영)은 이 영역만 크게 보고 입 움직임을 잰다 */
export function faceRoi(boxes: Box[], width: number, height: number): Box | null {
  if (boxes.length < 3) return null;
  const xs = boxes.map((b) => b.x).sort((a, b) => a - b); const ys = boxes.map((b) => b.y).sort((a, b) => a - b);
  const xe = boxes.map((b) => b.x + b.w).sort((a, b) => a - b); const ye = boxes.map((b) => b.y + b.h).sort((a, b) => a - b);
  const q = (arr: number[], p: number) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(p * arr.length)))];
  const fw = boxes.reduce((s, b) => s + b.w, 0) / boxes.length;
  let x0 = q(xs, 0.01) - fw * 1.2; let x1 = q(xe, 0.99) + fw * 1.2; let y0 = q(ys, 0.01) - fw * 1.2; let y1 = q(ye, 0.99) + fw * 1.2;
  // 정사각형에 가깝게 (모델 입력이 정사각형)
  const side = Math.max(x1 - x0, y1 - y0);
  const cx = (x0 + x1) / 2; const cy = (y0 + y1) / 2;
  x0 = cx - side / 2; x1 = cx + side / 2; y0 = cy - side / 2; y1 = cy + side / 2;
  if (x0 < 0) { x1 -= x0; x0 = 0; } if (y0 < 0) { y1 -= y0; y0 = 0; }
  if (x1 > width) { x0 -= x1 - width; x1 = width; } if (y1 > height) { y0 -= y1 - height; y1 = height; }
  x0 = Math.max(0, x0); y0 = Math.max(0, y0);
  const roi = { x: x0, y: y0, w: Math.min(width, x1) - x0, h: Math.min(height, y1) - y0 };
  // 원본 전체와 별 차이가 없으면 쓰지 않는다
  return roi.w * roi.h < width * height * 0.6 ? roi : null;
}

/** 입꼬리 두 점을 기준으로 입 주변을 고정 크기 격자로 뽑는다 (머리가 움직여도 같은 부위를 비교) */
export function samplePatch(gray: Uint8Array, size: number, cx: number, cy: number, w: number, h: number, gw: number, gh: number): Float32Array {
  const out = new Float32Array(gw * gh);
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    const x = cx + ((i + 0.5) / gw - 0.5) * w; const y = cy + ((j + 0.5) / gh - 0.5) * h;
    const x0 = Math.max(0, Math.min(size - 2, Math.floor(x))); const y0 = Math.max(0, Math.min(size - 2, Math.floor(y)));
    const fx = Math.min(1, Math.max(0, x - x0)); const fy = Math.min(1, Math.max(0, y - y0));
    const p = y0 * size + x0;
    out[j * gw + i] = (gray[p] * (1 - fx) + gray[p + 1] * fx) * (1 - fy) + (gray[p + size] * (1 - fx) + gray[p + size + 1] * fx) * fy;
  }
  return out;
}

function patchDiff(a: Float32Array, b: Float32Array): number {
  let s = 0; let m = 0;
  for (let i = 0; i < a.length; i++) { s += Math.abs(a[i] - b[i]); m += a[i]; }
  // 밝기에 따라 달라지지 않도록 평균 밝기로 나눈다
  return s / (m + 1e-6);
}

interface LiveTrack { id: number; points: TrackPoint[]; last: FaceBox; lastT: number; mouth: Float32Array | null; eye: Float32Array | null; smooth: number[] }

export interface VideoAnalysis { tracks: Track[]; frames: FrameStat[]; sceneCuts: number[]; analysisFps: number; faceModel: boolean }

/**
 * 영상 전체를 한 번 읽으며 얼굴 추적 + 입 움직임 + 화면 움직임 + 장면 전환을 계산한다.
 */
export async function analyzeVideo(t: ShortsTools, info: ProbeInfo, opts: { fps?: number; signal?: AbortSignal; onProgress?: (p: number) => void; detector?: FaceDetector | null } = {}): Promise<VideoAnalysis> {
  const fps = opts.fps ?? 10;
  const detector = opts.detector !== undefined ? opts.detector : t.faceModel ? await FaceDetector.create(t.faceModel, Math.max(1, t.threads - 1)) : null;
  const size = detector?.size ?? 640;
  // 1차: 화면 전체를 초당 5장 — 화면 움직임, 장면 전환, 얼굴이 나오는 영역
  const g1 = frameGeom(info.width, info.height, size);
  const frames: FrameStat[] = [];
  const coarse: Box[] = [];
  let prevGray: Uint8Array | null = null;
  let prevHist: Float32Array | null = null;
  const fps1 = 5;
  const total1 = Math.max(1, Math.floor(info.duration * fps1));
  await readFrames(t, info.path, fps1, g1, async (rgb, time, idx) => {
    const gray = toGray(rgb, g1.size);
    let motion = 0; let luma = 0; let cnt = 0;
    const hist = new Float32Array(32);
    for (let y = 0; y < g1.scaledH; y += 4) for (let x = 0; x < g1.scaledW; x += 4) {
      const p = y * g1.size + x; const val = gray[p];
      luma += val; hist[val >> 3]++; cnt++;
      if (prevGray) motion += Math.abs(val - prevGray[p]);
    }
    for (let i = 0; i < 32; i++) hist[i] /= cnt;
    let cut = 0;
    if (prevHist) { for (let i = 0; i < 32; i++) cut += Math.abs(hist[i] - prevHist[i]); cut /= 2; }
    frames.push({ t: time, motion: prevGray ? motion / cnt / 255 : 0, cut, luma: luma / cnt / 255 });
    prevGray = gray; prevHist = hist;
    if (detector && idx % 2 === 0) for (const f of await detector.detect(rgb)) coarse.push(mapFace(f, g1));
    if (idx % 10 === 0) opts.onProgress?.(0.3 * Math.min(1, idx / total1));
  }, opts.signal);
  const sceneCuts = detectCuts(frames);
  if (!detector) return { tracks: [], frames, sceneCuts, analysisFps: fps, faceModel: false };

  // 2차: 얼굴 영역을 크게 확대해 초당 10장 — 인물 추적과 입 움직임
  // 인물들이 멀리 떨어져 있으면(넓은 화면의 2~3명) 사람마다 따로 확대해서 본다 — 얼굴이 작으면 입 움직임을 구분할 수 없었다 (실측)
  const groups = faceGroups(coarse, info.width);
  const rois: Array<{ roi?: Box; core?: Box }> = groups.length >= 2 && groups.length <= 3
    ? groups.map((gr) => ({ roi: faceRoi(gr, info.width, info.height) ?? undefined, core: hull(gr) }))
    : [{ roi: faceRoi(coarse, info.width, info.height) ?? undefined }];
  const live: LiveTrack[] = [];
  const done: LiveTrack[] = [];
  let nextId = 1;
  const total = Math.max(1, Math.floor(info.duration * fps)) * rois.length;
  let passBase = 0;
  for (const part of rois) {
  const g = frameGeom(info.width, info.height, size, part.roi);
  const cutSet = sceneCuts.slice();
  const base0 = passBase;
  await readFrames(t, info.path, fps, g, async (rgb, time, idx0) => {
    const idx = base0 + idx0;
    const gray = toGray(rgb, g.size);
    const faces = (await detector.detect(rgb)).filter((f) => f.w * f.h > 0 && f.x < g.scaledW && f.y < g.scaledH)
      // 사람별 확대 영역에는 옆 사람 얼굴 일부가 들어올 수 있어, 그 사람 무리 안의 얼굴만 쓴다
      .filter((f) => { if (!part.core) return true; const m = mapFace(f, g); const cx = m.x + m.w / 2; const cy = m.y + m.h / 2; const c = part.core; return cx >= c.x - c.w * 0.5 && cx <= c.x + c.w * 1.5 && cy >= c.y - c.h * 0.5 && cy <= c.y + c.h * 1.5; });
    // 장면이 바뀌면 추적을 새로 시작
    if (cutSet.length && time >= cutSet[0]) { while (cutSet.length && time >= cutSet[0]) cutSet.shift(); for (const l of live.splice(0)) done.push(l); }
    const used = new Set<number>();
    for (const f of faces) {
      let best: LiveTrack | null = null; let bestScore = 0;
      for (const l of live) {
        if (used.has(l.id)) continue;
        const ov = iou(l.last, f);
        const dc = Math.hypot(l.last.x + l.last.w / 2 - f.x - f.w / 2, l.last.y + l.last.h / 2 - f.y - f.h / 2) / Math.max(l.last.w, f.w);
        const sc = ov > 0.1 ? ov + 0.5 : dc < 0.8 ? 0.5 - dc / 2 : 0;
        if (sc > bestScore) { bestScore = sc; best = l; }
      }
      if (!best) { best = { id: nextId++, points: [], last: f, lastT: time, mouth: null, eye: null, smooth: f.kps.slice() }; live.push(best); }
      used.add(best.id);
      // 랜드마크 떨림을 줄이기 위해 지수 평활
      const sm = best.points.length && time - best.lastT < 0.35 ? best.smooth.map((val, i) => val * 0.5 + f.kps[i] * 0.5) : f.kps.slice();
      best.smooth = sm;
      const mx = (sm[6] + sm[8]) / 2; const my = (sm[7] + sm[9]) / 2;
      const mw = Math.max(6, Math.hypot(sm[8] - sm[6], sm[9] - sm[7]));
      const mouth = samplePatch(gray, g.size, mx, my + mw * 0.05, mw * 1.7, mw * 1.1, 24, 16);
      const ex = (sm[0] + sm[2]) / 2; const ey = (sm[1] + sm[3]) / 2; const ew = Math.max(6, Math.hypot(sm[2] - sm[0], sm[3] - sm[1]));
      const eye = samplePatch(gray, g.size, ex, ey, ew * 1.6, ew * 0.6, 24, 10);
      const consecutive = best.mouth && time - best.lastT < 1.5 / fps;
      const lip = consecutive && best.mouth ? patchDiff(mouth, best.mouth) : NaN;
      const eyeD = consecutive && best.eye ? patchDiff(eye, best.eye) : NaN;
      best.mouth = mouth; best.eye = eye; best.last = f; best.lastT = time;
      best.points.push({ t: time, box: mapFace(f, g), lip, eye: eyeD });
    }
    // 1초 넘게 보이지 않으면 추적 종료
    for (let i = live.length - 1; i >= 0; i--) if (time - live[i].lastT > 1.0) done.push(...live.splice(i, 1));
    if (idx % 20 === 0) opts.onProgress?.(0.3 + 0.7 * Math.min(1, idx / total));
  }, opts.signal);
  done.push(...live.splice(0));
  passBase += Math.max(1, Math.floor(info.duration * fps));
  }
  const tracks: Track[] = mergeTracks(done.filter((l) => l.points.length >= Math.max(3, fps * 0.6)).map((l) => ({ id: l.id, points: l.points })), fps);
  return { tracks, frames, sceneCuts, analysisFps: fps, faceModel: true };
}

/** 얼굴 위치를 가로 방향으로 묶는다 (사이가 얼굴 폭의 3배 넘게 떨어지면 다른 사람) */
export function faceGroups(boxes: Box[], width: number): Box[][] {
  if (boxes.length < 6) return [boxes];
  const fw = boxes.reduce((a, b) => a + b.w, 0) / boxes.length;
  const sorted = [...boxes].sort((a, b) => a.x + a.w / 2 - (b.x + b.w / 2));
  const groups: Box[][] = [[sorted[0]]];
  for (const b of sorted.slice(1)) {
    const g = groups[groups.length - 1]; const last = g[g.length - 1];
    if (b.x + b.w / 2 - (last.x + last.w / 2) > Math.max(fw * 3, width * 0.08)) groups.push([b]); else g.push(b);
  }
  // 가끔 잘못 잡힌 얼굴(전체의 5% 미만) 무리는 버린다
  return groups.filter((g) => g.length >= boxes.length * 0.05);
}

function hull(bs: Box[]): Box {
  const x0 = Math.min(...bs.map((b) => b.x)); const y0 = Math.min(...bs.map((b) => b.y));
  return { x: x0, y: y0, w: Math.max(...bs.map((b) => b.x + b.w)) - x0, h: Math.max(...bs.map((b) => b.y + b.h)) - y0 };
}

/** 장면 전환으로 끊긴 같은 인물의 추적을 위치가 비슷하면 이어 붙인다 (짧은 가림 포함) */
function mergeTracks(tracks: Track[], fps: number): Track[] {
  tracks.sort((a, b) => a.points[0].t - b.points[0].t);
  const out: Track[] = [];
  for (const tr of tracks) {
    const first = tr.points[0];
    const prev = out.find((o) => {
      const last = o.points[o.points.length - 1];
      const gap = first.t - last.t;
      return gap > 0 && gap < 3 && iou(last.box, first.box) > 0.3;
    });
    if (prev) prev.points.push(...tr.points); else out.push({ id: tr.id, points: tr.points.slice() });
  }
  void fps;
  return out;
}

export function detectCuts(frames: FrameStat[], th = 0.35): number[] {
  const cuts: number[] = [];
  for (let i = 1; i < frames.length; i++) if (frames[i].cut > th && (!cuts.length || frames[i].t - cuts[cuts.length - 1] > 0.5)) cuts.push(frames[i].t);
  return cuts;
}

/** 시각 t의 인물 얼굴 (가까운 두 점 보간). 보이지 않으면 null */
export function faceAt(tr: Track, t: number, maxGap = 0.4): FaceBox | null {
  const pts = tr.points;
  if (!pts.length || t < pts[0].t - maxGap || t > pts[pts.length - 1].t + maxGap) return null;
  let lo = 0; let hi = pts.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m].t <= t) lo = m; else hi = m; }
  const a = pts[lo]; const b = pts[hi];
  if (t <= a.t) return a.t - t <= maxGap ? a.box : null;
  if (t >= b.t) return t - b.t <= maxGap ? b.box : null;
  if (b.t - a.t > maxGap * 2) return t - a.t < b.t - t ? (t - a.t <= maxGap ? a.box : null) : (b.t - t <= maxGap ? b.box : null);
  const k = (t - a.t) / (b.t - a.t);
  const L = (x: number, y: number) => x + (y - x) * k;
  return { x: L(a.box.x, b.box.x), y: L(a.box.y, b.box.y), w: L(a.box.w, b.box.w), h: L(a.box.h, b.box.h), score: Math.min(a.box.score, b.box.score), kps: a.box.kps.map((v, i) => L(v, b.box.kps[i])) };
}

export function facesAt(tracks: Track[], t: number): Array<{ id: number; box: FaceBox }> {
  const out: Array<{ id: number; box: FaceBox }> = [];
  for (const tr of tracks) { const b = faceAt(tr, t); if (b) out.push({ id: tr.id, box: b }); }
  return out;
}

export function mouthOf(f: FaceBox): { x: number; y: number } {
  return { x: (f.kps[6] + f.kps[8]) / 2, y: (f.kps[7] + f.kps[9]) / 2 };
}
