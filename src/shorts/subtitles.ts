// 자막: 대사·내레이션을 분리한 ASS(화면에 입히는 용) + SRT(CapCut/유튜브 업로드용)
// 9:16 배치: 위쪽 흐린 배경 = 내레이션, 가운데 = 원본 화면(얼굴), 원본 화면 아래 = 대사.
// 자막이 얼굴을 가리지 않고, 쇼츠 화면의 위(제목/검색)·아래(설명)·오른쪽(버튼) 영역을 피한다.
import { assTime, pickEmphasis, splitTiming, wrapLines } from './text';
import type { Timeline } from './types';

export interface SubEvent { start: number; end: number; text: string; kind: 'dialogue' | 'narration' | 'hook' }

export interface Layout {
  width: number;
  height: number;
  /** 원본 화면이 놓이는 위치 */
  videoTop: number;
  videoBottom: number;
}

/** 원본 시간 → 완성 영상 시간 */
export function mapTime(it: Timeline['items'][number], src: number): number {
  return it.outStart + it.freeze + (src - it.srcStart) / it.speed;
}

export function collectEvents(tl: Timeline): SubEvent[] {
  const ev: SubEvent[] = [];
  for (const it of tl.items) {
    const visStart = it.outStart + (it.index === 0 ? 0 : it.transitionIn);
    const visEnd = it.outStart + it.outDuration;
    for (const d of it.dialogue) {
      const s = Math.max(visStart, mapTime(it, d.start));
      const e = Math.min(visEnd, mapTime(it, d.end));
      if (e - s >= 0.25) ev.push({ start: s, end: e, text: d.text, kind: 'dialogue' });
    }
    if (it.narration) {
      const s = it.outStart + 0.1 + it.transitionIn;
      ev.push({ start: s, end: Math.min(visEnd, s + it.narration.duration + 0.15), text: it.narration.text, kind: 'narration' });
    }
  }
  if (tl.hookText) ev.push({ start: 0, end: Math.min(3.2, tl.items[0]?.outDuration ?? 3), text: tl.hookText, kind: 'hook' });
  ev.sort((a, b) => a.start - b.start);
  // 같은 종류끼리 겹치면 앞 자막을 줄인다
  for (const kind of ['dialogue', 'narration'] as const) {
    const xs = ev.filter((e) => e.kind === kind);
    for (let i = 0; i < xs.length - 1; i++) if (xs[i].end > xs[i + 1].start - 0.02) xs[i].end = Math.max(xs[i].start + 0.2, xs[i + 1].start - 0.02);
  }
  return ev;
}

/** 2줄 넘는 자막을 시간 비례로 나눈다 */
export function splitEvents(ev: SubEvent[], maxChars: number): Array<SubEvent & { lines: string[] }> {
  const out: Array<SubEvent & { lines: string[] }> = [];
  for (const e of ev) {
    const chunks = wrapLines(e.text, e.kind === 'hook' ? Math.round(maxChars * 0.8) : maxChars);
    const timed = splitTiming(e.start, e.end, chunks.map((c) => c.join(' ')));
    timed.forEach((t, i) => out.push({ ...e, start: t.start, end: t.end, text: t.text, lines: chunks[i] }));
  }
  return out;
}

const escAss = (s: string) => s.replace(/\\/g, '＼').replace(/[{}]/g, '').replace(/\n/g, ' ');

/** 중요한 단어 하나만 노란색 */
function emphasize(lines: string[], kind: SubEvent['kind'], color = '&H00D7FF&'): string {
  const joined = lines.join(' ');
  const word = kind === 'hook' ? (pickEmphasis(joined) ?? lines[lines.length - 1].split(' ').slice(-1)[0]) : pickEmphasis(joined);
  let done = false;
  return lines.map((l) => {
    let t = escAss(l);
    if (word && !done && t.includes(escAss(word))) { t = t.replace(escAss(word), `{\\c${color}}${escAss(word)}{\\c&HFFFFFF&}`); done = true; }
    return t;
  }).join('\\N');
}

/** 자막 스타일 프리셋: 기본 / 예능형(크고 굵게, 강조 분홍) / 영화형(작고 얇게, 그림자) */
export type SubStyle = 'basic' | 'variety' | 'cinema';
export const SUB_STYLE_LABEL: Record<SubStyle, string> = { basic: '기본', variety: '예능형', cinema: '영화형' };
const PRESET: Record<SubStyle, { scale: number; bold: number; outline: number; shadow: number; emph: string; outlineColor: string }> = {
  basic: { scale: 1, bold: -1, outline: 5, shadow: 1, emph: '&H00D7FF&', outlineColor: '&H00000000' },
  variety: { scale: 1.12, bold: -1, outline: 8, shadow: 3, emph: '&HB469FF&', outlineColor: '&H00301020' },
  cinema: { scale: 0.86, bold: 0, outline: 2, shadow: 3, emph: '&H9BE6FF&', outlineColor: '&H00101010' },
};

export function buildAss(tl: Timeline, layout: Layout, font: string, preset: SubStyle = 'basic'): string {
  const P = PRESET[preset] ?? PRESET.basic;
  const { width: W, height: H } = layout;
  const vertical = H > W;
  const s = (vertical ? 1 : 0.75) * P.scale;
  const dlgSize = Math.round(72 * s), narSize = Math.round(62 * s), hookSize = Math.round(86 * s);
  // 9:16: 대사는 원본 화면 바로 아래(오른쪽 버튼 영역 피함), 내레이션은 위쪽 흐린 영역, 후킹은 내레이션 자리 위
  const dlgTop = vertical ? layout.videoBottom + 40 : 0;
  const marginR = vertical ? 150 : 120, marginL = vertical ? 90 : 120;
  const narBottom = vertical ? H - (layout.videoTop - 30) : 0;
  const styles = vertical
    ? [
      `Style: Dialogue,${font},${dlgSize},&H00FFFFFF,&H00FFFFFF,${P.outlineColor},&H64000000,${P.bold},0,0,0,100,100,0,0,1,${Math.max(1, Math.round(5 * P.outline / 5))},${Math.max(1, P.shadow)},8,${marginL},${marginR},${dlgTop},1`,
      `Style: Narration,${font},${narSize},&H00FFFFFF,&H00FFFFFF,${P.outlineColor},&H64000000,${P.bold},0,0,0,100,100,0,0,1,${Math.max(1, Math.round(4 * P.outline / 5))},${Math.max(1, P.shadow)},2,${marginL},${marginR},${narBottom},1`,
      `Style: Hook,${font},${hookSize},&H00FFFFFF,&H00FFFFFF,${P.outlineColor},&H78000000,${P.bold},0,0,0,100,100,0,0,1,${Math.max(1, Math.round(6 * P.outline / 5))},${Math.max(2, P.shadow)},8,70,70,250,1`,
    ]
    : [
      `Style: Dialogue,${font},${dlgSize},&H00FFFFFF,&H00FFFFFF,${P.outlineColor},&H64000000,${P.bold},0,0,0,100,100,0,0,1,${Math.max(1, Math.round(4 * P.outline / 5))},${Math.max(1, P.shadow)},2,${marginL},${marginR},60,1`,
      `Style: Narration,${font},${narSize},&H00FFFFFF,&H00FFFFFF,${P.outlineColor},&H64000000,${P.bold},0,0,0,100,100,0,0,1,${Math.max(1, Math.round(4 * P.outline / 5))},${Math.max(1, P.shadow)},8,${marginL},${marginR},50,1`,
      `Style: Hook,${font},${hookSize},&H00FFFFFF,&H00FFFFFF,${P.outlineColor},&H78000000,${P.bold},0,0,0,100,100,0,0,1,${Math.max(1, Math.round(5 * P.outline / 5))},${Math.max(2, P.shadow)},8,120,120,60,1`,
    ];
  // 한 줄 글자 수: 화면 폭에서 여백을 빼고 글자 크기로 나눈다
  const maxChars = Math.floor((W - marginL - marginR) / (dlgSize * 1.0));
  const events = splitEvents(collectEvents(tl), maxChars);
  const style = { dialogue: 'Dialogue', narration: 'Narration', hook: 'Hook' } as const;
  const lines = events.map((e) => {
    const fade = e.kind === 'hook' ? '{\\fad(120,200)}' : e.kind === 'narration' ? '{\\fad(100,120)}' : '';
    return `Dialogue: ${e.kind === 'hook' ? 2 : e.kind === 'narration' ? 1 : 0},${assTime(e.start)},${assTime(e.end)},${style[e.kind]},,0,0,0,,${fade}${emphasize(e.lines, e.kind, P.emph)}`;
  });
  return `[Script Info]
; ASTRA DRAMA SHORTS — 대사(Dialogue) / 내레이션(Narration) / 후킹(Hook) 스타일 분리
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${styles.join('\n')}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join('\n')}
`;
}

/** SRT: 대사와 내레이션을 구분해 표시 (CapCut에서 불러온 뒤 스타일을 따로 줄 수 있게) */
export function buildSrt(tl: Timeline): string {
  const ev = splitEvents(collectEvents(tl).filter((e) => e.kind !== 'hook'), 16);
  return ev.map((e, i) => `${i + 1}\n${srt(e.start)} --> ${srt(e.end)}\n${e.kind === 'narration' ? '[내레이션] ' : ''}${e.lines.join('\n')}\n`).join('\n');
}

function srt(sec: number) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor((ms % 3600000) / 60000))}:${p(Math.floor((ms % 60000) / 1000))},${p(ms % 1000, 3)}`;
}
