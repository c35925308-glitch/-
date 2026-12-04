// 화자(등장인물) 구분: 대사마다 목소리 높이·음색을 재서 비슷한 목소리끼리 묶는다 (로컬 계산, Python 없음)
// 이름은 알 수 없으므로 "인물 A, B, C…"로 표시한다. 목소리가 비슷한 인물은 같은 사람으로 묶일 수 있다 (추정값).
import { spawn } from 'node:child_process';
import { estimatePeriod, spectralCentroid, zeroCrossingRate } from './pitch';
import type { Segment } from './types';

export interface SpeakerResult { labels: number[]; count: number; detail: string; features: number[][] }

export async function decodeMono(ffmpeg: string, file: string, sr = 16000): Promise<Float32Array> {
  const raw: Buffer = await new Promise((res, rej) => {
    const p = spawn(ffmpeg, ['-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(sr), '-f', 'f32le', '-'], { windowsHide: true });
    const out: Buffer[] = [];
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.on('error', rej);
    p.on('close', () => res(Buffer.concat(out)));
  });
  const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + Math.floor(raw.length / 4) * 4);
  return new Float32Array(ab);
}

/** 대사 한 줄의 목소리 특징: [기본 음높이(log Hz), 음색 중심(log Hz), 영교차율, 음높이 변화] */
export function voiceFeatures(x: Float32Array, sr: number, seg: Segment): number[] | null {
  const a = Math.max(0, Math.floor(seg.start * sr)), b = Math.min(x.length, Math.floor(seg.end * sr));
  if (b - a < sr * 0.4) return null;
  const win = Math.floor(sr * 0.04), hop = Math.floor(sr * 0.02);
  const f0: number[] = [];
  for (let i = a; i + win * 2 < b; i += hop) {
    const per = estimatePeriod(x, i, win * 2, sr);
    if (per > 0) f0.push(sr / per);
  }
  if (f0.length < 5) return null;
  f0.sort((p, q) => p - q);
  const med = f0[Math.floor(f0.length / 2)];
  const iqr = f0[Math.floor(f0.length * 0.75)] - f0[Math.floor(f0.length * 0.25)];
  const part = x.subarray(a, b);
  return [Math.log(med), Math.log(Math.max(50, spectralCentroid(part, sr))), zeroCrossingRate(part, sr) / 1000, iqr / Math.max(1, med)];
}

/** 표준화 후 평균 연결 계층 군집 (거리 기준으로 자동으로 인원 수 결정, 최대 6명) */
export function clusterVoices(feats: Array<number[] | null>, threshold = 1.35, maxK = 6): number[] {
  const idx = feats.map((f, i) => (f ? i : -1)).filter((i) => i >= 0);
  const labels = feats.map(() => -1);
  if (!idx.length) return labels;
  const dim = feats[idx[0]]!.length;
  const mean = Array(dim).fill(0), sd = Array(dim).fill(0);
  for (const i of idx) feats[i]!.forEach((v, d) => (mean[d] += v / idx.length));
  for (const i of idx) feats[i]!.forEach((v, d) => (sd[d] += (v - mean[d]) ** 2 / idx.length));
  const W = [2.2, 1.0, 0.6, 0.4]; // 목소리 높이가 가장 중요
  const z = idx.map((i) => feats[i]!.map((v, d) => ((v - mean[d]) / (Math.sqrt(sd[d]) || 1)) * (W[d] ?? 1)));
  let clusters = z.map((_v, k) => [k]);
  const dist = (A: number[], B: number[]) => {
    let s = 0;
    for (const a of A) for (const b of B) s += Math.sqrt(z[a].reduce((t, v, d) => t + (v - z[b][d]) ** 2, 0));
    return s / (A.length * B.length);
  };
  while (clusters.length > 1) {
    let best = Infinity, bi = 0, bj = 1;
    for (let i = 0; i < clusters.length; i++) for (let j = i + 1; j < clusters.length; j++) {
      const d = dist(clusters[i], clusters[j]);
      if (d < best) { best = d; bi = i; bj = j; }
    }
    if (best > threshold && clusters.length <= maxK) break;
    clusters[bi] = [...clusters[bi], ...clusters[bj]];
    clusters.splice(bj, 1);
  }
  // 먼저 등장한 인물부터 A, B, C…
  clusters.sort((p, q) => Math.min(...p) - Math.min(...q));
  clusters.forEach((c, k) => c.forEach((m) => (labels[idx[m]] = k)));
  // 특징을 못 구한 짧은 대사는 바로 앞 대사의 인물로
  for (let i = 0; i < labels.length; i++) if (labels[i] < 0) labels[i] = i > 0 ? labels[i - 1] : 0;
  return labels;
}

export async function diarize(ffmpeg: string, file: string, segs: Segment[]): Promise<SpeakerResult> {
  if (!segs.length) return { labels: [], count: 0, detail: '대사가 없어 화자를 구분하지 않았습니다', features: [] };
  const sr = 16000;
  const x = await decodeMono(ffmpeg, file, sr);
  const feats = segs.map((s) => voiceFeatures(x, sr, s));
  const labels = clusterVoices(feats);
  const count = new Set(labels).size;
  const measured = feats.filter(Boolean).length;
  return { labels, count, features: feats.map((f) => f ?? []), detail: `목소리 특징으로 ${count}명 구분 (대사 ${segs.length}줄 중 ${measured}줄 측정, 추정값)` };
}

export const speakerName = (k: number) => `인물 ${String.fromCharCode(65 + (k % 26))}`;
