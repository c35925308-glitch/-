// whisper.cpp 음성 인식 연결 (로컬 처리, 외부 전송 없음)
import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, existsSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { WHISPER_MODELS } from '../shared/models';
import { freemem, loadavg } from 'node:os';
import { join } from 'node:path';

export interface SttStatus { ok: boolean; engine: 'whisper.cpp' | 'none'; detail: string; model?: string }

export class WhisperEngine {
  private proc: ChildProcess | null = null;
  /** 지금 켜진 whisper-server 프로세스 번호 (없으면 undefined) */
  get pid() { return this.proc?.pid; }
  private starting: Promise<void> | null = null;
  lastError = '';
  /** 이 엔진이 직접 실행한 whisper-server의 모델 (외부에서 실행된 서버면 null) */
  runningModel: string | null = null;
  /** 모델별 실측 속도: 처리 시간 ÷ 음성 길이 (RTF) */
  stats = new Map<string, { count: number; totalRtf: number }>();
  download: { model: string; received: number; total: number; error: string; done: boolean } | null = null;
  /** 잘 돌던 엔진이 갑자기 꺼진 횟수 (직접 끈 경우 제외) */
  crashes = 0;
  /** 잘 돌던 엔진이 갑자기 꺼졌을 때 알림 (서버가 다시 켜고 화면에 알림) */
  onCrash: ((message: string) => void) | null = null;
  private readyProc: ChildProcess | null = null;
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
    if (this.disposed) throw new Error('음성 인식 엔진이 중지되었습니다');
    const gen = this.gen;
    if (await this.ping()) return;
    if (!this.opts.autoStart) throw new Error('음성 인식 엔진이 실행되고 있지 않습니다');
    if (this.starting) return this.starting;
    this.starting = (async () => {
      const bin = this.binary();
      const model = this.modelPath();
      if (!bin || !model) throw new Error((await this.status()).detail);
      const u = new URL(this.opts.url);
      const args = ['-m', model, '--host', '127.0.0.1', '--port', u.port || '8178', '-l', 'ko', '-nt', '-t', String(this.opts.threads ?? 4)];
      this.runningModel = this.opts.model;
      // 시작 중 외부에서 강제로 꺼진 경우(신호로 종료: 메모리 부족·보안 프로그램 등) 한 번 더 시도한다.
      // 직접 끈 경우(stop/dispose)와 오류 코드로 끝난 경우(모델 손상, 포트 사용 중 등)는 다시 시도하지 않는다.
      for (let attempt = 0; ; attempt++) {
        // 준비하는 동안 stop()/dispose()가 불렸으면 프로세스를 만들지 않는다 (만들면 아무도 끄지 않아 남음)
        if (this.disposed || this.gen !== gen) throw new Error('음성 인식 엔진이 중지되었습니다');
        const proc = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
        this.proc = proc;
        let errBuf = '';
        let killedBy: string | null = null;
        this.restarts++;
        proc.stderr?.on('data', (d) => { errBuf = (errBuf + d.toString()).slice(-2000); this.serverLog = errBuf; });
        // 이전 프로세스의 종료가 새로 시작한 프로세스를 지우지 않도록 자기 자신일 때만 정리
        proc.on('exit', (code, signal) => {
          // 시작을 마치고 잘 돌던 엔진이 우리가 끄지 않았는데 꺼짐 (stop()은 readyProc을 비우므로 세지 않음).
          // 꺼진 소식보다 먼저 새 엔진을 켰어도(절전 해제 등) 멈춘 횟수는 센다.
          const crashed = this.readyProc === proc && !this.disposed;
          if (crashed) { this.crashes++; this.readyProc = null; }
          if (this.proc !== proc) return;
          killedBy = signal;
          // SIGILL: 이 CPU가 지원하지 않는 명령이 든 엔진 (다른 PC용으로 최적화해 빌드한 경우 등) → 다시 시도해도 같음
          const cpuHint = signal === 'SIGILL' ? ' 이 PC의 CPU가 지원하지 않는 음성 인식 엔진입니다. REPAIR_JARVIS.bat으로 공식 엔진을 다시 설치하세요.' : '';
          this.lastError = `음성 인식 엔진 종료 (${signal ? '신호 ' + signal : 'code ' + code}, 남은 메모리 ${Math.round(freemem() / 1048576)}MB)${cpuHint} ${errBuf.split('\n').slice(-3).join(' ')}`;
          this.proc = null; this.runningModel = null;
          if (crashed) this.onCrash?.(this.lastError);
        });
        const t0 = Date.now();
        let died = false;
        while (Date.now() - t0 < 60000) {
          if (await this.ping()) { this.runningModel = this.opts.model; if (this.proc === proc) this.readyProc = proc; return; }
          if (this.proc !== proc) { died = true; break; }
          await new Promise((r) => setTimeout(r, 400));
        }
        if (!died) throw new Error('음성 인식 엔진 시작 시간 초과');
        const external = !!killedBy && killedBy !== 'SIGILL' && this.gen === gen && !this.disposed;
        if (!external || attempt >= 1) throw new Error(this.lastError || '음성 인식 엔진이 중지되었습니다');
        this.startRetries++;
        await new Promise((r) => setTimeout(r, 1000));
      }
    })().finally(() => { this.starting = null; });
    return this.starting;
  }

  /**
   * 16kHz 모노 WAV → 텍스트.
   * prompt: 자주 쓰는 표현과 발음 사전 단어를 넣어 사용자 어휘 쪽으로 인식을 유도한다.
   */
  /** whisper-server는 요청을 하나씩 처리하므로 여기서 차례를 관리한다 */
  private queue: Promise<unknown> = Promise.resolve();

  /**
   * 차례가 오기 전에 요청한 쪽이 연결을 끊었으면(signal 중단) 인식하지 않고 건너뛴다.
   * (닫힌 화면이 남긴 요청이 쌓여 다음 "자비스" 인식이 수십 초 늦어지는 것을 막음)
   */
  transcribe(wav: Uint8Array, prompt: string, audioSeconds = 0, signal?: AbortSignal): Promise<string> {
    const queuedAt = Date.now();
    const run = this.queue.then(() => {
      if (signal?.aborted) throw Object.assign(new Error('요청이 취소되었습니다'), { name: 'AbortError' });
      this.pendingMeta = { waitMs: Date.now() - queuedAt, loadStart: +loadavg()[0].toFixed(2) };
      return this.transcribeNow(wav, prompt, audioSeconds, signal);
    });
    this.queue = run.catch(() => {});
    return run;
  }

  private async transcribeNow(wav: Uint8Array, prompt: string, audioSeconds: number, signal?: AbortSignal, retried = false): Promise<string> {
    await this.ensureRunning();
    const t0 = Date.now();
    const fd = new FormData();
    fd.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav');
    fd.append('language', 'ko');
    fd.append('response_format', 'json');
    fd.append('temperature', '0.0');
    // 온도 대체(fallback)는 켜 두되 후보는 1개만: 반복 환각("자비스 자비스 자비스…")에서 다시 해석할 수 있고,
    // 잡음에서 후보 5개씩 다시 해석하느라 오래 걸리지 않는다 (측정: 잡음 5초 → 기본 7.5초, best_of 1은 2.7초)
    fd.append('temperature_inc', '0.2');
    fd.append('best_of', '1');
    fd.append('no_timestamps', 'true');
    fd.append('suppress_nst', 'true');
    if (prompt) fd.append('prompt', prompt.slice(0, 400));
    // 감시: 음성 길이에 비해 너무 오래 걸리면(최소 8초, 음성 길이의 6배) 중단하고 whisper-server를 다시 시작한다.
    // 처리 중인 요청은 whisper-server 안에서 취소할 수 없어, 그대로 두면 다음 "자비스"까지 늦어진다.
    // 느린 PC에서도 정상 인식을 끊지 않도록 이 PC에서 잰 평균 처리 시간의 2.5배까지 기다린다
    const avgMs = this.recent.length ? this.recent.filter((x) => !x.timedOut).reduce((a, x) => a + x.ms, 0) / Math.max(1, this.recent.filter((x) => !x.timedOut).length) : 0;
    const budgetMs = Math.round(Math.max(this.minBudgetMs, audioSeconds * 8000, avgMs * 2.5)); // AbortSignal.timeout은 정수만 허용
    const watchdog = AbortSignal.timeout(budgetMs);
    let r: Response;
    try {
      r = await fetch(this.opts.url + '/inference', { method: 'POST', body: fd, signal: signal ? AbortSignal.any([signal, watchdog]) : watchdog });
    } catch (e) {
      if (watchdog.aborted) {
        this.timeouts++;
        this.note({ ms: Date.now() - t0, audioSeconds, promptChars: prompt.length, timedOut: true, retried });
        await this.restart();
        // 반복 환각은 힌트(prompt) 때문에 생기는 경우가 많다 → 힌트 없이 한 번만 다시 인식
        // (힌트가 없으면 "차비스"처럼 들려도 개인 발음 사전이 "자비스"로 고친다)
        if (!retried && !signal?.aborted) return this.transcribeNow(wav, '', audioSeconds, signal, true);
        throw new Error('음성 인식 시간 초과 (엔진을 다시 시작했습니다)');
      }
      // 요청한 쪽이 끊겼는데 whisper-server는 계속 계산 중 → 다음 인식이 그만큼 밀리므로 엔진을 다시 시작해 실제로 취소한다
      if (signal?.aborted) { this.cancelledInFlight++; await this.restart(); }
      throw e;
    }
    if (!r.ok) throw new Error('음성 인식 실패: HTTP ' + r.status);
    const j = (await r.json()) as { text?: string; error?: string };
    if (j.error) throw new Error('음성 인식 실패: ' + j.error);
    this.note({ ms: Date.now() - t0, audioSeconds, promptChars: prompt.length, timedOut: false, retried, text: (j.text ?? '').trim().slice(0, 40) });
    if (audioSeconds >= 0.8) {
      const model = this.runningModel ?? this.opts.model;
      const s = this.stats.get(model) ?? { count: 0, totalRtf: 0 };
      s.count++; s.totalRtf += (Date.now() - t0) / 1000 / audioSeconds;
      this.stats.set(model, s);
    }
    return (j.text ?? '').replace(/\s+/g, ' ').trim();
  }

  /** 감시 기준 최소 시간 (테스트에서 줄일 수 있음) */
  minBudgetMs = 15000;
  /** 최근 인식 기록 (진단용, 최대 20개) */
  recent: Array<{ at: number; ms: number; audioSeconds: number; promptChars: number; timedOut: boolean; retried: boolean; text?: string; waitMs?: number; loadStart?: number; loadEnd?: number; restarts?: number }> = [];
  /** 엔진을 (다시) 시작한 횟수, whisper-server 출력 마지막 부분 (진단용) */
  restarts = 0;
  /** 시작 중 외부에서 꺼져 다시 시도한 횟수 */
  startRetries = 0;
  serverLog = '';
  private pendingMeta: { waitMs: number; loadStart: number } | null = null;
  private note(x: { ms: number; audioSeconds: number; promptChars: number; timedOut: boolean; retried: boolean; text?: string }) {
    this.recent.push({ at: Date.now(), ...x, waitMs: this.pendingMeta?.waitMs, loadStart: this.pendingMeta?.loadStart, loadEnd: +loadavg()[0].toFixed(2), restarts: this.restarts });
    if (this.recent.length > 20) this.recent.shift();
  }
  timeouts = 0;
  /** 처리 중에 연결이 끊겨 엔진을 다시 시작한 횟수 */
  cancelledInFlight = 0;

  /** 직접 실행한 whisper-server를 끄고 다시 켠다 (외부에서 실행된 서버는 건드리지 않음) */
  async restart() {
    if (!this.proc) return;
    const old = this.proc;
    this.stop();
    await new Promise<void>((r) => { if (old.exitCode !== null || old.signalCode !== null) r(); else old.once('exit', () => r()); setTimeout(r, 3000); });
    for (let k = 0; k < 20 && (await this.ping()); k++) await new Promise((r) => setTimeout(r, 150));
    await this.ensureRunning().catch(() => {});
  }

  statsList() { return [...this.stats].map(([model, s]) => ({ model, count: s.count, avgRtf: s.totalRtf / s.count })); }

  installedModels(): Array<{ file: string; sizeMB: number }> {
    try {
      return readdirSync(this.opts.modelsDir).filter((f) => /^ggml-.*\.bin$/.test(f)).map((f) => ({ file: f, sizeMB: Math.round(statSync(join(this.opts.modelsDir, f)).size / 1048576) }));
    } catch { return []; }
  }

  /** 모델 변경: 직접 실행한 whisper-server를 새 모델로 다시 시작 */
  async switchModel(model: string) {
    if (!/^ggml-[\w.-]+\.bin$/.test(model)) throw new Error('모델 파일 이름이 올바르지 않습니다');
    if (!existsSync(join(this.opts.modelsDir, model))) throw new Error('설치되지 않은 모델입니다: ' + model);
    // 시작 중인 엔진이 있으면 먼저 끝나기를 기다린다
    if (this.starting) await this.starting.catch(() => {});
    this.opts.model = model;
    if (this.runningModel === model && (await this.ping())) return;
    if (this.proc) {
      const old = this.proc;
      this.stop();
      await new Promise<void>((r) => { if (old.exitCode !== null) r(); else old.once('exit', () => r()); setTimeout(r, 5000); });
      for (let k = 0; k < 20 && (await this.ping()); k++) await new Promise((r) => setTimeout(r, 250));
    }
    await this.ensureRunning();
  }

  /** Hugging Face에서 모델 내려받기 (사용자가 버튼을 눌렀을 때만, 이어받기 없이 .part 파일 후 이름 변경) */
  startDownload(model: string, baseUrl = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main') {
    if (!WHISPER_MODELS.some((m) => m.file === model)) throw new Error('알 수 없는 모델: ' + model);
    if (this.download && !this.download.done) throw new Error('이미 내려받는 중입니다: ' + this.download.model);
    const dl = { model, received: 0, total: 0, error: '', done: false };
    this.download = dl;
    const out = join(this.opts.modelsDir, model);
    const part = out + '.part';
    (async () => {
      try {
        const { mkdirSync } = await import('node:fs');
        mkdirSync(this.opts.modelsDir, { recursive: true });
        const r = await fetch(`${baseUrl}/${model}`);
        if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
        dl.total = Number(r.headers.get('content-length') ?? 0);
        const body = Readable.fromWeb(r.body as any);
        body.on('data', (c: Buffer) => { dl.received += c.length; });
        await pipeline(body, createWriteStream(part));
        if (dl.received < 50 * 1048576) throw new Error('파일이 너무 작습니다');
        renameSync(part, out);
      } catch (e: any) {
        dl.error = '내려받기 실패: ' + (e?.message ?? e);
        try { unlinkSync(part); } catch { /* */ }
      } finally { dl.done = true; }
    })();
    return dl;
  }

  /** 지금 엔진을 끈다 (다시 시작할 수 있음). 시작 준비 중이었다면 그 시작도 취소 */
  stop() { this.gen++; this.readyProc = null; this.proc?.kill(); this.proc = null; this.runningModel = null; }
  /** 프로그램 종료: 끄고 다시 켜지지 않게 한다 */
  dispose() { this.disposed = true; this.stop(); }
  private gen = 0;
  private disposed = false;
}
