// 순수 계산 함수 (브라우저 편집 화면 미리보기와 렌더러가 같이 사용 - node 모듈 사용 금지)
import type { Clip, FaceBox, FaceTrack, OutputFormat } from './types.ts';
import { FORMAT_SIZE } from './types.ts';

export const XFADE = 0.3;

export function clipOutLen(c: Clip): number { return (c.out - c.in) / c.speed; }

export function timelineLength(clips: Clip[]): number {
  let t = 0;
  clips.forEach((c, i) => { t += clipOutLen(c); if (i > 0 && c.transition !== 'cut') t -= XFADE; });
  return Math.max(0, t);
}

/** 각 클립의 결과 영상 시작 시각 (전환 효과로 겹치는 시간 반영) */
export function clipStarts(clips: Clip[]): number[] {
  const starts: number[] = []; let t = 0;
  clips.forEach((c, i) => { if (i > 0 && c.transition !== 'cut') t -= XFADE; starts.push(t); t += clipOutLen(c); });
  return starts;
}

export interface Xform { mode: 'crop' | 'fit' | 'cropfit'; x0: number; y0: number; cw: number; ch: number; k: number; ox: number; oy: number; W: number; H: number }

const even = (v: number) => Math.max(2, Math.floor(v / 2) * 2);

/** 원본 좌표 → 결과 화면 좌표 변환 (인물 중심 크롭 또는 흐림 배경 맞춤) */
export function clipTransform(c: Pick<Clip, 'cropCx' | 'cropCy' | 'zoom'> & { faceW?: number | null }, sw: number, sh: number, fmt: OutputFormat): Xform {
  const { w: W, h: H } = FORMAT_SIZE[fmt];
  const outAR = W / H; const srcAR = sw / sh;
  const z = Math.max(1, Math.min(1.5, c.zoom || 1));
  const sameShape = Math.abs(outAR - srcAR) < 0.02;
  if (c.cropCx === null && !sameShape) {
    const k = Math.min(W / sw, H / sh) * (z > 1 ? z : 1);
    return { mode: 'fit', x0: 0, y0: 0, cw: sw, ch: sh, k, ox: (W - sw * k) / 2, oy: (H - sh * k) / 2, W, H };
  }
  let cw: number; let ch: number;
  if (srcAR > outAR) { ch = sh; cw = sh * outAR; } else { cw = sw; ch = sw / outAR; }
  // 얼굴이 너무 크게 잘리면(크롭 폭의 55% 이상) 조금 넓게 잘라 위아래를 흐림 배경으로 채움 → 말풍선 자리 확보
  const faceW = (c.faceW ?? 0) * sw;
  if (srcAR > outAR && faceW > cw * 0.55) {
    const cw2 = even(Math.min(sw, faceW / 0.42));
    const k = W / cw2;
    const x0 = even(Math.min(sw - cw2, Math.max(0, (c.cropCx ?? 0.5) * sw - cw2 / 2)));
    return { mode: 'cropfit', x0, y0: 0, cw: cw2, ch: even(sh), k, ox: 0, oy: Math.round((H - sh * k) / 2), W, H };
  }
  cw = even(cw / z); ch = even(ch / z);
  const cx = (c.cropCx ?? 0.5) * sw; const cy = (c.cropCy ?? 0.45) * sh;
  // 얼굴이 화면 위쪽 1/3 근처에 오도록 (머리 위 말풍선 공간 확보)
  const x0 = even(Math.min(sw - cw, Math.max(0, cx - cw / 2)));
  const y0 = even(Math.min(sh - ch, Math.max(0, cy - ch * 0.42)));
  return { mode: 'crop', x0, y0, cw, ch, k: W / cw, ox: 0, oy: 0, W, H };
}

export function xformPoint(x: Xform, px: number, py: number): [number, number] {
  return [(px - x.x0) * x.k + x.ox, (py - x.y0) * x.k + x.oy];
}

export interface Rect { x: number; y: number; w: number; h: number }
export function xformBox(x: Xform, b: FaceBox): Rect & { mouthX: number; mouthY: number } {
  const [x1, y1] = xformPoint(x, b.x, b.y); const [x2, y2] = xformPoint(x, b.x + b.w, b.y + b.h);
  const mx = b.lm.length >= 10 ? (b.lm[6] + b.lm[8]) / 2 : b.x + b.w / 2;
  const my = b.lm.length >= 10 ? (b.lm[7] + b.lm[9]) / 2 : b.y + b.h * 0.75;
  const [mX, mY] = xformPoint(x, mx, my);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1, mouthX: mX, mouthY: mY };
}

export function rectOverlap(a: Rect, b: Rect): number {
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return w * h;
}

/** 시각 t 의 얼굴 위치 (앞뒤 샘플 선형 보간). 샘플 범위를 벗어나면 null */
export function trackBoxAt(track: FaceTrack, t: number, slack = 0.35): FaceBox | null {
  const s = track.samples;
  if (!s.length || t < s[0].t - slack || t > s[s.length - 1].t + slack) return null;
  if (t <= s[0].t) return s[0].box;
  if (t >= s[s.length - 1].t) return s[s.length - 1].box;
  let lo = 0; let hi = s.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (s[mid].t <= t) lo = mid; else hi = mid; }
  const a = s[lo]; const b = s[hi];
  if (b.t - a.t > 0.8) return null;
  const k = (t - a.t) / Math.max(1e-6, b.t - a.t);
  const L = (x: number, y: number) => x + (y - x) * k;
  return { x: L(a.box.x, b.box.x), y: L(a.box.y, b.box.y), w: L(a.box.w, b.box.w), h: L(a.box.h, b.box.h), score: Math.min(a.box.score, b.box.score), lm: a.box.lm.map((v, i) => L(v, b.box.lm[i])) };
}

// ---------- 글자 폭 (설치된 한국어 폰트를 libass 로 실제 렌더해 측정한 값, fontmetrics.ts) ----------
export interface FontMetrics { font: string; hangul: number; lower: number; upper: number; digit: number; punct: number; space: number; /** 줄 간격 (글자 크기 배수, libass 측정) */ lineH?: number }
/** 측정 전 기본값 = WenQuanYi Zen Hei 실측값 */
export const DEFAULT_METRICS: FontMetrics = { font: 'default', hangul: 0.8, lower: 0.38, upper: 0.47, digit: 0.5, punct: 0.26, space: 0.26, lineH: 1.22 };
let metrics: FontMetrics = DEFAULT_METRICS;
export function setFontMetrics(m: FontMetrics | null) { metrics = m ?? DEFAULT_METRICS; }
export function getFontMetrics(): FontMetrics { return metrics; }

export function charWidth(ch: string, fs: number): number {
  const c = ch.codePointAt(0) ?? 32;
  const m = metrics;
  if (c === 32) return fs * m.space;
  if ((c >= 0xac00 && c <= 0xd7a3) || (c >= 0x3040 && c <= 0x30ff) || (c >= 0x4e00 && c <= 0x9fff) || (c >= 0xff00 && c <= 0xffef) || (c >= 0x3130 && c <= 0x318f)) return fs * m.hangul;
  if (/[.,'!:;|il"]/.test(ch)) return fs * m.punct;
  if (/[0-9]/.test(ch)) return fs * m.digit;
  if (/[A-Z?MW]/.test(ch)) return fs * m.upper;
  return fs * m.lower;
}
export function textWidth(s: string, fs: number): number { let w = 0; for (const ch of s) w += charWidth(ch, fs); return w; }

/** 최대 폭에 맞춰 줄바꿈 (한국어는 어절 단위, 너무 긴 어절은 글자 단위) */
export function wrapText(text: string, fs: number, maxW: number, maxLines = 3): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const cand = cur ? `${cur} ${w}` : w;
    if (textWidth(cand, fs) <= maxW || !cur) {
      if (!cur && textWidth(w, fs) > maxW) {
        let piece = '';
        for (const ch of w) { if (textWidth(piece + ch, fs) > maxW && piece) { lines.push(piece); piece = ch; } else piece += ch; }
        cur = piece;
      } else cur = cand;
    } else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  // 줄 수 초과 시 남는 부분은 마지막 줄에 합침(렌더 단계에서 글자 크기를 줄여 맞춤)
  if (lines.length > maxLines) { const head = lines.slice(0, maxLines - 1); head.push(lines.slice(maxLines - 1).join(' ')); return head; }
  return balance(lines, fs);
}

/** 두 줄일 때 길이를 비슷하게 (말풍선 모양이 예쁘게) */
function balance(lines: string[], fs: number): string[] {
  if (lines.length !== 2) return lines;
  const words = `${lines[0]} ${lines[1]}`.split(' ');
  let best = lines; let bestD = Math.abs(textWidth(lines[0], fs) - textWidth(lines[1], fs));
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' '); const b = words.slice(i).join(' ');
    const d = Math.abs(textWidth(a, fs) - textWidth(b, fs));
    if (d < bestD && Math.max(textWidth(a, fs), textWidth(b, fs)) <= Math.max(textWidth(lines[0], fs), textWidth(lines[1], fs))) { best = [a, b]; bestD = d; }
  }
  return best;
}
