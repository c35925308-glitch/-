// FFmpeg 렌더링: 조각별 인물 중심 화면(9:16) → 이어 붙이기 → 말풍선 입히기 + 음량 맞춤 → MP4
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CropKey, EditPlan, PlanClip, ShortsSettings, SourceAnalysis } from './types';
import { runOk, type ShortsTools } from './tools';

const f3 = (v: number) => (Math.round(v * 1000) / 1000).toString();

/** 시간 t(조각 시작 기준)에 따라 키 값 사이를 직선으로 잇는 FFmpeg 식 */
export function piecewiseExpr(keys: Array<{ t: number; v: number }>): string {
  if (keys.length === 1) return f3(keys[0].v);
  let expr = f3(keys[keys.length - 1].v);
  for (let i = keys.length - 2; i >= 0; i--) {
    const a = keys[i]; const b = keys[i + 1];
    const d = Math.max(1e-3, b.t - a.t);
    expr = `if(lt(t\\,${f3(b.t)})\\,${f3(a.v)}+(${f3(b.v - a.v)})*(t-${f3(a.t)})/${f3(d)}\\,${expr})`;
  }
  return `if(lt(t\\,${f3(keys[0].t)})\\,${f3(keys[0].v)}\\,${expr})`;
}

export function filterEscapePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

export function clipFilter(clip: PlanClip, src: SourceAnalysis, s: ShortsSettings, opts: { pre: number; fadeIn: boolean; fadeOut: boolean }): { video: string; audio: string } {
  const dur = clip.end - clip.start;
  const outDur = dur / clip.speed;
  const W = s.width; const H = s.height;
  const trimV = `trim=start=${f3(opts.pre)}:duration=${f3(dur)},setpts=PTS-STARTPTS`;
  let v: string;
  if (clip.layout === 'fit-blur') {
    v = `[0:v]${trimV},split=2[bgsrc][fgsrc];[bgsrc]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=30:2,eq=brightness=-0.12[bg];` +
      `[fgsrc]scale=${W}:-2:flags=lanczos[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1`;
  } else {
    const k0 = clip.crop[0];
    const cw = Math.min(even(k0.w), even(src.probe.width)); const ch = Math.min(even(k0.h), even(src.probe.height));
    const rel = (k: CropKey) => k.t - clip.start;
    const xe = piecewiseExpr(clip.crop.map((k) => ({ t: rel(k), v: Math.max(0, Math.min(src.probe.width - cw, k.x)) })));
    const ye = piecewiseExpr(clip.crop.map((k) => ({ t: rel(k), v: Math.max(0, Math.min(src.probe.height - ch, k.y)) })));
    v = `[0:v]${trimV},crop=${cw}:${ch}:${xe}:${ye},scale=${W}:${H}:flags=lanczos,setsar=1`;
  }
  v += `,fps=${s.fps},setpts=(PTS-STARTPTS)/${f3(clip.speed)}`;
  if (opts.fadeIn) v += `,fade=t=in:st=0:d=0.35`;
  if (opts.fadeOut) v += `,fade=t=out:st=${f3(Math.max(0, outDur - 0.45))}:d=0.45`;
  v += ',format=yuv420p[v]';
  let a: string;
  if (src.probe.hasAudio) {
    a = `[0:a]atrim=start=${f3(opts.pre)}:duration=${f3(dur)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo`;
    if (Math.abs(clip.speed - 1) > 1e-3) a += `,atempo=${f3(clip.speed)}`;
    // 조각 경계에서 '틱' 소리가 나지 않도록 아주 짧게 페이드
    a += `,afade=t=in:st=0:d=${opts.fadeIn ? 0.35 : 0.03},afade=t=out:st=${f3(Math.max(0, outDur - (opts.fadeOut ? 0.45 : 0.05)))}:d=${opts.fadeOut ? 0.45 : 0.05}`;
    a += `,apad,atrim=duration=${f3(outDur)}[a]`;
  } else {
    a = `anullsrc=r=48000:cl=stereo,atrim=duration=${f3(outDur)}[a]`;
  }
  return { video: v, audio: a };
}

export async function renderClips(t: ShortsTools, plan: EditPlan, sources: SourceAnalysis[], s: ShortsSettings, workDir: string, onProgress?: (p: number) => void, signal?: AbortSignal): Promise<string[]> {
  const files: string[] = [];
  for (let i = 0; i < plan.clips.length; i++) {
    const clip = plan.clips[i];
    const src = sources[clip.source];
    const pre = Math.min(2, clip.start);
    const fadeIn = plan.style.fadeInOut && i === 0;
    const fadeOut = plan.style.fadeInOut && i === plan.clips.length - 1;
    const f = clipFilter(clip, src, s, { pre, fadeIn, fadeOut });
    const out = join(workDir, `clip_${String(i).padStart(3, '0')}.mp4`);
    await runOk(t.ffmpeg, ['-hide_banner', '-v', 'error', '-y', '-ss', f3(clip.start - pre), '-i', src.probe.path,
      '-filter_complex', `${f.video};${f.audio}`, '-map', '[v]', '-map', '[a]',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', String(s.fps),
      '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', out], { signal });
    files.push(out);
    onProgress?.((i + 1) / plan.clips.length);
  }
  return files;
}

export async function concatClips(t: ShortsTools, files: string[], out: string, workDir: string, signal?: AbortSignal): Promise<void> {
  const list = join(workDir, 'concat.txt');
  writeFileSync(list, files.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
  await runOk(t.ffmpeg, ['-hide_banner', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out], { signal });
}

/** 말풍선 자막을 입히고 음량을 쇼츠 기준(-14 LUFS)에 맞춰 최종 MP4 */
export async function renderFinal(t: ShortsTools, joined: string, assFile: string, out: string, s: ShortsSettings, signal?: AbortSignal): Promise<void> {
  const fontsdir = t.fontsDir ? `:fontsdir='${filterEscapePath(t.fontsDir)}'` : '';
  await runOk(t.ffmpeg, ['-hide_banner', '-v', 'error', '-y', '-i', joined,
    '-vf', `ass='${filterEscapePath(assFile)}'${fontsdir},format=yuv420p`,
    '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', String(s.fps), '-g', String(s.fps * 2),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', out], { signal });
}

/** 썸네일: 원본의 한 장면을 9:16으로 자르고 큰 글씨를 얹는다 */
export async function renderThumbnail(t: ShortsTools, input: string, time: number, crop: { x: number; y: number; w: number; h: number } | null, assFile: string, out: string, s: ShortsSettings): Promise<void> {
  const fontsdir = t.fontsDir ? `:fontsdir='${filterEscapePath(t.fontsDir)}'` : '';
  const cropF = crop ? `crop=${even(crop.w)}:${even(crop.h)}:${Math.round(crop.x)}:${Math.round(crop.y)},` : '';
  await runOk(t.ffmpeg, ['-hide_banner', '-v', 'error', '-y', '-ss', f3(time), '-i', input, '-frames:v', '1',
    '-vf', `${cropF}scale=${s.width}:${s.height}:force_original_aspect_ratio=increase,crop=${s.width}:${s.height},eq=contrast=1.06:saturation=1.12,ass='${filterEscapePath(assFile)}'${fontsdir}`,
    '-q:v', '2', out]);
}
