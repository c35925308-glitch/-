// 화자 구분 (오디오-비디오 동기)
// 실제로 말하는 사람의 입 움직임은 목소리 크기 변화와 함께 움직인다.
// → 말 차례 동안 "입 움직임 ↔ 음량" 상관계수가 가장 높은 얼굴을 화자로 본다.
// 확신이 낮으면 화자를 정하지 않고 일반 자막으로 대체한다 (말풍선을 엉뚱한 사람에게 달지 않기 위해).
import type { FaceTrack, SpeechSegment } from './types.ts';
import { percentile } from './audio.ts';

export interface SpeakerDecision { track: number | null; confidence: number; reason: string }
export type Span = [number, number];

function overlapsSpeech(t: number, segs: SpeechSegment[]): boolean {
  for (const s of segs) if (t >= s.start - 0.15 && t <= s.end + 0.15) return true;
  return false;
}

/** 얼굴별 "말하지 않을 때"의 입 움직임 기준값 */
export function mouthBaselines(tracks: FaceTrack[], segs: SpeechSegment[]): { perTrack: Map<number, number>; global: number } {
  const all: number[] = [];
  const perTrack = new Map<number, number>();
  for (const tr of tracks) {
    const quiet = tr.samples.filter((s) => s.mouth >= 0 && !overlapsSpeech(s.t, segs)).map((s) => s.mouth);
    all.push(...quiet);
    if (quiet.length >= 4) perTrack.set(tr.id, percentile(quiet, 0.5));
  }
  let global = all.length >= 8 ? percentile(all, 0.5) : NaN;
  if (!Number.isFinite(global)) {
    const every = tracks.flatMap((t) => t.samples.map((s) => s.mouth).filter((m) => m >= 0));
    global = every.length ? percentile(every, 0.3) : 0.2;
  }
  return { perTrack, global };
}

export interface SpeakerParams { minCoverage: number; minSync: number; minSyncMargin: number; minRatio: number; minFaceWidth: number; minSamples: number }
/** minFaceWidth: 화면 너비 대비 얼굴 최소 크기 (너무 작은 얼굴은 입 모양을 읽을 수 없음) */
export const DEFAULT_SPEAKER_PARAMS: SpeakerParams = { minCoverage: 0.5, minSync: 0.15, minSyncMargin: 0.12, minRatio: 1.45, minFaceWidth: 0.06, minSamples: 12 };

export function pearson(x: number[], y: number[]): number {
  const n = x.length; if (n < 3) return 0;
  const mx = x.reduce((a, b) => a + b, 0) / n; const my = y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0; let sx = 0; let sy = 0;
  for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sx += (x[i] - mx) ** 2; sy += (y[i] - my) ** 2; }
  return sx > 1e-9 && sy > 1e-9 ? sxy / Math.sqrt(sx * sy) : 0;
}

/** 시각 t 직전 0.17초 평균 음량 (입 움직임 측정 간격과 맞춤) */
export function loudnessAt(loudness: number[], t: number, step = 0.1): number {
  const i0 = Math.max(0, Math.floor((t - 0.17) / step)); const i1 = Math.min(loudness.length - 1, Math.ceil(t / step));
  if (i1 < i0) return -90;
  let s = 0; for (let i = i0; i <= i1; i++) s += loudness[i];
  return s / (i1 - i0 + 1);
}

interface Cand { id: number; act: number; cover: number; ratio: number; sync: number; n: number }

export function decideSpeaker(spans: Span[], tracks: FaceTrack[], base: ReturnType<typeof mouthBaselines>, loudness: number[], p: SpeakerParams = DEFAULT_SPEAKER_PARAMS, frameWidth = 0): SpeakerDecision {
  const dur = Math.max(0.2, spans.reduce((a, [s, e]) => a + (e - s), 0));
  const inSpan = (t: number) => spans.some(([s, e]) => t >= s && t <= e);
  const t0 = Math.min(...spans.map((s) => s[0])) - 0.6; const t1 = Math.max(...spans.map((s) => s[1])) + 0.6;
  const cands: Cand[] = [];
  let tooSmall = 0;
  for (const tr of tracks) {
    if (tr.end < t0 || tr.start > t1) continue;
    const inside = tr.samples.filter((x) => inSpan(x.t));
    if (!inside.length) continue;
    if (frameWidth > 0 && inside.reduce((a, x) => a + x.box.w, 0) / inside.length < frameWidth * p.minFaceWidth) { tooSmall++; continue; }
    const step = tr.samples.length > 1 ? (tr.samples[tr.samples.length - 1].t - tr.samples[0].t) / (tr.samples.length - 1) : 0.17;
    const cover = Math.min(1, (inside.length * Math.max(0.1, step)) / dur);
    const ms = inside.map((s) => s.mouth).filter((m) => m >= 0);
    if (!ms.length) continue;
    const act = ms.reduce((a, b) => a + b, 0) / ms.length;
    const b = base.perTrack.get(tr.id) ?? base.global;
    // 동기 계산은 말 사이 쉼도 포함해야 대비가 생긴다 (앞뒤 0.6초 포함)
    const around = tr.samples.filter((x) => x.mouth >= 0 && x.t >= t0 && x.t <= t1);
    // 상관계수는 크기와 무관하므로, 입이 거의 움직이지 않는 얼굴(잡음뿐)은 동기 판단에서 제외
    const am = around.map((x) => x.mouth); const mean = am.reduce((q, v) => q + v, 0) / Math.max(1, am.length);
    const sd = Math.sqrt(am.reduce((q, v) => q + (v - mean) ** 2, 0) / Math.max(1, am.length));
    const moving = sd >= Math.max(0.01, b * 0.15);
    const sync = moving && loudness.length && around.length >= p.minSamples ? pearson(am, around.map((x) => loudnessAt(loudness, x.t))) : NaN;
    cands.push({ id: tr.id, act, cover, ratio: act / Math.max(0.03, b), sync, n: around.length });
  }
  const visible = cands.filter((c) => c.cover >= p.minCoverage);
  if (!visible.length) return { track: null, confidence: 0, reason: cands.length ? '말하는 동안 얼굴이 충분히 보이지 않음' : tooSmall ? '얼굴이 너무 작아 입 모양을 확인할 수 없음' : '화면에 얼굴 없음' };

  const withSync = visible.filter((c) => Number.isFinite(c.sync));
  if (withSync.length) {
    withSync.sort((a, b) => b.sync - a.sync);
    const best = withSync[0]; const second = withSync[1];
    if (best.sync >= p.minSync) {
      if (second && best.sync - second.sync < p.minSyncMargin) return { track: null, confidence: 0.3, reason: `두 얼굴의 입-목소리 동기 차이가 작음 (${best.sync.toFixed(2)} / ${second.sync.toFixed(2)})` };
      const conf = Math.min(0.95, 0.35 + best.sync * 1.2) * best.cover;
      return { track: best.id, confidence: Number(conf.toFixed(2)), reason: `입 움직임이 목소리와 일치 (동기 ${best.sync.toFixed(2)}${second ? `, 다른 얼굴 ${second.sync.toFixed(2)}` : ''})` };
    }
  }
  // 보조: 동기 계산이 어려운 짧은 대사 → 입 움직임 크기 비교
  visible.sort((a, b) => b.act - a.act);
  const best = visible[0];
  if (best.ratio >= p.minRatio && (visible.length === 1 || best.act >= visible[1].act * 1.3)) {
    const conf = Math.min(0.7, 0.4 + (best.ratio - p.minRatio) * 0.4) * best.cover;
    return { track: best.id, confidence: Number(conf.toFixed(2)), reason: `입 움직임이 평소의 ${best.ratio.toFixed(2)}배` };
  }
  const syncTxt = Number.isFinite(best.sync) ? `동기 ${best.sync.toFixed(2)}` : '동기 계산 불가';
  return { track: null, confidence: 0.2, reason: `입 움직임과 목소리가 맞지 않음 (${syncTxt}) - 화면 밖 화자 가능성` };
}
