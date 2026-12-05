// 실행 파일/모델/폰트/데이터 폴더 위치 찾기
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, resolve, delimiter } from 'node:path';
import { execFileSync } from 'node:child_process';

const isWin = process.platform === 'win32';
const exe = (n: string) => (isWin ? `${n}.exe` : n);

export function appRoot(): string {
  return resolve(process.env.ASTRA_ROOT || process.cwd());
}

export function dataDir(): string {
  const d = resolve(process.env.ASTRA_DATA || join(appRoot(), 'data'));
  mkdirSync(d, { recursive: true });
  return d;
}

export function sub(...parts: string[]): string {
  const d = join(dataDir(), ...parts);
  mkdirSync(d, { recursive: true });
  return d;
}

function onPath(name: string): string | null {
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, name);
    if (existsSync(p)) return p;
  }
  return null;
}

function firstExisting(cands: Array<string | undefined | null>): string | null {
  for (const c of cands) if (c && existsSync(c)) return c;
  return null;
}

const cache = new Map<string, string | null>();
function cached(key: string, fn: () => string | null): string | null {
  if (!cache.has(key)) cache.set(key, fn());
  return cache.get(key)!;
}
export function clearToolCache() { cache.clear(); }

export function toolsDir(): string { return resolve(process.env.ASTRA_TOOLS || join(appRoot(), 'tools')); }
export function modelsDir(): string { return resolve(process.env.ASTRA_MODELS || join(appRoot(), 'models')); }

export function ffmpegPath(): string {
  return cached('ffmpeg', () => firstExisting([process.env.ASTRA_FFMPEG, join(toolsDir(), 'ffmpeg', 'bin', exe('ffmpeg')), join(toolsDir(), exe('ffmpeg'))]) ?? onPath(exe('ffmpeg'))) ?? 'ffmpeg';
}
export function ffprobePath(): string {
  return cached('ffprobe', () => firstExisting([process.env.ASTRA_FFPROBE, join(toolsDir(), 'ffmpeg', 'bin', exe('ffprobe')), join(toolsDir(), exe('ffprobe'))]) ?? onPath(exe('ffprobe'))) ?? 'ffprobe';
}
export function whisperPath(): string | null {
  return cached('whisper', () => firstExisting([
    process.env.ASTRA_WHISPER,
    join(toolsDir(), 'whisper', exe('whisper-cli')),
    join(toolsDir(), 'whisper', 'Release', exe('whisper-cli')),
    join(toolsDir(), 'whisper', 'bin', exe('whisper-cli')),
    join(toolsDir(), 'whisper.cpp', 'build', 'bin', exe('whisper-cli')),
    join(toolsDir(), 'whisper.cpp', 'build', 'bin', 'Release', exe('whisper-cli')),
  ]) ?? onPath(exe('whisper-cli')));
}
/** 큰 모델이 있으면 우선 사용 (정확도) */
export function whisperModel(): string | null {
  return cached('wmodel', () => {
    if (process.env.ASTRA_WHISPER_MODEL && existsSync(process.env.ASTRA_WHISPER_MODEL)) return process.env.ASTRA_WHISPER_MODEL;
    const order = ['ggml-large-v3-turbo.bin', 'ggml-medium.bin', 'ggml-small.bin', 'ggml-base.bin', 'ggml-tiny.bin'];
    for (const dir of [modelsDir(), join(toolsDir(), 'whisper')]) for (const m of order) { const p = join(dir, m); if (existsSync(p)) return p; }
    return null;
  });
}
export function faceModel(): string | null {
  return cached('yunet', () => firstExisting([process.env.ASTRA_FACE_MODEL, join(modelsDir(), 'face_detection_yunet_2023mar.onnx')]));
}

export interface FontInfo { name: string; file: string | null; dir: string | null }
export function koreanFont(): FontInfo {
  const c = cached('font', () => {
    if (process.env.ASTRA_FONT_FILE && existsSync(process.env.ASTRA_FONT_FILE)) return process.env.ASTRA_FONT_FILE;
    const local = join(appRoot(), 'fonts');
    if (existsSync(local)) { const f = readdirSync(local).find((x) => /\.(ttf|otf|ttc)$/i.test(x)); if (f) return join(local, f); }
    if (isWin) {
      const w = process.env.WINDIR || 'C:\\Windows';
      return firstExisting([join(w, 'Fonts', 'malgunbd.ttf'), join(w, 'Fonts', 'malgun.ttf')]);
    }
    try { return execFileSync('fc-match', ['-f', '%{file}', ':lang=ko'], { encoding: 'utf8' }).trim() || null; } catch { return null; }
  });
  if (!c) return { name: isWin ? 'Malgun Gothic' : 'sans-serif', file: null, dir: null };
  return { name: fontFamilyOf(c), file: c, dir: resolve(c, '..') };
}

function fontFamilyOf(file: string): string {
  const base = file.toLowerCase();
  if (base.includes('malgun')) return 'Malgun Gothic';
  if (base.includes('wqy-zenhei')) return 'WenQuanYi Zen Hei';
  if (base.includes('notosanscjk') || base.includes('notosanskr')) return 'Noto Sans CJK KR';
  if (base.includes('nanumgothic')) return 'NanumGothic';
  try { return execFileSync('fc-scan', ['--format', '%{family[0]}', file], { encoding: 'utf8' }).trim() || 'sans-serif'; } catch { return 'sans-serif'; }
}

export const OLLAMA_URL = () => process.env.OLLAMA_HOST ? (process.env.OLLAMA_HOST.startsWith('http') ? process.env.OLLAMA_HOST : `http://${process.env.OLLAMA_HOST}`) : 'http://127.0.0.1:11434';
