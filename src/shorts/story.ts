// 하이라이트 선정과 이야기 구성 (순수 함수 — 테스트 가능)
// 원칙: 원본에 있는 장면과 대사만 쓰고, 순서는 원본 시간 순서를 지킨다 (후킹 장면만 예외적으로 먼저 보여준다).
import { keywordHits } from './text';
import type { Analysis, Beat, Narration, Segment, SectionId, Timeline, TimelineItem } from './types';

export const MIN_SPEED = 1.0;
export const MAX_SPEED = 1.2;
export const TRANSITION = 0.25;

/** 이어지는 대사를 하나의 이야기 단위로 묶는다. 대사가 없으면 장면 전환 기준으로 나눈다 */
export function buildBeats(a: Pick<Analysis, 'segments' | 'scenes' | 'duration'>): Beat[] {
  const segs = a.segments;
  const beats: Beat[] = [];
  if (!segs.length) {
    const cuts = [0, ...a.scenes.filter((t) => t > 0.5 && t < a.duration - 0.5), a.duration];
    for (let i = 0; i < cuts.length - 1; i++) {
      let s = cuts[i]; const e = cuts[i + 1];
      while (e - s >= 1.5) {
        const end = Math.min(e, s + 5);
        beats.push({ start: s, end, segments: [], text: '', score: 0, reasons: [] });
        s = end;
      }
    }
    return beats;
  }
  let cur: Segment[] = [];
  const flush = () => {
    if (!cur.length) return;
    beats.push({ start: cur[0].start, end: cur[cur.length - 1].end, segments: cur, text: cur.map((s) => s.text).join(' '), score: 0, reasons: [] });
    cur = [];
  };
  for (const s of segs) {
    const last = cur[cur.length - 1];
    if (last && (s.start - last.end > 0.8 || s.end - cur[0].start > 10)) flush();
    cur.push(s);
  }
  flush();
  // 대사가 잘리지 않도록 앞뒤로 여유를 두되 다른 대사를 침범하지 않는다
  return beats.map((b) => {
    const firstIdx = segs.indexOf(b.segments[0]);
    const lastIdx = segs.indexOf(b.segments[b.segments.length - 1]);
    const prevEnd = firstIdx > 0 ? segs[firstIdx - 1].end : 0;
    const nextStart = lastIdx < segs.length - 1 ? segs[lastIdx + 1].start : a.duration;
    return { ...b, start: Math.max(prevEnd + 0.02, b.start - 0.15, 0), end: Math.min(nextStart - 0.05, b.end + 0.35, a.duration) };
  });
}

function windowStats(loud: number[], start: number, end: number): { mean: number; peak: number } {
  const i0 = Math.max(0, Math.floor(start * 2)), i1 = Math.min(loud.length, Math.ceil(end * 2));
  const xs = loud.slice(i0, i1).filter((x) => x > -80);
  if (!xs.length) return { mean: -90, peak: -90 };
  return { mean: xs.reduce((p, x) => p + x, 0) / xs.length, peak: Math.max(...xs) };
}

function median(xs: number[]): number {
  const s = [...xs].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : -30;
}

/** 갈등·감정·긴장 정도를 점수로. 근거도 함께 남긴다 */
export function scoreRange(a: Pick<Analysis, 'loudness' | 'scenes' | 'duration'>, start: number, end: number, text: string): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  const base = median(a.loudness.filter((x) => x > -80));
  const { mean, peak } = windowStats(a.loudness, start, end);
  let score = 0;
  const dur = Math.max(0.1, end - start);
  if (mean > -80) {
    const e = Math.max(-1, Math.min(2, (mean - base) / 6));
    const p = Math.max(0, Math.min(1.5, (peak - base - 4) / 8));
    score += e + p;
    if (e + p > 0.8) reasons.push('목소리가 커지는 긴장 장면');
  }
  const bang = Math.min(2, (text.match(/!/g) ?? []).length);
  const ask = Math.min(2, (text.match(/\?/g) ?? []).length);
  score += bang * 0.6 + ask * 0.4;
  if (bang) reasons.push('감정이 터지는 대사');
  if (ask) reasons.push('궁금증을 만드는 질문');
  const kw = keywordHits(text);
  score += Math.min(4, kw.length) * 0.35;
  if (kw.length) reasons.push('핵심 단어: ' + kw.slice(0, 4).join(', '));
  const cuts = a.scenes.filter((t) => t > start && t < end).length;
  score += Math.min(0.8, (cuts / dur) * 0.5 * 4);
  if (cuts >= 3) reasons.push('빠른 장면 전환');
  const cps = text.replace(/\s/g, '').length / dur;
  if (cps > 6.5) { score += 0.3; reasons.push('빠르게 몰아치는 대화'); }
  if (dur < 1.2) score -= 0.5;
  // 이야기 후반일수록 사건이 무르익는 경향
  score += 0.25 * (start / Math.max(1, a.duration));
  return { score: Math.round(score * 100) / 100, reasons };
}

export function scoreBeats(a: Analysis, beats: Beat[]): Beat[] {
  return beats.map((b) => ({ ...b, ...scoreRange(a, b.start, b.end, b.text) }));
}

/** 첫 1~3초 후킹: 가장 강렬한 짧은 대사 한 줄 (원본 그대로) */
export function chooseHook(a: Analysis, beats: Beat[]): { start: number; end: number; text: string; reasons: string[] } {
  const cands: Array<{ start: number; end: number; text: string; score: number; reasons: string[] }> = [];
  const segs = a.segments;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const d = s.end - s.start;
    if (d < 0.8 || d > 4.2) continue;
    const prevEnd = i > 0 ? segs[i - 1].end : 0;
    const nextStart = i < segs.length - 1 ? segs[i + 1].start : a.duration;
    const sc = scoreRange(a, s.start, s.end, s.text);
    cands.push({ start: Math.max(prevEnd + 0.02, s.start - 0.1), end: Math.min(nextStart - 0.03, s.end + 0.25), text: s.text, score: sc.score + (d <= 3.2 ? 0.3 : 0), reasons: sc.reasons });
  }
  if (cands.length) {
    cands.sort((x, y) => y.score - x.score);
    return cands[0];
  }
  // 대사가 없으면 가장 강렬한 장면 3초
  const best = [...beats].sort((x, y) => y.score - x.score)[0];
  const s = best ? best.start : Math.max(0, a.duration / 2 - 1.5);
  return { start: s, end: Math.min(a.duration, s + 3), text: '', reasons: ['가장 강렬한 장면'] };
}

/** 길이 예산 안에서 점수가 높은 장면을 고르고 원본 시간 순서로 정렬한다 */
export function selectBeats(beats: Beat[], budgetSrc: number, duration: number): Beat[] {
  if (!beats.length) return [];
  const sorted = [...beats].sort((x, y) => y.score - x.score);
  const picked: Beat[] = [];
  let total = 0;
  for (const b of sorted) {
    const d = b.end - b.start;
    if (total + d > budgetSrc && picked.length) continue;
    picked.push(b); total += d;
  }
  // 사건의 시작이 빠지지 않게: 원본 앞 35% 안의 장면이 하나도 없으면 가장 좋은 것을 넣는다
  if (!picked.some((b) => b.start < duration * 0.35)) {
    const early = sorted.find((b) => b.start < duration * 0.35);
    if (early) {
      picked.push(early); total += early.end - early.start;
      while (total > budgetSrc && picked.length > 2) {
        const top = Math.max(...picked.map((p) => p.score));
        const victim = picked.filter((p) => p !== early && p.score !== top).sort((x, y) => x.score - y.score)[0];
        if (!victim) break;
        picked.splice(picked.indexOf(victim), 1); total -= victim.end - victim.start;
      }
    }
  }
  return picked.sort((x, y) => x.start - y.start);
}

/**
 * 고른 장면들을 이야기 흐름에 따라 구간에 배정 (원본 순서 유지).
 * 핵심 하이라이트 = 후반부에서 가장 강렬한 장면. 그 앞은 사건의 시작 → 갈등 → 긴장감 상승, 그 뒤는 여운.
 */
export function assignSections(picked: Beat[]): SectionId[] {
  const n = picked.length;
  if (!n) return [];
  if (n === 1) return ['climax'];
  let c = Math.floor(n / 2);
  for (let i = c; i < n; i++) if (picked[i].score > picked[c].score) c = i;
  const out: SectionId[] = new Array(n);
  out[c] = 'climax';
  const before = picked.slice(0, c);
  const total = before.reduce((p, b) => p + (b.end - b.start), 0) || 1;
  let acc = 0;
  before.forEach((b, i) => {
    const mid = (acc + (b.end - b.start) / 2) / total;
    acc += b.end - b.start;
    out[i] = mid < 0.34 ? 'setup' : mid < 0.67 ? 'conflict' : 'rising';
  });
  // 앞 장면이 3개 이상이면 핵심 직전은 긴장감 상승
  if (c >= 3) out[c - 1] = 'rising';
  // 첫 장면은 늘 사건의 시작
  if (c >= 1) out[0] = 'setup';
  // 핵심 뒤: 마지막은 여운, 그 사이는 핵심의 연장
  for (let i = c + 1; i < n; i++) out[i] = i === n - 1 ? 'ending' : 'climax';
  return out;
}

/** 원본 [start, end] 안의 대사 */
export function dialogueIn(segs: Segment[], start: number, end: number): Segment[] {
  return segs.filter((s) => s.end > start + 0.05 && s.start < end - 0.05);
}

export interface PlanInput {
  analysis: Analysis;
  hook: { start: number; end: number; text: string; reasons: string[] };
  picked: Beat[];
  sections: SectionId[];
  narration: Partial<Record<SectionId, Narration>>;
  hookText: string;
  target: number;
}

export interface PlanResult { timeline: Timeline; overflow: number }

/**
 * 완성 타임라인. 속도(1.0~1.2)를 계산해 목표 길이에 맞추고, 내레이션 자리에는
 * 장면 직전의 원본 화면(대사 없는 부분)을 쓰고 모자라면 첫 화면을 잠시 멈춰 둔다.
 */
export function buildTimeline(p: PlanInput): PlanResult {
  const { analysis: a, picked, sections } = p;
  const segs = a.segments;
  const notes: string[] = [];
  const firstOf = new Map<SectionId, number>();
  sections.forEach((s, i) => { if (!firstOf.has(s)) firstOf.set(s, i); });

  const narFor = (i: number): Narration | undefined => {
    const sec = sections[i];
    // 여운 내레이션은 마지막 꼬리 조각에만
    return sec !== 'ending' && firstOf.get(sec) === i ? p.narration[sec] : undefined;
  };
  const tail = p.narration.ending;
  const nItems = 1 + picked.length + (tail ? 1 : 0);
  const build = (speed: number) => layout(speed);
  // 목표 길이를 넘지 않는 가장 느린(원본에 가까운) 속도
  let speed = MIN_SPEED;
  if (build(MIN_SPEED).t > p.target + 0.05) {
    let lo = MIN_SPEED, hi = MAX_SPEED;
    for (let k = 0; k < 24; k++) { const mid = (lo + hi) / 2; if (build(mid).t > p.target + 0.05) lo = mid; else hi = mid; }
    speed = Math.ceil(hi * 1000) / 1000;
  }
  const res = build(speed);
  const overflow = Math.max(0, res.t - (p.target + 0.3));
  const { items, t } = res;
  if (nItems !== items.length) notes.push('구성 조각 수가 예상과 다릅니다');
  if (t < p.target - 1.5) notes.push(`원본에서 쓸 수 있는 장면이 부족해 완성 길이가 ${t.toFixed(1)}초입니다 (목표 ${p.target}초).`);
  return { timeline: { duration: t, speed, hookText: p.hookText, items, notes }, overflow };

  function layout(speed: number): { items: TimelineItem[]; t: number } {
  const items: TimelineItem[] = [];
  let t = 0;
  const push = (it: Omit<TimelineItem, 'index' | 'outStart' | 'outDuration'>) => {
    const outDuration = it.freeze + (it.srcEnd - it.srcStart) / it.speed;
    const outStart = items.length ? t - it.transitionIn : 0;
    items.push({ ...it, index: items.length, outStart, outDuration });
    t = outStart + outDuration;
  };

  push({ section: 'hook', srcStart: p.hook.start, srcEnd: p.hook.end, speed, freeze: 0, transitionIn: 0, zoom: false, flashForward: true,
    dialogue: dialogueIn(segs, p.hook.start, p.hook.end), reasons: ['후킹: ' + (p.hook.reasons.join(', ') || '가장 강렬한 대사')] });

  let prevSrcEnd = 0;
  const topScore = Math.max(...picked.map((b) => b.score));
  picked.forEach((b, i) => {
    const nar = narFor(i);
    const trans = i === 0 || sections[i] !== sections[i - 1] ? TRANSITION : 0;
    let srcStart = b.start;
    let freeze = 0;
    if (nar) {
      // 내레이션 자리: 장면 직전 화면. 다른 대사나 앞 장면과 겹치지 않게
      const need = (nar.duration + 0.3 + trans) * speed;
      let lo = Math.max(0, prevSrcEnd, b.start - need);
      for (const s of segs) if (s.end > lo && s.start < b.start - 0.05 && s.end <= b.start) lo = Math.max(lo, s.end + 0.05);
      lo = Math.min(lo, b.start);
      srcStart = lo;
      freeze = Math.max(0, need - (b.start - lo)) / speed;
    }
    push({ section: sections[i], srcStart, srcEnd: b.end, speed, freeze, transitionIn: trans, narration: nar,
      zoom: b.score === topScore && sections[i] === 'climax', flashForward: false,
      dialogue: dialogueIn(segs, b.start, b.end), reasons: b.reasons.length ? b.reasons : ['이야기 연결'] });
    prevSrcEnd = b.end;
  });

  if (tail) {
    // 여운: 마지막 장면 바로 뒤 화면 + 마무리 내레이션 (뒤 대사는 넣지 않는다)
    const last = picked[picked.length - 1];
    const from = last ? last.end : p.hook.end;
    const nextSpeech = segs.find((s) => s.start >= from - 0.01)?.start ?? a.duration;
    const remaining = p.target - t + TRANSITION;
    const want = Math.min(tail.duration + 3, Math.max(tail.duration + 0.6, remaining));
    const avail = Math.max(0, Math.min(a.duration, nextSpeech - 0.05) - from);
    // 뒤에 쓸 화면이 거의 없으면 마지막 장면의 끝 화면을 멈춰 둔다
    const srcSpan = avail >= 1 ? Math.min(avail, want * speed) : 0.05;
    const tailStart = avail >= 1 ? from : Math.max(0, from - 0.08);
    push({ section: 'ending', srcStart: tailStart, srcEnd: tailStart + srcSpan, speed, freeze: Math.max(0, want - srcSpan / speed), transitionIn: TRANSITION,
      narration: tail, zoom: false, flashForward: false, dialogue: [], reasons: ['여운과 마무리'] });
  }
  return { items, t };
  }
}

/** 사용자가 편집 화면에서 정한 구성 (edit_plan.json) */
export interface EditPlan {
  hook: { start: number; end: number };
  scenes: Array<{ start: number; end: number; section?: SectionId }>;
}

const EDIT_SECTIONS: SectionId[] = ['setup', 'conflict', 'rising', 'climax', 'ending'];

/** 편집 구성 검사·정리 → 엔진 입력(후킹, 고른 장면, 구간). 잘못된 값은 이유와 함께 거부 */
export function applyEditPlan(a: Analysis, plan: EditPlan): { hook: { start: number; end: number; text: string; reasons: string[] }; picked: Beat[]; sections: SectionId[]; notes: string[] } {
  const notes: string[] = [];
  const clampR = (s: number, e: number, what: string) => {
    if (!Number.isFinite(s) || !Number.isFinite(e)) throw new Error(`${what}: 시작·끝 시각이 숫자가 아닙니다`);
    const st = Math.max(0, Math.min(a.duration, s)), en = Math.max(0, Math.min(a.duration, e));
    if (st !== s || en !== e) notes.push(`${what}: 원본 길이를 벗어난 부분을 잘라냈습니다`);
    if (en - st < 0.3) throw new Error(`${what}: 길이가 너무 짧습니다 (0.3초 이상)`);
    return [st, en] as const;
  };
  if (!plan?.hook || !Array.isArray(plan.scenes)) throw new Error('편집 구성 파일 형식이 올바르지 않습니다 (hook, scenes 필요)');
  if (!plan.scenes.length) throw new Error('장면이 하나 이상 있어야 합니다');
  if (plan.scenes.length > 40) throw new Error('장면은 40개까지 넣을 수 있습니다');
  const [hs, he] = clampR(plan.hook.start, plan.hook.end, '후킹 장면');
  if (he - hs > 8) notes.push('후킹 장면이 8초보다 깁니다. 첫 화면은 짧을수록 효과적입니다');
  const hookSegs = dialogueIn(a.segments, hs, he);
  const hook = { start: hs, end: he, text: hookSegs.map((s) => s.text).join(' '), reasons: ['사용자 지정'] };
  const picked: Beat[] = plan.scenes.map((sc, i) => {
    const [s, e] = clampR(sc.start, sc.end, `장면 ${i + 1}`);
    const segs = dialogueIn(a.segments, s, e);
    const text = segs.map((x) => x.text).join(' ');
    const r = scoreRange(a, s, e, text);
    return { start: s, end: e, segments: segs, text, score: r.score, reasons: ['사용자 지정', ...r.reasons] };
  });
  const auto = assignSections([...picked]);
  const sections = plan.scenes.map((sc, i) => (sc.section && EDIT_SECTIONS.includes(sc.section) ? sc.section : auto[i]));
  return { hook, picked, sections, notes };
}

export function toEditPlan(hook: { start: number; end: number }, picked: Beat[], sections: SectionId[]): EditPlan & { texts: string[] } {
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return { hook: { start: r(hook.start), end: r(hook.end) }, scenes: picked.map((b, i) => ({ start: r(b.start), end: r(b.end), section: sections[i] })), texts: picked.map((b) => b.text) };
}

/** 앞 편에서 이미 쓴 구간과 많이 겹치는지 (구간 길이의 30% 넘게 겹치면 제외) */
export function overlapsUsed(used: Array<[number, number]>, s: number, e: number): boolean {
  const d = Math.max(0.01, e - s);
  return used.some(([x, y]) => Math.min(e, y) - Math.max(s, x) > 0.3 * d);
}

/** 편집 구성(edit_plan.json)들 → 이미 쓴 원본 구간 목록 */
export function usedRanges(plans: EditPlan[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const p of plans) {
    if (p?.hook) out.push([p.hook.start, p.hook.end]);
    for (const s of p?.scenes ?? []) out.push([s.start, s.end]);
  }
  return out;
}
