// FFmpeg 렌더링: 조각별 화면(9:16·16:9·1:1, 흐린 배경 또는 인물 중심 크롭) → 음향 믹스 → 자막·제목 입혀 최종 MP4
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { mustRun } from './exec';
import type { MusicPalette } from './genres';
import { RATIO_SIZE, type Ratio } from './options';
import type { Layout } from './subtitles';
import type { MediaInfo, Segment, Timeline, TimelineItem } from './types';

export type Mode = Ratio;

/** 출력 프레임 수 (30fps 기본, "원본 프레임 유지" 설정 시 원본 값) */
let FPS = 30;
export function setFps(fps: number): void { FPS = Math.max(15, Math.min(60, Math.round(fps * 1000) / 1000)); }
export function getFps(): number { return FPS; }

export interface RenderLayout extends Layout {
  fgW: number; fgH: number; scaledW: number;
  /** fill: 화면 전체 채움, blur: 원본 전체 + 흐린 배경, face: 인물 중심 크롭 */
  kind: 'fill' | 'blur' | 'face';
  /** face 크롭일 때 원본을 이 높이로 키운 뒤 가로를 자른다 */
  scaledH: number;
}

/**
 * 화면 배치.
 * - 원본과 출력 비율이 거의 같으면 꽉 채움
 * - face: 원본을 출력 높이에 맞춰 키운 뒤 인물 얼굴 쪽으로 가로를 잘라 전체 화면 (조각마다 얼굴 위치를 따라감)
 * - blur: 원본을 거의 다 보여주고(양옆 6%만 자름) 남는 곳은 같은 장면을 흐리게 → 얼굴이 잘리지 않음
 */
export function layoutFor(mode: Mode, info: MediaInfo, crop: 'blur' | 'face' = 'blur'): RenderLayout {
  const { w: W, h: H } = RATIO_SIZE[mode];
  const src = info.width / Math.max(1, info.height);
  const dst = W / H;
  const even = (x: number) => Math.round(x / 2) * 2;
  if (Math.abs(src - dst) / dst < 0.06) return { width: W, height: H, videoTop: 0, videoBottom: H, fgW: W, fgH: H, scaledW: W, scaledH: H, kind: 'fill' };
  if (crop === 'face' && dst < src) return { width: W, height: H, videoTop: 0, videoBottom: H, fgW: W, fgH: H, scaledW: even(H * src), scaledH: H, kind: 'face' };
  if (dst < src) {
    // 세로·정사각 출력에 가로 원본: 폭을 1.12배로 키워 가운데(9:16은 살짝 위)에
    const scaledW = even(W * 1.12);
    const fgH = Math.min(even(H * 0.68), even(scaledW / src));
    const center = mode === '9x16' ? 900 : H / 2;
    const videoTop = even(center - fgH / 2);
    return { width: W, height: H, videoTop, videoBottom: videoTop + fgH, fgW: W, fgH, scaledW, scaledH: fgH, kind: 'blur' };
  }
  // 가로 출력에 세로 원본: 높이에 맞춰 가운데, 양옆은 흐린 배경
  const fgW = Math.min(W, even(H * src));
  return { width: W, height: H, videoTop: 0, videoBottom: H, fgW, fgH: H, scaledW: fgW, scaledH: H, kind: 'blur' };
}

/** 원본 비율 좌표(0~1) → 출력 화면 좌표 */
export function mapPoint(L: RenderLayout, info: MediaInfo, x: number, y: number, focus = 0.5): { x: number; y: number } {
  const src = info.width / Math.max(1, info.height);
  if (L.kind === 'fill') {
    // 꽉 채움: 짧은 쪽 기준으로 확대 후 가운데 자름
    const sW = Math.max(L.width, L.height * src), sH = sW / src;
    return { x: x * sW - (sW - L.width) / 2, y: y * sH - (sH - L.height) / 2 };
  }
  if (L.kind === 'face') {
    const off = cropOffset(L, focus);
    return { x: x * L.scaledW - off, y: y * L.height };
  }
  if (L.fgW === L.width) {
    // 가로 원본을 폭 기준으로 키워 가운데 자른 배치
    const sH = L.scaledW / src;
    return { x: x * L.scaledW - (L.scaledW - L.width) / 2, y: L.videoTop + y * sH - (sH - L.fgH) / 2 };
  }
  const left = (L.width - L.fgW) / 2;
  return { x: left + x * L.fgW, y: y * L.height };
}

export function cropOffset(L: RenderLayout, focus: number): number {
  return Math.round(Math.max(0, Math.min(L.scaledW - L.width, focus * L.scaledW - L.width / 2)));
}

export const DEFAULT_GRADE = 'eq=contrast=1.06:saturation=1.05:gamma=0.98';

function itemVideoFilter(it: TimelineItem, L: RenderLayout, grade: string): string {
  const n = Math.max(1, Math.round(it.outDuration * FPS));
  const D = Math.max(0.1, it.outDuration).toFixed(3);
  const head = [`setpts=(PTS-STARTPTS)/${it.speed}`, `fps=${FPS}`];
  if (it.freeze > 0.01) head.push(`tpad=start_duration=${it.freeze.toFixed(3)}:start_mode=clone`);
  head.push('tpad=stop_duration=2:stop_mode=clone', `trim=end_frame=${n}`, 'setsar=1');
  const F = it.freeze.toFixed(3);
  // 자연스러운 확대: 핵심 장면은 전체 길이에 걸쳐 6%, 정지 화면은 서서히, 슬로모션은 8%
  const zf = it.slowmo ? `(1+0.08*t/${D})` : it.zoom ? `(1+0.06*t/${D})` : it.freeze > 0.3 ? `(1+0.05*min(t/${F},1))` : '';
  const look = `${grade},unsharp=5:5:0.35:5:5:0`;
  const W = L.width, H = L.height;
  if (L.kind === 'fill') {
    const v = zf
      ? `scale=w='trunc(max(${W},${H}*a)*${zf}/2)*2':h=-2:eval=frame,crop=${W}:${H}:(in_w-${W})/2:(in_h-${H})/2`
      : `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
    return `[0:v]${head.join(',')},${v},${look},format=yuv420p[v]`;
  }
  if (L.kind === 'face') {
    const fx = it.focusX ?? 0.5;
    const off = cropOffset(L, fx);
    const v = zf
      ? `scale=w='trunc(${L.scaledW}*${zf}/2)*2':h=-2:eval=frame,crop=${W}:${H}:'min(max(0,${fx}*in_w-${W / 2}),in_w-${W})':(in_h-${H})/2`
      : `scale=${L.scaledW}:${L.scaledH},crop=${W}:${H}:${off}:0`;
    return `[0:v]${head.join(',')},${v},${look},format=yuv420p[v]`;
  }
  const bgSmall = `scale=${Math.round(W / 4 / 2) * 2}:${Math.round(H / 4 / 2) * 2}`;
  const fg = L.fgW === W
    ? `scale=${zf ? `w='trunc(${L.scaledW}*${zf}/2)*2':h=-2:eval=frame` : `w=${L.scaledW}:h=-2`},crop=${L.fgW}:${L.fgH}:(in_w-${L.fgW})/2:(in_h-${L.fgH})/2`
    : `scale=${zf ? `w=-2:h='trunc(${H}*${zf}/2)*2':eval=frame` : `w=-2:h=${H}`},crop=${L.fgW}:${L.fgH}:(in_w-${L.fgW})/2:(in_h-${L.fgH})/2`;
  const x = L.fgW === W ? 0 : Math.round((W - L.fgW) / 2);
  return [
    `[0:v]${head.join(',')},split[a][b]`,
    `[a]${bgSmall}:force_original_aspect_ratio=increase,crop=${Math.round(W / 4 / 2) * 2}:${Math.round(H / 4 / 2) * 2},boxblur=10:2,scale=${W}:${H},eq=brightness=-0.12:saturation=0.7[bg]`,
    `[b]${fg},${look}[fg]`,
    `[bg][fg]overlay=${x}:${L.videoTop}:shortest=1,format=yuv420p[v]`,
  ].join(';');
}

export async function renderItem(ffmpeg: string, src: string, it: TimelineItem, L: RenderLayout, out: string, grade = DEFAULT_GRADE) {
  const span = Math.max(0.05, it.srcEnd - it.srcStart);
  await mustRun(`조각 ${it.index + 1} 렌더링(${L.width}x${L.height})`, ffmpeg, [
    '-y', '-v', 'error', '-ss', it.srcStart.toFixed(3), '-t', (span + 0.1).toFixed(3), '-i', src,
    '-filter_complex', itemVideoFilter(it, L, grade), '-map', '[v]', '-an',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', String(FPS), out,
  ]);
}

const hasSpeech = (segs: Segment[], a: number, b: number) => segs.some((s) => s.end > a && s.start < b);

export interface AudioPlan { lead: number[]; tail: number[] }

export function planAudioHandles(tl: Timeline, segs: Segment[], duration: number): AudioPlan {
  const lead: number[] = [], tail: number[] = [];
  const H = 0.3;
  tl.items.forEach((it, i) => {
    const prev = tl.items[i - 1], next = tl.items[i + 1];
    const canLead = i > 0 && !it.slowmo && it.transitionIn === 0 && it.freeze < 0.01 && it.srcStart >= H && !hasSpeech(segs, it.srcStart - H, it.srcStart) && !!prev && !prev.slowmo;
    const canTail = !!next && !it.slowmo && !next.slowmo && next.transitionIn === 0 && it.srcEnd + H <= duration && !hasSpeech(segs, it.srcEnd, it.srcEnd + H);
    lead.push(canLead ? H : 0);
    tail.push(canTail ? H : 0);
  });
  return { lead, tail };
}

/** 내레이션 시작 시각 */
export const narStart = (it: TimelineItem) => it.outStart + it.transitionIn + 0.1;

export interface AudioOptions {
  ffmpeg: string; src: string; tl: Timeline; segs: Segment[]; info: MediaInfo; work: string; out: string; narrationOut: string;
  /** auto = 장르별 합성 음악, file = 사용자 음원(라이선스 확인), none = 음악 없음, original_only = 원본 소리만 */
  musicMode: 'auto' | 'file' | 'none' | 'original_only';
  bgm?: string;
  palette: MusicPalette;
  musicVolume: number;
  sfx: boolean;
  narrationVolume: number;
}

/** 직접 합성한 배경음악 (외부 음원 없음 → 저작권 문제 없음). 결과 라벨 [music] */
export function synthMusic(palette: MusicPalette, D: number, marks: { rising: number; climax: number; ending: number }, env: string): string[] {
  const T = (x: number) => x.toFixed(3);
  const f: string[] = [];
  const { rising, climax, ending } = marks;
  const pulseOn = rising >= 0 ? `between(t,${T(rising)},${T(Math.max(rising, climax >= 0 ? climax - 1.1 : D))})` : '0';
  const padOn = ending >= 0 ? `gte(t,${T(ending)})` : `gte(t,${T(Math.max(0, D - 6))})`;
  const fade = `*clip((${T(D)}-t)/2,0,1)*clip(t/0.8,0,1)`;
  const drone = (freqs: number[], w: string) => {
    freqs.forEach((fr, i) => f.push(`sine=f=${fr}:r=48000:d=${T(D)}[o${i}]`));
    f.push(`anoisesrc=c=brown:r=48000:a=0.5:d=${T(D)},lowpass=f=260,lowpass=f=260[on]`);
    f.push(`${freqs.map((_x, i) => `[o${i}]`).join('')}[on]amix=inputs=${freqs.length + 1}:weights=${w}:normalize=0,tremolo=f=0.18:d=0.35,volume=1.6[drone0]`);
  };
  if (palette === 'tense' || palette === 'dark' || palette === 'trailer') {
    drone(palette === 'dark' ? [41.2, 55, 58.27] : [55, 82.41, 110], palette === 'dark' ? '1 0.7 0.3 0.6' : '1 0.6 0.25 0.5');
    const beat = palette === 'trailer' ? 0.7 : 0.86;
    f.push(`aevalsrc='${pulseOn}*(0.55*sin(2*PI*50*t)*exp(-10*mod(t,${beat}))+0.35*sin(2*PI*50*t)*exp(-10*mod(t-0.24,${beat}))*gte(mod(t,${beat}),0.24))':s=48000:d=${T(D)}[pulse]`);
    f.push(`aevalsrc='${padOn}*0.05*(sin(2*PI*220*t)+0.8*sin(2*PI*261.63*t)+0.6*sin(2*PI*329.63*t))*(0.75+0.25*sin(2*PI*0.25*t))':s=48000:d=${T(D)},lowpass=f=1200[pad]`);
    f.push(`[drone0]volume='${env}${fade}':eval=frame[dr]`, `[dr][pulse][pad]amix=inputs=3:normalize=0,aformat=channel_layouts=stereo[music]`);
  } else if (palette === 'action') {
    const kick = `sin(2*PI*(45+80*exp(-30*mod(t,0.5)))*mod(t,0.5))*exp(-9*mod(t,0.5))`;
    const hat = `(random(0)*2-1)*exp(-45*mod(t,0.25))*0.12`;
    f.push(`aevalsrc='0.6*${kick}':s=48000:d=${T(D)}[kick]`, `aevalsrc='${hat}':s=48000:d=${T(D)},highpass=f=6000[hat]`);
    f.push(`aevalsrc='0.22*sin(2*PI*if(lt(mod(t,4),2),55,49)*t)*(0.6+0.4*exp(-4*mod(t,0.5)))':s=48000:d=${T(D)},lowpass=f=300[bass]`);
    f.push(`[kick][hat][bass]amix=inputs=3:normalize=0,volume='${env}${fade}':eval=frame,aformat=channel_layouts=stereo[music]`);
  } else if (palette === 'emotional') {
    const k = 'mod(floor(t/4),4)';
    const root = `if(eq(${k},0),130.81,if(eq(${k},1),110,if(eq(${k},2),87.31,98)))`;
    f.push(`aevalsrc='0.10*(sin(2*PI*${root}*t)+0.7*sin(2*PI*${root}*1.5*t)+0.5*sin(2*PI*${root}*2*t)+0.35*sin(2*PI*${root}*2.52*t))*(0.8+0.2*sin(2*PI*0.25*t))':s=48000:d=${T(D)},lowpass=f=1500,aecho=0.8:0.6:120:0.3[pads]`);
    f.push(`aevalsrc='0.07*sin(2*PI*${root}*4*if(lt(mod(t,1),0.5),1,1.5)*t)*exp(-3*mod(t,0.5))':s=48000:d=${T(D)},lowpass=f=2500[keys]`);
    f.push(`[pads][keys]amix=inputs=2:normalize=0,volume='${env}${fade}':eval=frame,aformat=channel_layouts=stereo[music]`);
  } else {
    // light: 통통 튀는 장조 아르페지오
    const step = 'mod(floor(t*4),4)';
    const note = `261.63*if(eq(${step},0),1,if(eq(${step},1),1.26,if(eq(${step},2),1.498,2)))*if(lt(mod(t,8),4),1,1.335)`;
    f.push(`aevalsrc='0.12*sin(2*PI*${note}*t)*exp(-7*mod(t,0.25))':s=48000:d=${T(D)}[arp]`);
    f.push(`aevalsrc='0.25*sin(2*PI*(50+60*exp(-30*mod(t,1)))*mod(t,1))*exp(-8*mod(t,1))':s=48000:d=${T(D)}[bump]`);
    f.push(`[arp][bump]amix=inputs=2:normalize=0,volume='${env}${fade}':eval=frame,aformat=channel_layouts=stereo[music]`);
  }
  return f;
}

export async function renderAudio(opts: AudioOptions): Promise<{ notes: string[]; hasNarration: boolean }> {
  const { tl, info } = opts;
  const D = tl.duration;
  const notes: string[] = [];
  const handles = planAudioHandles(tl, opts.segs, info.duration);
  const args = ['-y', '-v', 'error', '-i', opts.src];
  const narItems = tl.items.filter((it) => it.narration?.file);
  for (const it of narItems) args.push('-i', it.narration!.file!);
  const useFile = opts.musicMode === 'file' && opts.bgm;
  let bgmIdx = -1;
  if (useFile) { bgmIdx = 1 + narItems.length; args.push('-stream_loop', '-1', '-i', opts.bgm!); }
  const withMusic = opts.musicMode === 'auto' || !!useFile;
  const withSfx = opts.sfx && opts.musicMode !== 'original_only' && opts.musicMode !== 'none';

  const f: string[] = [];
  const voices: string[] = [];
  const audible = tl.items.filter((it) => !it.slowmo);
  if (info.hasAudio && audible.length) {
    f.push(`[0:a]aresample=48000,aformat=channel_layouts=stereo,asplit=${audible.length}${audible.map((_x, i) => `[s${i}]`).join('')}`);
    let k = 0;
    tl.items.forEach((it, i) => {
      if (it.slowmo) return;
      const L = handles.lead[i], R = handles.tail[i];
      const a0 = it.srcStart - L, a1 = it.srcEnd + R;
      const len = (a1 - a0) / it.speed;
      const place = it.outStart + it.freeze - L / it.speed;
      const fi = Math.max(0.04, L ? L / it.speed : it.transitionIn || 0.03);
      const next = tl.items[i + 1];
      const fo = Math.max(0.05, R ? R / it.speed : next?.transitionIn || 0.08);
      const chain = [`atrim=start=${a0.toFixed(3)}:end=${a1.toFixed(3)}`, 'asetpts=PTS-STARTPTS'];
      if (it.speed !== 1) chain.push(`atempo=${it.speed}`);
      if (it.narration) {
        const ns = narStart(it) - place, ne = ns + it.narration.duration + 0.1;
        chain.push(`volume='1-0.75*clip((t-${(ns - 0.2).toFixed(3)})/0.2,0,1)*clip((${(ne + 0.3).toFixed(3)}-t)/0.3,0,1)':eval=frame`);
      }
      chain.push(`afade=t=in:d=${fi.toFixed(3)}`, `afade=t=out:st=${Math.max(0, len - fo).toFixed(3)}:d=${fo.toFixed(3)}`);
      chain.push(`adelay=delays=${Math.max(0, Math.round(place * 1000))}:all=1`);
      f.push(`[s${k}]${chain.join(',')}[d${k}]`);
      voices.push(`[d${k}]`);
      k++;
    });
  } else if (!info.hasAudio) notes.push('원본 소리가 없어 대사 음성 없이 만듭니다.');
  const narLabels: string[] = [];
  narItems.forEach((it, k) => {
    const ms = Math.round(narStart(it) * 1000);
    f.push(`[${k + 1}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=delays=${ms}:all=1,volume=${(1.15 * opts.narrationVolume).toFixed(3)}[n${k}]`);
    narLabels.push(`[n${k}]`);
  });
  if (narLabels.length) {
    f.push(`${narLabels.join('')}amix=inputs=${narLabels.length}:normalize=0:duration=longest,asplit[nv][nonly]`);
    f.push(`[nonly]apad=whole_dur=${D.toFixed(3)},atrim=end=${D.toFixed(3)}[narr]`);
    voices.push('[nv]');
  }
  if (!voices.length) f.push(`anullsrc=r=48000:cl=stereo:d=${D.toFixed(3)}[vmix]`);
  else f.push(`${voices.join('')}amix=inputs=${voices.length}:normalize=0:duration=longest,apad=whole_dur=${D.toFixed(3)},atrim=end=${D.toFixed(3)},asplit[vmix][key]`);

  const secStart = (s: string) => tl.items.find((it) => it.section === s)?.outStart ?? -1;
  const climax = secStart('climax'), rising = secStart('rising'), ending = secStart('ending');
  const T = (x: number) => x.toFixed(3);
  const envParts = [
    `if(lt(t,${T(Math.max(3, tl.items[1]?.outStart ?? 3))}),0.55`,
    rising >= 0 ? `if(lt(t,${T(rising)}),0.40` : null,
    climax >= 0 ? `if(lt(t,${T(Math.max(0, climax - 1.1))}),0.55` : null,
    climax >= 0 ? `if(lt(t,${T(climax)}),0.04` : null,
    ending >= 0 ? `if(lt(t,${T(ending)}),0.70` : null,
    `0.35`,
  ].filter(Boolean) as string[];
  const env = `${opts.musicVolume.toFixed(3)}*(${envParts.join(',') + ')'.repeat(envParts.length - 1)})`;
  const musicParts: string[] = [];
  if (withMusic) {
    if (bgmIdx >= 0) f.push(`[${bgmIdx}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=end=${T(D)},asetpts=PTS-STARTPTS,volume='${env}*clip((${T(D)}-t)/2,0,1)':eval=frame,volume=0.6[music]`);
    else f.push(...synthMusic(opts.palette, D, { rising, climax, ending }, env));
    musicParts.push('[music]');
  }
  if (withSfx) {
    // 효과음은 꼭 필요한 곳에만: 시작 순간, 핵심 직전 긴장 상승음, 핵심(반전) 타격음, 액션은 장면 전환 바람 소리 최대 4번
    const sfx: string[] = [];
    const boom = (t0: number, k: string) => f.push(`aevalsrc='0.5*sin(2*PI*42*t)*exp(-3.5*t)+0.15*sin(2*PI*84*t)*exp(-6*t)':s=48000:d=1.6,aformat=channel_layouts=stereo,adelay=delays=${Math.round(t0 * 1000)}:all=1[${k}]`);
    boom(0, 'fx0'); sfx.push('[fx0]');
    if (climax >= 0) {
      boom(climax, 'fx1'); sfx.push('[fx1]');
      if (climax > 2) {
        f.push(`anoisesrc=c=pink:r=48000:a=0.25:d=1.5,highpass=f=800,volume='0.6*(t/1.5)^2':eval=frame,aformat=channel_layouts=stereo,adelay=delays=${Math.round((climax - 1.5) * 1000)}:all=1[fx2]`);
        sfx.push('[fx2]');
      }
    }
    if (opts.palette === 'action') {
      tl.items.filter((it) => it.transitionIn > 0 && it.section !== 'climax').slice(0, 4).forEach((it, k) => {
        f.push(`anoisesrc=c=white:r=48000:a=0.2:d=0.45,bandpass=f=1800:w=1400,volume='sin(PI*t/0.45)':eval=frame,aformat=channel_layouts=stereo,adelay=delays=${Math.round(Math.max(0, it.outStart - 0.2) * 1000)}:all=1[fw${k}]`);
        sfx.push(`[fw${k}]`);
      });
    }
    f.push(`${sfx.join('')}amix=inputs=${sfx.length}:normalize=0,volume=${Math.min(1.5, opts.musicVolume).toFixed(3)}[sfxall]`);
    musicParts.push('[sfxall]');
  }
  if (musicParts.length) {
    f.push(`${musicParts.join('')}amix=inputs=${musicParts.length}:normalize=0:duration=longest,apad=whole_dur=${T(D)},atrim=end=${T(D)}[mus]`);
    if (voices.length) {
      // 대사·내레이션이 나올 때 배경음악 자동 감소
      f.push(`[mus][key]sidechaincompress=threshold=0.015:ratio=12:attack=15:release=400:makeup=1[duck]`);
      f.push(`[vmix][duck]amix=inputs=2:normalize=0:duration=first,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,atrim=end=${T(D)}[mix]`);
    } else f.push(`[vmix][mus]amix=inputs=2:normalize=0:duration=first,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,atrim=end=${T(D)}[mix]`);
  } else {
    if (voices.length) f.push('[key]anullsink');
    f.push(`[vmix]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,atrim=end=${T(D)}[mix]`);
  }
  const graph = join(opts.work, 'audio_graph.txt');
  writeFileSync(graph, f.join(';\n'), 'utf8');
  const outArgs = ['-map', '[mix]', '-c:a', 'pcm_s16le', '-ar', '48000', opts.out];
  if (narLabels.length) outArgs.push('-map', '[narr]', '-c:a', 'pcm_s16le', '-ar', '48000', opts.narrationOut);
  await mustRun('음향 믹싱', opts.ffmpeg, [...args, '-filter_complex_script', graph, ...outArgs]);
  if (!narLabels.length) notes.push('내레이션이 없어 narration.wav는 무음 파일로 만듭니다.');
  return { notes, hasNarration: narLabels.length > 0 };
}

/** FFmpeg 필터 안에서 쓸 경로 (Windows C:\ 경로의 콜론과 역슬래시 처리) */
export function filterPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

export function defaultFontsDir(): string | null {
  const cands = process.platform === 'win32' ? ['C:/Windows/Fonts'] : ['/usr/share/fonts/truetype/nanum', '/usr/share/fonts/opentype/noto', '/usr/share/fonts'];
  return cands.find((d) => existsSync(d)) ?? null;
}

export async function assemble(opts: {
  ffmpeg: string; tl: Timeline; itemFiles: string[]; audio: string; ass: string | null; fontsDir: string | null; out: string; work: string; maxrate?: string;
}) {
  const { tl } = opts;
  const args = ['-y', '-v', 'error'];
  for (const f of opts.itemFiles) args.push('-i', f);
  args.push('-i', opts.audio);
  const f: string[] = [];
  tl.items.forEach((_it, i) => f.push(`[${i}:v]setpts=PTS-STARTPTS,fps=${FPS},settb=AVTB,format=yuv420p[i${i}]`));
  let cur = '[i0]';
  tl.items.forEach((it, i) => {
    if (i === 0) return;
    const lbl = `[x${i}]`;
    if (it.transitionIn > 0) f.push(`${cur}[i${i}]xfade=transition=fade:duration=${it.transitionIn}:offset=${it.outStart.toFixed(3)},settb=AVTB${lbl}`);
    else f.push(`${cur}[i${i}]concat=n=2:v=1:a=0,settb=AVTB${lbl}`);
    cur = lbl;
  });
  f.push(`${cur}fade=t=out:st=${Math.max(0, tl.duration - 1).toFixed(3)}:d=1[fin]`);
  const fonts = opts.fontsDir ? `:fontsdir='${filterPath(opts.fontsDir)}'` : '';
  f.push(opts.ass ? `[fin]ass='${filterPath(basename(opts.ass))}'${fonts},format=yuv420p[v]` : '[fin]format=yuv420p[v]');
  const graph = join(opts.work, `video_graph_${basename(opts.out, '.mp4')}.txt`);
  writeFileSync(graph, f.join(';\n'), 'utf8');
  await mustRun('최종 영상 렌더링', opts.ffmpeg, [...args, '-filter_complex_script', graph, '-map', '[v]', '-map', `${opts.itemFiles.length}:a`,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-maxrate', opts.maxrate ?? '12M', '-bufsize', '24M', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-t', tl.duration.toFixed(3), '-movflags', '+faststart', opts.out], { cwd: opts.work });
}

/** 원본 컷별 영상 (CapCut에서 직접 편집할 때 사용) */
export async function exportCuts(ffmpeg: string, src: string, tl: Timeline, dir: string): Promise<string[]> {
  mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  for (const it of tl.items) {
    const name = `${String(it.index + 1).padStart(2, '0')}_${it.section}${it.slowmo ? '_slowmo' : ''}_${fmt(it.srcStart)}-${fmt(it.srcEnd)}.mp4`;
    const out = join(dir, name);
    await mustRun(`컷 영상 ${name}`, ffmpeg, ['-y', '-v', 'error', '-ss', it.srcStart.toFixed(3), '-t', Math.max(0.1, it.srcEnd - it.srcStart).toFixed(3), '-i', src,
      '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-maxrate', '16M', '-bufsize', '32M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', out]);
    files.push(out);
  }
  return files;
}

const fmt = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}m${String(Math.floor(s % 60)).padStart(2, '0')}s`;

/** 썸네일 PNG (1280x720): 원본 장면 한 프레임(인물 쪽으로 맞춤) + 큰 문구 */
export async function renderThumbnailPng(opts: { ffmpeg: string; src: string; at: number; focus: number; ass: string; fontsDir: string | null; out: string; work: string; grade: string }) {
  const fonts = opts.fontsDir ? `:fontsdir='${filterPath(opts.fontsDir)}'` : '';
  const g = `[0:v]scale=w='max(1280,720*a)':h=-2,crop=1280:720:'min(max(0,${opts.focus.toFixed(3)}*in_w-640),in_w-1280)':(in_h-720)/2,${opts.grade},eq=brightness=-0.04,unsharp=5:5:0.6:5:5:0,ass='${filterPath(basename(opts.ass))}'${fonts}[v]`;
  await mustRun('썸네일 만들기', opts.ffmpeg, ['-y', '-v', 'error', '-ss', opts.at.toFixed(3), '-i', opts.src, '-filter_complex', g, '-map', '[v]', '-frames:v', '1', opts.out], { cwd: opts.work });
}
