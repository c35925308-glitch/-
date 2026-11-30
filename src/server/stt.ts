// whisper.cpp 음성 인식 연결 (로컬 처리, 외부 전송 없음)
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface SttStatus { ok: boolean; engine: 'whisper.cpp' | 'none'; detail: string; model?: string }

export class WhisperEngine {
  private proc: ChildProcess | null = null;
  private starting: Promise<void> | null = null;
  lastError = '';
  constructor(
    public opts: { url: string; toolsDir: string; modelsDir: string; model: string; autoStart: boolean; threads?: number },
  ) {}

  private binary(): string | null {
    const names = process.platform === 'win32' ? ['whisper-server.exe', 'server.exe'] : ['whisper-server', 'server'];
    const dirs = [join(this.opts.toolsDir, 'whisper'), join(this.opts.toolsDir, 'whisper', 'Release'), join(this.opts.toolsDir, 'whisper', 'bin'), this.opts.toolsDir];
    for (const d of dirs) for (const n of names) if (existsSync(join(d, n))) return join(d, n);
    return process.env.WHISPER_SERVER_BIN && existsSync(process.env.WHISPER_SERVER_BIN) ? process.env.WHISPER_SERVER_BIN : null;
  }
  private modelPath(): string | null {
    const p = join(this.opts.modelsDir, this.opts.model);
    if (existsSync(p)) return p;
    if (process.env.WHISPER_MODEL && existsSync(process.env.WHISPER_MODEL)) return process.env.WHISPER_MODEL;
    // 설정한 모델이 없으면 설치된 모델 중 한국어 정확도가 높은 순서로 사용
    const prefer = ['ggml-large-v3-turbo-q5_0.bin', 'ggml-large-v3-turbo.bin', 'ggml-medium.bin', 'ggml-small.bin', 'ggml-base.bin'];
    try {
      const have = readdirSync(this.opts.modelsDir).filter((f) => /^ggml-.*\.bin$/.test(f));
      const pick = prefer.find((f) => have.includes(f)) ?? have[0];
      if (pick) { this.opts.model = pick; return join(this.opts.modelsDir, pick); }
    } catch { /* 폴더 없음 */ }
    return null;
  }

  async ping(): Promise<boolean> {
    try {
      const r = await fetch(this.opts.url + '/', { signal: AbortSignal.timeout(1500) });
      return r.status < 500;
    } catch { return false; }
  }

  async status(): Promise<SttStatus> {
    if (await this.ping()) return { ok: true, engine: 'whisper.cpp', detail: '음성 인식 준비됨', model: this.opts.model };
    const bin = this.binary();
    const model = this.modelPath();
    if (!bin) return { ok: false, engine: 'none', detail: 'whisper.cpp가 설치되지 않았습니다. INSTALL_WINDOWS.bat 또는 REPAIR_JARVIS.bat을 실행하세요.' };
    if (!model) return { ok: false, engine: 'none', detail: `음성 인식 모델(${this.opts.model})이 없습니다. REPAIR_JARVIS.bat을 실행하세요.` };
    return { ok: false, engine: 'none', detail: this.lastError || '음성 인식 엔진을 시작하는 중입니다…' };
  }

  /** whisper-server를 백그라운드에서 실행 (모델을 메모리에 유지하여 빠르게 인식) */
  async ensureRunning(): Promise<void> {
    if (await this.ping()) return;
    if (!this.opts.autoStart) throw new Error('음성 인식 엔진이 실행되고 있지 않습니다');
    if (this.starting) return this.starting;
    this.starting = (async () => {
      const bin = this.binary();
      const model = this.modelPath();
      if (!bin || !model) throw new Error((await this.status()).detail);
      const u = new URL(this.opts.url);
      const args = ['-m', model, '--host', '127.0.0.1', '--port', u.port || '8178', '-l', 'ko', '-nt', '-t', String(this.opts.threads ?? 4)];
      this.proc = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      let errBuf = '';
      this.proc.stderr?.on('data', (d) => { errBuf = (errBuf + d.toString()).slice(-2000); });
      this.proc.on('exit', (code) => { this.lastError = `음성 인식 엔진 종료 (code ${code}) ${errBuf.split('\n').slice(-3).join(' ')}`; this.proc = null; });
      const t0 = Date.now();
      while (Date.now() - t0 < 60000) {
        if (await this.ping()) return;
        if (!this.proc) throw new Error(this.lastError);
        await new Promise((r) => setTimeout(r, 400));
      }
      throw new Error('음성 인식 엔진 시작 시간 초과');
    })().finally(() => { this.starting = null; });
    return this.starting;
  }

  /**
   * 16kHz 모노 WAV → 텍스트.
   * prompt: 자주 쓰는 표현과 발음 사전 단어를 넣어 사용자 어휘 쪽으로 인식을 유도한다.
   */
  async transcribe(wav: Uint8Array, prompt: string): Promise<string> {
    await this.ensureRunning();
    const fd = new FormData();
    fd.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav');
    fd.append('language', 'ko');
    fd.append('response_format', 'json');
    fd.append('temperature', '0.0');
    fd.append('temperature_inc', '0.2');
    fd.append('no_timestamps', 'true');
    fd.append('suppress_nst', 'true');
    if (prompt) fd.append('prompt', prompt.slice(0, 400));
    const r = await fetch(this.opts.url + '/inference', { method: 'POST', body: fd, signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error('음성 인식 실패: HTTP ' + r.status);
    const j = (await r.json()) as { text?: string; error?: string };
    if (j.error) throw new Error('음성 인식 실패: ' + j.error);
    return (j.text ?? '').replace(/\s+/g, ' ').trim();
  }

  stop() { this.proc?.kill(); this.proc = null; }
}
