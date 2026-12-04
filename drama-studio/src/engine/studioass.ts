// 화면에 입히는 ASS 자막: 상단 후킹 제목 + 내레이션 자막 + 대사 자막(화자별 색, 얼굴 옆 투명 말풍선)
import { faceMotion, type FaceTrack } from './faces';
import { assColor, type StudioOptions } from './options';
import { mapPoint, type RenderLayout } from './render';
import { collectEvents, emphasize, escAss, splitEvents, type SubEvent } from './subtitles';
import { assTime, visualLen, wrapLines } from './text';
import type { MediaInfo, Timeline } from './types';

/** 화자별 글자 색 (밝은 배경·어두운 배경 모두 잘 보이는 색) */
export const SPEAKER_COLORS = ['#FFFFFF', '#7FD8FF', '#FFE27A', '#B8FF9A', '#FFB0D0', '#C9B6FF'];

export interface AssParams {
  tl: Timeline;
  L: RenderLayout;
  info: MediaInfo;
  font: string;
  opts: StudioOptions;
  title: string;
  faces: FaceTrack | null;
}

interface Box { x: number; y: number; w: number; h: number }

/** 제목이 차지하는 영역 (말풍선이 피해야 함) */
export function titleBox(p: Pick<AssParams, 'L' | 'opts' | 'title'>): Box | null {
  const { L, opts } = p;
  if (!opts.title.enabled || !p.title) return null;
  const s = sizeScale(L);
  const size = Math.round(opts.title.size * s);
  const lines = titleLines(p.title, L.width, size).length;
  const h = Math.round(lines * size * 1.25 + 30);
  const mv = titleMargin(L);
  return opts.title.position === 'top' ? { x: 0, y: mv - 15, w: L.width, h } : { x: 0, y: L.height - mv - h + 15, w: L.width, h };
}

/** 제목 줄나눔: 잘리지 않게 모든 줄을 쓴다 (최대 3줄, 넘치면 마지막 줄 말줄임) */
export function titleLines(title: string, width: number, size: number): string[] {
  const all = wrapLines(title, Math.max(6, Math.floor((width - 140) / size))).flat();
  if (all.length <= 3) return all.length ? all : [title];
  return [...all.slice(0, 2), all.slice(2).join(' ').slice(0, Math.max(6, Math.floor((width - 140) / size)) - 1) + '…'];
}

const sizeScale = (L: RenderLayout) => (L.height > L.width ? 1 : L.height === L.width ? 0.85 : 0.75);
const titleMargin = (L: RenderLayout) => (L.height > L.width ? 150 : L.height === L.width ? 40 : 40);

export function buildStudioAss(p: AssParams): string {
  const { tl, L, font, opts } = p;
  const W = L.width, H = L.height;
  const vertical = H > W;
  const s = sizeScale(L) * opts.subtitles.fontScale;
  const dlgSize = Math.round(70 * s), narSize = Math.round(60 * s), bubSize = Math.round(56 * s);
  const marginL = vertical ? 80 : 110, marginR = vertical ? 150 : 110; // 9:16 오른쪽 버튼 영역 피함
  const tBox = titleBox(p);
  // 기본 자리: 9:16 흐린 배경 배치는 원본 화면 바로 아래(대사)와 위(내레이션)
  const pos = opts.subtitles.position;
  let dlgAlign = 2, dlgMargin = vertical ? Math.round(H * 0.17) : 60;
  if (L.kind === 'blur' && L.fgW === W && pos === 'auto') { dlgAlign = 8; dlgMargin = L.videoBottom + 30; }
  if (pos === 'top') { dlgAlign = 8; dlgMargin = (tBox && opts.title.position === 'top' ? tBox.y + tBox.h : 60) + 20; }
  if (pos === 'middle') { dlgAlign = 5; dlgMargin = 0; }
  if (pos === 'bottom') { dlgAlign = 2; dlgMargin = vertical ? Math.round(H * 0.15) : 50; }
  let narAlign = 8, narMargin = vertical ? Math.round(H * 0.58) : 160;
  if (L.kind === 'blur' && L.fgW === W) {
    narAlign = 2; narMargin = H - L.videoTop + 18;
    if (H === W) { narAlign = 2; narMargin = 24; }
  }
  if (tBox && opts.title.position === 'top' && narAlign === 8) narMargin = Math.max(narMargin, tBox.y + tBox.h + 20);
  const box = (bg: string, op: number) => assColor(bg, op);
  const t = opts.title;
  const titleSize = Math.round(t.size * sizeScale(L));
  const styles = [
    `Style: Dialogue,${font},${dlgSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,5,1,${dlgAlign},${marginL},${marginR},${dlgMargin},1`,
    `Style: Narration,${font},${narSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,4,1,${narAlign},${marginL},${marginR},${narMargin},1`,
    `Style: Hook,${font},${Math.round(84 * sizeScale(L))},&H00FFFFFF,&H00FFFFFF,&H00000000,&H78000000,-1,0,0,0,100,100,0,0,1,6,2,8,70,70,${titleMargin(L) + 100},1`,
    // 투명 배경 말풍선: 반투명 상자(BorderStyle 3, 상자 색 = 외곽선 색)
    `Style: Bubble,${font},${bubSize},&H00FFFFFF,&H00FFFFFF,${box('#0B1020', 0.55)},&H00000000,-1,0,0,0,100,100,0,0,3,12,0,2,0,0,0,1`,
    `Style: TitleBox,${font},${titleSize},&HFF000000,&HFF000000,${box(t.bgColor, t.bgOpacity)},&HFF000000,-1,0,0,0,100,100,0,0,3,18,0,${t.position === 'top' ? 8 : 2},60,60,${titleMargin(L)},1`,
    `Style: Title,${font},${titleSize},${assColor(t.color)},&H00FFFFFF,${assColor(t.outline)},${assColor(t.outline, 0.6)},-1,0,0,0,100,100,0,0,1,${t.outlineWidth},2,${t.position === 'top' ? 8 : 2},60,60,${titleMargin(L)},1`,
  ];
  const lines: string[] = [];
  // 제목 (전체 길이 동안): 반투명 배경 상자 층 + 글자·테두리 층
  if (t.enabled && p.title) {
    const tl2 = titleLines(p.title, W, titleSize).map(escAss).join('\\N');
    if (t.bgOpacity > 0.02) lines.push(`Dialogue: 5,${assTime(0)},${assTime(tl.duration)},TitleBox,,0,0,0,,{\\fad(200,300)}${tl2}`);
    lines.push(`Dialogue: 6,${assTime(0)},${assTime(tl.duration)},Title,,0,0,0,,{\\fad(200,300)}${tl2}`);
  }
  if (opts.subtitles.enabled) {
    const maxChars = Math.floor((W - marginL - marginR) / dlgSize);
    let events = splitEvents(collectEvents(tl), maxChars);
    if (t.enabled && p.title) events = events.filter((e) => e.kind !== 'hook');
    for (const e of events) {
      const text = opts.subtitles.emphasis ? emphasize(e.lines, e.kind) : e.lines.map(escAss).join('\\N');
      if (e.kind === 'dialogue') {
        const color = opts.subtitles.speakerColors && e.speaker !== undefined ? SPEAKER_COLORS[e.speaker % SPEAKER_COLORS.length] : '#FFFFFF';
        const cTag = `{\\1c${assColor(color).replace('&H00', '&H')}&}`;
        const bubble = opts.subtitles.bubble && p.faces ? bubblePlacement(p, e, bubSize, tBox) : null;
        if (bubble) {
          lines.push(`Dialogue: 1,${assTime(e.start)},${assTime(e.end)},Bubble,,0,0,0,,{\\an2${bubble}}${cTag}${text}`);
          continue;
        }
        lines.push(`Dialogue: 0,${assTime(e.start)},${assTime(e.end)},Dialogue,,0,0,0,,${cTag}${text}`);
      } else if (e.kind === 'narration') {
        lines.push(`Dialogue: 1,${assTime(e.start)},${assTime(e.end)},Narration,,0,0,0,,{\\fad(100,120)}${text}`);
      } else {
        lines.push(`Dialogue: 2,${assTime(e.start)},${assTime(e.end)},Hook,,0,0,0,,{\\fad(120,200)}${text}`);
      }
    }
  }
  return `[Script Info]
; ASTRA DRAMA STUDIO 8.0 — 제목(Title) / 대사(Dialogue, 화자별 색) / 말풍선(Bubble) / 내레이션(Narration)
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

/**
 * 말풍선 자리: 말하는 사람 얼굴 바로 위(넘치면 얼굴 아래, 그래도 안 되면 옆). 얼굴을 가리지 않고 제목·화면 끝을 피한다.
 * 인물이 움직이면 \move로 따라간다. 얼굴을 못 찾으면 null (일반 자막 자리 사용)
 */
export function bubblePlacement(p: AssParams, e: SubEvent & { lines: string[] }, size: number, tBox: Box | null): string | null {
  if (!p.faces || e.srcStart === undefined || e.srcEnd === undefined) return null;
  const it = p.tl.items[e.item ?? 0];
  if (!it) return null;
  const mv = faceMotion(p.faces, e.srcStart, e.srcEnd);
  if (!mv) return null;
  const { L, info } = p;
  const vertical = L.height > L.width;
  const bw = Math.max(...e.lines.map((l) => visualLen(l))) * size + 24;
  const bh = e.lines.length * size * 1.2 + 24;
  const right = vertical ? 150 : 40, left = 30;
  const minY = (tBox && p.opts.title.position === 'top' ? tBox.y + tBox.h : 20) + 10;
  const maxY = (tBox && p.opts.title.position === 'bottom' ? tBox.y : L.height) - (vertical ? Math.round(L.height * 0.12) : 20);
  const visTop = L.kind === 'blur' ? L.videoTop : 0, visBot = L.kind === 'blur' ? L.videoBottom : L.height;
  const place = (f: { x: number; y: number; w: number; h: number }) => {
    const tl = mapPoint(L, info, f.x, f.y, it.focusX ?? 0.5);
    const br = mapPoint(L, info, f.x + f.w, f.y + f.h, it.focusX ?? 0.5);
    const cx = (tl.x + br.x) / 2;
    const faceTop = tl.y, faceBot = br.y, faceH = br.y - tl.y;
    // 얼굴이 화면 밖(잘린 영역)이면 사용하지 않음
    if (cx < 0 || cx > L.width || faceBot < visTop || faceTop > visBot) return null;
    let y = faceTop - faceH * 0.25 - 8; // 말풍선 아래쪽 끝 (\an2 기준)
    if (y - bh < Math.max(minY, visTop - (L.kind === 'blur' ? 0 : 0))) y = faceBot + faceH * 0.35 + bh; // 얼굴 아래(가슴 쪽)
    if (y > maxY) y = maxY;
    if (y - bh < minY) y = minY + bh;
    const x = Math.max(left + bw / 2, Math.min(L.width - right - bw / 2, cx));
    return { x: Math.round(x), y: Math.round(y) };
  };
  const a = place(mv.from), b = place(mv.to);
  if (!a) return null;
  if (!b || (Math.abs(a.x - b.x) < 12 && Math.abs(a.y - b.y) < 12)) return `\\pos(${a.x},${a.y})`;
  const dur = Math.round((e.end - e.start) * 1000);
  return `\\move(${a.x},${a.y},${b.x},${b.y},0,${dur})`;
}
