// FFmpeg 렌더링: 조각별 화면 → 음향 믹스(대사·J/L컷·내레이션·배경음악·효과음) → 자막 입혀 최종 MP4
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { mustRun } from './exec';
import type { Layout } from './subtitles';
import type { MediaInfo, Segment, Timeline, TimelineItem } from './types';
import { cropXExpr } from './face';

export const FPS = 30;
export type Mode = '9x16' | '16x9';
/** 세로 화면 방식: blur=원본 전체+흐린 배경(잘림 없음) / face=얼굴을 따라가며 화면 가득 */
export type Framing = 'blur' | 'face';

/** 9:16 화면 배치: 가로 영상은 가운데(살짝 위)에 크게, 위아래는 같은 장면을 흐리게 채운다 → 얼굴이 잘리지 않음 */
export function layoutFor(mode: Mode, info: MediaInfo, framing: Framing = 'blur'): Layout & { fgW: number; fgH: number; scaledW: number; fill: boolean } {
  if (mode === '16x9') return { width: 1920, height: 1080, videoTop: 0, videoBottom: 1080, fgW: 1920, fgH: 1080, scaledW: 1920, fill: false };
  const aspect = info.width / Math.max(1, info.height);
  if (aspect < 0.8 || framing === 'face') {
    // 이미 세로 영상: 화면 전체를 채우고 자막은 가운데 아래 쪽에
    return { width: 1080, height: 1920, videoTop: 560, videoBottom: 1240, fgW: 1080, fgH: 1920, scaledW: 1080, fill: true };
  }
  // 양옆을 6%씩만 잘라(1.12배) 인물을 조금 더 크게. 얼굴이 화면 끝에 있는 경우가 드물어 안전한 범위
  const scaledW = 1210;
  const fgH = Math.min(1300, Math.round((scaledW / aspect) / 2) * 2);
  const center = 900;
  const videoTop = Math.round((center - fgH / 2) / 2) * 2;
  return { width: 1080, height: 1920, videoTop, videoBottom: videoTop + fgH, fgW: 1080, fgH, scaledW, fill: false };
}

/** 영화 같은 자연스러운 색감 (과한 필터 없이 대비·채도·선명도만 살짝) */
const SHARP = 'unsharp=5:5:0.35:5:5:0';
const GRADE = 'eq=contrast=1.06:saturation=1.05:gamma=0.98,' + SHARP;
/** 색보정 프리셋: 자연 / 따뜻함 / 차가움 / 영화톤 */
export type Grade = 'natural' | 'warm' | 'cool' | 'film';
export const GRADES: Record<Grade, string> = {
  natural: GRADE,
  warm: 'eq=contrast=1.05:saturation=1.08:gamma=0.98,colorbalance=rs=0.04:gs=0.01:bs=-0.04:rm=0.03:bm=-0.03:rh=0.02:bh=-0.02,' + SHARP,
  cool: 'eq=contrast=1.06:saturation=0.97:gamma=0.98,colorbalance=rs=-0.03:bs=0.05:rm=-0.02:bm=0.03:bh=0.02,' + SHARP,
  film: 'eq=contrast=1.12:saturation=0.88:gamma=0.96,colorbalance=rs=0.03:bs=-0.03:rh=-0.02:bh=0.04,vignette=angle=PI/5,' + SHARP,
};
export const GRADE_LABEL: Record<Grade, string> = { natural: '자연', warm: '따뜻함', cool: '차가움', film: '영화톤' };

function itemVideoFilter(it: TimelineItem, mode: Mode, L: ReturnType<typeof layoutFor>, info: MediaInfo, grade: Grade = 'natural'): string {
  const GRADE = GRADES[grade] ?? GRADES.natural;
  const n = Math.round(it.outDuration * FPS);
  const D = Math.max(0.1, it.outDuration).toFixed(3);
  const head = [`setpts=(PTS-STARTPTS)/${it.speed}`, `fps=${FPS}`];
  if (it.freeze > 0.01) head.push(`tpad=start_duration=${it.freeze.toFixed(3)}:start_mode=clone`);
  head.push('tpad=stop_duration=2:stop_mode=clone', `trim=end_frame=${n}`, 'setsar=1');
  // 천천히 확대(핵심 장면만, 전체 길이에 걸쳐 5%)
  const F = it.freeze.toFixed(3);
  const zf = it.zoom ? `(1+0.05*t/${D})` : it.freeze > 0.3 ? `(1+0.05*min(t/${F},1))` : '';
  const zoomW = (w: number) => (zf ? `w='trunc(${w}*${zf}/2)*2':h=-2:eval=frame` : `w=${w}:h=-2`);
  if (mode === '16x9') {
    const v = zf
      ? `scale=${zoomW(1920)},crop=1920:1080:(in_w-1920)/2:(in_h-1080)/2`
      : 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:-1:-1:black';
    return `[0:v]${head.join(',')},${v},${GRADE},format=yuv420p[v]`;
  }
  if (L.fill && info.width / Math.max(1, info.height) >= 0.8) {
    // 얼굴 중심: 높이를 1920에 맞추고 얼굴 위치를 따라 1080 폭으로 잘라낸다
    const sc = zf ? `scale=w=-2:h='trunc(1920*${zf}/2)*2':eval=frame` : 'scale=-2:1920';
    const v = `${sc},crop=1080:1920:x='${cropXExpr(it.faceKeys ?? [], 1080)}':y='(in_h-1920)/2'`;
    return `[0:v]${head.join(',')},${v},${GRADE},format=yuv420p[v]`;
  }
  if (L.fill) {
    const v = 'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920';
    return `[0:v]${head.join(',')},${v},${GRADE},format=yuv420p[v]`;
  }
  return [
    `[0:v]${head.join(',')},split[a][b]`,
    // 배경: 같은 장면을 작게 줄여 흐리게 → 빠르고 부드럽다
    `[a]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=10:2,scale=1080:1920,eq=brightness=-0.12:saturation=0.7[bg]`,
    `[b]scale=${zoomW(L.scaledW)},crop=${L.fgW}:${L.fgH}:(in_w-${L.fgW})/2:(in_h-${L.fgH})/2,${GRADE}[fg]`,
    `[bg][fg]overlay=0:${L.videoTop}:shortest=1,format=yuv420p[v]`,
  ].join(';');
}

export async function renderItem(ffmpeg: string, src: string, it: TimelineItem, mode: Mode, info: MediaInfo, out: string, framing: Framing = 'blur', grade: Grade = 'natural') {
  const L = layoutFor(mode, info, framing);
  const span = Math.max(0.05, it.srcEnd - it.srcStart);
  await mustRun(`조각 ${it.index + 1} 렌더링(${mode})`, ffmpeg, [
    '-y', '-v', 'error', '-ss', it.srcStart.toFixed(3), '-t', (span + 0.1).toFixed(3), '-i', src,
    '-filter_complex', itemVideoFilter(it, mode, L, info, grade), '-map', '[v]', '-an',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', String(FPS), out,
  ]);
}

const hasSpeech = (segs: Segment[], a: number, b: number) => segs.some((s) => s.end > a && s.start < b);

export interface AudioPlan {
  /** 조각마다 원본 소리 앞뒤 여유 (J컷: 다음 장면 소리가 먼저, L컷: 앞 장면 소리가 조금 더) */
  lead: number[];
  tail: number[];
}

export function planAudioHandles(tl: Timeline, segs: Segment[], duration: number): AudioPlan {
  const lead: number[] = [], tail: number[] = [];
  const H = 0.3;
  tl.items.forEach((it, i) => {
    const prev = tl.items[i - 1], next = tl.items[i + 1];
    // 바로 전환되는 곳에서만, 앞뒤 여유 구간에 다른 대사가 없을 때만 (엉뚱한 대사가 새어 나오지 않게)
    const canLead = i > 0 && it.transitionIn === 0 && it.freeze < 0.01 && it.srcStart >= H && !hasSpeech(segs, it.srcStart - H, it.srcStart) && !!prev;
    const canTail = !!next && next.transitionIn === 0 && it.srcEnd + H <= duration && !hasSpeech(segs, it.srcEnd, it.srcEnd + H);
    lead.push(canLead ? H : 0);
    tail.push(canTail ? H : 0);
  });
  return { lead, tail };
}

/** 내레이션 시작 시각 */
export const narStart = (it: TimelineItem) => it.outStart + it.transitionIn + 0.1;

export async function renderAudio(opts: {
  ffmpeg: string; src: string; tl: Timeline; segs: Segment[]; info: MediaInfo; work: string; bgm?: string; out: string; narrationOut: string;
}): Promise<{ notes: string[] }> {
  const { tl, info } = opts;
  const D = tl.duration;
  const notes: string[] = [];
  const handles = planAudioHandles(tl, opts.segs, info.duration);
  const args = ['-y', '-v', 'error', '-i', opts.src];
  const narItems = tl.items.filter((it) => it.narration?.file);
  for (const it of narItems) args.push('-i', it.narration!.file!);
  let bgmIdx = -1;
  if (opts.bgm) { bgmIdx = 1 + narItems.length; args.push('-stream_loop', '-1', '-i', opts.bgm); }

  const f: string[] = [];
  const voices: string[] = [];
  if (info.hasAudio) {
    f.push(`[0:a]aresample=48000,aformat=channel_layouts=stereo,asplit=${tl.items.length}${tl.items.map((_x, i) => `[s${i}]`).join('')}`);
    tl.items.forEach((it, i) => {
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
        // 내레이션 동안 원본 소리를 부드럽게 낮춘다 (대사를 덮지 않게 내레이션은 대사 없는 자리에 둔다)
        const ns = narStart(it) - place, ne = ns + it.narration.duration + 0.1;
        chain.push(`volume='1-0.75*clip((t-${(ns - 0.2).toFixed(3)})/0.2,0,1)*clip((${(ne + 0.3).toFixed(3)}-t)/0.3,0,1)':eval=frame`);
      }
      chain.push(`afade=t=in:d=${fi.toFixed(3)}`, `afade=t=out:st=${Math.max(0, len - fo).toFixed(3)}:d=${fo.toFixed(3)}`);
      chain.push(`adelay=delays=${Math.max(0, Math.round(place * 1000))}:all=1`);
      f.push(`[s${i}]${chain.join(',')}[d${i}]`);
      voices.push(`[d${i}]`);
    });
  } else notes.push('원본 소리가 없어 대사 음성 없이 만듭니다.');
  const narLabels: string[] = [];
  narItems.forEach((it, k) => {
    const ms = Math.round(narStart(it) * 1000);
    f.push(`[${k + 1}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=delays=${ms}:all=1,volume=1.15[n${k}]`);
    narLabels.push(`[n${k}]`);
  });
  // 내레이션만 따로 (narration.wav)
  if (narLabels.length) {
    f.push(`${narLabels.join('')}amix=inputs=${narLabels.length}:normalize=0:duration=longest,asplit[nv][nonly]`);
    f.push(`[nonly]apad=whole_dur=${D.toFixed(3)},atrim=end=${D.toFixed(3)}[narr]`);
    voices.push('[nv]');
  }
  if (!voices.length) f.push(`anullsrc=r=48000:cl=stereo:d=${D.toFixed(3)}[vmix]`);
  else f.push(`${voices.join('')}amix=inputs=${voices.length}:normalize=0:duration=longest,apad=whole_dur=${D.toFixed(3)},atrim=end=${D.toFixed(3)},asplit[vmix][key]`);

  // 구간 시각
  const secStart = (s: string) => tl.items.find((it) => it.section === s)?.outStart ?? -1;
  const climax = secStart('climax'), rising = secStart('rising'), ending = secStart('ending');
  const T = (x: number) => x.toFixed(3);
  // 배경음악 크기: 구간마다 다르게, 핵심 장면 직전 1초는 거의 0 (긴장감), 마지막 2초는 서서히 사라짐
  const env = [
    `if(lt(t,${T(Math.max(3, tl.items[1]?.outStart ?? 3))}),0.55`,
    rising >= 0 ? `if(lt(t,${T(rising)}),0.40` : null,
    climax >= 0 ? `if(lt(t,${T(Math.max(0, climax - 1.1))}),0.55` : null,
    climax >= 0 ? `if(lt(t,${T(climax)}),0.04` : null,
    ending >= 0 ? `if(lt(t,${T(ending)}),0.70` : null,
    `0.35`,
  ].filter(Boolean) as string[];
  const envExpr = env.join(',') + ')'.repeat(env.length - 1);
  const fadeOut = `*clip((${T(D)}-t)/2,0,1)`;
  if (bgmIdx >= 0) {
    f.push(`[${bgmIdx}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=end=${T(D)},asetpts=PTS-STARTPTS,volume='${envExpr}${fadeOut}':eval=frame,volume=0.6[music]`);
  } else {
    // 직접 합성한 영화 예고편풍 저음(저작권 문제 없음): 낮은 드론 + 긴장 구간 심장 박동 + 마무리 잔잔한 화음
    const pulseOn = rising >= 0 ? `between(t,${T(rising)},${T(Math.max(rising, climax >= 0 ? climax - 1.1 : D))})` : '0';
    const padOn = ending >= 0 ? `gte(t,${T(ending)})` : `gte(t,${T(Math.max(0, D - 6))})`;
    f.push(`sine=f=55:r=48000:d=${T(D)}[o1]`, `sine=f=82.41:r=48000:d=${T(D)}[o2]`, `sine=f=110:r=48000:d=${T(D)}[o3]`,
      `anoisesrc=c=brown:r=48000:a=0.5:d=${T(D)},lowpass=f=260,lowpass=f=260[o4]`,
      `[o1][o2][o3][o4]amix=inputs=4:weights=1 0.6 0.25 0.5:normalize=0,tremolo=f=0.18:d=0.35,volume=1.6[drone]`,
      `aevalsrc='${pulseOn}*(0.55*sin(2*PI*50*t)*exp(-10*mod(t,0.86))+0.35*sin(2*PI*50*t)*exp(-10*mod(t-0.24,0.86))*gte(mod(t,0.86),0.24))':s=48000:d=${T(D)}[pulse]`,
      `aevalsrc='${padOn}*0.05*(sin(2*PI*220*t)+0.8*sin(2*PI*261.63*t)+0.6*sin(2*PI*329.63*t))*(0.75+0.25*sin(2*PI*0.25*t))':s=48000:d=${T(D)},lowpass=f=1200[pad]`,
      `[drone]volume='${envExpr}${fadeOut}':eval=frame[dr]`,
      `[dr][pulse][pad]amix=inputs=3:normalize=0,aformat=channel_layouts=stereo[music]`);
  }
  // 효과음은 두 번만: 시작 순간과 핵심 장면 시작 (남용 금지)
  const booms = [0, climax].filter((x) => x >= 0);
  booms.forEach((t0, k) => f.push(`aevalsrc='0.5*sin(2*PI*42*t)*exp(-3.5*t)+0.15*sin(2*PI*84*t)*exp(-6*t)':s=48000:d=1.6,aformat=channel_layouts=stereo,adelay=delays=${Math.round(t0 * 1000)}:all=1[b${k}]`));
  f.push(`[music]${booms.map((_x, k) => `[b${k}]`).join('')}amix=inputs=${1 + booms.length}:normalize=0:duration=first[mus]`);
  // 대사·내레이션이 나올 때 배경음악 자동 감소
  if (voices.length) {
    f.push(`[mus][key]sidechaincompress=threshold=0.015:ratio=12:attack=15:release=400:makeup=1[duck]`);
    f.push(`[vmix][duck]amix=inputs=2:normalize=0:duration=first,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,atrim=end=${T(D)}[mix]`);
  } else {
    f.push(`[vmix][mus]amix=inputs=2:normalize=0:duration=first,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,atrim=end=${T(D)}[mix]`);
  }
  const graph = join(opts.work, 'audio_graph.txt');
  writeFileSync(graph, f.join(';\n'), 'utf8');
  const outArgs = ['-map', '[mix]', '-c:a', 'pcm_s16le', '-ar', '48000', opts.out];
  if (narLabels.length) outArgs.push('-map', '[narr]', '-c:a', 'pcm_s16le', '-ar', '48000', opts.narrationOut);
  await mustRun('음향 믹싱', opts.ffmpeg, [...args, '-filter_complex_script', graph, ...outArgs]);
  if (!narLabels.length) notes.push('내레이션이 없어 narration.wav를 만들지 않았습니다.');
  return { notes };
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
  ffmpeg: string; tl: Timeline; itemFiles: string[]; audio: string; ass: string; fontsDir: string | null; out: string; work: string;
  /** 채널 로고·워터마크 (PNG 권장). pos: tl/tr/bl/br, opacity 0~1, size: 화면 폭 대비 */
  watermark?: { file: string; pos: WmPos; opacity: number; size: number };
}) {
  const { tl } = opts;
  const args = ['-y', '-v', 'error'];
  for (const f of opts.itemFiles) args.push('-i', f);
  args.push('-i', opts.audio);
  const wmIdx = opts.itemFiles.length + 1;
  if (opts.watermark) args.push('-loop', '1', '-i', opts.watermark.file);
  const f: string[] = [];
  // 모든 조각의 시간 기준을 맞춰야 전환 필터가 동작한다
  tl.items.forEach((_it, i) => f.push(`[${i}:v]setpts=PTS-STARTPTS,fps=${FPS},settb=AVTB,format=yuv420p[i${i}]`));
  let cur = '[i0]';
  tl.items.forEach((it, i) => {
    if (i === 0) return;
    const lbl = `[x${i}]`;
    if (it.transitionIn > 0) f.push(`${cur}[i${i}]xfade=transition=fade:duration=${it.transitionIn}:offset=${it.outStart.toFixed(3)},settb=AVTB${lbl}`);
    else f.push(`${cur}[i${i}]concat=n=2:v=1:a=0,settb=AVTB${lbl}`);
    cur = lbl;
  });
  // 마지막 1초 서서히 어두워지며 끝
  f.push(`${cur}fade=t=out:st=${Math.max(0, tl.duration - 1).toFixed(3)}:d=1[fin]`);
  cur = '[fin]';
  if (opts.watermark) { f.push(watermarkFilter(cur, wmIdx, opts.watermark, basename(opts.out).startsWith('youtube') ? [1920, 1080] : [1080, 1920])); cur = '[wmv]'; }
  // 자막 파일은 작업 폴더 기준 상대 경로로 (Windows 경로 문제 회피)
  const fonts = opts.fontsDir ? `:fontsdir='${filterPath(opts.fontsDir)}'` : '';
  f.push(`${cur}ass='${filterPath(basename(opts.ass))}'${fonts},format=yuv420p[v]`);
  const graph = join(opts.work, `video_graph_${basename(opts.out, '.mp4')}.txt`);
  writeFileSync(graph, f.join(';\n'), 'utf8');
  await mustRun('최종 영상 렌더링', opts.ffmpeg, [...args, '-filter_complex_script', graph, '-map', '[v]', '-map', `${opts.itemFiles.length}:a`,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-maxrate', basename(opts.out).startsWith('youtube') ? '16M' : '12M', '-bufsize', '24M', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-t', tl.duration.toFixed(3), '-movflags', '+faststart', opts.out], { cwd: opts.work });
}

export type WmPos = 'tl' | 'tr' | 'bl' | 'br';
/** 워터마크 위치: 쇼츠(세로)는 오른쪽 버튼·아래 설명 영역을 피해 위쪽에 둔다 */
export function watermarkFilter(cur: string, idx: number, wm: { pos: WmPos; opacity: number; size: number }, [W, H]: [number, number]): string {
  const vertical0 = H > W;
  const w = Math.round((W * Math.min(0.4, Math.max(0.05, wm.size)) * (vertical0 ? 1 : 0.6)) / 2) * 2;
  const m = Math.round(W * 0.035);
  const vertical = H > W;
  const top = vertical ? Math.round(H * 0.07) : m, bottom = vertical ? Math.round(H * 0.2) : m;
  const x = wm.pos.endsWith('l') ? String(m) : `W-w-${vertical ? Math.round(W * 0.16) : m}`;
  const y = wm.pos.startsWith('t') ? String(top) : `H-h-${bottom}`;
  const a = Math.min(1, Math.max(0.1, wm.opacity)).toFixed(2);
  return `[${idx}:v]scale=${w}:-2,format=rgba,colorchannelmixer=aa=${a}[wm];${cur}[wm]overlay=${x}:${y}:shortest=1:format=auto[wmv]`;
}

/** 장면별 원본 클립 (CapCut에서 직접 편집할 때 사용) */
export async function exportHighlights(ffmpeg: string, src: string, tl: Timeline, dir: string): Promise<string[]> {
  mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  for (const it of tl.items) {
    const name = `${String(it.index + 1).padStart(2, '0')}_${it.section}_${fmt(it.srcStart)}-${fmt(it.srcEnd)}.mp4`;
    const out = join(dir, name);
    await mustRun(`하이라이트 클립 ${name}`, ffmpeg, ['-y', '-v', 'error', '-ss', it.srcStart.toFixed(3), '-t', Math.max(0.1, it.srcEnd - it.srcStart).toFixed(3), '-i', src,
      '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-maxrate', '16M', '-bufsize', '32M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', out]);
    files.push(out);
  }
  return files;
}

const fmt = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}m${String(Math.floor(s % 60)).padStart(2, '0')}s`;

/** 썸네일: 원본 장면 한 프레임 + 큰 문구 (9:16) */
export async function renderThumbnail(opts: { ffmpeg: string; src: string; info: MediaInfo; at: number; ass: string; fontsDir: string | null; out: string; work: string; framing?: Framing; faceX?: number; grade?: Grade }) {
  const L = layoutFor('9x16', opts.info, opts.framing);
  const it = { index: 0, srcStart: opts.at, srcEnd: opts.at + 0.2, speed: 1, freeze: 0, outDuration: 1 / FPS, zoom: false, faceKeys: opts.faceX !== undefined ? [{ t: 0, x: opts.faceX }] : undefined } as TimelineItem;
  const fonts = opts.fontsDir ? `:fontsdir='${filterPath(opts.fontsDir)}'` : '';
  const g = itemVideoFilter(it, '9x16', L, opts.info, opts.grade).replace(/\[v\]$/, '[pre]') + `;[pre]ass='${filterPath(basename(opts.ass))}'${fonts}[v]`;
  await mustRun('썸네일 만들기', opts.ffmpeg, ['-y', '-v', 'error', '-ss', opts.at.toFixed(3), '-i', opts.src, '-filter_complex', g, '-map', '[v]', '-frames:v', '1', '-q:v', '2', opts.out], { cwd: opts.work });
}
