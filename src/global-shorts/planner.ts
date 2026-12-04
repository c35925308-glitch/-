// 편집 계획: 영상 분석 결과에 맞춰 스타일·속도·핵심 장면·후킹·인물 중심 화면을 정한다
import type { ContentAnalysis, CropKey, EditPlan, EditStyle, Moment, Mood, PlanClip, ShortsSettings, SourceAnalysis, Track, Utterance } from './types';
import { faceAt } from './vision';

export function decideStyle(mood: Mood, wps: number, fixedSpeed: 'auto' | number): EditStyle {
  // 말이 느릴수록 조금 빠르게 (1.0~1.2배). 감동 영상은 원래 속도를 지킨다
  const bySpeech = wps <= 0 ? 1.0 : wps < 1.8 ? 1.2 : wps < 2.2 ? 1.15 : wps < 2.6 ? 1.1 : wps < 3.0 ? 1.05 : 1.0;
  const base: Record<Mood, Omit<EditStyle, 'speed' | 'mood'> & { speedCap: number }> = {
    funny: { baseZoom: 1.0, punchZoom: 1.25, fadeInOut: false, accent: 'punch-zoom', maxGap: 0.35, speedCap: 1.15, description: '웃긴 영상: 빠른 호흡, 웃음 포인트에서 순간 확대, 쉬는 구간 짧게' },
    touching: { baseZoom: 1.0, punchZoom: 1.1, fadeInOut: true, accent: 'slow-push', maxGap: 0.8, speedCap: 1.0, description: '감동 영상: 원래 속도, 여유 있는 호흡, 감정이 큰 장면만 살짝 확대, 부드러운 시작과 끝' },
    twist: { baseZoom: 1.0, punchZoom: 1.2, fadeInOut: false, accent: 'punch-zoom', maxGap: 0.45, speedCap: 1.1, description: '반전 영상: 긴장감 있게 짧은 호흡, 반전 순간 확대, 반전 직후 잠깐 멈춤' },
    informative: { baseZoom: 1.0, punchZoom: 1.12, fadeInOut: false, accent: 'hold', maxGap: 0.3, speedCap: 1.2, description: '대화·정보 영상: 쉬는 구간을 줄이고 말 속도를 살짝 올려 핵심만 전달' },
    calm: { baseZoom: 1.0, punchZoom: 1.08, fadeInOut: true, accent: 'none', maxGap: 0.6, speedCap: 1.05, description: '잔잔한 영상: 원래 흐름 유지, 효과 최소화' },
  };
  const b = base[mood];
  const speed = fixedSpeed === 'auto' ? Math.min(b.speedCap, bySpeech) : Math.min(1.2, Math.max(1.0, fixedSpeed));
  const { speedCap: _c, ...rest } = b;
  return { mood, speed: Math.round(speed * 100) / 100, ...rest };
}

const KIND_WEIGHT: Record<Mood, Partial<Record<Moment['kind'], number>>> = {
  funny: { funny: 1.0, highlight: 0.5, hook: 0.8, twist: 0.5, touching: 0.2 },
  touching: { touching: 1.0, highlight: 0.4, hook: 0.7, funny: 0.3, twist: 0.3 },
  twist: { twist: 1.0, hook: 0.8, highlight: 0.5, funny: 0.4, touching: 0.3 },
  informative: { hook: 0.8, highlight: 0.6, funny: 0.5, twist: 0.5, touching: 0.5 },
  calm: { hook: 0.6, highlight: 0.5, touching: 0.5, funny: 0.5, twist: 0.5 },
};

export function scoreUtterance(u: Utterance, moments: Moment[], mood: Mood): number {
  let s = 0.2;
  for (const m of moments) if (m.source === u.source && m.start < u.end && m.end > u.start) s += m.score * (KIND_WEIGHT[mood][m.kind] ?? 0.3);
  if (u.speaker?.trackId != null) s += 0.05;
  if (u.translationOk === false) s -= 0.15;
  // 너무 짧은 한두 단어 대사는 그 자체로는 약하다
  if (u.words.length <= 2) s -= 0.05;
  return s;
}

interface Chunk { source: number; utts: Utterance[]; scores: number[]; score: number; start: number; end: number }

function buildChunks(sources: SourceAnalysis[], scoreOf: (u: Utterance) => number, maxLen = 22): Chunk[] {
  const chunks: Chunk[] = [];
  for (const s of sources) {
    let cur: Utterance[] = [];
    const flush = () => {
      if (!cur.length) return;
      const scores = cur.map(scoreOf);
      chunks.push({ source: s.index, utts: cur, scores, score: Math.max(...scores) * 0.6 + (scores.reduce((a, b) => a + b, 0) / scores.length) * 0.4, start: cur[0].start, end: cur[cur.length - 1].end });
      cur = [];
    };
    for (const u of s.utterances) {
      if (cur.length && (u.start - cur[cur.length - 1].end > 1.5 || u.end - cur[0].start > maxLen)) flush();
      cur.push(u);
    }
    flush();
  }
  return chunks;
}

export function autoTargetDuration(mood: Mood, available: number): number {
  const want: Record<Mood, number> = { funny: 30, twist: 40, touching: 55, informative: 45, calm: 35 };
  return Math.round(Math.max(15, Math.min(90, Math.min(want[mood], available || want[mood]))));
}

/** 출력 9:16 비율에 맞는 원본 자르기 창. 인물 얼굴이 위쪽 38% 지점에 오도록 */
export function cropFor(srcW: number, srcH: number, outAspect: number, zoom: number, face: { x: number; y: number; w: number; h: number } | null): { x: number; y: number; w: number; h: number } {
  let h: number; let w: number;
  if (srcW / srcH > outAspect) { h = srcH / zoom; w = h * outAspect; } else { w = srcW / zoom; h = w / outAspect; }
  w = Math.min(w, srcW); h = Math.min(h, srcH);
  const cx = face ? face.x + face.w / 2 : srcW / 2;
  const cy = face ? face.y + face.h / 2 : srcH / 2;
  let x = cx - w / 2; let y = face ? cy - h * 0.38 : cy - h / 2;
  x = Math.max(0, Math.min(srcW - w, x)); y = Math.max(0, Math.min(srcH - h, y));
  return { x, y, w, h };
}

/** 작은 얼굴(전신 촬영)은 인물 중심으로 확대: 얼굴 높이가 화면의 13% 정도가 되도록(머리~허리, 손동작이 보이는 정도), 최대 1.6배 */
export function adaptiveZoom(srcW: number, srcH: number, outAspect: number, faceH: number | null): number {
  if (!faceH) return 1;
  const fullH = srcW / srcH > outAspect ? srcH : srcW / outAspect;
  const frac = faceH / fullH;
  return Math.max(1, Math.min(1.6, 0.13 / Math.max(frac, 1e-3)));
}

function smooth(vals: number[], k = 2): number[] {
  return vals.map((_, i) => { let s = 0; let n = 0; for (let j = Math.max(0, i - k); j <= Math.min(vals.length - 1, i + k); j++) { s += vals[j]; n++; } return s / n; });
}

export function computeCrop(src: SourceAnalysis, clip: Pick<PlanClip, 'start' | 'end' | 'zoom' | 'focusTrack'>, outAspect: number): { keys: CropKey[]; layout: PlanClip['layout'] } {
  const { width: W, height: H } = src.probe;
  const tr: Track | undefined = clip.focusTrack != null ? src.tracks.find((x) => x.id === clip.focusTrack) : undefined;
  const srcAspect = W / H;
  if (!tr) {
    // 얼굴이 없으면: 가로 영상은 전체를 보여 주고 위아래를 흐린 배경으로 채운다 (중요한 행동이 잘리지 않게)
    if (srcAspect > outAspect * 1.3) return { keys: [{ t: clip.start, x: 0, y: 0, w: W, h: H }], layout: 'fit-blur' };
    return { keys: [{ t: clip.start, ...cropFor(W, H, outAspect, clip.zoom, null) }], layout: 'crop' };
  }
  const ts: number[] = [];
  for (let t = clip.start; t < clip.end; t += 0.5) ts.push(t);
  ts.push(clip.end);
  const faces = ts.map((t) => faceAt(tr, t, 1.0));
  const known = faces.filter((f): f is NonNullable<typeof f> => !!f);
  if (!known.length) return computeCrop(src, { ...clip, focusTrack: null }, outAspect);
  const avgH = known.reduce((a, f) => a + f.h, 0) / known.length;
  const zoom = clip.zoom * adaptiveZoom(W, H, outAspect, avgH);
  // 보이지 않는 순간은 가장 가까운 위치로 채운 뒤, 화면이 흔들리지 않게 부드럽게
  let last = known[0];
  const filled = faces.map((f) => (f ? (last = f) : last));
  const cxs = smooth(filled.map((f) => f.x + f.w / 2));
  const cys = smooth(filled.map((f) => f.y + f.h / 2));
  const keys: CropKey[] = ts.map((t, i) => ({ t, ...cropFor(W, H, outAspect, zoom, { x: cxs[i] - avgH / 2, y: cys[i] - avgH / 2, w: avgH, h: avgH }) }));
  // 움직임이 작으면 고정 (불필요한 흔들림 방지)
  const spread = Math.max(...keys.map((k) => k.x)) - Math.min(...keys.map((k) => k.x)) + Math.max(...keys.map((k) => k.y)) - Math.min(...keys.map((k) => k.y));
  if (spread < keys[0].w * 0.06) {
    const mx = keys.reduce((a, k) => a + k.x, 0) / keys.length; const my = keys.reduce((a, k) => a + k.y, 0) / keys.length;
    return { keys: [{ t: clip.start, x: mx, y: my, w: keys[0].w, h: keys[0].h }], layout: 'crop' };
  }
  return { keys, layout: 'crop' };
}

/** 대사 사이 앞뒤 여유: 다른(선택되지 않은) 대사의 소리가 섞이지 않게 */
function padded(u: Utterance, all: Utterance[], before = 0.15, after = 0.3): [number, number] {
  const i = all.indexOf(u);
  const prevEnd = i > 0 ? all[i - 1].end : -Infinity; const nextStart = i < all.length - 1 ? all[i + 1].start : Infinity;
  return [Math.max(0, u.start - before, Math.min(u.start, prevEnd + 0.05)), Math.min(u.end + after, Math.max(u.end, nextStart - 0.05))];
}

export function buildPlan(sources: SourceAnalysis[], content: ContentAnalysis, settings: ShortsSettings): EditPlan {
  const notes: string[] = [];
  const allUtts = sources.flatMap((s) => s.utterances);
  const totalWords = allUtts.reduce((a, u) => a + u.words.length, 0);
  const talk = allUtts.reduce((a, u) => a + (u.end - u.start), 0);
  const wps = talk > 0 ? totalWords / talk : 0;
  const style = decideStyle(content.mood, wps, settings.speed);
  notes.push(`분위기: ${content.mood} → ${style.description}`, `말 속도 ${wps.toFixed(2)}단어/초 → 재생 속도 ${style.speed}배`);
  const outAspect = settings.width / settings.height;
  const scoreOf = (u: Utterance) => scoreUtterance(u, content.moments, content.mood);
  const chunks = buildChunks(sources, scoreOf);
  const available = chunks.reduce((a, c) => a + (c.end - c.start), 0) / style.speed;
  const target = settings.length === 'auto' ? autoTargetDuration(content.mood, available) : Math.max(15, Math.min(90, settings.length));

  const clips: PlanClip[] = [];
  const mk = (source: number, start: number, end: number, role: PlanClip['role'], focusTrack: number | null, zoom: number): PlanClip => {
    const s = sources[source];
    const c = { source, start: Math.max(0, start), end: Math.min(s.probe.duration, end), speed: style.speed, zoom, role, focusTrack, outStart: 0, outEnd: 0, crop: [] as CropKey[], layout: 'crop' as PlanClip['layout'] };
    const cr = computeCrop(s, c, outAspect);
    c.crop = cr.keys; c.layout = cr.layout;
    return c;
  };
  const focusOf = (src: SourceAnalysis, utts: Utterance[]): number | null => {
    const count = new Map<number, number>();
    for (const u of utts) if (u.speaker?.trackId != null) count.set(u.speaker.trackId, (count.get(u.speaker.trackId) ?? 0) + (u.end - u.start));
    if (count.size) return [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
    // 화자를 모르면: 그 시간에 보이는 사람이 한 명이면 그 사람, 여러 명이면 한 사람만 잘라 보여 주지 않는다(전체 화면)
    const t0 = utts[0]?.start ?? 0; const t1 = utts[utts.length - 1]?.end ?? t0 + 1;
    const vis = src.tracks.map((tr) => ({ id: tr.id, n: tr.points.filter((p) => p.t >= t0 && p.t <= t1).length })).filter((x) => x.n >= (t1 - t0) * 10 * 0.3);
    if (vis.length === 1) return vis[0].id;
    if (vis.length > 1) return null;
    let best: number | null = null; let bestN = 0;
    for (const tr of src.tracks) { const n = tr.points.filter((p) => p.t >= t0 && p.t <= t1).length; if (n > bestN) { bestN = n; best = tr.id; } }
    return best;
  };

  // 1) 첫 1~3초 후킹: 분위기에 맞는 가장 강한 짧은 대사 (반전 영상은 반전 자체를 미리 보여 주지 않고 궁금증을 남기는 대사)
  const hookKinds: Moment['kind'][] = content.mood === 'twist' ? ['hook', 'highlight'] : ['hook', content.mood === 'funny' ? 'funny' : content.mood === 'touching' ? 'touching' : 'highlight', 'highlight', 'funny', 'twist'];
  let hook: Utterance | null = null;
  const shortUtts = allUtts.filter((u) => (u.end - u.start) / style.speed <= 3.2 && (u.end - u.start) >= 0.8 && u.translationOk !== false && u.words.length >= 3);
  for (const k of hookKinds) {
    const cand = shortUtts.filter((u) => content.moments.some((m) => m.kind === k && m.source === u.source && m.start < u.end && m.end > u.start));
    if (cand.length) { hook = cand.sort((a, b) => scoreOf(b) - scoreOf(a))[0]; break; }
  }
  if (!hook && shortUtts.length) hook = [...shortUtts].sort((a, b) => scoreOf(b) - scoreOf(a))[0];

  // 2) 핵심 덩어리 고르기 (점수 순) → 원래 순서대로 배치해 대화 흐름 유지
  const hookDur = hook ? (hook.end - hook.start + 0.35) / style.speed : 0;
  let budget = target - hookDur;
  const chosen = new Set<Chunk>();
  const ranked = [...chunks].sort((a, b) => b.score - a.score);
  const trimmed = new Map<Chunk, Utterance[]>();
  for (const c of ranked) {
    if (budget <= 1.5) break;
    const dur = (c.end - c.start) / style.speed;
    if (dur <= budget + 2) { chosen.add(c); trimmed.set(c, c.utts); budget -= dur; continue; }
    // 덩어리가 길면 가장 좋은 문장을 중심으로 앞뒤를 이어 붙여 남은 길이에 맞춘다 (문장 중간은 자르지 않음)
    const bi = c.scores.indexOf(Math.max(...c.scores));
    let lo = bi; let hi = bi;
    const len = () => (c.utts[hi].end - c.utts[lo].start) / style.speed;
    if (len() > budget + 2) continue;
    for (;;) {
      const canL = lo > 0 && (c.utts[hi].end - c.utts[lo - 1].start) / style.speed <= budget + 1;
      const canR = hi < c.utts.length - 1 && (c.utts[hi + 1].end - c.utts[lo].start) / style.speed <= budget + 1;
      if (!canL && !canR) break;
      if (canR && (!canL || c.scores[hi + 1] >= c.scores[lo - 1])) hi++; else lo--;
    }
    chosen.add(c); trimmed.set(c, c.utts.slice(lo, hi + 1)); budget -= len();
  }
  const ordered = chunks.filter((c) => chosen.has(c));
  if (!ordered.length && !hook) {
    // 대사가 없는 영상: 움직임/소리가 큰 순간 위주로 자른다
    notes.push('인식된 대사가 없어 움직임과 소리가 큰 장면으로 구성했습니다');
    const s = sources[0];
    const ms = content.moments.filter((m) => m.source === 0).sort((a, b) => b.score - a.score);
    let left = target;
    const picks: Array<[number, number]> = [];
    for (const m of ms) { if (left <= 1) break; const a = Math.max(0, m.start - 1); const b = Math.min(s.probe.duration, Math.max(m.end + 1, a + 3)); if (picks.some(([x, y]) => a < y && b > x)) continue; picks.push([a, b]); left -= (b - a) / style.speed; }
    if (!picks.length) picks.push([0, Math.min(s.probe.duration, target * style.speed)]);
    picks.sort((a, b) => a[0] - b[0]);
    for (const [a, b] of picks) clips.push(mk(0, a, b, 'core', focusOf(s, []), style.baseZoom));
  }

  if (hook) {
    const s = sources[hook.source];
    const [a, b] = padded(hook, s.utterances, 0.1, 0.25);
    clips.push(mk(hook.source, a, b, 'hook', focusOf(s, [hook]), Math.max(style.baseZoom, style.punchZoom * 0.96)));
    notes.push(`후킹(첫 ${((b - a) / style.speed).toFixed(1)}초): "${hook.ko ?? hook.text}"`);
  }
  // 반전/웃음 포인트 (payoff) 표시
  const payoffKinds: Moment['kind'][] = content.mood === 'twist' ? ['twist'] : content.mood === 'funny' ? ['funny'] : content.mood === 'touching' ? ['touching'] : ['highlight', 'hook'];
  const isPayoff = (u: Utterance) => content.moments.some((m) => payoffKinds.includes(m.kind) && m.source === u.source && m.start < u.end && m.end > u.start && m.score >= 0.5);
  ordered.forEach((c, ci) => {
    const s = sources[c.source];
    const utts = trimmed.get(c) ?? c.utts;
    // 쉬는 구간(maxGap 초과)을 잘라 낸 연속 조각
    let groupStart = utts[0]; let prev = utts[0]; let group: Utterance[] = [utts[0]];
    const emit = () => {
      const [a] = padded(groupStart, s.utterances);
      const [, b] = padded(prev, s.utterances, 0.15, ci === ordered.length - 1 && prev === utts[utts.length - 1] ? 0.6 : 0.3);
      const pay = group.some(isPayoff) && style.accent !== 'none';
      const role: PlanClip['role'] = ci === ordered.length - 1 && prev === utts[utts.length - 1] ? 'ending' : pay ? 'payoff' : ci === 0 ? 'setup' : 'core';
      clips.push(mk(c.source, a, b, role, focusOf(s, group), pay ? style.punchZoom : style.baseZoom));
    };
    const who = (u: Utterance) => (u.speaker?.trackId != null ? 'p' + u.speaker.trackId : s.tracks.length > 1 ? 'unknown' : 'p');
    for (const u of utts.slice(1)) {
      // 쉬는 구간이 길거나, 말하는 사람이 바뀌면 조각을 나눈다 (말하는 사람에게 화면을 맞추기 위해)
      if (u.start - prev.end > style.maxGap || who(u) !== who(prev)) { emit(); groupStart = u; group = []; }
      group.push(u); prev = u;
    }
    emit();
  });
  // 겹치는 조각(같은 원본) 정리
  for (let i = 1; i < clips.length; i++) {
    const p = clips[i - 1]; const c = clips[i];
    if (p.role !== 'hook' && p.source === c.source && c.start < p.end) c.start = p.end;
  }
  const valid = clips.filter((c) => c.end - c.start >= 0.3);
  let t = 0;
  for (const c of valid) { c.outStart = t; t += (c.end - c.start) / c.speed; c.outEnd = t; }
  const hookTitle = hook?.ko && hook.translationOk ? hook.ko : content.keywords[0] ?? '';
  return { clips: valid, duration: t, targetDuration: target, style, hookTitle, notes };
}

/** 원본 시각 → 출력 시각 (그 원본 구간이 포함된 첫 조각 기준, 후킹 조각은 제외 옵션) */
export function srcToOut(plan: EditPlan, source: number, t: number, includeHook = true): number | null {
  for (const c of plan.clips) {
    if (!includeHook && c.role === 'hook') continue;
    if (c.source === source && t >= c.start - 1e-6 && t <= c.end + 1e-6) return c.outStart + (t - c.start) / c.speed;
  }
  return null;
}
