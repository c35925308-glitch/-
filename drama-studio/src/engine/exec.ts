// 외부 도구 실행과 도구 찾기 (FFmpeg / FFprobe / whisper.cpp / Ollama)
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

export interface RunResult { code: number; stdout: string; stderr: string }

/** 실행 중인 외부 프로그램 (제작 취소 시 모두 종료) */
const live = new Set<import('node:child_process').ChildProcess>();
let cancelled = false;
export function killAll(): void { cancelled = true; for (const p of live) { try { p.kill(); } catch { /* 이미 종료 */ } } }
export function resetCancel(): void { cancelled = false; }
export function isCancelled(): boolean { return cancelled; }
export class CancelledError extends Error { constructor() { super('사용자가 제작을 취소했습니다'); this.name = 'CancelledError'; } }

export function run(cmd: string, args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    let p;
    if (cancelled) { reject(new CancelledError()); return; }
    try { p = spawn(cmd, args, { cwd: opts.cwd, windowsHide: true }); } catch (e) { reject(e); return; }
    const child = p;
    live.add(child);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = opts.timeoutMs ? setTimeout(() => p.kill(), opts.timeoutMs) : null;
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.stderr.on('data', (d: Buffer) => { err.push(d); if (err.length > 4000) err.splice(0, 2000); });
    p.on('error', (e) => { live.delete(child); if (timer) clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      live.delete(child);
      if (timer) clearTimeout(timer);
      if (cancelled) { reject(new CancelledError()); return; }
      resolve({ code: code ?? -1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
    });
  });
}

/** 실패하면 마지막 오류 메시지를 담아 예외를 던진다 (오류를 숨기지 않는다) */
export async function mustRun(label: string, cmd: string, args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<RunResult> {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) throw new Error(`${label} 실패 (종료 코드 ${r.code})\n${r.stderr.trim().split('\n').slice(-12).join('\n')}`);
  return r;
}

const exe = (n: string) => (process.platform === 'win32' ? n + '.exe' : n);

export function findOnPath(name: string): string | null {
  for (const d of (process.env.PATH ?? '').split(delimiter)) {
    if (!d) continue;
    const p = join(d, exe(name));
    if (existsSync(p)) return p;
  }
  return null;
}

/** 이 프로그램의 도구·데이터 폴더 (Windows: %APPDATA%\ASTRA DRAMA STUDIO) */
export function studioDataDir(): string {
  if (process.env.ASTRA_STUDIO_HOME) return process.env.ASTRA_STUDIO_HOME;
  return process.platform === 'win32' ? join(process.env.APPDATA ?? homedir(), 'ASTRA DRAMA STUDIO') : join(homedir(), '.astra-drama-studio');
}

/** 같은 PC의 기존 ASTRA 프로그램이 이미 받아 둔 whisper.cpp·모델도 다시 받지 않고 찾아 쓴다 */
export function legacyToolsDir(): string {
  return process.platform === 'win32' ? join(process.env.APPDATA ?? homedir(), 'ASTRA JARVIS AI') : join(homedir(), '.astra-jarvis');
}

export interface Toolset {
  ffmpeg: string | null;
  ffprobe: string | null;
  whisper: string | null;
  whisperModel: string | null;
  ollamaUrl: string;
  ollamaModel: string | null;
  ollamaDetail: string;
  tts: string;
}

export function findWhisper(extraDirs: string[] = []): { bin: string | null; model: string | null } {
  const roots = [...extraDirs, join(process.cwd(), 'tools'), join(studioDataDir(), 'tools'), join(legacyToolsDir(), 'tools')];
  const dirs = roots.flatMap((r) => [join(r, 'whisper'), join(r, 'whisper', 'Release'), join(r, 'whisper', 'bin'), join(r, 'whisper-src', 'build', 'bin'), r]);
  let bin = process.env.WHISPER_CLI_BIN && existsSync(process.env.WHISPER_CLI_BIN) ? process.env.WHISPER_CLI_BIN : null;
  for (const d of dirs) {
    if (bin) break;
    for (const n of ['whisper-cli', 'main']) if (existsSync(join(d, exe(n)))) { bin = join(d, exe(n)); break; }
  }
  bin ??= findOnPath('whisper-cli');
  let model = process.env.WHISPER_MODEL && existsSync(process.env.WHISPER_MODEL) ? process.env.WHISPER_MODEL : null;
  // 한국어 정확도가 높은 순서
  const prefer = ['ggml-large-v3-turbo-q5_0.bin', 'ggml-large-v3-turbo.bin', 'ggml-large-v3.bin', 'ggml-medium.bin', 'ggml-small.bin', 'ggml-base.bin'];
  for (const d of [...extraDirs, join(process.cwd(), 'models'), join(studioDataDir(), 'models'), join(legacyToolsDir(), 'models')]) {
    if (model) break;
    try {
      const have = readdirSync(d).filter((f) => /^ggml-.*\.bin$/.test(f) && !/silero|vad/i.test(f));
      const pick = prefer.find((f) => have.includes(f)) ?? have[0];
      if (pick) model = join(d, pick);
    } catch { /* 폴더 없음 */ }
  }
  return { bin, model };
}

export async function findOllama(url: string, wanted: string): Promise<{ model: string | null; detail: string }> {
  try {
    const r = await fetch(url + '/api/tags', { signal: AbortSignal.timeout(2500) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = (await r.json()) as { models?: Array<{ name: string }> };
    const names = (j.models ?? []).map((m) => m.name).filter((m) => !/embed|bge|minilm/i.test(m));
    const model = names.find((m) => m === wanted || m.startsWith(wanted.split(':')[0] + ':')) ?? names[0] ?? null;
    return model ? { model, detail: `Ollama 모델 ${model} 사용` } : { model: null, detail: `Ollama는 실행 중이지만 모델이 없습니다. "ollama pull ${wanted}"를 실행하세요.` };
  } catch {
    return { model: null, detail: 'Ollama가 실행되고 있지 않습니다 (https://ollama.com 무료 설치 후 실행하면 내레이션과 제목을 내용에 맞게 씁니다).' };
  }
}
