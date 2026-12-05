// 외부 프로그램 실행 (ffmpeg, ffprobe, whisper-cli, PowerShell 등)
import { spawn, type SpawnOptions } from 'node:child_process';

export interface RunResult { code: number; stdout: string; stderr: string }

export interface RunOptions {
  timeoutMs?: number;
  onStderrLine?: (line: string) => void;
  input?: string | Buffer;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const so: SpawnOptions = { cwd: opts.cwd, env: opts.env ?? process.env, windowsHide: true };
    let child;
    try { child = spawn(cmd, args, so); } catch (e) { reject(e); return; }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let partial = '';
    let timer: NodeJS.Timeout | undefined;
    if (opts.timeoutMs) timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs);
    const onAbort = () => child.kill('SIGKILL');
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (d: Buffer) => out.push(d));
    child.stderr?.on('data', (d: Buffer) => {
      err.push(d);
      if (opts.onStderrLine) {
        partial += d.toString('utf8');
        const lines = partial.split(/\r?\n|\r/);
        partial = lines.pop() ?? '';
        for (const l of lines) if (l) opts.onStderrLine(l);
      }
    });
    child.on('error', (e) => { if (timer) clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code: code ?? -1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
    });
    if (opts.input !== undefined) child.stdin?.end(opts.input); else child.stdin?.end();
  });
}

export async function mustRun(what: string, cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) {
    const tail = r.stderr.split(/\r?\n/).filter(Boolean).slice(-6).join('\n');
    throw new Error(`${what} 실패 (코드 ${r.code})\n${tail}`);
  }
  return r;
}

/**
 * stdout 을 고정 크기 덩어리(영상 프레임 등)로 나눠 순서대로 처리한다.
 * onChunk 가 Promise 를 돌려주면 처리할 때까지 읽기를 멈춘다(메모리 보호).
 */
export function streamChunks(cmd: string, args: string[], chunkSize: number,
  onChunk: (buf: Buffer, index: number) => Promise<void> | void, opts: RunOptions = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let pending: Buffer = Buffer.alloc(0);
    let index = 0;
    let failed: unknown = null;
    let chain: Promise<void> = Promise.resolve();
    const err: string[] = [];
    child.stderr.on('data', (d: Buffer) => { err.push(d.toString()); if (err.length > 50) err.shift(); });
    child.stdout.on('data', (d: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, d]) : d;
      const frames: Buffer[] = [];
      while (pending.length >= chunkSize) {
        frames.push(Buffer.from(pending.subarray(0, chunkSize)));
        pending = pending.subarray(chunkSize);
      }
      if (!frames.length) return;
      child.stdout.pause();
      chain = chain.then(async () => {
        for (const f of frames) { if (!failed) await onChunk(f, index++); }
      }).catch((e) => { failed = e; child.kill('SIGKILL'); }).finally(() => child.stdout.resume());
    });
    child.on('error', reject);
    child.on('close', (code) => {
      chain.then(() => {
        if (failed) reject(failed);
        else if (code !== 0 && index === 0) reject(new Error(`영상 프레임 읽기 실패 (코드 ${code})\n${err.join('').slice(-600)}`));
        else resolve(index);
      });
    });
    opts.signal?.addEventListener('abort', () => child.kill('SIGKILL'), { once: true });
  });
}
