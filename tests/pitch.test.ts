// PSOLA 피치 변환 검증: 길이·피치(영점 교차율, 자기상관)·포먼트·잡음 수준
import { describe, it, expect } from 'vitest';
import { pitchShiftPsola, estimatePeriod, zeroCrossingRate, spectralCentroid } from '../src/shared/pitch';
import { pitchShiftByResample, type PcmAudio } from '../src/shared/wav';

const SR = 24000;
const sine = (f: number, sec: number, sr = SR): PcmAudio => ({ sampleRate: sr, samples: new Float32Array(Math.round(sr * sec)).map((_, i) => 0.5 * Math.sin((2 * Math.PI * f * i) / sr)) });
/** 모음 비슷한 소리: 기본 주파수 f0의 배음 + 900Hz 부근 공명(포먼트) */
const vowel = (f0: number, sec: number, formant = 900): PcmAudio => {
  const n = Math.round(SR * sec);
  const s = new Float32Array(n);
  for (let h = 1; h * f0 < SR / 2 - 500; h++) {
    const a = 1 / (1 + ((h * f0 - formant) / 150) ** 2);
    for (let i = 0; i < n; i++) s[i] += a * Math.sin((2 * Math.PI * h * f0 * i) / SR);
  }
  let peak = 0;
  for (const v of s) peak = Math.max(peak, Math.abs(v));
  return { sampleRate: SR, samples: s.map((v) => (v / peak) * 0.6) };
};
const f0Of = (a: PcmAudio) => {
  const mid = Math.floor(a.samples.length / 2);
  const p = estimatePeriod(a.samples, mid - 2400, 4800, a.sampleRate);
  return p ? a.sampleRate / p : 0;
};
/** 주기마다 같은 모양이 반복되는 정도 (1 = 완전 반복, 낮을수록 잡음·끊김이 섞임) */
const periodicity = (a: PcmAudio, f: number) => {
  const P = Math.round(a.sampleRate / f);
  const x = a.samples.subarray(2400, a.samples.length - 2400 - P);
  let s = 0, e0 = 0, e1 = 0;
  for (let i = 0; i < x.length; i++) { const u = x[i], v = a.samples[2400 + i + P]; s += u * v; e0 += u * u; e1 += v * v; }
  return s / Math.sqrt(e0 * e1);
};
/** 기본 주파수 성분 에너지 비율 (순음이면 1에 가까움 → 1에서 뺀 값이 잡음·왜곡) */
const purity = (a: PcmAudio, f: number) => {
  const x = a.samples.subarray(2400, a.samples.length - 2400);
  let best = 0;
  for (let df = -6; df <= 6; df += 0.5) {
    let re = 0, im = 0;
    for (let i = 0; i < x.length; i++) { const t = (2 * Math.PI * (f + df) * i) / a.sampleRate; re += x[i] * Math.cos(t); im += x[i] * Math.sin(t); }
    best = Math.max(best, (2 * (re * re + im * im)) / x.length);
  }
  let e = 0;
  for (const v of x) e += v * v;
  return best / e;
};

describe('PSOLA 피치 변환', () => {
  it('길이(말 속도)를 그대로 유지', () => {
    const a = vowel(150, 2);
    const b = pitchShiftPsola(a, 0.78);
    expect(Math.abs(b.samples.length - a.samples.length) / a.samples.length).toBeLessThan(0.01);
  });

  it('피치가 factor만큼 낮아짐 (영점 교차율, 순음)', () => {
    const b = pitchShiftPsola(sine(200, 1.5), 0.78);
    const z = zeroCrossingRate(b.samples.subarray(2400, b.samples.length - 2400), SR);
    expect(z).toBeGreaterThan(156 * 0.95);
    expect(z).toBeLessThan(156 * 1.05);
  });

  it('피치가 factor만큼 낮아짐 (자기상관, 배음이 있는 모음)', () => {
    const f = f0Of(pitchShiftPsola(vowel(150, 1.5), 0.78));
    expect(f).toBeGreaterThan(117 * 0.95);
    expect(f).toBeLessThan(117 * 1.05);
  });

  it('포먼트(음색)는 유지: 리샘플링은 공명이 22% 내려가지만 PSOLA는 거의 그대로', () => {
    const a = vowel(150, 1);
    const c0 = spectralCentroid(a.samples, SR);
    const cr = spectralCentroid(pitchShiftByResample(a, 0.78, SR).samples, SR);
    const cp = spectralCentroid(pitchShiftPsola(a, 0.78).samples, SR);
    expect(cr / c0).toBeLessThan(0.85);
    expect(Math.abs(cp / c0 - 1)).toBeLessThan(0.08);
  });

  it('잡음이 적음 (주기마다 같은 모양 반복), 음량 유지, 범위 초과 없음', () => {
    const a = sine(200, 1.5);
    const b = pitchShiftPsola(a, 0.78);
    const v = pitchShiftPsola(vowel(150, 1.5), 0.78);
    expect(periodicity(b, 156)).toBeGreaterThan(0.97);
    expect(periodicity(v, 117)).toBeGreaterThan(0.97);
    // PSOLA는 원래 스펙트럼 모양을 유지하므로 순음에도 새 배음이 생긴다 (잡음이 아님). 그래도 기본음이 중심
    expect(purity(b, 156)).toBeGreaterThan(0.6);
    let peak = 0, e = 0;
    for (const v of b.samples) { expect(Number.isFinite(v)).toBe(true); peak = Math.max(peak, Math.abs(v)); e += v * v; }
    expect(peak).toBeLessThanOrEqual(1);
    expect(Math.sqrt(e / b.samples.length)).toBeGreaterThan(0.5 / Math.SQRT2 * 0.8);
  });

  it('무음과 짧은 소리도 안전하게 처리, factor 1이면 그대로', () => {
    expect(pitchShiftPsola({ sampleRate: SR, samples: new Float32Array(SR) }, 0.78).samples.every((v) => v === 0)).toBe(true);
    expect(pitchShiftPsola({ sampleRate: SR, samples: new Float32Array(10) }, 0.78).samples.length).toBe(10);
    const a = sine(200, 0.5);
    expect(pitchShiftPsola(a, 1).samples).toEqual(a.samples);
  });

  it('다른 표본율 입력(SAPI 22.05kHz 등)도 24kHz로 출력', () => {
    const b = pitchShiftPsola(sine(200, 1, 22050), 0.78, 24000);
    expect(b.sampleRate).toBe(24000);
    expect(Math.abs(b.samples.length - 24000)).toBeLessThan(50);
  });
});
