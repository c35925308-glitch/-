// 음성 명령 인식: 로컬 whisper.cpp 서버 사용 (무료·오프라인, 음성은 외부로 전송되지 않음)
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export class VoiceRecognizer {
  private proc: ChildProcess | null = null;
  lastError = '';
  constructor(private opts: () => { url: string; bin: string; model: string; searchDirs: string[] }) {}

  async ping(): Promise<boolean> {
    try { const r = await fetch(this.opts().url + '/', { signal: AbortSignal.timeout(1200) }); return r.status < 500; } catch { return false; }
  }

  /** whisper-server 실행 파일과 모델 찾기 (설정 경로 → ASTRA JARVIS가 설치한 tools/whisper, models 폴더) */
  locate(): { bin?: string; model?: string } {
    const o = this.opts();
    const exe = process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server';
    let bin = o.bin && existsSync(o.bin) ? o.bin : undefined;
    let model = o.model && existsSync(o.model) ? o.model : undefined;
    for (const d of o.searchDirs) {
      if (!bin) for (const sub of ['tools/whisper', 'tools/whisper/Release', 'tools/whisper/bin']) { const p = join(d, sub, exe); if (existsSync(p)) { bin = p; break; } }
      if (!model && existsSync(join(d, 'models'))) {
        const have = readdirSync(join(d, 'models')).filter((f) => /^ggml-.*\.bin$/.test(f));
        const pick = ['ggml-small.bin', 'ggml-base.bin', 'ggml-medium.bin'].find((f) => have.includes(f)) ?? have[0];
        if (pick) model = join(d, 'models', pick);
      }
    }
    if (!bin && process.env.WHISPER_SERVER_BIN && existsSync(process.env.WHISPER_SERVER_BIN)) bin = process.env.WHISPER_SERVER_BIN;
    if (!model && process.env.WHISPER_MODEL && existsSync(process.env.WHISPER_MODEL)) model = process.env.WHISPER_MODEL;
    return { bin, model };
  }

  async status(): Promise<{ ok: boolean; detail: string }> {
    if (await this.ping()) return { ok: true, detail: '음성 인식 준비됨 (whisper.cpp)' };
    const l = this.locate();
    if (!l.bin) return { ok: false, detail: '음성 인식 엔진(whisper.cpp)이 없습니다. 설정에서 whisper-server.exe 경로를 지정하거나 텍스트 명령을 사용하세요.' };
    if (!l.model) return { ok: false, detail: '음성 인식 모델(ggml-*.bin)이 없습니다. 설정에서 모델 경로를 지정하세요.' };
    return { ok: false, detail: this.lastError || '음성 인식 엔진이 꺼져 있습니다 (명령 시 자동 시작)' };
  }

  async ensure(): Promise<void> {
    if (await this.ping()) return;
    const l = this.locate();
    if (!l.bin || !l.model) throw new Error((await this.status()).detail);
    if (!this.proc) {
      const u = new URL(this.opts().url);
      this.proc = spawn(l.bin, ['-m', l.model, '--host', '127.0.0.1', '--port', u.port || '8178', '-l', 'ko', '-nt', '-t', '4'], { stdio: 'ignore', windowsHide: true, cwd: dirname(l.bin) });
      this.proc.on('exit', (c) => { this.lastError = `음성 인식 엔진 종료 (code ${c})`; this.proc = null; });
    }
    const t0 = Date.now();
    while (Date.now() - t0 < 60_000) { if (await this.ping()) return; await new Promise((r) => setTimeout(r, 500)); }
    throw new Error('음성 인식 엔진 시작 시간 초과');
  }

  async transcribe(wav: Uint8Array<ArrayBuffer>): Promise<string> {
    await this.ensure();
    const fd = new FormData();
    fd.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'cmd.wav');
    fd.append('response_format', 'json');
    fd.append('language', 'ko');
    fd.append('temperature', '0');
    const r = await fetch(this.opts().url + '/inference', { method: 'POST', body: fd, signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`음성 인식 오류 ${r.status}`);
    const j = (await r.json()) as { text?: string };
    return (j.text ?? '').trim();
  }

  dispose() { this.proc?.kill(); this.proc = null; }
}
