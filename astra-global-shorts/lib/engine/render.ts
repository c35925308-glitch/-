// FFmpeg 렌더링: 클립별 정리(크롭/속도/30fps) → 장면 전환으로 잇기 → 말풍선·제목 합성 + 소리 섞기
// GPU 인코더(NVENC/QSV/AMF)를 먼저 쓰고, 실패하면 CPU(libx264)로 자동 재시도한다.
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ffmpegPath, ffprobePath, koreanFont } from './config.ts';
import { mustRun, run } from './exec.ts';

/** 만들어진 영상의 실제 영상 스트림 길이 */
async function videoDuration(file: string): Promise<number | null> {
  const r = await run(ffprobePath(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', file]).catch(() => null);
  const d = r ? Number(r.stdout.trim()) : NaN;
  return Number.isFinite(d) && d > 0 ? d : null;
}
import { clipOutLen, clipStarts, clipTransform, timelineLength, XFADE } from './geom.ts';
import type { AudioMix, Clip, NarrationItem, OutputFormat, SfxItem } from './types.ts';
import { FORMAT_SIZE } from './types.ts';

export type Encoder = 'h264_nvenc' | 'h264_qsv' | 'h264_amf' | 'libx264';
const g = globalThis as unknown as { __astraEnc?: Encoder[] };

/** 실제로 1프레임을 인코딩해 보고 쓸 수 있는 GPU 인코더만 고른다 */
export async function availableEncoders(): Promise<Encoder[]> {
  if (g.__astraEnc) return g.__astraEnc;
  const list: Encoder[] = [];
  const r = await run(ffmpegPath(), ['-hide_banner', '-encoders']);
  for (const e of ['h264_nvenc', 'h264_qsv', 'h264_amf'] as Encoder[]) {
    if (!r.stdout.includes(e)) continue;
    const t = await run(ffmpegPath(), ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=256x256:d=0.2', '-c:v', e, '-f', 'null', '-'], { timeoutMs: 15000 });
    if (t.code === 0) list.push(e);
  }
  list.push('libx264');
  g.__astraEnc = list;
  return list;
}

export function encoderArgs(enc: Encoder, quality: 'final' | 'inter'): string[] {
  const q = quality === 'final';
  switch (enc) {
    case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', q ? '21' : '19', '-b:v', '0', '-pix_fmt', 'yuv420p'];
    case 'h264_qsv': return ['-c:v', 'h264_qsv', '-global_quality', q ? '22' : '20', '-pix_fmt', 'nv12'];
    case 'h264_amf': return ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', q ? '20' : '18', '-qp_p', q ? '22' : '20', '-pix_fmt', 'yuv420p'];
    default: return ['-c:v', 'libx264', '-preset', q ? 'medium' : 'veryfast', '-crf', q ? '20' : '17', '-pix_fmt', 'yuv420p'];
  }
}

export interface RenderSource { id: string; path: string; width: number; height: number; hasAudio: boolean }

export interface RenderJob {
  fmt: OutputFormat; clips: Clip[]; sources: Record<string, RenderSource>; assFile: string | null; workDir: string; outFile: string;
  narration: NarrationItem[]; bgmFile: string | null; sfx: SfxItem[]; mix: AudioMix; speechIntervals: Array<[number, number]>;
  encoder: 'auto' | 'cpu'; onProgress?: (p: number, msg: string) => void; signal?: AbortSignal;
}

export interface RenderResult { file: string; duration: number; encoder: Encoder; width: number; height: number; fps: number; retriedOnCpu: boolean; log: string[] }

/** 클립 하나를 결과 크기·30fps·48kHz 로 정리한 중간 파일 */
function clipFilter(c: Clip, src: RenderSource, fmt: OutputFormat): string {
  const { w: W, h: H } = FORMAT_SIZE[fmt];
  const x = clipTransform(c, src.width, src.height, fmt);
  const speed = `setpts=(PTS-STARTPTS)/${c.speed.toFixed(4)}`;
  if (x.mode === 'crop') {
    return `[0:v]${speed},crop=${x.cw}:${x.ch}:${x.x0}:${x.y0},scale=${W}:${H}:flags=lanczos,setsar=1,fps=30,format=yuv420p[v]`;
  }
  if (x.mode === 'cropfit') {
    const fh = Math.round((x.ch * x.k) / 2) * 2;
    return `[0:v]${speed},split[a][b];[a]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=24:3,eq=brightness=-0.08:saturation=0.85[bg];` +
      `[b]crop=${x.cw}:${x.ch}:${x.x0}:${x.y0},scale=${W}:${fh}:flags=lanczos[fg];[bg][fg]overlay=0:${Math.round(x.oy)},setsar=1,fps=30,format=yuv420p[v]`;
  }
  const fw = Math.round((src.width * x.k) / 2) * 2; const fh = Math.round((src.height * x.k) / 2) * 2;
  return `[0:v]${speed},split[a][b];[a]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=24:3,eq=brightness=-0.08:saturation=0.85[bg];` +
    `[b]scale=${fw}:${fh}:flags=lanczos[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30,format=yuv420p[v]`;
}

function atempoChain(speed: number): string {
  const parts: string[] = []; let s = speed;
  while (s < 0.5) { parts.push('atempo=0.5'); s /= 0.5; }
  while (s > 2) { parts.push('atempo=2'); s /= 2; }
  parts.push(`atempo=${s.toFixed(4)}`);
  return parts.join(',');
}

async function encodeWithFallback(label: string, build: (enc: Encoder) => string[], encoders: Encoder[], log: string[], signal?: AbortSignal, onLine?: (l: string) => void): Promise<{ enc: Encoder; retried: boolean }> {
  let retried = false;
  for (let i = 0; i < encoders.length; i++) {
    const enc = encoders[i];
    const r = await run(ffmpegPath(), build(enc), { signal, onStderrLine: onLine });
    if (r.code === 0) return { enc, retried };
    const tail = r.stderr.split(/\r?\n/).filter(Boolean).slice(-4).join(' | ');
    log.push(`${label}: ${enc} 실패 → ${i + 1 < encoders.length ? encoders[i + 1] + ' 로 재시도' : '중단'} (${tail})`);
    if (signal?.aborted) throw new Error('작업이 취소되었습니다.');
    if (enc !== 'libx264') retried = true;
  }
  throw new Error(`${label} 실패: 모든 인코더가 실패했습니다.\n${log.slice(-2).join('\n')}`);
}

export async function renderVideo(job: RenderJob): Promise<RenderResult> {
  const { w: W, h: H } = FORMAT_SIZE[job.fmt];
  const tmp = join(job.workDir, `clips_${job.fmt}`);
  mkdirSync(tmp, { recursive: true });
  const all = await availableEncoders();
  const encoders: Encoder[] = job.encoder === 'cpu' ? ['libx264'] : all;
  const log: string[] = [`사용 가능한 인코더: ${all.join(', ')}`];
  let usedEnc: Encoder = encoders[0]; let retried = false;
  const P = job.onProgress ?? (() => {});
  const total = timelineLength(job.clips);

  // 1) 클립별 중간 파일 (무손실에 가깝게)
  const inter: string[] = [];
  for (let i = 0; i < job.clips.length; i++) {
    const c = job.clips[i]; const src = job.sources[c.sourceId];
    if (!src) throw new Error(`원본 영상을 찾을 수 없습니다: ${c.sourceId}`);
    const out = join(tmp, `clip_${String(i).padStart(3, '0')}.mp4`);
    const len = c.out - c.in;
    const af = src.hasAudio && !c.muted
      ? `[0:a]asetpts=PTS-STARTPTS,${atempoChain(c.speed)},aresample=48000,aformat=channel_layouts=stereo,apad,atrim=0:${clipOutLen(c).toFixed(3)}[a]`
      : `anullsrc=r=48000:cl=stereo,atrim=0:${clipOutLen(c).toFixed(3)}[a]`;
    const build = (enc: Encoder) => ['-y', '-v', 'error', '-ss', c.in.toFixed(3), '-t', len.toFixed(3), '-i', src.path,
      '-filter_complex', `${clipFilter(c, src, job.fmt)};${af}`, '-map', '[v]', '-map', '[a]', ...encoderArgs(enc, 'inter'), '-c:a', 'pcm_s16le', '-t', clipOutLen(c).toFixed(3), out.replace(/\.mp4$/, '.mov')];
    const r = await encodeWithFallback(`클립 ${i + 1}`, build, encoders, log, job.signal);
    usedEnc = r.enc; retried = retried || r.retried;
    inter.push(out.replace(/\.mp4$/, '.mov'));
    P((i + 1) / job.clips.length * 55, `클립 ${i + 1}/${job.clips.length} 정리`);
  }

  // 2) 잇기 + 말풍선 + 소리
  const args: string[] = ['-y', '-hide_banner', '-stats_period', '0.5'];
  for (const f of inter) args.push('-i', f);
  const fc: string[] = [];
  // 모든 입력의 시간 단위를 통일 (concat 뒤 xfade 에서 timebase 불일치로 실패하는 문제 방지)
  for (let i = 0; i < inter.length; i++) { fc.push(`[${i}:v]settb=AVTB,setpts=PTS-STARTPTS[iv${i}]`); fc.push(`[${i}:a]asettb=AVTB,asetpts=PTS-STARTPTS[ia${i}]`); }
  // 전환 위치는 계산값이 아니라 실제 만들어진 클립 길이로 (프레임 반올림 오차 누적 방지)
  const durs = await Promise.all(inter.map((f2, i) => videoDuration(f2).then((d) => d ?? clipOutLen(job.clips[i]))));
  let v = '[iv0]'; let a = '[ia0]'; let len = durs[0];
  for (let i = 1; i < job.clips.length; i++) {
    const c = job.clips[i]; const cl = durs[i];
    if (c.transition === 'cut' || cl <= XFADE + 0.05 || len <= XFADE + 0.05) {
      fc.push(`${v}${a}[iv${i}][ia${i}]concat=n=2:v=1:a=1[v${i}][a${i}]`);
      len += cl;
    } else {
      const tr = c.transition === 'slide' ? 'slideleft' : c.transition === 'zoom' ? 'zoomin' : 'fade';
      fc.push(`${v}[iv${i}]xfade=transition=${tr}:duration=${XFADE}:offset=${(len - XFADE).toFixed(3)}[v${i}]`);
      fc.push(`${a}[ia${i}]acrossfade=d=${XFADE}:c1=tri:c2=tri[a${i}]`);
      len += cl - XFADE;
    }
    v = `[v${i}]`; a = `[a${i}]`;
  }
  // 말풍선 + 제목 (libass)
  if (job.assFile) {
    const font = koreanFont();
    const fdir = join(job.workDir, 'fonts');
    mkdirSync(fdir, { recursive: true });
    if (font.file && !existsSync(join(fdir, basename(font.file)))) copyFileSync(font.file, join(fdir, basename(font.file)));
    fc.push(`${v}ass=${basename(job.assFile)}:fontsdir=fonts:shaping=complex[vs]`);
    v = '[vs]';
  }
  fc.push(`${v}format=yuv420p[vout]`);

  // 소리: 원본(내레이션 중엔 살짝 줄임) + 내레이션 + 배경음악(대사 중엔 더 줄임) + 효과음
  const between = (iv: Array<[number, number]>) => iv.length ? iv.map(([s, e]) => `between(t,${s.toFixed(2)},${e.toFixed(2)})`).join('+') : '0';
  const narrIv: Array<[number, number]> = job.narration.filter((n) => n.file).map((n) => [n.t, n.t + n.duration]);
  fc.push(`${a}volume='${job.mix.original}*if(${between(narrIv)},0.35,1)':eval=frame[orig]`);
  const mixIn = ['[orig]'];
  let idx = inter.length;
  for (const n of job.narration) {
    if (!n.file || !existsSync(n.file)) continue;
    args.push('-i', n.file);
    const ms = Math.round(n.t * 1000);
    fc.push(`[${idx}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${ms}|${ms},volume=${job.mix.narration}[n${idx}]`);
    mixIn.push(`[n${idx}]`); idx++;
  }
  if (job.bgmFile && existsSync(job.bgmFile) && job.mix.bgm > 0) {
    args.push('-stream_loop', '-1', '-i', job.bgmFile);
    const duck = between([...job.speechIntervals, ...narrIv]);
    fc.push(`[${idx}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${total.toFixed(2)},afade=t=in:d=1,afade=t=out:st=${Math.max(0, total - 1.5).toFixed(2)}:d=1.5,volume='${job.mix.bgm}*if(${duck},0.4,1)':eval=frame[bgm]`);
    mixIn.push('[bgm]'); idx++;
  }
  for (const s of job.sfx) {
    if (!s.file || !existsSync(s.file) || job.mix.sfx <= 0) continue;
    args.push('-i', s.file);
    const ms = Math.round(s.t * 1000);
    fc.push(`[${idx}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${ms}|${ms},volume=${job.mix.sfx}[s${idx}]`);
    mixIn.push(`[s${idx}]`); idx++;
  }
  fc.push(`${mixIn.join('')}amix=inputs=${mixIn.length}:duration=first:normalize=0,alimiter=limit=0.95,aresample=48000[aout]`);

  const fcFile = join(job.workDir, `filter_${job.fmt}.txt`);
  writeFileSync(fcFile, fc.join(';\n'));
  const final = (enc: Encoder) => [...args, '-filter_complex_script', basename(fcFile), '-map', '[vout]', '-map', '[aout]', ...encoderArgs(enc, 'final'),
    '-r', '30', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', '-t', total.toFixed(3), job.outFile];
  const onLine = (l: string) => { const m = /time=(\d+):(\d+):([\d.]+)/.exec(l); if (m) { const t = +m[1] * 3600 + +m[2] * 60 + +m[3]; P(55 + Math.min(44, (t / Math.max(0.1, total)) * 44), `최종 합성 ${t.toFixed(1)} / ${total.toFixed(1)}초`); } };
  let ok = false;
  for (let i = 0; i < encoders.length && !ok; i++) {
    const enc = encoders[i];
    const r = await run(ffmpegPath(), final(enc), { cwd: job.workDir, signal: job.signal, onStderrLine: onLine });
    if (r.code === 0) { usedEnc = enc; ok = true; break; }
    log.push(`최종 합성: ${enc} 실패${i + 1 < encoders.length ? ` → ${encoders[i + 1]} 로 재시도` : ''} (${r.stderr.split(/\r?\n/).filter(Boolean).slice(-3).join(' | ')})`);
    if (enc !== 'libx264') retried = true;
    if (job.signal?.aborted) throw new Error('작업이 취소되었습니다.');
  }
  if (!ok) throw new Error(`최종 합성 실패\n${log.slice(-1)[0]}`);

  // 3) 결과 검증 (FFprobe)
  const pr = await mustRun('결과 확인', ffprobePath(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate:format=duration', '-of', 'json', job.outFile]);
  const j = JSON.parse(pr.stdout) as { streams: Array<{ width: number; height: number; r_frame_rate: string }>; format: { duration: string } };
  const [fn, fd] = j.streams[0].r_frame_rate.split('/').map(Number);
  const res: RenderResult = { file: job.outFile, duration: Number(j.format.duration), encoder: usedEnc, width: j.streams[0].width, height: j.streams[0].height, fps: fn / (fd || 1), retriedOnCpu: retried, log };
  if (res.width !== W || res.height !== H) throw new Error(`결과 해상도가 다릅니다: ${res.width}x${res.height}`);
  P(100, `완료 (${res.duration.toFixed(1)}초, ${usedEnc})`);
  return res;
}

/** 말풍선 하나를 투명 PNG 로 (CapCut 에서 직접 배치할 수 있게) */
export async function renderAssPng(assFile: string, fmt: OutputFormat, t: number, out: string, workDir: string): Promise<void> {
  const { w: W, h: H } = FORMAT_SIZE[fmt];
  const font = koreanFont();
  const fdir = join(workDir, 'fonts'); mkdirSync(fdir, { recursive: true });
  if (font.file && !existsSync(join(fdir, basename(font.file)))) copyFileSync(font.file, join(fdir, basename(font.file)));
  await mustRun('말풍선 PNG', ffmpegPath(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=black@0.0:s=${W}x${H}:d=${(t + 0.1).toFixed(2)},format=rgba`,
    '-vf', `ass=${basename(assFile)}:fontsdir=fonts:alpha=1:shaping=complex`, '-ss', t.toFixed(2), '-frames:v', '1', out], { cwd: workDir });
}

export { clipStarts };
