// 피치 변환: 포먼트(음색)를 덜 바꾸는 TD-PSOLA 방식 (Python 없이 TypeScript로 구현)
//
// 단순 리샘플링(pitchShiftByResample)은 소리 전체를 늘려서 피치와 함께 포먼트(입 모양에 따른 공명)도
// 같이 내려가 말소리가 굵고 뭉개지게 들린다. PSOLA는 성대 진동 한 주기씩 잘라(그레인) 간격만 넓혀
// 다시 붙이므로 피치만 내려가고 각 그레인 안의 공명(음색)과 말 속도는 그대로 유지된다.
import { resample, rms, type PcmAudio } from './wav';

const MIN_F0 = 50; // 낮은 남성 목소리(espeak 낮은 음 약 65Hz)도 유성음으로 잡도록
const MAX_F0 = 400;

/** 짧은 구간의 기본 주기(샘플 수)를 자기상관으로 추정. 무성음(ㅅ, ㅎ 등)이나 무음이면 0 */
export function estimatePeriod(x: Float32Array, start: number, len: number, sr: number): number {
  const minLag = Math.floor(sr / MAX_F0);
  const maxLag = Math.ceil(sr / MIN_F0);
  const end = Math.min(x.length, start + len);
  const n = end - start - maxLag;
  if (n < minLag * 2) return 0;
  let e0 = 0;
  for (let i = start; i < start + n; i++) e0 += x[i] * x[i];
  if (e0 / n < 1e-6) return 0;
  // 정규화 자기상관
  const ac = new Float32Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0, e1 = 0;
    for (let i = start; i < start + n; i++) { s += x[i] * x[i + lag]; e1 += x[i + lag] * x[i + lag]; }
    ac[lag] = s / Math.sqrt(e0 * e1 + 1e-12);
  }
  let best = 0, bestLag = 0;
  for (let lag = minLag; lag <= maxLag; lag++) if (ac[lag] > best) { best = ac[lag]; bestLag = lag; }
  if (best < 0.5) return 0;
  // 옥타브 오류(2배 주기) 방지: 절반 주기도 거의 같으면 짧은 쪽
  const half = Math.round(bestLag / 2);
  if (half >= minLag && ac[half] > best * 0.9) bestLag = half;
  return bestLag;
}

/** 분석 지점(피치 마크): 유성음은 한 주기마다(파형 최고점에 맞춤), 무성음은 10ms마다 */
function pitchMarks(x: Float32Array, sr: number): Array<{ pos: number; period: number; voiced: boolean }> {
  const hop = Math.round(sr * 0.01);
  const win = Math.round(sr * 0.04);
  const frames: number[] = [];
  for (let s = 0; s < x.length; s += hop) frames.push(estimatePeriod(x, Math.max(0, s - (win >> 1)), win, sr));
  // 튀는 값 정리: 앞뒤가 모두 무성음인 한 프레임 유성음은 무성음으로
  for (let i = 1; i < frames.length - 1; i++) if (frames[i] && !frames[i - 1] && !frames[i + 1]) frames[i] = 0;
  const periodAt = (pos: number) => frames[Math.min(frames.length - 1, Math.floor(pos / hop))] ?? 0;
  const marks: Array<{ pos: number; period: number; voiced: boolean }> = [];
  let t = 0;
  while (t < x.length) {
    const p = periodAt(t);
    if (p) {
      // 다음 마크를 한 주기 안의 최고점으로 맞춤 (주기마다 같은 위치에서 자르기)
      let pos = t, peak = -Infinity;
      const lo = Math.max(0, t - (p >> 2)), hi = Math.min(x.length - 1, t + (p >> 2));
      for (let i = lo; i <= hi; i++) if (x[i] > peak) { peak = x[i]; pos = i; }
      if (marks.length && pos <= marks[marks.length - 1].pos) pos = marks[marks.length - 1].pos + 1;
      marks.push({ pos, period: p, voiced: true });
      t = pos + p;
    } else {
      marks.push({ pos: t, period: hop, voiced: false });
      t += hop;
    }
  }
  return marks;
}

/**
 * TD-PSOLA 피치 변환. factor < 1 이면 피치가 낮아짐 (0.78 = 남성 중저음).
 * 길이(말 속도)와 포먼트는 유지되고, 음량은 원래 RMS에 맞춘다.
 */
export function pitchShiftPsola(audio: PcmAudio, factor: number, outRate = 24000): PcmAudio {
  if (Math.abs(factor - 1) < 0.005 || audio.samples.length < 64) return resample(audio, outRate);
  const x = audio.samples;
  const sr = audio.sampleRate;
  const marks = pitchMarks(x, sr);
  const y = new Float32Array(x.length);
  // 출력 마크를 따라가며, 같은 시각의 분석 마크 그레인을 가져다 붙인다 (시간 축은 1:1 → 길이 유지)
  let mi = 0;
  let s = marks.length ? marks[0].pos : 0;
  while (s < x.length && marks.length) {
    while (mi + 1 < marks.length && Math.abs(marks[mi + 1].pos - s) <= Math.abs(marks[mi].pos - s)) mi++;
    const m = marks[mi];
    const P = m.period;
    // 그레인: 분석 마크 중심, 두 주기 길이의 Hann 창
    for (let k = -P; k <= P; k++) {
      const src = m.pos + k, dst = s + k;
      if (src < 0 || src >= x.length || dst < 0 || dst >= y.length) continue;
      const w = 0.5 + 0.5 * Math.cos((Math.PI * k) / P);
      y[dst] += x[src] * w;
    }
    s += m.voiced ? Math.max(1, Math.round(P / factor)) : P;
  }
  const g = rms(x) / Math.max(1e-9, rms(y));
  for (let i = 0; i < y.length; i++) y[i] = Math.max(-1, Math.min(1, y[i] * g));
  return resample({ sampleRate: sr, samples: y }, outRate);
}

/** 영점 교차율 (초당 부호가 바뀌는 횟수 / 2 ≈ 단순 음의 주파수) */
export function zeroCrossingRate(samples: Float32Array, sampleRate: number): number {
  let z = 0;
  for (let i = 1; i < samples.length; i++) if ((samples[i - 1] >= 0) !== (samples[i] >= 0)) z++;
  return (z / 2) * (sampleRate / Math.max(1, samples.length - 1));
}

/** 스펙트럼 무게중심(Hz): 포먼트(음색)가 얼마나 높은지 대략적으로 나타냄. 간단한 DFT로 계산 */
export function spectralCentroid(samples: Float32Array, sampleRate: number, size = 1024): number {
  let num = 0, den = 0;
  for (let start = 0; start + size <= samples.length; start += size) {
    for (let k = 1; k < size / 2; k += 2) {
      let re = 0, im = 0;
      for (let n = 0; n < size; n++) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / size);
        const v = samples[start + n] * w;
        const a = (2 * Math.PI * k * n) / size;
        re += v * Math.cos(a); im -= v * Math.sin(a);
      }
      const mag = Math.hypot(re, im);
      num += mag * (k * sampleRate) / size; den += mag;
    }
  }
  return den ? num / den : 0;
}
