// AI 도구 설치 도우미: 공식 배포처에서만 내려받고, 진행률을 보여 주고, 가능한 경우 SHA-256을 확인한다.
// - whisper.cpp 실행 파일 (Windows: GitHub 공식 릴리스 zip)
// - whisper 한국어 인식 모델 (Hugging Face ggerganov/whisper.cpp, 서버가 알려 주는 SHA-256과 대조)
// - Ollama 모델 (로컬 Ollama의 /api/pull 사용). Ollama 프로그램 자체는 공식 설치 파일로 사용자가 설치
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { run } from '../shorts/exec';

export const WHISPER_VERSION = 'v1.8.2';
export interface InstallItem { id: string; name: string; detail: string; sizeMB: number; url?: string; platforms?: NodeJS.Platform[] }

export const ITEMS: InstallItem[] = [
  { id: 'whisper-bin', name: 'whisper.cpp 실행 파일', detail: `대사 인식 프로그램 (${WHISPER_VERSION}, GitHub 공식 릴리스)`, sizeMB: 4, platforms: ['win32'],
    url: `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_VERSION}/whisper-bin-x64.zip` },
  { id: 'whisper-small', name: 'whisper 모델 small', detail: '빠름, 한국어 정확도 보통 (488MB)', sizeMB: 488, url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin' },
  { id: 'whisper-turbo', name: 'whisper 모델 large-v3-turbo (권장)', detail: '한국어 정확도 높음 (574MB, 양자화 q5_0)', sizeMB: 574, url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin' },
  { id: 'ollama-model', name: 'Ollama 모델', detail: '내레이션·제목을 쓰는 로컬 AI (설정의 모델 이름, 기본 exaone3.5:7.8b 약 4.8GB). Ollama가 실행 중이어야 함', sizeMB: 4800 },
];

export type Progress = (p: { id: string; done: number; total: number; text: string }) => void;

/** 스트리밍 다운로드 → .part 파일 → 검증 후 이름 바꾸기. 서버가 SHA-256(X-Linked-ETag)을 주면 대조 */
export async function download(url: string, dest: string, id: string, onProgress: Progress, signal?: AbortSignal): Promise<{ sha256: string; verified: boolean }> {
  mkdirSync(join(dest, '..'), { recursive: true });
  const res = await fetch(url, { redirect: 'follow', signal });
  if (!res.ok || !res.body) throw new Error(`내려받기 실패 (HTTP ${res.status}): ${url}`);
  const total = Number(res.headers.get('content-length') ?? 0);
  const linked = (res.headers.get('x-linked-etag') ?? '').replace(/"/g, '').toLowerCase();
  const expect = /^[0-9a-f]{64}$/.test(linked) ? linked : null;
  const part = dest + '.part';
  const out = createWriteStream(part);
  const hash = createHash('sha256');
  let done = 0, last = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      hash.update(chunk);
      done += chunk.length;
      if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r()));
      if (Date.now() - last > 250) { last = Date.now(); onProgress({ id, done, total, text: `${(done / 1048576).toFixed(0)}MB${total ? ` / ${(total / 1048576).toFixed(0)}MB` : ''}` }); }
    }
    await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(e) : r())));
  } catch (e) {
    out.destroy(); rmSync(part, { force: true });
    throw e;
  }
  if (total && statSync(part).size !== total) { rmSync(part, { force: true }); throw new Error('내려받은 크기가 맞지 않습니다 (연결이 끊겼을 수 있음). 다시 시도하세요.'); }
  const sha256 = hash.digest('hex');
  if (expect && sha256 !== expect) { rmSync(part, { force: true }); throw new Error('SHA-256이 배포처 값과 다릅니다. 파일을 버렸습니다.'); }
  renameSync(part, dest);
  onProgress({ id, done, total: total || done, text: expect ? 'SHA-256 확인 완료' : '내려받기 완료' });
  return { sha256, verified: !!expect };
}

export async function installItem(id: string, o: { toolsDir: string; ollamaUrl: string; ollamaModel: string; onProgress: Progress; signal?: AbortSignal }): Promise<string> {
  const it = ITEMS.find((x) => x.id === id);
  if (!it) throw new Error('알 수 없는 항목: ' + id);
  if (it.platforms && !it.platforms.includes(process.platform)) {
    throw new Error('이 운영체제용 공식 실행 파일이 없습니다. Linux/macOS는 whisper.cpp를 직접 빌드한 뒤 설정에서 경로를 지정하세요.');
  }
  mkdirSync(o.toolsDir, { recursive: true });
  if (id === 'whisper-bin') {
    const zip = join(o.toolsDir, 'whisper-bin-x64.zip');
    const r = await download(it.url!, zip, id, o.onProgress, o.signal);
    const dir = join(o.toolsDir, 'whisper');
    mkdirSync(dir, { recursive: true });
    // Windows 10/11에 기본으로 있는 tar(bsdtar)로 zip 풀기
    const x = await run('tar', ['-xf', zip, '-C', dir]);
    rmSync(zip, { force: true });
    if (x.code !== 0) throw new Error('압축 풀기 실패: ' + x.stderr.slice(-300));
    return `whisper.cpp 설치 완료 → ${dir} (SHA-256 ${r.sha256.slice(0, 16)}…)`;
  }
  if (id.startsWith('whisper-')) {
    const file = join(o.toolsDir, it.url!.split('/').pop()!);
    if (existsSync(file)) return '이미 설치되어 있습니다: ' + file;
    const r = await download(it.url!, file, id, o.onProgress, o.signal);
    return `모델 설치 완료 → ${file}${r.verified ? ' (배포처 SHA-256 일치)' : ''}`;
  }
  // Ollama 모델: 로컬 Ollama가 받아서 보관
  const res = await fetch(o.ollamaUrl + '/api/pull', { method: 'POST', body: JSON.stringify({ model: o.ollamaModel, stream: true }), signal: o.signal })
    .catch(() => { throw new Error('Ollama가 실행되고 있지 않습니다. https://ollama.com 에서 무료로 설치해 실행한 뒤 다시 누르세요.'); });
  if (!res.ok || !res.body) throw new Error('Ollama 모델 받기 실패 (HTTP ' + res.status + ')');
  let buf = '';
  let lastStatus = '';
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += Buffer.from(chunk).toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      const j = JSON.parse(line) as { status?: string; total?: number; completed?: number; error?: string };
      if (j.error) throw new Error('Ollama: ' + j.error);
      lastStatus = j.status ?? lastStatus;
      o.onProgress({ id, done: j.completed ?? 0, total: j.total ?? 0, text: lastStatus });
    }
  }
  if (lastStatus !== 'success') throw new Error('Ollama 모델 받기가 끝나지 않았습니다: ' + lastStatus);
  return `Ollama 모델 ${o.ollamaModel} 설치 완료`;
}
