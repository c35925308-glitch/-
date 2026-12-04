// FFprobe 정보, 음성 추출, 음량 분석, 프레임 읽기
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { AudioStat, ProbeInfo } from './types';
import { runOk, type ShortsTools } from './tools';

export async function probe(t: ShortsTools, path: string): Promise<ProbeInfo> {
  const r = await runOk(t.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path]);
  const j = JSON.parse(r.stdout) as { format?: { duration?: string }; streams?: Array<Record<string, any>> };
  const v = (j.streams ?? []).find((s) => s.codec_type === 'video' && !(s.disposition?.attached_pic));
  const a = (j.streams ?? []).find((s) => s.codec_type === 'audio');
  if (!v) throw new Error('영상 트랙이 없는 파일입니다: ' + path);
  let rot = 0;
  const sd = (v.side_data_list ?? []) as Array<{ rotation?: number }>;
  for (const s of sd) if (typeof s.rotation === 'number') rot = s.rotation;
  if (v.tags?.rotate) rot = Number(v.tags.rotate);
  const swap = Math.abs(rot) % 180 === 90;
  const [n, d] = String(v.avg_frame_rate || v.r_frame_rate || '30/1').split('/').map(Number);
  const fps = d ? n / d : n || 30;
  const duration = Number(j.format?.duration ?? v.duration ?? 0);
  if (!(duration > 0)) throw new Error('영상 길이를 읽을 수 없습니다: ' + path);
  return {
    path, duration,
    width: swap ? v.height : v.width, height: swap ? v.width : v.height,
    fps: Number.isFinite(fps) && fps > 0 ? fps : 30,
    hasAudio: !!a, videoCodec: String(v.codec_name), audioCodec: a ? String(a.codec_name) : null,
  };
}

/**
 * 음성 인식용 16kHz 모노 WAV. 작은 목소리도 인식되도록 음량을 맞춘다 (원본 영상 소리는 바꾸지 않음).
 * 실제 테스트 영상의 평균 음량이 -53dB여서 정규화 없이는 whisper가 엉뚱한 글자를 만들어냈다.
 */
export async function extractSpeechWav(t: ShortsTools, input: string, out: string, signal?: AbortSignal): Promise<void> {
  await runOk(t.ffmpeg, ['-hide_banner', '-v', 'error', '-y', '-i', input, '-vn', '-af', 'highpass=f=80,loudnorm=I=-18:TP=-2:LRA=11', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', out], { signal });
}

/** 16bit PCM WAV를 읽어 50ms 단위 음량(dB) 계산 */
export function audioStatFromWav(path: string, hop = 0.05): AudioStat {
  const buf = readFileSync(path);
  // "data" 청크 찾기
  let off = 12; let dataOff = -1; let dataLen = 0; let rate = 16000;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4); const len = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') rate = buf.readUInt32LE(off + 12);
    if (id === 'data') { dataOff = off + 8; dataLen = Math.min(len, buf.length - dataOff); break; }
    off += 8 + len + (len % 2);
  }
  if (dataOff < 0) return { hop, db: [] };
  const n = Math.floor(dataLen / 2);
  const step = Math.max(1, Math.round(rate * hop));
  const db: number[] = [];
  for (let i = 0; i + step <= n; i += step) {
    let s = 0;
    for (let k = 0; k < step; k++) { const v = buf.readInt16LE(dataOff + (i + k) * 2) / 32768; s += v * v; }
    db.push(10 * Math.log10(s / step + 1e-10));
  }
  return { hop, db };
}

export function meanDb(a: AudioStat, start: number, end: number): number {
  const i0 = Math.max(0, Math.floor(start / a.hop)); const i1 = Math.min(a.db.length, Math.ceil(end / a.hop));
  if (i1 <= i0) return -100;
  let s = 0; for (let i = i0; i < i1; i++) s += Math.pow(10, a.db[i] / 10);
  return 10 * Math.log10(s / (i1 - i0) + 1e-10);
}

export function percentileDb(a: AudioStat, q: number): number {
  if (!a.db.length) return -100;
  const s = [...a.db].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * s.length)))];
}

export interface FrameGeom { size: number; scaledW: number; scaledH: number; scale: number; /** 원본에서 잘라 낸 영역 (없으면 전체) */ roi?: { x: number; y: number; w: number; h: number } }

/** 원본을 size×size 정사각형 안에 비율을 유지해 맞추고 오른쪽/아래를 검게 채운다 (얼굴 모델 입력) */
export function frameGeom(width: number, height: number, size = 640, roi?: { x: number; y: number; w: number; h: number }): FrameGeom {
  const even = (v: number) => Math.max(2, Math.floor(v / 2) * 2);
  const r = roi ? { x: even(roi.x), y: even(roi.y), w: even(roi.w), h: even(roi.h) } : undefined;
  const W = r?.w ?? width; const H = r?.h ?? height;
  const scale = Math.min(size / W, size / H);
  const scaledW = even(W * scale); const scaledH = even(H * scale);
  return { size, scaledW, scaledH, scale: scaledW / W, roi: r };
}

/**
 * 프레임을 fps 간격으로 RGB로 읽어 onFrame에 넘긴다 (onFrame이 끝날 때까지 다음 프레임을 기다림).
 */
export async function readFrames(t: ShortsTools, input: string, fps: number, g: FrameGeom, onFrame: (rgb: Uint8Array, time: number, index: number) => Promise<void> | void, signal?: AbortSignal, range?: { start: number; end: number }): Promise<number> {
  const frameBytes = g.size * g.size * 3;
  const args = ['-hide_banner', '-v', 'error'];
  if (range) args.push('-ss', range.start.toFixed(3), '-to', range.end.toFixed(3));
  args.push('-i', input, '-an', '-vf', `fps=${fps},${g.roi ? `crop=${g.roi.w}:${g.roi.h}:${g.roi.x}:${g.roi.y},` : ''}scale=${g.scaledW}:${g.scaledH}:flags=area,pad=${g.size}:${g.size}:0:0:black`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1');
  const p = spawn(t.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  p.stderr.on('data', (d) => { if (err.length < 8000) err += d; });
  const onAbort = () => p.kill('SIGKILL');
  signal?.addEventListener('abort', onAbort, { once: true });
  let pending = Buffer.alloc(0);
  let index = 0;
  const base = range?.start ?? 0;
  try {
    for await (const chunk of p.stdout as AsyncIterable<Buffer>) {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= frameBytes) {
        const frame = new Uint8Array(pending.buffer.slice(pending.byteOffset, pending.byteOffset + frameBytes));
        pending = pending.subarray(frameBytes);
        await onFrame(frame, base + index / fps, index);
        index++;
      }
    }
  } finally { signal?.removeEventListener('abort', onAbort); }
  const code: number = await new Promise((res) => (p.exitCode !== null ? res(p.exitCode) : p.on('close', (c) => res(c ?? -1))));
  if (signal?.aborted) throw new Error('취소되었습니다');
  if (code !== 0) throw new Error('프레임 읽기 실패: ' + err.trim().split('\n').slice(-3).join(' | '));
  return index;
}

/** RGB → 밝기 (0~255) */
export function toGray(rgb: Uint8Array, size: number): Uint8Array {
  const g = new Uint8Array(size * size);
  for (let i = 0, j = 0; i < g.length; i++, j += 3) g[i] = (rgb[j] * 77 + rgb[j + 1] * 150 + rgb[j + 2] * 29) >> 8;
  return g;
}
