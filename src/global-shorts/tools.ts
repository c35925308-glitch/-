// 외부 도구(FFmpeg, whisper.cpp, Ollama, 얼굴 모델, 글꼴) 찾기와 실행
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { cpus, homedir } from 'node:os';
import { join } from 'node:path';

export interface ShortsTools {
  ffmpeg: string;
  ffprobe: string;
  whisperCli: string | null;
  whisperModel: string | null;
  vadModel: string | null;
  ollamaUrl: string;
  ollamaModel: string;
  faceModel: string | null;
  fontsDir: string | null;
  fontName: string;
  fontFile: string | null;
  threads: number;
}

const exe = (n: string) => (process.platform === 'win32' ? n + '.exe' : n);

/** JARVIS 설치 폴더(도구·모델)를 함께 사용한다 */
export function appDirs(): string[] {
  const dirs: string[] = [];
  if (process.env.SHORTS_HOME) dirs.push(process.env.SHORTS_HOME);
  if (process.platform === 'win32') {
    const ad = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
    dirs.push(join(ad, 'ASTRA GLOBAL SHORTS AI'), join(ad, 'ASTRA JARVIS AI'));
  } else {
    dirs.push(join(homedir(), '.astra-shorts'), join(homedir(), '.astra-jarvis'));
  }
  return dirs;
}

function firstExisting(paths: Array<string | undefined | null>): string | null {
  for (const p of paths) if (p && existsSync(p)) return p;
  return null;
}

function findIn(dirs: string[], sub: string[], names: string[]): string | null {
  for (const d of dirs) for (const s of sub) for (const n of names) { const p = join(d, s, n); if (existsSync(p)) return p; }
  return null;
}

export function resolveTools(env: NodeJS.ProcessEnv = process.env): ShortsTools {
  const dirs = [...(env.SHORTS_TOOLS_DIR ? [env.SHORTS_TOOLS_DIR] : []), ...appDirs()];
  const whisperCli = firstExisting([env.WHISPER_CLI_BIN]) ?? findIn(dirs, [join('tools', 'whisper'), join('tools', 'whisper', 'Release'), join('tools', 'whisper', 'bin'), 'tools'], [exe('whisper-cli'), exe('main')]);
  // 모델: 정확도가 높은 것부터 (small 이상 권장, base는 마지막 대안)
  const whisperModel = firstExisting([env.SHORTS_WHISPER_MODEL, env.WHISPER_MODEL]) ?? findIn(dirs, ['models'], ['ggml-large-v3-turbo-q5_0.bin', 'ggml-medium.bin', 'ggml-small.bin', 'ggml-base.bin']);
  const vadModel = firstExisting([env.WHISPER_VAD_MODEL]) ?? findIn(dirs, ['models'], ['ggml-silero-v5.1.2.bin']);
  const faceModel = firstExisting([env.SHORTS_FACE_MODEL]) ?? findIn(dirs, ['models'], ['face_detection_yunet_2023mar.onnx']);
  const fontsDir = firstExisting([env.SHORTS_FONTS_DIR, ...dirs.map((d) => join(d, 'fonts'))]);
  let fontFile: string | null = null;
  let fontName = process.platform === 'win32' ? 'Malgun Gothic' : 'NanumGothic';
  if (fontsDir) {
    const files = readdirSync(fontsDir);
    const pick = ['NanumGothic-ExtraBold.ttf', 'NanumGothic-Bold.ttf', 'NanumGothicExtraBold.ttf', 'NotoSansKR[wght].ttf'].find((f) => files.includes(f));
    if (pick) { fontFile = join(fontsDir, pick); fontName = pick.startsWith('Noto') ? 'Noto Sans KR' : pick.includes('ExtraBold') ? 'NanumGothic ExtraBold' : 'NanumGothic'; }
  }
  if (!fontFile && process.platform === 'win32') {
    const wf = join(env.WINDIR ?? 'C:\\Windows', 'Fonts', 'malgunbd.ttf');
    if (existsSync(wf)) { fontFile = wf; fontName = 'Malgun Gothic'; }
  }
  return {
    ffmpeg: env.FFMPEG_BIN ?? findIn(dirs, [join('tools', 'ffmpeg', 'bin'), join('tools', 'ffmpeg')], [exe('ffmpeg')]) ?? 'ffmpeg',
    ffprobe: env.FFPROBE_BIN ?? findIn(dirs, [join('tools', 'ffmpeg', 'bin'), join('tools', 'ffmpeg')], [exe('ffprobe')]) ?? 'ffprobe',
    whisperCli, whisperModel, vadModel,
    ollamaUrl: env.OLLAMA_URL ?? 'http://127.0.0.1:11434',
    ollamaModel: env.SHORTS_OLLAMA_MODEL ?? 'exaone3.5:2.4b',
    faceModel, fontsDir, fontName, fontFile,
    threads: Math.max(1, Math.min(8, Number(env.SHORTS_THREADS) || cpus().length)),
  };
}

export interface RunResult { code: number; stdout: string; stderr: string }

/** 명령 실행. 출력은 최대 maxBuf 바이트까지만 모은다 */
export function run(cmd: string, args: string[], opts: { input?: Buffer; signal?: AbortSignal; maxBuf?: number; cwd?: string } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: opts.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const max = opts.maxBuf ?? 64 * 1024 * 1024;
    const out: Buffer[] = []; const err: Buffer[] = []; let ol = 0; let el = 0;
    p.stdout.on('data', (d: Buffer) => { if (ol < max) { out.push(d); ol += d.length; } });
    p.stderr.on('data', (d: Buffer) => { if (el < max) { err.push(d); el += d.length; } });
    const onAbort = () => p.kill('SIGKILL');
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    p.on('error', (e) => { opts.signal?.removeEventListener('abort', onAbort); reject(new Error(`${cmd} 실행 실패: ${e.message}`)); });
    p.on('close', (code) => {
      opts.signal?.removeEventListener('abort', onAbort);
      if (opts.signal?.aborted) return reject(new Error('취소되었습니다'));
      resolve({ code: code ?? -1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
    });
    if (opts.input) p.stdin.end(opts.input); else p.stdin.end();
  });
}

export async function runOk(cmd: string, args: string[], opts: Parameters<typeof run>[2] = {}): Promise<RunResult> {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) throw new Error(`${cmd.split(/[\\/]/).pop()} 오류 (코드 ${r.code}): ${r.stderr.trim().split('\n').slice(-6).join(' | ')}`);
  return r;
}

export interface ToolStatus { name: string; ok: boolean; detail: string; required: boolean }

export async function checkTools(t: ShortsTools): Promise<ToolStatus[]> {
  const out: ToolStatus[] = [];
  const ff = await run(t.ffmpeg, ['-hide_banner', '-version']).catch(() => null);
  const hasAss = ff ? /enable-libass/.test(ff.stdout) : false;
  out.push({ name: 'FFmpeg', required: true, ok: !!ff && ff.code === 0 && hasAss, detail: !ff ? 'FFmpeg를 찾을 수 없습니다' : hasAss ? ff.stdout.split('\n')[0] : 'libass가 없는 FFmpeg입니다 (말풍선을 그릴 수 없음)' });
  const fp = await run(t.ffprobe, ['-version']).catch(() => null);
  out.push({ name: 'FFprobe', required: true, ok: !!fp && fp.code === 0, detail: fp ? fp.stdout.split('\n')[0] : 'FFprobe를 찾을 수 없습니다' });
  out.push({ name: 'whisper.cpp (음성 인식)', required: true, ok: !!t.whisperCli && !!t.whisperModel, detail: t.whisperCli ? `${t.whisperCli} / 모델 ${t.whisperModel ?? '없음'}` : 'whisper-cli를 찾을 수 없습니다' });
  out.push({ name: '음성 구간 검출(VAD) 모델', required: false, ok: !!t.vadModel, detail: t.vadModel ?? '없음 — 조용한 구간의 환각 방지가 약해집니다' });
  let ollama = 'Ollama가 실행되고 있지 않습니다';
  let ollamaOk = false;
  try {
    const r = await fetch(t.ollamaUrl + '/api/tags', { signal: AbortSignal.timeout(2500) });
    const j = (await r.json()) as { models?: Array<{ name: string }> };
    const names = (j.models ?? []).map((m) => m.name);
    ollamaOk = names.length > 0;
    ollama = names.length ? `모델: ${names.join(', ')}` : 'Ollama는 실행 중이지만 모델이 없습니다';
  } catch { /* 꺼짐 */ }
  out.push({ name: 'Ollama (번역·분석)', required: false, ok: ollamaOk, detail: ollama });
  out.push({ name: '얼굴 검출 모델 (YuNet)', required: false, ok: !!t.faceModel, detail: t.faceModel ?? '없음 — 말풍선 대신 일반 투명 자막을 사용합니다' });
  out.push({ name: '한국어 글꼴', required: false, ok: !!t.fontFile, detail: t.fontFile ?? `${t.fontName} (시스템 글꼴)` });
  return out;
}
