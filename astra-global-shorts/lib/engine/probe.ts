// 원본 영상 정보 + 중복 감지용 해시
import { createHash } from 'node:crypto';
import { openSync, readSync, closeSync, statSync } from 'node:fs';
import { ffprobePath } from './config.ts';
import { mustRun } from './exec.ts';
import type { MediaInfo } from './types.ts';

export function fileHash(path: string): string {
  const size = statSync(path).size;
  const h = createHash('sha256');
  h.update(String(size));
  const fd = openSync(path, 'r');
  try {
    const chunk = 4 * 1024 * 1024;
    const buf = Buffer.alloc(Math.min(chunk, size));
    let n = readSync(fd, buf, 0, buf.length, 0); h.update(buf.subarray(0, n));
    if (size > chunk) { n = readSync(fd, buf, 0, buf.length, Math.max(0, size - chunk)); h.update(buf.subarray(0, n)); }
  } finally { closeSync(fd); }
  return h.digest('hex');
}

export async function probe(path: string): Promise<MediaInfo> {
  const r = await mustRun('영상 정보 확인(ffprobe)', ffprobePath(), ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path]);
  const j = JSON.parse(r.stdout) as { format?: { duration?: string }; streams?: Array<Record<string, unknown>> };
  const v = j.streams?.find((s) => s.codec_type === 'video');
  if (!v) throw new Error('영상 트랙이 없는 파일입니다.');
  const a = j.streams?.find((s) => s.codec_type === 'audio');
  const [n, d] = String(v.avg_frame_rate || v.r_frame_rate || '30/1').split('/').map(Number);
  let width = Number(v.width), height = Number(v.height);
  const rot = Number((v.tags as Record<string, string> | undefined)?.rotate ?? (v.side_data_list as Array<{ rotation?: number }> | undefined)?.find((x) => x.rotation !== undefined)?.rotation ?? 0);
  if (Math.abs(rot) === 90 || Math.abs(rot) === 270) [width, height] = [height, width];
  const duration = Number(j.format?.duration ?? v.duration ?? 0);
  if (!(duration > 0)) throw new Error('영상 길이를 읽을 수 없습니다.');
  return {
    path, duration, width, height, fps: d ? n / d : 30, hasAudio: !!a, size: statSync(path).size, hash: fileHash(path), videoCodec: String(v.codec_name ?? ''),
  };
}
