// 실제 대사 투명 말풍선 배치: 화자 방향 꼬리, 얼굴·행동 가리지 않기, 인물 움직임 따라가기
import type { BubbleCue, BubbleFrame, Box, EditPlan, PlanClip, ShortsSettings, SourceAnalysis, Utterance } from './types';
import { facesAt, mouthOf } from './vision';
import { overlapArea } from './vision';

/** 원본 좌표 → 출력 좌표 변환 (조각의 자르기 창을 시간에 맞춰 보간) */
export function makeTransform(clip: PlanClip, src: SourceAnalysis, W: number, H: number) {
  const keyAt = (t: number) => {
    const ks = clip.crop;
    if (ks.length === 1 || t <= ks[0].t) return ks[0];
    for (let i = 1; i < ks.length; i++) if (t <= ks[i].t) {
      const a = ks[i - 1]; const b = ks[i]; const k = (t - a.t) / Math.max(1e-6, b.t - a.t);
      return { t, x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, w: a.w + (b.w - a.w) * k, h: a.h + (b.h - a.h) * k };
    }
    return ks[ks.length - 1];
  };
  if (clip.layout === 'fit-blur') {
    const s = W / src.probe.width; const oy = (H - src.probe.height * s) / 2;
    return { pt: (x: number, y: number, _t: number) => ({ x: x * s, y: y * s + oy }), scaleAt: (_t: number) => s, keyAt };
  }
  return {
    pt: (x: number, y: number, t: number) => { const k = keyAt(t); return { x: ((x - k.x) / k.w) * W, y: ((y - k.y) / k.h) * H }; },
    scaleAt: (t: number) => W / keyAt(t).w,
    keyAt,
  };
}

/** 글자 폭 추정 (한글은 글자 크기와 거의 같고, 영문·숫자는 약 절반) */
export function textWidth(s: string, fs: number): number {
  let w = 0;
  for (const ch of s) {
    if (/[가-힣㄰-㆏一-鿿]/.test(ch)) w += fs * 0.98;
    else if (ch === ' ') w += fs * 0.3;
    else if (/[.,!?'"·:;]/.test(ch)) w += fs * 0.32;
    else if (/[A-Z0-9MW]/.test(ch)) w += fs * 0.64;
    else w += fs * 0.54;
  }
  return w;
}

/** 띄어쓰기 기준 줄바꿈: 줄 수를 최소로, 그 안에서 가장 긴 줄이 가장 짧아지도록 (줄 길이가 고르게) */
export function wrapText(s: string, fs: number, maxW: number, maxLines = 2): string[] | null {
  const words = s.split(/\s+/).filter(Boolean);
  if (textWidth(s, fs) <= maxW || words.length < 2) return textWidth(s, fs) <= maxW ? [s] : null;
  let best: string[] | null = null; let bestW = Infinity;
  const rec = (from: number, linesLeft: number, acc: string[]) => {
    if (linesLeft === 1) {
      const line = words.slice(from).join(' ');
      const all = [...acc, line];
      const m = Math.max(...all.map((l) => textWidth(l, fs)));
      if (m <= maxW && m < bestW) { bestW = m; best = all; }
      return;
    }
    for (let k = from + 1; k <= words.length - linesLeft + 1; k++) {
      const line = words.slice(from, k).join(' ');
      if (textWidth(line, fs) > maxW) break;
      rec(k, linesLeft - 1, [...acc, line]);
    }
  };
  for (let n = 2; n <= maxLines && !best; n++) if (words.length >= n) rec(0, n, []);
  return best;
}

export interface LayoutOptions { fontSize?: number; subtitleFontSize?: number; /** 이 시각까지 이 영역(후킹 제목)을 피한다 */ reserve?: { until: number; box: Box } }

interface Rect extends Box {}
const inflate = (b: Box, k: number): Rect => ({ x: b.x - b.w * k, y: b.y - b.h * k, w: b.w * (1 + 2 * k), h: b.h * (1 + 2 * k) });

export function safeArea(W: number, H: number) {
  return {
    rect: { x: 36, y: Math.round(H * 0.07), w: W - 72, h: Math.round(H * 0.78) - Math.round(H * 0.07) },
    /** 쇼츠 화면 오른쪽 아래 버튼(좋아요·댓글·공유) 자리 */
    buttons: { x: W - 160, y: Math.round(H * 0.45), w: 160, h: Math.round(H * 0.55) },
  };
}

function clampInto(r: Rect, area: Rect): Rect {
  return { ...r, x: Math.max(area.x, Math.min(area.x + area.w - r.w, r.x)), y: Math.max(area.y, Math.min(area.y + area.h - r.h, r.y)) };
}

function tailFor(box: Rect, mouth: { x: number; y: number }, face: Box): BubbleFrame['tail'] {
  const cx = box.x + box.w / 2; const cy = box.y + box.h / 2;
  const dx = mouth.x - cx; const dy = mouth.y - cy;
  // 입이 어느 쪽에 있는지: 상자 비율을 고려한 방향
  let side: 'top' | 'bottom' | 'left' | 'right';
  if (Math.abs(dy) / box.h >= Math.abs(dx) / box.w) side = dy > 0 ? 'bottom' : 'top'; else side = dx > 0 ? 'right' : 'left';
  const r = Math.min(28, box.h / 3);
  const half = 18;
  let base: { x: number; y: number }; let at: number;
  if (side === 'bottom' || side === 'top') {
    at = Math.max(box.x + r + half, Math.min(box.x + box.w - r - half, mouth.x));
    base = { x: at, y: side === 'bottom' ? box.y + box.h : box.y };
  } else {
    at = Math.max(box.y + r + half, Math.min(box.y + box.h - r - half, mouth.y));
    base = { x: side === 'right' ? box.x + box.w : box.x, y: at };
  }
  const vx = mouth.x - base.x; const vy = mouth.y - base.y;
  const dist = Math.hypot(vx, vy);
  if (dist < 8) return null;
  // 꼬리 끝은 얼굴에 닿지 않게: 입 방향으로 최대 70px, 얼굴 상자(살짝 넓힌 것) 밖에서 멈춤
  let len = Math.min(70, dist * 0.6);
  const fb = inflate(face, 0.04);
  const inside = (p: { x: number; y: number }) => p.x > fb.x && p.x < fb.x + fb.w && p.y > fb.y && p.y < fb.y + fb.h;
  let tip = { x: base.x + (vx / dist) * len, y: base.y + (vy / dist) * len };
  while (inside(tip) && len > 14) { len -= 6; tip = { x: base.x + (vx / dist) * len, y: base.y + (vy / dist) * len }; }
  return { side, at, tip };
}

interface PlaceCtx { W: number; H: number; prev: Rect | null }

/** 화자 얼굴 기준 말풍선 위치 후보 중 가장 좋은 것 */
export function placeBubble(size: { w: number; h: number }, speaker: Box, mouth: { x: number; y: number }, faces: Box[], ctx: PlaceCtx): { box: Rect; score: number } {
  const { W, H } = ctx; const sa = safeArea(W, H);
  const gap = Math.max(24, speaker.h * 0.12) + 40; // 꼬리가 들어갈 자리
  const { w: bw, h: bh } = size;
  const fcx = speaker.x + speaker.w / 2;
  const cands: Array<[Rect, number]> = [
    [{ x: fcx - bw / 2, y: speaker.y - gap - bh, w: bw, h: bh }, 0], // 머리 위
    [{ x: speaker.x - bw - gap * 0.6, y: speaker.y - bh * 0.7, w: bw, h: bh }, 0.08], // 왼쪽 위
    [{ x: speaker.x + speaker.w + gap * 0.6, y: speaker.y - bh * 0.7, w: bw, h: bh }, 0.08], // 오른쪽 위
    [{ x: speaker.x - bw - gap * 0.6, y: mouth.y - bh / 2, w: bw, h: bh }, 0.12], // 왼쪽
    [{ x: speaker.x + speaker.w + gap * 0.6, y: mouth.y - bh / 2, w: bw, h: bh }, 0.12], // 오른쪽
    [{ x: fcx - bw / 2, y: speaker.y + speaker.h + gap * 0.8, w: bw, h: bh }, 0.35], // 아래 (몸 앞을 가릴 수 있어 마지막)
  ];
  const faceObs = faces.map((f) => inflate(f, 0.18));
  // 얼굴 아래 몸(손동작이 많은 곳)도 되도록 가리지 않는다
  const bodies = faces.filter((f) => f.w < W * 0.6).map((f) => ({ x: f.x - f.w * 0.9, y: f.y + f.h, w: f.w * 2.8, h: f.h * 3.2 }));
  let best: { box: Rect; score: number } | null = null;
  for (const [raw, pref] of cands) {
    const box = clampInto(raw, sa.rect);
    let score = pref;
    for (const f of faceObs) score += (overlapArea(box, f) / (box.w * box.h)) * 6;
    // 실제 얼굴과 조금이라도 겹치면 거의 쓰지 않는다
    for (const f of faces) if (overlapArea(box, f) > 0) score += 10 + overlapArea(box, f) / (f.w * f.h);
    for (const f of bodies) score += (overlapArea(box, f) / (box.w * box.h)) * 0.6;
    score += (overlapArea(box, sa.buttons) / (box.w * box.h)) * 2;
    const bc = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
    score += (Math.hypot(bc.x - mouth.x, bc.y - mouth.y) / Math.hypot(W, H)) * 1.2;
    // 상자를 화면 안으로 옮기느라 원래 자리에서 많이 벗어나면 감점
    score += (Math.hypot(box.x - raw.x, box.y - raw.y) / W) * 0.6;
    if (ctx.prev) score += (Math.hypot(box.x - ctx.prev.x, box.y - ctx.prev.y) / W) * 0.25;
    if (!best || score < best.score) best = { box, score };
  }
  return best!;
}

/** 일반 투명 자막 위치: 아래쪽(쇼츠 UI 위), 얼굴과 겹치면 다른 자리 */
export function placeSubtitle(size: { w: number; h: number }, faces: Box[], W: number, H: number): Rect {
  const ys = [H * 0.7, H * 0.62, H * 0.16, H * 0.5];
  let best: Rect | null = null; let bestS = Infinity;
  for (const [i, y] of ys.entries()) {
    const r = { x: (W - size.w) / 2, y: y - size.h / 2, w: size.w, h: size.h };
    const s = faces.reduce((a, f) => a + overlapArea(r, inflate(f, 0.1)), 0) / (r.w * r.h) + i * 0.05;
    if (s < bestS) { bestS = s; best = r; }
  }
  return best!;
}

export function layoutCues(plan: EditPlan, sources: SourceAnalysis[], settings: ShortsSettings, opts: LayoutOptions = {}): { cues: BubbleCue[]; skipped: Array<{ id: string; reason: string }> } {
  const W = settings.width; const H = settings.height;
  const fs0 = opts.fontSize ?? Math.round(W * 0.056);
  const sfs0 = opts.subtitleFontSize ?? Math.round(W * 0.06);
  const cues: BubbleCue[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  let prevBox: Rect | null = null; let prevEnd = -10; let prevSpeaker: number | null = null;
  for (const clip of plan.clips) {
    const src = sources[clip.source];
    const tf = makeTransform(clip, src, W, H);
    const toOut = (t: number) => clip.outStart + (t - clip.start) / clip.speed;
    for (const u of src.utterances) {
      if (u.end <= clip.start || u.start >= clip.end) continue;
      if (u.start < clip.start - 0.05 || u.end > clip.end + 0.05) { skipped.push({ id: u.id, reason: `조각 경계에 걸린 대사라 자막을 넣지 않음 (일부만 들림): "${u.text}"` }); continue; }
      const text = (u.ko ?? u.text).trim();
      if (!text) continue;
      const start = toOut(u.start); const end = Math.min(clip.outEnd, toOut(u.end) + 0.12);
      const useBubble = settings.bubbles && u.speaker?.trackId != null && clip.layout === 'crop';
      // 글자 크기와 줄바꿈
      let fs = useBubble ? fs0 : sfs0; let lines: string[] | null = null;
      const maxW = useBubble ? W * 0.62 : W * 0.86;
      for (let k = 0; k < 4 && !lines; k++) { lines = wrapText(text, fs, maxW, 2); if (!lines) fs = Math.round(fs * 0.9); }
      const parts = lines ? [{ text, lines, start, end }] : splitLong(text, fs, maxW, start, end);
      for (const part of parts) {
        const frames: BubbleFrame[] = [];
        const padX = fs * 0.75; const padY = fs * 0.5; const lh = fs * 1.22;
        const sizeOf = (ls: string[]) => ({ w: Math.max(...ls.map((l) => textWidth(l, fs))) + padX * 2, h: ls.length * lh + padY * 2 });
        let { w: bw, h: bh } = sizeOf(part.lines);
        // 좁은 3줄 말풍선: 머리 위에 자리가 없을 때 얼굴 옆에 놓아 몸·손동작을 가리지 않게
        const narrow = useBubble ? wrapText(part.text, fs, W * 0.4, 3) : null;
        let decided = !narrow || narrow.length === part.lines.length;
        // 0.5초마다 위치 확인, 인물이 움직이면 새 위치 (조금 움직이면 그대로)
        const steps: number[] = [];
        for (let t = part.start; t < part.end - 0.05; t += 0.5) steps.push(t);
        let cur: BubbleFrame | null = null;
        for (const ot of steps) {
          const st = clip.start + (ot - clip.outStart) * clip.speed;
          const outFaces = facesAt(src.tracks, st).map((f) => ({ id: f.id, box: boxOut(f.box, tf, st), mouth: ptOut(mouthOf(f.box), tf, st) }));
          const visibleFaces = outFaces.filter((f) => f.box.x + f.box.w > 0 && f.box.x < W && f.box.y + f.box.h > 0 && f.box.y < H);
          const obstacles = visibleFaces.map((f) => f.box).concat(opts.reserve && ot < opts.reserve.until ? [opts.reserve.box] : []);
          const sp = useBubble ? visibleFaces.find((f) => f.id === u.speaker!.trackId) : undefined;
          const segEnd = Math.min(part.end, ot + 0.5);
          if (sp) {
            const moved = cur?.mouth ? Math.hypot(cur.mouth.x - sp.mouth.x, cur.mouth.y - sp.mouth.y) > W * 0.07 : true;
            if (cur && !moved && cur.tail) { cur.end = segEnd; continue; }
            const ctxP = { W, H, prev: cur?.box ?? (prevSpeaker === u.speaker!.trackId && part.start - prevEnd < 1.5 ? prevBox : null) };
            let placed = placeBubble({ w: bw, h: bh }, sp.box, sp.mouth, obstacles, ctxP);
            if (!decided && narrow) {
              decided = true;
              const ns = sizeOf(narrow);
              const alt = placeBubble(ns, sp.box, sp.mouth, obstacles, ctxP);
              if (alt.score + 0.05 < placed.score) { placed = alt; part.lines = narrow; bw = ns.w; bh = ns.h; }
            }
            cur = { start: ot, end: segEnd, box: placed.box, tail: tailFor(placed.box, sp.mouth, sp.box), mouth: sp.mouth, faces: visibleFaces.map((f) => f.box) };
            frames.push(cur);
          } else {
            if (cur && !cur.tail) { cur.end = segEnd; continue; }
            const box = placeSubtitle({ w: bw, h: bh }, obstacles, W, H);
            cur = { start: ot, end: segEnd, box, tail: null, mouth: null, faces: visibleFaces.map((f) => f.box) };
            frames.push(cur);
          }
        }
        // 말풍선과 일반 자막이 섞이면(화자가 잠깐 화면 밖) 전체를 일반 자막으로 — 갑자기 모양이 바뀌지 않게
        const mixed = frames.some((f) => f.tail) && frames.some((f) => !f.tail);
        const kind: BubbleCue['kind'] = frames.length && frames.every((f) => f.tail) ? 'bubble' : 'subtitle';
        let finalFrames = frames;
        if (mixed || kind === 'subtitle') {
          const sfs = useBubble ? Math.round(fs * sfs0 / fs0) : fs;
          const sl = wrapText(part.text, sfs, W * 0.86, 3) ?? part.lines;
          const sw = Math.max(...sl.map((l) => textWidth(l, sfs))) + sfs * 1.2; const sh = sl.length * sfs * 1.22 + sfs * 0.8;
          const box = placeSubtitle({ w: sw, h: sh }, frames.flatMap((f) => f.faces), W, H);
          finalFrames = [{ start: part.start, end: part.end, box, tail: null, mouth: null, faces: frames.flatMap((f) => f.faces) }];
          cues.push({ utteranceId: u.id, start: part.start, end: part.end, text: part.text, lines: sl, kind: 'subtitle', speakerTrack: u.speaker?.trackId ?? null, frames: finalFrames, fontSize: sfs });
        } else {
          cues.push({ utteranceId: u.id, start: part.start, end: part.end, text: part.text, lines: part.lines, kind, speakerTrack: u.speaker?.trackId ?? null, frames: finalFrames, fontSize: fs });
          prevBox = finalFrames[finalFrames.length - 1].box; prevSpeaker = u.speaker?.trackId ?? null;
        }
        prevEnd = part.end;
      }
    }
  }
  cues.sort((a, b) => a.start - b.start);
  // 겹치는 자막 시간 정리: 다음 대사가 시작하면 앞 말풍선은 사라진다
  for (let i = 0; i < cues.length - 1; i++) if (cues[i].end > cues[i + 1].start) { cues[i].end = Math.max(cues[i].start + 0.3, cues[i + 1].start - 0.02); for (const f of cues[i].frames) f.end = Math.min(f.end, cues[i].end); cues[i].frames = cues[i].frames.filter((f) => f.end > f.start); }
  return { cues, skipped };
}

function boxOut(b: Box, tf: ReturnType<typeof makeTransform>, t: number): Box {
  const p = tf.pt(b.x, b.y, t); const q = tf.pt(b.x + b.w, b.y + b.h, t);
  return { x: p.x, y: p.y, w: q.x - p.x, h: q.y - p.y };
}
function ptOut(p: { x: number; y: number }, tf: ReturnType<typeof makeTransform>, t: number) { return tf.pt(p.x, p.y, t); }

/** 두 줄에 다 들어가지 않는 긴 대사는 시간을 나눠 두 번에 보여 준다 */
function splitLong(text: string, fs: number, maxW: number, start: number, end: number): Array<{ text: string; lines: string[]; start: number; end: number }> {
  const words = text.split(/\s+/);
  // 문장부호 뒤에서 나누는 것을 우선
  let cut = Math.ceil(words.length / 2);
  for (let i = cut - 2; i <= cut + 2; i++) if (i > 0 && i < words.length && /[,.!?]$/.test(words[i - 1])) { cut = i; break; }
  const a = words.slice(0, cut).join(' '); const b = words.slice(cut).join(' ');
  const mid = start + (end - start) * (a.length / Math.max(1, text.length));
  const out: Array<{ text: string; lines: string[]; start: number; end: number }> = [];
  for (const [s, t0, t1] of [[a, start, mid], [b, mid, end]] as Array<[string, number, number]>) {
    const lines = wrapText(s, fs, maxW, 2) ?? [s];
    out.push({ text: s, lines, start: t0, end: t1 });
  }
  return out;
}

export function utteranceById(sources: SourceAnalysis[], id: string): Utterance | undefined {
  for (const s of sources) { const u = s.utterances.find((x) => x.id === id); if (u) return u; }
  return undefined;
}
