// 호출어별 감지율·오감지율 측정 (실제 whisper.cpp base→small 두 단계, espeak 합성 음성 + 잡음)
// 사용법: WHISPER_SERVER_BIN=<whisper-server> MODELS_DIR=<ggml-base.bin, ggml-small.bin 폴더> node scripts/bench-wake-words.mjs [호출어...]
// 등록 전(발음 사전 없음)과 "5번 말해 등록"을 흉내 낸 뒤를 비교한다.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const MODELS = process.env.MODELS_DIR;
if (!process.env.WHISPER_SERVER_BIN || !MODELS) { console.error('WHISPER_SERVER_BIN, MODELS_DIR 환경 변수가 필요합니다'); process.exit(1); }
const words = process.argv.slice(2).length ? process.argv.slice(2) : ['자비스', '프라이데이', '비서야'];

mkdirSync(join(ROOT, 'node_modules', '.cache'), { recursive: true });
const lib = join(ROOT, 'node_modules', '.cache', 'bench-ww.mjs');
await build({ stdin: { contents: "export * from './src/server/server'; export * from './src/shared/wav'; export * from './src/shared/korean';", resolveDir: ROOT, loader: 'ts' }, outfile: lib, bundle: true, format: 'esm', platform: 'node', logLevel: 'error', packages: 'external' });
const K = await import(pathToFileURL(lib).href);

const dir = mkdtempSync(join(tmpdir(), 'bench-ww-'));
mkdirSync(join(dir, 'models'));
for (const m of ['ggml-small.bin', 'ggml-base.bin']) symlinkSync(join(resolve(MODELS), m), join(dir, 'models', m));
const saved = process.env.WHISPER_MODEL; delete process.env.WHISPER_MODEL;
const srv = await K.createJarvisServer({
  dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
  wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
  whisperUrl: 'http://127.0.0.1:18640', modelsDir: join(dir, 'models'), log: () => {}, updateSchedule: false,
});
if (saved) process.env.WHISPER_MODEL = saved;
await srv.whisper.ensureRunning();
await srv.wakeEngine.ensureRunning();

let seed = 11;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
function say(text, speed = 130, pitch = 50, noise = 0) {
  const f = join(dir, 'x.wav');
  execFileSync('espeak-ng', ['-v', 'ko', '-s', String(speed), '-p', String(pitch), '-a', '160', '-w', f, text]);
  const a = K.resample(K.decodeWav(readFileSync(f)), 16000);
  const s = new Float32Array(a.samples.length + 16000 * 0.4);
  s.set(a.samples, 3200);
  for (let i = 0; i < s.length; i++) s[i] += noise * (rnd() * 2 - 1);
  return K.encodeWav({ sampleRate: 16000, samples: s });
}
const H = { 'x-jarvis-token': srv.desktopToken, 'content-type': 'audio/wav' };
const check = async (wav, mode = 'wake') => (await fetch(`${srv.desktopUrl}/api/stt?mode=${mode}`, { method: 'POST', body: wav, headers: H })).json();
// 평소에 하는 말 (호출어가 아님)
const NEG = ['서비스 센터에 전화했어', '오늘 날씨 정말 좋다', '프라이팬 좀 꺼내 줘', '금요일에 만나자', '비싸서 못 샀어', '자전거 타러 가자', '뉴스를 전해 드리겠습니다', '이번 주말에 뭐 해'];

const rows = [];
for (const w of words) {
  const pos = [say(w), say(w, 110, 40), say(w, 160, 60), say(w, 130, 30, 0.02), say(`${w} 오늘 날씨 알려줘`, 140), say(`${w} 있어?`, 130, 50, 0.01)];
  const neg = NEG.map((t) => say(t));
  for (const phase of ['등록 전', '등록 후']) {
    srv.db.updateSection('voice', { wakeWords: [w], wakeExclude: [] });
    for (const d of srv.db.listDictionary()) srv.db.deleteDictionary(d.id);
    if (phase === '등록 후') {
      // 제어판 "호출어 등록"과 같은 방식: 5번 말한 소리를 호출어 확인과 같은 방식(wake-test)으로 듣고, 다르게 들린 발음을 사전에 저장
      for (const v of [say(w), say(w, 120, 45), say(w, 140, 55), say(w, 125, 40, 0.01), say(w, 135, 60)]) {
        const r = await check(v, 'wake-test');
        const m = K.bestWakeMatch(r.raw || r.text, w);
        if (m.heard && K.compact(m.heard) !== K.compact(w) && m.score >= 0.45) srv.db.addDictionary(m.heard, w);
      }
    }
    const rp = []; for (const v of pos) rp.push(await check(v));
    const rn = []; for (const v of neg) rn.push(await check(v));
    const dict = srv.db.listDictionary().map((d) => d.heard);
    rows.push({ 호출어: w, 단계: phase, 감지: `${rp.filter((r) => r.wake.found).length}/${pos.length}`, 오감지: `${rn.filter((r) => r.wake.found).length}/${neg.length}`, '저장된 발음': dict.join(', ') || '-' });
    console.log(JSON.stringify(rows.at(-1)), '\n  들림:', rp.map((r) => `${r.raw}${r.wake.found ? '✓' : ''}`).join(' | '), '\n  오감지:', rn.filter((r) => r.wake.found).map((r) => r.raw).join(' | ') || '없음');
  }
}
console.table(rows);
await srv.close();
rmSync(dir, { recursive: true, force: true });
rmSync(lib, { force: true });
