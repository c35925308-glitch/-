// 원본 영상 등록·정보 확인·손상 검사·미리보기 자료 (FFmpeg/FFprobe)
// 원본 파일은 읽기만 한다. 쓰는 파일은 모두 프로그램 전용 폴더(캐시)에 만든다.
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, extname, join, resolve } from 'node:path';
import { mustRun, run } from '../shorts/exec';
import { VIDEO_EXTS, type MediaCheck, type MediaInfoEx } from './types';

export const isVideo = (p: string) => (VIDEO_EXTS as readonly string[]).includes(extname(p).toLowerCase());

/** 파일·폴더 목록에서 지원하는 영상 파일만 모은다 (폴더는 하위 폴더까지) */
export function collectVideos(paths: string[], maxDepth = 6): { files: string[]; skipped: Array<{ path: string; reason: string }> } {
  const files: string[] = [];
  const skipped: Array<{ path: string; reason: string }> = [];
  const seen = new Set<string>();
  const walk = (p: string, depth: number, explicit: boolean) => {
    let st;
    try { st = statSync(p); } catch { skipped.push({ path: p, reason: '파일을 찾을 수 없음' }); return; }
    if (st.isDirectory()) {
      if (depth > maxDepth) return;
      let names: string[] = [];
      try { names = readdirSync(p); } catch { skipped.push({ path: p, reason: '폴더를 읽을 권한이 없음' }); return; }
      for (const n of names.sort((x, y) => x.localeCompare(y, 'ko', { numeric: true }))) if (!n.startsWith('.')) walk(join(p, n), depth + 1, false);
      return;
    }
    if (!isVideo(p)) { if (explicit) skipped.push({ path: p, reason: `지원하지 않는 형식 (${VIDEO_EXTS.join(', ')}만 가능)` }); return; }
    if (st.size === 0) { skipped.push({ path: p, reason: '빈 파일 (0바이트)' }); return; }
    const key = process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p);
    if (seen.has(key)) return;
    seen.add(key);
    files.push(resolve(p));
  };
  for (const p of paths) walk(p, 0, true);
  return { files, skipped };
}

export async function probeEx(ffprobe: string, file: string): Promise<MediaInfoEx> {
  const r = await mustRun('영상 정보 읽기', ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { timeoutMs: 60_000 });
  const j = JSON.parse(r.stdout) as { format?: { duration?: string; format_name?: string }; streams?: Array<Record<string, unknown>> };
  const v = j.streams?.find((s) => s.codec_type === 'video' && !(s.disposition as Record<string, number> | undefined)?.attached_pic);
  if (!v) throw new Error('영상 트랙이 없습니다');
  const a = j.streams?.find((s) => s.codec_type === 'audio');
  const [n, d] = String(v.avg_frame_rate && v.avg_frame_rate !== '0/0' ? v.avg_frame_rate : v.r_frame_rate ?? '30/1').split('/').map(Number);
  const sideRot = (v.side_data_list as Array<{ rotation?: number }> | undefined)?.find((x) => x.rotation !== undefined)?.rotation;
  const rot = Math.abs(Number((v.tags as Record<string, string> | undefined)?.rotate ?? sideRot ?? 0)) % 180 === 90;
  const w = Number(v.width), h = Number(v.height);
  const duration = Number(j.format?.duration ?? v.duration ?? 0);
  return {
    duration, width: rot ? h : w, height: rot ? w : h, fps: d ? n / d : 30, hasAudio: !!a,
    videoCodec: String(v.codec_name ?? '?'), audioCodec: a ? String(a.codec_name ?? '?') : null, container: String(j.format?.format_name ?? '?'),
  };
}

/** 해당 구간을 실제로 디코딩해 오류를 센다 */
async function decodeErrors(ffmpeg: string, file: string, ss: number | null, t: number | null): Promise<string[]> {
  const args = ['-hide_banner', '-nostdin', '-v', 'error', ...(ss !== null ? ['-ss', ss.toFixed(2)] : []), '-i', file, ...(t !== null ? ['-t', String(t)] : []), '-f', 'null', '-'];
  const r = await run(ffmpeg, args, { timeoutMs: t === null ? 6 * 3600_000 : 120_000 });
  const lines = r.stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  if (r.code !== 0 && !lines.length) lines.push(`FFmpeg 종료 코드 ${r.code}`);
  return lines;
}

/**
 * 손상 검사.
 * quick: 정보 읽기 + 앞·중간·끝 부분 디코딩 (등록할 때 자동)
 * full: 처음부터 끝까지 전부 디코딩 (긴 영상은 몇 분 걸림)
 */
export async function checkMedia(ffmpeg: string, ffprobe: string, file: string, mode: 'quick' | 'full' = 'quick'): Promise<MediaCheck> {
  let info: MediaInfoEx;
  try { info = await probeEx(ffprobe, file); } catch (e) {
    return { status: 'broken', detail: '영상 정보를 읽을 수 없습니다 (손상되었거나 영상 파일이 아님): ' + firstLine(e), info: null };
  }
  const problems: string[] = [];
  if (!(info.duration > 0)) problems.push('길이 정보가 없습니다');
  if (!(info.width > 0 && info.height > 0)) problems.push('해상도 정보가 없습니다');
  let errors: string[] = [];
  if (mode === 'full') errors = await decodeErrors(ffmpeg, file, null, null);
  else {
    const D = info.duration || 0;
    const spots = D > 30 ? [0, D / 2 - 2, Math.max(0, D - 6)] : [0];
    for (const s of spots) errors.push(...(await decodeErrors(ffmpeg, file, s, D > 30 ? 4 : null)));
  }
  const res = `${info.width}x${info.height}, ${info.fps.toFixed(2)}fps, ${fmtDur(info.duration)}, ${info.videoCodec}${info.audioCodec ? '/' + info.audioCodec : ' (소리 없음)'}`;
  if (problems.length) return { status: 'broken', detail: problems.join(', '), info };
  if (errors.length) {
    const fatal = errors.some((l) => /invalid data|moov atom not found|could not find|end of file|truncat/i.test(l));
    return { status: fatal ? 'broken' : 'warn', detail: `${mode === 'full' ? '전체' : '빠른'} 검사에서 디코딩 오류 ${errors.length}건: ${errors.slice(0, 3).join(' / ')}`, info };
  }
  return { status: 'ok', detail: `${mode === 'full' ? '전체 디코딩' : '빠른'} 검사 정상 — ${res}`, info };
}

/** Chromium이 바로 재생하지 못하는 형식은 미리보기용 사본을 만든다 (원본은 그대로) */
export function needsProxy(info: { videoCodec: string | null; container?: string }, file: string): boolean {
  const ext = extname(file).toLowerCase();
  const playable = ['h264', 'vp8', 'vp9', 'av1'].includes(String(info.videoCodec));
  return !playable || ext === '.avi';
}

export async function makeProxy(ffmpeg: string, file: string, cacheDir: string): Promise<string> {
  mkdirSync(cacheDir, { recursive: true });
  const st = statSync(file);
  const key = createHash('sha1').update(`${resolve(file)}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16);
  const out = join(cacheDir, `preview_${key}.mp4`);
  if (existsSync(out)) return out;
  const tmp = out + '.part.mp4';
  await mustRun('미리보기 사본 만들기', ffmpeg, ['-y', '-v', 'error', '-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-vf', 'scale=-2:480', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', tmp], { timeoutMs: 6 * 3600_000 });
  const { renameSync } = await import('node:fs');
  renameSync(tmp, out);
  return out;
}

/** 목록에 쓸 작은 썸네일 (캐시 폴더) */
export async function thumbnail(ffmpeg: string, file: string, duration: number, cacheDir: string): Promise<string | null> {
  mkdirSync(cacheDir, { recursive: true });
  const st = statSync(file);
  const key = createHash('sha1').update(`${resolve(file)}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16);
  const out = join(cacheDir, `thumb_${key}.jpg`);
  if (existsSync(out)) return out;
  const r = await run(ffmpeg, ['-y', '-v', 'error', '-ss', String(Math.min(Math.max(1, duration * 0.2), Math.max(0, duration - 1))), '-i', file, '-frames:v', '1', '-vf', 'scale=320:-2', out], { timeoutMs: 60_000 });
  return r.code === 0 && existsSync(out) ? out : null;
}

export function fmtDur(s: number): string {
  if (!Number.isFinite(s)) return '?';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split('\n').filter(Boolean).slice(-1)[0] ?? '';
export const fileName = (p: string) => basename(p);
