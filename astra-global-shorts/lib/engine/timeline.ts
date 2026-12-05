// 영상 맞춤형 편집 타임라인
// - 대사 중간을 자르지 않도록 "대사 덩어리" 단위로만 자른다
// - 영상마다 분석 점수(웃음·큰 소리·움직임·대사·얼굴)로 서로 다른 타임라인을 만든다 (고정 템플릿 없음)
import { randomUUID } from 'node:crypto';
import type { Analysis, Clip, Line, Mode, Moment, Transition } from './types.ts';
import { DURATION_CHOICES } from './types.ts';
import { percentile, rangeLoudness } from './audio.ts';
import { clipOutLen, clipStarts, timelineLength, XFADE } from './geom.ts';
export { clipOutLen, clipStarts, timelineLength, XFADE };

export interface Unit {
  sourceId: string; start: number; end: number; speech: boolean; text: string; score: number;
  peak: number | null; parts: string[];
}

const W: Record<Mode, { laugh: number; loud: number; motion: number; speech: number; face: number; scream: number; applause: number; late: number }> = {
  funny: { laugh: 2.2, loud: 1, motion: 0.6, speech: 0.6, face: 0.4, scream: 1, applause: 0.8, late: 0 },
  compilation: { laugh: 1.5, loud: 1, motion: 1, speech: 0.5, face: 0.3, scream: 1, applause: 0.8, late: 0 },
  animal: { laugh: 1.2, loud: 0.8, motion: 1.3, speech: 0.2, face: 0.1, scream: 0.8, applause: 0.5, late: 0 },
  touching: { laugh: 0.6, loud: 0.5, motion: 0.3, speech: 1.3, face: 1.2, scream: 0.3, applause: 1.2, late: 0.3 },
  twist: { laugh: 1, loud: 1.2, motion: 0.8, speech: 0.8, face: 0.5, scream: 1.3, applause: 0.6, late: 0.8 },
  amazing: { laugh: 0.6, loud: 1, motion: 1.6, speech: 0.3, face: 0.2, scream: 1.2, applause: 1, late: 0 },
  drama: { laugh: 0.8, loud: 0.9, motion: 0.3, speech: 1.5, face: 1.2, scream: 1, applause: 0.4, late: 0.2 },
  movie: { laugh: 0.8, loud: 1, motion: 0.8, speech: 1.2, face: 1, scream: 1.1, applause: 0.4, late: 0.2 },
  lifehack: { laugh: 0.3, loud: 0.3, motion: 1, speech: 1, face: 0.3, scream: 0.2, applause: 0.3, late: 0 },
  sports: { laugh: 0.8, loud: 1.3, motion: 1.6, speech: 0.3, face: 0.2, scream: 1.2, applause: 1.4, late: 0 },
  curious: { laugh: 0.6, loud: 0.6, motion: 1.2, speech: 0.8, face: 0.3, scream: 0.6, applause: 0.5, late: 0 },
  fails: { laugh: 1.5, loud: 1.2, motion: 1.5, speech: 0.3, face: 0.2, scream: 1.4, applause: 0.5, late: 0 },
};

/** 원본을 "자를 수 있는 단위"로 나눈다. 대사 단위는 문장 경계에서만 나뉜다. */
export function buildUnits(sourceId: string, a: Analysis): Unit[] {
  const dur = a.media.duration;
  const segs = [...a.segments].sort((x, y) => x.start - y.start);
  const units: Unit[] = [];
  // 대사 덩어리: 간격 0.35초 미만 + 8초 이하로 묶음
  let block: typeof segs = [];
  const flush = () => {
    if (!block.length) return;
    const s = Math.max(0, block[0].start - 0.12); const e = Math.min(dur, block[block.length - 1].end + 0.18);
    units.push({ sourceId, start: s, end: e, speech: true, text: block.map((b) => b.text).join(' '), score: 0, peak: null, parts: block.map((b) => b.id) });
    block = [];
  };
  for (const sg of segs) {
    const last = block[block.length - 1];
    if (last && (sg.start - last.end >= 0.35 || sg.end - block[0].start > 8)) flush();
    block.push(sg);
  }
  flush();
  // 대사 사이 빈 구간: 장면 전환에서 나누고 3초 이하 조각으로
  const speech = units.slice().sort((x, y) => x.start - y.start);
  const gaps: Array<[number, number]> = [];
  let cur = 0;
  for (const u of speech) { if (u.start - cur > 0.25) gaps.push([cur, u.start]); cur = Math.max(cur, u.end); }
  if (dur - cur > 0.25) gaps.push([cur, dur]);
  const cuts = a.scenes.map((s) => s.start).filter((c) => c > 0);
  for (const [g0, g1] of gaps) {
    const pts = [g0, ...cuts.filter((c) => c > g0 + 0.3 && c < g1 - 0.3), g1];
    for (let i = 0; i < pts.length - 1; i++) {
      const len = pts[i + 1] - pts[i];
      const n = Math.max(1, Math.ceil(len / 3));
      for (let k = 0; k < n; k++) {
        const s = pts[i] + (len * k) / n; const e = pts[i] + (len * (k + 1)) / n;
        if (e - s >= 0.4) units.push({ sourceId, start: s, end: e, speech: false, text: '', score: 0, peak: null, parts: [] });
      }
    }
  }
  return units.sort((x, y) => x.start - y.start);
}

function meanRange(values: number[], step: number, s: number, e: number): number {
  const a = Math.max(0, Math.floor(s / step)); const b = Math.min(values.length, Math.ceil(e / step));
  if (b <= a) return 0;
  let sum = 0; for (let i = a; i < b; i++) sum += values[i];
  return sum / (b - a);
}

export function scoreUnits(units: Unit[], a: Analysis, mode: Mode): Unit[] {
  const w = W[mode];
  const loudMed = a.loudness.length ? percentile(a.loudness, 0.5) : -40;
  const motMed = a.motion.values.length ? percentile(a.motion.values, 0.5) : 0;
  const motHi = a.motion.values.length ? Math.max(1e-4, percentile(a.motion.values, 0.95) - motMed) : 1;
  const dur = a.media.duration;
  for (const u of units) {
    const len = u.end - u.start;
    const loud = a.loudness.length ? rangeLoudness(a.loudness, u.start, u.end) : -60;
    const loudZ = Math.max(-1, Math.min(2, (loud - loudMed) / 8));
    const mot = (meanRange(a.motion.values, a.motion.step, u.start, u.end) - motMed) / motHi;
    const inside: Moment[] = a.moments.filter((m) => m.t >= u.start - 0.3 && m.t <= u.end + 0.3);
    let mom = 0; let peakScore = -1;
    for (const m of inside) {
      const k = m.kind === 'laugh' ? w.laugh : m.kind === 'loud' ? w.loud : m.kind === 'motion' ? w.motion : m.kind === 'scream' ? w.scream : m.kind === 'applause' ? w.applause : 0.1;
      mom += m.score * k;
      if (m.kind !== 'cut' && m.score * k > peakScore) { peakScore = m.score * k; u.peak = m.t; }
    }
    // 웃음/박수가 대사 직후에 나오면 그 대사가 핵심(펀치라인)
    const after = a.moments.filter((m) => (m.kind === 'laugh' || m.kind === 'applause') && m.t > u.end && m.t < u.end + 1.5);
    if (u.speech && after.length) { mom += 0.8 * w.laugh; u.peak = u.peak ?? u.end - 0.3; }
    const faceCover = a.tracks.some((t) => t.start <= u.end && t.end >= u.start) ? 1 : 0;
    const speechConf = u.speech ? 1 : 0;
    const late = (u.start / Math.max(1, dur)) * w.late;
    const s = loudZ * 0.5 * w.loud + Math.max(-0.5, Math.min(2, mot)) * 0.5 * w.motion + mom + speechConf * 0.5 * w.speech + faceCover * 0.3 * w.face + late;
    // 아주 짧은 조각 · 아주 조용하고 정지된 화면은 지루한 장면으로 감점
    const boring = !u.speech && loud < loudMed - 6 && mot < 0.1 ? -0.8 : 0;
    u.score = Number((s + boring - (len < 0.8 ? 0.3 : 0)).toFixed(3));
  }
  return units;
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export interface AutoDuration { seconds: number; reason: string }

export function chooseAutoDuration(units: Unit[], totalSource: number): AutoDuration {
  if (!units.length) return { seconds: Math.min(30, Math.max(15, Math.round(totalSource))), reason: '분석 단위 없음' };
  const scores = units.map((u) => u.score);
  const thr = Math.max(percentile(scores, 0.6), 0.3);
  const good = units.filter((u) => u.score >= thr).reduce((a, u) => a + (u.end - u.start), 0);
  const usable = Math.min(totalSource, good * 1.15);
  let pick: number = DURATION_CHOICES[0];
  for (const d of DURATION_CHOICES) { if (d <= Math.max(15, usable)) pick = d; }
  pick = Math.min(pick, 60);
  if (totalSource < pick) pick = DURATION_CHOICES.filter((d) => d <= totalSource).pop() ?? Math.max(5, Math.floor(totalSource));
  return { seconds: pick, reason: `핵심 장면 약 ${good.toFixed(0)}초 → ${pick}초가 적당 (불필요하게 늘리지 않음)` };
}

export interface BuildInput { sourceId: string; analysis: Analysis; lines: Line[] }
export interface BuildOptions { mode: Mode; duration: number | 'auto'; hook: boolean; slowmo: boolean }
export interface BuildResult { clips: Clip[]; targetDuration: number; durationReason: string; warnings: string[] }

/** 대사 없는 장면 조각의 최소 길이 (초) */
const MIN_CLIP = 1.2;

export function buildTimeline(inputs: BuildInput[], opts: BuildOptions): BuildResult {
  const warnings: string[] = [];
  const perSource = inputs.map((inp) => ({ inp, units: scoreUnits(buildUnits(inp.sourceId, inp.analysis), inp.analysis, opts.mode) }));
  const allUnits = perSource.flatMap((p) => p.units);
  const totalSource = inputs.reduce((s, i) => s + i.analysis.media.duration, 0);
  let target: number; let reason: string;
  if (opts.duration === 'auto') { const ad = chooseAutoDuration(allUnits, totalSource); target = ad.seconds; reason = ad.reason; }
  else { target = opts.duration; reason = `사용자 선택 ${target}초`; }
  if (target > totalSource) { warnings.push(`원본 전체(${totalSource.toFixed(1)}초)가 목표(${target}초)보다 짧아 원본 길이에 맞춥니다.`); target = Math.floor(totalSource * 10) / 10; }

  // 소스별 배분: 점수 상위 합에 비례 (짜집기)
  const budget = target * 1.02;
  const strength = perSource.map((p) => { const top = [...p.units].sort((a, b) => b.score - a.score).slice(0, 5); return Math.max(0.2, top.reduce((s, u) => s + Math.max(0, u.score), 0)); });
  const totalStrength = strength.reduce((a, b) => a + b, 0);
  const chosen: Unit[] = [];
  const seenText = new Set<string>();
  perSource.forEach((p, si) => {
    const quota = inputs.length === 1 ? budget : Math.max(3, (budget * strength[si]) / totalStrength);
    const ranked = [...p.units].sort((a, b) => b.score - a.score);
    let used = 0;
    const pickSet = new Set<Unit>();
    const tryAdd = (u: Unit) => {
      if (pickSet.has(u)) return true;
      const len = u.end - u.start;
      if (!u.speech && len < MIN_CLIP) return true; // 1.2초 미만 장면 조각은 어색하므로 제외
      if (used + len > quota * 1.08 && used > 0) return false;
      if (u.speech) { const k = norm(u.text); if (k.length > 6 && seenText.has(k)) return true; seenText.add(k); }
      pickSet.add(u); used += len; return true;
    };
    for (const u of ranked) {
      if (used >= quota) break;
      if (u.score < -0.3 && used > quota * 0.5) break;
      if (!tryAdd(u)) continue;
      // 대사의 흐름: 바로 앞 대사(질문/설정)를 함께 넣는다
      if (u.speech) {
        const idx = p.units.indexOf(u);
        const prev = p.units[idx - 1];
        if (prev && prev.speech && u.start - prev.end < 0.6 && used + (prev.end - prev.start) <= quota) tryAdd(prev);
      }
    }
    if (!pickSet.size && ranked.length) tryAdd(ranked[0]);
    chosen.push(...[...pickSet].sort((a, b) => a.start - b.start));
  });

  // 클립으로 합치기 (같은 원본에서 거의 붙은 단위끼리)
  const clips: Clip[] = [];
  const srcIndex = new Map(inputs.map((i, k) => [i.sourceId, k]));
  const sorted = chosen.sort((a, b) => (srcIndex.get(a.sourceId)! - srcIndex.get(b.sourceId)!) || a.start - b.start);
  let prevSrc = '';
  for (const u of sorted) {
    const last = clips[clips.length - 1];
    if (last && last.sourceId === u.sourceId && u.start - last.out < 0.3) { last.out = Math.max(last.out, u.end); last.reason += ` + ${u.speech ? '대사' : '장면'}`; continue; }
    const inp = inputs[srcIndex.get(u.sourceId)!];
    const transition: Transition = !last ? 'cut' : last.sourceId !== u.sourceId ? 'fade' : 'cut';
    clips.push({
      id: randomUUID().slice(0, 8), sourceId: u.sourceId, in: Number(u.start.toFixed(3)), out: Number(u.end.toFixed(3)), speed: 1, role: 'main', transition,
      cropCx: null, cropCy: null, zoom: 1, reason: `${u.speech ? '대사' : '장면'} 점수 ${u.score.toFixed(2)}`, muted: false,
    });
    void inp; prevSrc = u.sourceId;
  }
  void prevSrc;

  // 속도: 대사 없는 조용한 장면만 살짝 빠르게 (1.0~1.2)
  for (const c of clips) {
    const inp = inputs[srcIndex.get(c.sourceId)!];
    const hasSpeech = inp.analysis.segments.some((s) => s.start < c.out && s.end > c.in);
    if (!hasSpeech) {
      const mot = meanRange(inp.analysis.motion.values, inp.analysis.motion.step, c.in, c.out);
      c.speed = mot < 0.02 ? 1.2 : 1.1;
    }
  }

  // 슬로모션: 동작이 핵심인 모드에서, 대사 없는 강한 움직임 순간 한 번만
  if (opts.slowmo && ['sports', 'amazing', 'fails', 'animal'].includes(opts.mode)) {
    let best: { c: Clip; t: number; s: number } | null = null;
    for (const c of clips) {
      const inp = inputs[srcIndex.get(c.sourceId)!];
      for (const m of inp.analysis.moments) {
        if ((m.kind === 'motion' || m.kind === 'scream') && m.t > c.in + 0.6 && m.t < c.out - 0.6 && !inp.analysis.segments.some((s) => s.start < m.t + 0.8 && s.end > m.t - 0.8)) {
          if (!best || m.score > best.s) best = { c, t: m.t, s: m.score };
        }
      }
    }
    if (best && best.s >= 0.5) {
      const i = clips.indexOf(best.c);
      clips.splice(i + 1, 0, { ...best.c, id: randomUUID().slice(0, 8), in: best.t - 0.6, out: best.t + 0.6, speed: 0.5, role: 'slowmo', transition: 'fade', reason: '핵심 동작 슬로모션 다시보기' });
    }
  }

  // 목표 길이 맞추기: 넘치면 점수 낮은 클립의 대사 없는 부분부터 줄이고, 그래도 넘치면 속도(최대 1.2)
  fitToTarget(clips, target, inputs);

  // 후킹: 가장 강한 순간 1.5~3초를 맨 앞에
  if (opts.hook && target >= 15 && clips.length) {
    const hook = makeHook(perSource.flatMap((p) => p.units), inputs, clips);
    if (hook) {
      clips.unshift(hook);
      clips[1].transition = 'fade';
      fitToTarget(clips, target, inputs);
    }
  }

  refill(clips, target, perSource);
  // 대사 클립은 가능하면 원래 속도(1.0)로 되돌린 뒤 다시 맞춤
  for (const c of clips) if (c.role === 'main' && inputs[srcIndex.get(c.sourceId)!].analysis.segments.some((sg) => sg.start < c.out && sg.end > c.in)) c.speed = 1;
  fitToTarget(clips, target, inputs);
  refill(clips, target, perSource);

  // 남은 짧은 조각(대사 없는 1.2초 미만) 제거
  for (let i = clips.length - 1; i >= 0 && clips.length > 1; i--) {
    const c = clips[i]; const inp = inputs[srcIndex.get(c.sourceId)!];
    const speech = inp.analysis.segments.some((sg) => sg.start < c.out && sg.end > c.in);
    if (c.role === 'main' && !speech && clipOutLen(c) < MIN_CLIP / 1.2) clips.splice(i, 1);
  }
  if (clips[0]) clips[0].transition = 'cut';
  refill(clips, target, perSource);

  // 인물 중심 크롭 + 표정 강조
  for (const c of clips) applyCrop(c, inputs[srcIndex.get(c.sourceId)!]);

  const total = timelineLength(clips);
  if (total < target - 1.5) warnings.push(`쓸 만한 장면이 부족해 ${total.toFixed(1)}초로 제작합니다 (목표 ${target}초). 지루한 장면으로 억지로 늘리지 않았습니다.`);
  return { clips, targetDuration: target, durationReason: reason, warnings };
}

function fitToTarget(clips: Clip[], target: number, inputs: BuildInput[]) {
  const srcIndex = new Map(inputs.map((i, k) => [i.sourceId, k]));
  let guard = 0;
  while (timelineLength(clips) > target + 0.05 && guard++ < 200) {
    const over = timelineLength(clips) - target;
    // 1) 대사 없는 메인 클립 끝 다듬기
    let trimmed = false;
    for (const c of [...clips].filter((x) => x.role === 'main').reverse()) {
      const a = inputs[srcIndex.get(c.sourceId)!].analysis;
      const lastSpeechEnd = Math.max(c.in, ...a.segments.filter((s) => s.start < c.out && s.end > c.in).map((s) => Math.min(c.out, s.end + 0.15)));
      const free = c.out - Math.max(lastSpeechEnd, c.in + 0.8);
      if (free > 0.1) { c.out -= Math.min(free, over * c.speed); trimmed = true; break; }
    }
    if (trimmed) continue;
    // 2) 속도 올리기 (대사 없는 클립 1.2, 대사 클립 1.1 까지)
    let sped = false;
    for (const c of clips) {
      const a = inputs[srcIndex.get(c.sourceId)!].analysis;
      const speech = a.segments.some((s) => s.start < c.out && s.end > c.in);
      const max = c.role === 'slowmo' || c.role === 'hook' ? c.speed : speech ? 1.1 : 1.2;
      if (c.speed < max - 1e-3) { c.speed = Math.min(max, Number((c.speed + 0.05).toFixed(2))); sped = true; }
    }
    if (sped) continue;
    // 3) 문장 경계에서 클립 앞/뒤를 잘라 맞춤 (점수 낮은 클립부터). 대사 중간은 자르지 않는다
    const order = clips.filter((c) => c.role === 'main').sort((x, y) => scoreOf(x) - scoreOf(y));
    let cut = false;
    for (const c of order) {
      const a = inputs[srcIndex.get(c.sourceId)!].analysis;
      const need = over * c.speed;
      const bounds = new Set<number>(sentenceBounds(a, c.in, c.out));
      for (const sc of a.scenes) if (sc.start > c.in + 0.5 && sc.start < c.out - 0.5) bounds.add(sc.start);
      const inSpeech = (t: number) => a.segments.some((sg) => t > sg.start + 0.05 && t < sg.end - 0.05);
      const okB = [...bounds].filter((t) => !inSpeech(t));
      const ends = okB.filter((t) => t <= c.out - need && t - c.in >= 1.2).sort((x, y) => y - x);
      const begins = okB.filter((t) => t >= c.in + need && c.out - t >= 1.2).sort((x, y) => x - y);
      const e = ends[0]; const bgn = begins[0];
      const lossE = e !== undefined ? c.out - e : Infinity; const lossB = bgn !== undefined ? bgn - c.in : Infinity;
      if (lossE === Infinity && lossB === Infinity) continue;
      // 너무 많이 잘라 목표보다 크게 짧아지면 다음 후보를 본다
      if (Math.min(lossE, lossB) / c.speed > over + 6 && order.indexOf(c) < order.length - 1) continue;
      if (lossE <= lossB) c.out = e!; else c.in = bgn!;
      cut = true; break;
    }
    if (cut) continue;
    // 4) 그래도 넘치면 가장 점수 낮은 클립 제거
    const removable = clips.filter((c) => c.role !== 'hook');
    if (removable.length <= 1) {
      const c = removable[0] ?? clips[clips.length - 1];
      c.out = c.in + Math.max(1, (c.out - c.in) - over * c.speed);
      break;
    }
    const worst = [...removable].sort((x, y) => scoreOf(x) - scoreOf(y))[0];
    clips.splice(clips.indexOf(worst), 1);
    if (clips[0]) clips[0].transition = 'cut';
  }
}

/** 문장 사이 자를 수 있는 지점 (앞 문장 끝과 다음 문장 시작의 가운데) */
export function sentenceBounds(a: Analysis, from: number, to: number): number[] {
  const segs = [...a.segments].sort((x, y) => x.start - y.start);
  const out: number[] = [];
  for (let i = 0; i < segs.length; i++) {
    const cur = segs[i]; const next = segs[i + 1];
    const b = next ? (next.start >= cur.end - 0.05 ? (cur.end + Math.max(cur.end, next.start)) / 2 + 0.05 : NaN) : cur.end + 0.15;
    if (Number.isFinite(b) && b > from && b < to) out.push(Number(b.toFixed(3)));
  }
  return out;
}

/** 목표보다 많이 짧으면 아직 안 쓴 좋은 단위를 추가 */
function refill(clips: Clip[], target: number, perSource: Array<{ inp: BuildInput; units: Unit[] }>) {
  for (let guard = 0; guard < 50; guard++) {
    const remain = target - timelineLength(clips);
    if (remain < 2) return;
    const used = (u: Unit) => clips.some((c) => c.sourceId === u.sourceId && u.start < c.out - 0.05 && u.end > c.in + 0.05);
    const cand = perSource.flatMap((p) => p.units).filter((u) => !used(u) && u.end - u.start <= remain + 0.3 && (u.speech || u.end - u.start >= MIN_CLIP) && u.score > 0).sort((x, y) => y.score - x.score)[0];
    if (!cand) return;
    // 같은 원본 안에서 시간 순서 자리에 넣고, 바로 붙어 있으면 기존 클립을 늘린다
    const adj = clips.find((c) => c.role === 'main' && c.sourceId === cand.sourceId && (Math.abs(c.out - cand.start) < 0.35 || Math.abs(cand.end - c.in) < 0.35));
    if (adj) { if (Math.abs(adj.out - cand.start) < 0.35) adj.out = cand.end; else adj.in = cand.start; continue; }
    let pos = clips.length;
    for (let i = 0; i < clips.length; i++) if (clips[i].role !== 'hook' && clips[i].sourceId === cand.sourceId && clips[i].in > cand.start) { pos = i; break; }
    clips.splice(pos, 0, { id: randomUUID().slice(0, 8), sourceId: cand.sourceId, in: cand.start, out: cand.end, speed: cand.speech ? 1 : 1.1, role: 'main', transition: pos === 0 ? 'cut' : 'cut', cropCx: null, cropCy: null, zoom: 1, reason: `${cand.speech ? '대사' : '장면'} 점수 ${cand.score.toFixed(2)} (길이 보충)`, muted: false });
  }
}

function scoreOf(c: Clip): number { const m = /점수 (-?[\d.]+)/.exec(c.reason); return m ? Number(m[1]) : 0; }

function makeHook(units: Unit[], inputs: BuildInput[], clips: Clip[]): Clip | null {
  const best = [...units].filter((u) => u.peak !== null).sort((a, b) => b.score - a.score)[0];
  if (!best || best.peak === null || best.score < 0.5) return null;
  // 이미 첫 3초 안에 있으면 별도 후킹 불필요
  const first = clips[0];
  if (first.sourceId === best.sourceId && best.peak >= first.in && best.peak <= first.in + 3) return null;
  const inp = inputs.find((i) => i.sourceId === best.sourceId)!;
  const a = inp.analysis;
  const dupFirst = (s0: number, e0: number) => first.sourceId === best.sourceId && s0 < first.in + 4 && e0 > first.in;
  const mk = (s0: number, e0: number, why: string): Clip => ({ id: randomUUID().slice(0, 8), sourceId: best.sourceId, in: Number(Math.max(0, s0).toFixed(3)), out: Number(e0.toFixed(3)), speed: 1, role: 'hook', transition: 'cut', cropCx: null, cropCy: null, zoom: 1.08, reason: `후킹: ${why} (점수 ${best.score.toFixed(2)})`, muted: false });
  // 대사가 있는 순간이면 문장 하나를 통째로 사용 (대사 중간에 자르지 않음)
  const peak = best.peak;
  const whole = inp.lines.filter((l) => l.display !== 'hidden' && l.end - l.start >= 0.9 && l.end - l.start <= 3.6 && l.end > peak - 3 && l.start < peak + 3)
    .sort((x, y) => Math.abs((x.start + x.end) / 2 - peak) - Math.abs((y.start + y.end) / 2 - peak))[0];
  if (whole) {
    const prev = inp.lines.filter((l) => l.end <= whole.start + 0.01).reduce((m, l) => Math.max(m, l.end), 0);
    const next = inp.lines.filter((l) => l.start >= whole.end - 0.01).reduce((m, l) => Math.min(m, l.start), Infinity);
    const hs = Math.max(prev + 0.02, whole.start - 0.15); const he = Math.min(next - 0.02, whole.end + 0.2);
    if (dupFirst(hs, he)) return null;
    return mk(hs, he, '가장 강한 순간의 대사 한 문장');
  }
  const speaking = inp.lines.some((l) => l.start < peak + 1.4 && l.end > peak - 1.4);
  if (speaking) return null; // 대사 도중이라 깔끔한 후킹 구간이 없으면 후킹을 만들지 않음
  let s = Math.max(best.start, best.peak - 1.4); let e = Math.min(best.end + 1.2, best.peak + 1.4);
  // 단어 경계에 맞춤 (단어 중간을 자르지 않음)
  const words = a.segments.flatMap((sg) => sg.words);
  const inWord = (t: number) => words.find((w) => t > w.start + 0.02 && t < w.end - 0.02);
  const ws = inWord(s); if (ws) s = ws.start - 0.05;
  const we = inWord(e); if (we) e = we.end + 0.05;
  if (e - s > 3.2) e = s + 3.0;
  const we2 = inWord(e); if (we2) e = we2.start - 0.02;
  if (e - s < 1.2 || dupFirst(s, e)) return null;
  return mk(s, e, '가장 강한 순간');
}

export function applyCrop(c: Clip, inp: BuildInput) {
  const a = inp.analysis;
  const pts: Array<{ x: number; y: number; w: number }> = [];
  const speakers = new Set(inp.lines.filter((l) => l.start < c.out && l.end > c.in && l.speakerTrack !== null).map((l) => l.speakerTrack!));
  for (const tr of a.tracks) {
    if (tr.end < c.in || tr.start > c.out) continue;
    const weight = speakers.has(tr.id) ? 3 : 1;
    for (const s of tr.samples) if (s.t >= c.in && s.t <= c.out) for (let k = 0; k < weight; k++) pts.push({ x: s.box.x + s.box.w / 2, y: s.box.y + s.box.h / 2, w: s.box.w });
  }
  if (!pts.length) { c.cropCx = null; c.cropCy = null; c.faceW = null; return; }
  const xs = pts.map((p) => p.x).sort((x, y) => x - y); const ys = pts.map((p) => p.y).sort((x, y) => x - y);
  c.cropCx = Number((xs[Math.floor(xs.length / 2)] / a.media.width).toFixed(4));
  c.cropCy = Number((ys[Math.floor(ys.length / 2)] / a.media.height).toFixed(4));
  // 웃음/비명 순간이 있고 얼굴이 작으면 살짝 확대해 표정 강조
  const fw = percentile(pts.map((p) => p.w), 0.5) / a.media.width;
  c.faceW = Number(fw.toFixed(4));
  const expressive = a.moments.some((m) => (m.kind === 'laugh' || m.kind === 'scream') && m.t >= c.in && m.t <= c.out);
  if (c.role !== 'hook') c.zoom = expressive && fw < 0.2 ? 1.12 : 1;
}

/** 원본 시각 → 결과 영상 시각 (클립 안에 있을 때만) */
export function mapSourceTime(clips: Clip[], sourceId: string, t: number): Array<{ clipIndex: number; t: number }> {
  const starts = clipStarts(clips);
  const out: Array<{ clipIndex: number; t: number }> = [];
  clips.forEach((c, i) => { if (c.sourceId === sourceId && t >= c.in && t <= c.out) out.push({ clipIndex: i, t: starts[i] + (t - c.in) / c.speed }); });
  return out;
}
