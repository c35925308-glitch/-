// 실제 대사 투명 말풍선: 배치(얼굴·다른 말풍선을 피함) + 화자 추적 + ASS 자막 생성
// 순수 계산 모듈 (브라우저 미리보기에서도 사용)
import type { BubbleStyle, Clip, FaceTrack, Line, OutputFormat, TailDir, TitleStyle } from './types.ts';
import { FORMAT_SIZE } from './types.ts';
import { clipStarts, clipTransform, getFontMetrics, rectOverlap, textWidth, trackBoxAt, wrapText, xformBox, type Rect, type Xform } from './geom.ts';

export interface SourceGeo { width: number; height: number; tracks: FaceTrack[] }

export interface Keyframe { t: number; x: number; y: number; tail: { dir: TailDir; tx: number; ty: number } | null }
export interface BubbleEvent {
  lineId: string; kind: 'bubble' | 'subtitle'; clipIndex: number; start: number; end: number;
  lines: string[]; original: string[]; fontSize: number; w: number; h: number; keyframes: Keyframe[];
  speaker: string; opacity: number; side: TailDir;
}

const SAFE = 36;
const TAIL = 46;
const GAP = 14;

function boxAt(geo: SourceGeo, track: number, t: number) {
  const tr = geo.tracks.find((x) => x.id === track);
  return tr ? trackBoxAt(tr, t) : null;
}

function facesAt(geo: SourceGeo, t: number) {
  const out = [];
  for (const tr of geo.tracks) { if (tr.start - 0.4 > t || tr.end + 0.4 < t) continue; const b = trackBoxAt(tr, t); if (b) out.push(b); }
  return out;
}

export function bubbleMetrics(text: string, style: BubbleStyle, W: number, original?: string, narrow = false) {
  const maxW = W * (W < 1200 ? 0.64 : 0.36) * (narrow ? 0.62 : 1);
  let fs = style.fontSize * (W / 1080) * (W > 1200 ? 0.8 : 1);
  const maxLines = narrow ? 4 : 3;
  let lines = wrapText(text, fs, maxW - 48, maxLines);
  // 줄 수를 넘으면 글자를 줄여 맞춤
  while (lines.some((l) => textWidth(l, fs) > maxW - 40) && fs > 30) { fs -= 2; lines = wrapText(text, fs, maxW - 48, maxLines); }
  const ofs = Math.round(fs * 0.55);
  const orig = original ? wrapText(original, ofs, maxW - 48, 2) : [];
  const tw = Math.max(...lines.map((l) => textWidth(l, fs)), ...orig.map((l) => textWidth(l, ofs)), fs * 2);
  const padX = Math.round(fs * 0.62); const padY = Math.round(fs * 0.42);
  const lh = fs * (getFontMetrics().lineH ?? 1.22);
  const h = Math.round(lines.length * lh + orig.length * ofs * 1.25 + padY * 2);
  return { fs: Math.round(fs), lines, orig, ofs, w: Math.round(tw + padX * 2), h, lh };
}

interface Placement { side: TailDir; rect: Rect; tail: { dir: TailDir; tx: number; ty: number } | null }

function placeAround(face: Rect & { mouthX: number; mouthY: number }, w: number, h: number, side: 'above' | 'left' | 'right' | 'below', W: number, H: number, topReserved: number): Placement {
  let x: number; let y: number; let dir: TailDir; let tx: number; let ty: number;
  const cx = face.x + face.w / 2;
  if (side === 'above') { x = cx - w / 2 + face.w * 0.15; y = face.y - GAP - TAIL - h; dir = 'down'; tx = cx + face.w * 0.08; ty = face.y - 6; }
  else if (side === 'below') { x = cx - w / 2; y = face.y + face.h + GAP + TAIL; dir = 'up'; tx = face.mouthX; ty = face.y + face.h + 8; }
  else if (side === 'left') { x = face.x - GAP - TAIL - w; y = face.mouthY - h * 0.75; dir = 'right'; tx = face.x - 6; ty = face.mouthY; }
  else { x = face.x + face.w + GAP + TAIL; y = face.mouthY - h * 0.75; dir = 'left'; tx = face.x + face.w + 6; ty = face.mouthY; }
  const minY = Math.max(SAFE, topReserved);
  const cxl = Math.min(W - SAFE - w, Math.max(SAFE, x)); const cyl = Math.min(H - SAFE - h, Math.max(minY, y));
  return { side: dir, rect: { x: cxl, y: cyl, w, h }, tail: { dir, tx, ty } };
}

/** 꼬리 끝이 말풍선 안쪽에 있거나 너무 멀면 꼬리 방향을 다시 계산 */
function fixTail(p: Placement): Placement['tail'] {
  if (!p.tail) return null;
  const r = p.rect; const { tx, ty } = p.tail;
  if (tx > r.x && tx < r.x + r.w && ty > r.y && ty < r.y + r.h) return null;
  let dir: TailDir;
  if (ty >= r.y + r.h) dir = 'down'; else if (ty <= r.y) dir = 'up'; else if (tx >= r.x + r.w) dir = 'right'; else dir = 'left';
  const dist = Math.hypot(tx - Math.min(Math.max(tx, r.x), r.x + r.w), ty - Math.min(Math.max(ty, r.y), r.y + r.h));
  if (dist > TAIL * 4) return null;
  return { dir, tx, ty };
}

export interface LayoutInput {
  clips: Clip[]; lines: Line[]; geo: Record<string, SourceGeo>; style: BubbleStyle; fmt: OutputFormat; title: TitleStyle | null;
}

export function layoutBubbles(inp: LayoutInput): BubbleEvent[] {
  const { w: W, h: H } = FORMAT_SIZE[inp.fmt];
  const starts = clipStarts(inp.clips);
  const events: BubbleEvent[] = [];
  const topReserved = inp.title && inp.title.enabled && inp.title.position !== 'bottom' ? H * (W < H ? 0.17 : 0.16) : 0;
  const placed: Array<{ start: number; end: number; rect: Rect }> = [];
  const hold = Math.min(0.4, Math.max(0, inp.style.holdSec));
  inp.clips.forEach((c, ci) => {
    const geo = inp.geo[c.sourceId];
    if (!geo) return;
    const xf: Xform = clipTransform(c, geo.width, geo.height, inp.fmt);
    const ls = inp.lines.filter((l) => l.sourceId === c.sourceId && l.display !== 'hidden' && l.start < c.out - 0.05 && l.end > c.in + 0.05 && (l.ko || l.text).trim())
      .sort((a, b) => a.start - b.start);
    for (const [li, l] of ls.entries()) {
      // 클립에 대사의 일부만 걸쳐 있으면(절반 미만이면서 1초 미만) 잘린 대사이므로 표시하지 않음
      const inside = Math.min(l.end, c.out) - Math.max(l.start, c.in);
      if (inside < (l.end - l.start) * 0.5 && inside < 1.0) continue;
      // 유지 시간이 다음 대사와 겹치지 않도록 (말풍선이 자리를 바꾸며 튀는 것 방지)
      const nextStart = ls[li + 1]?.start ?? Infinity;
      const s0 = Math.max(l.start, c.in); const s1 = Math.min(Math.max(l.end, Math.min(l.end + hold, nextStart - 0.04)), c.out);
      const o0 = starts[ci] + (s0 - c.in) / c.speed; const o1 = starts[ci] + (s1 - c.in) / c.speed;
      if (o1 - o0 < 0.25) continue;
      const text = (l.ko || l.text).trim();
      const original = inp.style.showOriginal && l.ko && l.text !== l.ko ? l.text : undefined;
      const mWide = bubbleMetrics(text, inp.style, W, original);
      const mNarrow = bubbleMetrics(text, inp.style, W, original, true);
      let m = mWide;
      const opacity = l.opacity ?? inp.style.bgOpacity;
      let kind: 'bubble' | 'subtitle' = l.display === 'bubble' && l.speakerTrack !== null && inp.style.enabled ? 'bubble' : 'subtitle';
      // 화자 얼굴이 이 클립에서 보이지 않으면 자막으로
      const samplesT: number[] = [];
      for (let t = s0; t <= s1 + 1e-6; t += 0.25 * c.speed) samplesT.push(Math.min(t, s1));
      if (samplesT[samplesT.length - 1] < s1 - 0.05) samplesT.push(s1);
      const faceAt = (t: number) => { const b = kind === 'bubble' ? boxAt(geo, l.speakerTrack!, t) : null; return b ? xformBox(xf, b) : null; };
      const visibleN = samplesT.filter((t) => { const f = faceAt(t); return f && f.x + f.w > 0 && f.x < W && f.y + f.h > 0 && f.y < H; }).length;
      if (kind === 'bubble' && visibleN < samplesT.length * 0.6) kind = 'subtitle';

      if (kind === 'subtitle') {
        const fs = Math.round(inp.style.fontSize * (W / 1080) * (W > 1200 ? 0.8 : 0.95));
        const lines = wrapText(text, fs, W * 0.86, 2);
        const h = Math.round(lines.length * fs * 1.25);
        let y = H * (W < H ? 0.74 : 0.84) - h;
        // 겹치는 자막은 위로 쌓기
        for (const p of placed) if (p.start < o1 && p.end > o0 && rectOverlap(p.rect, { x: 0, y, w: W, h }) > 0) y = p.rect.y - h - 12;
        const rect = { x: W * 0.07, y, w: W * 0.86, h };
        placed.push({ start: o0, end: o1, rect });
        events.push({ lineId: l.id, kind, clipIndex: ci, start: o0, end: o1, lines, original: [], fontSize: fs, w: rect.w, h, keyframes: [{ t: o0, x: W / 2 + l.dx * W, y: y + h / 2 + l.dy * H, tail: null }], speaker: l.speakerLabel, opacity: 0, side: 'none' });
        continue;
      }

      // 말풍선 위치 선택: 대사 가운데 시점의 얼굴 기준으로 후보 4곳을 점수화
      const mid = faceAt((s0 + s1) / 2) ?? faceAt(s0)!;
      const others = facesAt(geo, (s0 + s1) / 2).map((b) => xformBox(xf, b));
      const prefs: Array<['above' | 'left' | 'right' | 'below', number]> = l.position !== 'auto' ? [[l.position, 0]]
        : inp.style.position !== 'auto' ? [[inp.style.position, 0], ['above', 1], ['right', 1.2], ['left', 1.2]]
          : [['above', 0], ['right', 0.25], ['left', 0.25], ['below', 0.9]];
      let best: { p: Placement; cost: number; side: 'above' | 'left' | 'right' | 'below'; m: typeof mWide } | null = null;
      const wantTail = l.tail !== 'none' && inp.style.tail !== 'none';
      for (const [side, base] of prefs) for (const mm of side === 'left' || side === 'right' ? [mWide, mNarrow] : [mWide]) {
        const p = placeAround(mid, mm.w, mm.h, side, W, H, topReserved);
        let cost = base + (mm === mNarrow ? 0.15 : 0);
        const area = mm.w * mm.h;
        for (const f of others) cost += (rectOverlap(p.rect, { x: f.x - f.w * 0.08, y: f.y - f.h * 0.1, w: f.w * 1.16, h: f.h * 1.2 }) / area) * 6;
        for (const q of placed) if (q.start < o1 && q.end > o0) cost += (rectOverlap(p.rect, q.rect) / area) * 8;
        const ideal = placeAround(mid, mm.w, mm.h, side, W, H, -1e9).rect; // 화면 밖으로 밀려난 정도
        cost += Math.hypot(ideal.x - p.rect.x, ideal.y - p.rect.y) / 300;
        // 꼬리가 화자를 가리킬 수 없는 자리는 감점
        if (wantTail && !fixTail(p)) cost += 1.2;
        if (!best || cost < best.cost) best = { p, cost, side, m: mm };
      }
      const side = best!.side; m = best!.m;
      // 대사 동안 얼굴을 따라 이동 (0.25초 간격, 약한 흔들림은 무시)
      const kfs: Keyframe[] = [];
      let lastFace = mid;
      for (const t of samplesT) {
        const f = faceAt(t) ?? lastFace; lastFace = f;
        const p = placeAround(f, m.w, m.h, side, W, H, topReserved);
        const tail = l.tail === 'none' || inp.style.tail === 'none' ? null : fixTail(p);
        const ot = starts[ci] + (t - c.in) / c.speed;
        const x = Math.round(p.rect.x + l.dx * W); const y = Math.round(p.rect.y + l.dy * H);
        const prev = kfs[kfs.length - 1];
        if (prev && Math.hypot(prev.x - x, prev.y - y) < 10 && ot < o1 - 0.01) continue;
        kfs.push({ t: ot, x, y, tail: tail ? { dir: tail.dir, tx: Math.round(tail.tx + 0), ty: Math.round(tail.ty) } : null });
      }
      if (!kfs.length) continue;
      const r0 = { x: kfs[0].x, y: kfs[0].y, w: m.w, h: m.h };
      placed.push({ start: o0, end: o1, rect: r0 });
      events.push({ lineId: l.id, kind, clipIndex: ci, start: o0, end: o1, lines: m.lines, original: m.orig, fontSize: m.fs, w: m.w, h: m.h, keyframes: kfs, speaker: l.speakerLabel, opacity, side: kfs[0].tail?.dir ?? 'none' });
    }
  });
  return events.sort((a, b) => a.start - b.start);
}

// ---------- ASS ----------
const assTime = (t: number) => {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000); const m = Math.floor((cs % 360000) / 6000); const s = Math.floor((cs % 6000) / 100); const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
};
/** #RRGGBB → ASS &HBBGGRR& */
export function assColor(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim()); const v = m ? m[1] : 'FFFFFF';
  return `&H${v.slice(4, 6)}${v.slice(2, 4)}${v.slice(0, 2)}&`.toUpperCase();
}
/** 스타일 줄 형식 &HAABBGGRR */
const styleColor = (hex: string) => assColor(hex).replace('&H', '&H00').replace(/&$/, '');
const alpha = (opacity01: number) => `&H${Math.round(255 * (1 - Math.min(1, Math.max(0, opacity01)))).toString(16).padStart(2, '0').toUpperCase()}&`;
const esc = (s: string) => s.replace(/\\/g, '＼').replace(/[{}]/g, (c) => (c === '{' ? '｛' : '｝'));

/** 둥근 사각형 + 꼬리를 하나의 외곽선으로 그리는 ASS 도형 (좌상단 0,0 기준) */
export function bubblePath(w: number, h: number, r: number, tail: { dir: TailDir; tx: number; ty: number } | null): string {
  r = Math.max(4, Math.min(r, h / 2 - 1, w / 2 - 1));
  const k = 0.5523 * r;
  const tw = Math.min(40, Math.max(22, Math.min(w, h) * 0.3));
  const P = (n: number) => Math.round(n);
  const clampB = (b: number, len: number) => Math.min(len - r - tw / 2 - 2, Math.max(r + tw / 2 + 2, b));
  const seg: string[] = [`m ${P(r)} 0`];
  if (tail?.dir === 'up') { const b = clampB(tail.tx, w); seg.push(`l ${P(b - tw / 2)} 0 ${P(tail.tx)} ${P(tail.ty)} ${P(b + tw / 2)} 0`); }
  seg.push(`l ${P(w - r)} 0`, `b ${P(w - r + k)} 0 ${P(w)} ${P(r - k)} ${P(w)} ${P(r)}`);
  if (tail?.dir === 'right') { const b = clampB(tail.ty, h); seg.push(`l ${P(w)} ${P(b - tw / 2)} ${P(tail.tx)} ${P(tail.ty)} ${P(w)} ${P(b + tw / 2)}`); }
  seg.push(`l ${P(w)} ${P(h - r)}`, `b ${P(w)} ${P(h - r + k)} ${P(w - r + k)} ${P(h)} ${P(w - r)} ${P(h)}`);
  if (tail?.dir === 'down') { const b = clampB(tail.tx, w); seg.push(`l ${P(b + tw / 2)} ${P(h)} ${P(tail.tx)} ${P(tail.ty)} ${P(b - tw / 2)} ${P(h)}`); }
  seg.push(`l ${P(r)} ${P(h)}`, `b ${P(r - k)} ${P(h)} 0 ${P(h - r + k)} 0 ${P(h - r)}`);
  if (tail?.dir === 'left') { const b = clampB(tail.ty, h); seg.push(`l 0 ${P(b + tw / 2)} ${P(tail.tx)} ${P(tail.ty)} 0 ${P(b - tw / 2)}`); }
  seg.push(`l 0 ${P(r)}`, `b 0 ${P(r - k)} ${P(r - k)} 0 ${P(r)} 0`);
  return seg.join(' ');
}

export interface AssOptions { fmt: OutputFormat; style: BubbleStyle; title: TitleStyle | null; fontName: string; duration: number }

export function titleMetrics(title: TitleStyle, W: number, H: number) {
  const auto = W < H ? 78 : 64;
  let fs = title.fontSize > 0 ? title.fontSize : auto;
  let lines = wrapText(title.text, fs, W * 0.88, 2);
  while (title.fontSize <= 0 && lines.some((l) => textWidth(l, fs) > W * 0.9) && fs > 40) { fs -= 3; lines = wrapText(title.text, fs, W * 0.88, 2); }
  const y = title.position === 'top' ? H * 0.045 : title.position === 'upper' ? H * 0.1 : H * 0.86;
  return { fs, lines, y };
}

export function buildAss(events: BubbleEvent[], o: AssOptions): string {
  const { w: W, h: H } = FORMAT_SIZE[o.fmt];
  const st = o.style;
  const head = `[Script Info]
; ASTRA GLOBAL SHORTS AI 5.0 - 실제 대사 투명 말풍선
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Bubble,${o.fontName},20,&H00FFFFFF,&H00FFFFFF,&H00FFFFFF,&H00000000,0,0,0,0,100,100,0,0,1,${st.borderWidth},0,7,0,0,0,1
Style: BText,${o.fontName},${st.fontSize},${styleColor(st.textColor)},&H000000FF,${styleColor(st.outlineColor)},&H00000000,1,0,0,0,100,100,0,0,1,${st.outlineWidth},0,5,0,0,0,1
Style: Sub,${o.fontName},${st.fontSize},${styleColor(st.textColor)},&H000000FF,${styleColor(st.outlineColor)},&H00000000,1,0,0,0,100,100,0,0,1,${Math.max(3, st.outlineWidth)},0,5,0,0,0,1
Style: Title,${o.fontName},72,&H0000FFFF,&H000000FF,&H00000000,&H00000000,1,0,0,0,100,100,0,0,1,6,0,8,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const out: string[] = [];
  const fin = st.fadeMs; const fout = st.fadeMs;
  for (const e of events) {
    const body = e.lines.map(esc).join('\\N') + (e.original.length ? `\\N{\\fs${Math.round(e.fontSize * 0.55)}\\b0}${e.original.map(esc).join('\\N')}` : '');
    if (e.kind === 'subtitle') {
      const k = e.keyframes[0];
      out.push(`Dialogue: 3,${assTime(e.start)},${assTime(e.end)},Sub,${esc(e.speaker)},0,0,0,,{\\an5\\pos(${Math.round(k.x)},${Math.round(k.y)})\\fs${e.fontSize}\\fad(${fin},${fout})}${body}`);
      continue;
    }
    const kfs = e.keyframes;
    for (let i = 0; i < kfs.length; i++) {
      const a = kfs[i]; const b = kfs[i + 1] ?? a;
      const t0 = a.t; const t1 = i + 1 < kfs.length ? kfs[i + 1].t : e.end;
      if (t1 - t0 < 0.01) continue;
      const fad = `\\fad(${i === 0 ? fin : 0},${i === kfs.length - 1 ? fout : 0})`;
      const dur = Math.round((t1 - t0) * 1000);
      const pos = (x1: number, y1: number, x2: number, y2: number) => (x1 === x2 && y1 === y2 ? `\\pos(${x1},${y1})` : `\\move(${x1},${y1},${x2},${y2},0,${dur})`);
      const tail = a.tail ? { dir: a.tail.dir, tx: a.tail.tx - a.x, ty: a.tail.ty - a.y } : null;
      const path = bubblePath(e.w, e.h, st.radius, tail);
      const fill = `\\1c${assColor(st.bgColor)}\\1a${alpha(e.opacity / 100)}`;
      out.push(`Dialogue: 1,${assTime(t0)},${assTime(t1)},Bubble,${esc(e.speaker)},0,0,0,,{\\an7${pos(a.x, a.y, b.x, b.y)}\\p1\\bord${st.borderWidth}\\shad0${fill}\\3c${assColor(st.borderColor)}\\3a&H00&${fad}}${path}`);
      const cx = (x: number) => Math.round(x + e.w / 2); const cy = (y: number) => Math.round(y + e.h / 2);
      out.push(`Dialogue: 2,${assTime(t0)},${assTime(t1)},BText,${esc(e.speaker)},0,0,0,,{\\an5${pos(cx(a.x), cy(a.y), cx(b.x), cy(b.y))}\\fs${e.fontSize}\\q2${fad}}${body}`);
    }
  }
  if (o.title && o.title.enabled && o.title.text.trim()) {
    const tm = titleMetrics(o.title, W, H);
    const end = o.title.duration > 0 ? Math.min(o.duration, o.title.start + o.title.duration) : o.duration;
    const an = o.title.position === 'bottom' ? 2 : 8;
    const y = o.title.position === 'bottom' ? Math.round(H * 0.97) : Math.round(tm.y);
    out.push(`Dialogue: 5,${assTime(o.title.start)},${assTime(end)},Title,,0,0,0,,{\\an${an}\\pos(${Math.round(W / 2)},${y})\\fs${Math.round(tm.fs)}\\1c${assColor(o.title.color)}\\q2\\fad(250,0)}${tm.lines.map(esc).join('\\N')}`);
  }
  return head + out.join('\n') + '\n';
}

// ---------- SRT ----------
const srtTime = (t: number) => {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000); const m = Math.floor((ms % 3600000) / 60000); const s = Math.floor((ms % 60000) / 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
};

/** 결과 영상 시간 기준 SRT (원문 또는 한국어) */
export function buildSrt(clips: Clip[], lines: Line[], which: 'original' | 'korean'): string {
  const starts = clipStarts(clips);
  const items: Array<{ s: number; e: number; t: string }> = [];
  clips.forEach((c, ci) => {
    for (const l of lines) {
      if (l.sourceId !== c.sourceId || l.display === 'hidden' || l.start >= c.out || l.end <= c.in) continue;
      const text = which === 'original' ? l.text : (l.ko || '');
      if (!text.trim()) continue;
      const s = starts[ci] + (Math.max(l.start, c.in) - c.in) / c.speed; const e = starts[ci] + (Math.min(l.end, c.out) - c.in) / c.speed;
      if (e - s >= 0.2) items.push({ s, e, t: text });
    }
  });
  items.sort((a, b) => a.s - b.s);
  return items.map((it, i) => `${i + 1}\n${srtTime(it.s)} --> ${srtTime(it.e)}\n${it.t}\n`).join('\n');
}
