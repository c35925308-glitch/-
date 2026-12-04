// ASS 자막 만들기 (FFmpeg libass로 영상에 입힘): 투명 말풍선 도형 + 흰 글씨 검은 외곽선 + 후킹 제목
import type { BubbleCue, BubbleFrame } from './types';
import { wrapText } from './bubbles';

/** 큰 제목(후킹·썸네일)을 화면 폭에 맞게 최대 2~3줄로 나누고 글자 크기를 정한다 */
export function fitTitle(text: string, width: number, fs: number, maxLines = 2): { lines: string[]; fs: number } {
  let size = fs;
  for (let k = 0; k < 6; k++) { const l = wrapText(text, size, width - 140, maxLines); if (l) return { lines: l, fs: size }; size = Math.round(size * 0.88); }
  return { lines: [text], fs: size };
}

export interface AssOptions { width: number; height: number; fontName: string; bubbleOpacity: number; hookTitle?: string; hookDuration?: number }

export function assTime(t: number): string {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000); const m = Math.floor((cs % 360000) / 6000); const s = Math.floor((cs % 6000) / 100); const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

export function escapeAss(s: string): string {
  return s.replace(/\\/g, '＼').replace(/[{}]/g, (c) => (c === '{' ? '｛' : '｝')).replace(/\n/g, ' ');
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** 둥근 모서리 사각형 + 화자 쪽 꼬리를 하나의 윤곽선으로 (테두리가 끊기지 않게) */
export function bubblePath(f: BubbleFrame, radius: number): string {
  const { x, y, w, h } = f.box;
  const r = Math.min(radius, w / 2, h / 2);
  const k = 0.5523 * r; // 원호 근사
  const tail = f.tail; const half = 18;
  const p: string[] = [];
  const L = (a: number, b: number) => p.push(`l ${r1(a)} ${r1(b)}`);
  const B = (a: number, b: number, c: number, d: number, e: number, g: number) => p.push(`b ${r1(a)} ${r1(b)} ${r1(c)} ${r1(d)} ${r1(e)} ${r1(g)}`);
  const T = (bx1: number, by1: number, bx2: number, by2: number) => { if (tail) { L(bx1, by1); L(tail.tip.x, tail.tip.y); L(bx2, by2); } };
  p.push(`m ${r1(x + r)} ${r1(y)}`);
  if (tail?.side === 'top') T(tail.at - half, y, tail.at + half, y);
  L(x + w - r, y); B(x + w - r + k, y, x + w, y + r - k, x + w, y + r);
  if (tail?.side === 'right') T(x + w, tail.at - half, x + w, tail.at + half);
  L(x + w, y + h - r); B(x + w, y + h - r + k, x + w - r + k, y + h, x + w - r, y + h);
  if (tail?.side === 'bottom') T(tail.at + half, y + h, tail.at - half, y + h);
  L(x + r, y + h); B(x + r - k, y + h, x, y + h - r + k, x, y + h - r);
  if (tail?.side === 'left') T(x, tail.at + half, x, tail.at - half);
  L(x, y + r); B(x, y + r - k, x + r - k, y, x + r, y);
  return p.join(' ');
}

export function buildAss(cues: BubbleCue[], o: AssOptions): string {
  const fill = Math.round(255 * (1 - Math.max(0, Math.min(1, o.bubbleOpacity)))).toString(16).padStart(2, '0').toUpperCase();
  const head = `[Script Info]
; ASTRA GLOBAL SHORTS AI 4.2 — 실제 대사 투명 말풍선
ScriptType: v4.00+
PlayResX: ${o.width}
PlayResY: ${o.height}
WrapStyle: 2
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Text,${o.fontName},60,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,5,0,5,0,0,0,1
Style: Shape,${o.fontName},20,&H${fill}000000,&H00FFFFFF,&H00FFFFFF,&H00000000,0,0,0,0,100,100,0,0,1,3,0,7,0,0,0,1
Style: Hook,${o.fontName},84,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,7,0,8,60,60,150,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const ev: string[] = [];
  if (o.hookTitle && o.hookDuration && o.hookDuration > 0.5) {
    const ht = fitTitle(o.hookTitle, o.width, 84);
    ev.push(`Dialogue: 3,${assTime(0)},${assTime(o.hookDuration)},Hook,,0,0,0,,{\\fad(120,250)\\fs${ht.fs}}${ht.lines.map(escapeAss).join('\\N')}`);
  }
  for (const c of cues) {
    const fs = c.fontSize; const lh = fs * 1.22;
    for (const f of c.frames) {
      if (f.end - f.start < 0.04) continue;
      const s = assTime(f.start); const e = assTime(f.end);
      const cx = f.box.x + f.box.w / 2; const cy = f.box.y + f.box.h / 2;
      if (c.kind === 'bubble') {
        // 얇은 흰색 테두리, 배경은 기본 완전 투명
        ev.push(`Dialogue: 1,${s},${e},Shape,,0,0,0,,{\\pos(0,0)\\an7\\bord3\\shad0\\1a&H${fill}&\\3c&HFFFFFF&\\3a&H10&\\p1}${bubblePath(f, Math.min(34, f.box.h * 0.3))}{\\p0}`);
      }
      // 줄마다 따로 두어 줄 간격과 위치를 정확히 맞춘다
      c.lines.forEach((line, i) => {
        const ly = cy + (i - (c.lines.length - 1) / 2) * lh;
        ev.push(`Dialogue: 2,${s},${e},Text,,0,0,0,,{\\an5\\pos(${r1(cx)},${r1(ly)})\\fs${fs}\\bord${Math.max(3, Math.round(fs / 12))}}${escapeAss(line)}`);
      });
    }
  }
  return head + ev.join('\n') + '\n';
}

/** CapCut 등에서 불러올 수 있는 SRT 자막 */
export function buildSrt(cues: BubbleCue[]): string {
  const ts = (t: number) => { const ms = Math.max(0, Math.round(t * 1000)); const h = Math.floor(ms / 3600000); const m = Math.floor((ms % 3600000) / 60000); const s = Math.floor((ms % 60000) / 1000); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
  return cues.map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${c.lines.join('\n')}\n`).join('\n');
}
