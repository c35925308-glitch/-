// 음성 추출 + 음량 곡선 계산
import { readFileSync } from 'node:fs';
import { ffmpegPath } from './config.ts';
import { mustRun } from './exec.ts';

/** whisper.cpp 입력용 16kHz 모노 WAV */
export async function extractWav16k(input: string, out: string, start?: number, duration?: number): Promise<string> {
  const args = ['-y', '-v', 'error'];
  if (start !== undefined) args.push('-ss', String(start));
  if (duration !== undefined) args.push('-t', String(duration));
  args.push('-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', out);
  await mustRun('음성 추출', ffmpegPath(), args);
  return out;
}

/** WAV(16bit) 의 PCM 시작 위치 */
export function pcmOf(wav: Buffer): { data: Int16Array; rate: number } {
  let off = 12; let rate = 16000;
  while (off + 8 <= wav.length) {
    const id = wav.toString('ascii', off, off + 4); const size = wav.readUInt32LE(off + 4);
    if (id === 'fmt ') rate = wav.readUInt32LE(off + 12);
    if (id === 'data') {
      const len = Math.min(size, wav.length - off - 8) >> 1;
      const ab = wav.buffer.slice(wav.byteOffset + off + 8, wav.byteOffset + off + 8 + len * 2);
      return { data: new Int16Array(ab), rate };
    }
    off += 8 + size + (size & 1);
  }
  throw new Error('WAV 형식을 읽을 수 없습니다.');
}

/** step 초 간격 dBFS 음량 */
export function loudnessCurve(wavFile: string, step = 0.1): number[] {
  const { data, rate } = pcmOf(readFileSync(wavFile));
  const win = Math.round(rate * step);
  const out: number[] = [];
  for (let i = 0; i < data.length; i += win) {
    let s = 0; const end = Math.min(data.length, i + win);
    for (let k = i; k < end; k++) { const v = data[k] / 32768; s += v * v; }
    const rms = Math.sqrt(s / Math.max(1, end - i));
    out.push(rms > 0 ? Math.max(-90, 20 * Math.log10(rms)) : -90);
  }
  return out;
}

export function rangeLoudness(curve: number[], start: number, end: number, step = 0.1): number {
  const a = Math.max(0, Math.floor(start / step)); const b = Math.min(curve.length, Math.ceil(end / step));
  if (b <= a) return -90;
  let s = 0; for (let i = a; i < b; i++) s += Math.pow(10, curve[i] / 10);
  return 10 * Math.log10(s / (b - a));
}

export function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))];
}
