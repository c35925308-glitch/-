// 호출어 확인 성능 측정: 모델·audio_ctx별 인식 시간과 "자비스" 감지율/오감지율
// 사용법: WHISPER_SERVER_BIN=<whisper-server> MODELS_DIR=<모델 폴더> node scripts/bench-wake.mjs [모델...]
// 필요: espeak-ng (테스트 음성 합성), ffmpeg 없어도 됨
import { build } from 'esbuild';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const BIN = process.env.WHISPER_SERVER_BIN;
const MODELS = process.env.MODELS_DIR;
if (!BIN || !MODELS) { console.error('WHISPER_SERVER_BIN, MODELS_DIR 환경 변수가 필요합니다'); process.exit(1); }
const models = process.argv.slice(2).length ? process.argv.slice(2) : ['ggml-small.bin', 'ggml-base.bin', 'ggml-tiny.bin'];

mkdirSync(join('node_modules', '.cache'), { recursive: true });
const lib = join('node_modules', '.cache', 'bench-lib.mjs');
await build({ stdin: { contents: "export * from './src/shared/korean'; export * from './src/shared/wav';", resolveDir: process.cwd(), loader: 'ts' }, outfile: lib, bundle: true, format: 'esm', platform: 'node', logLevel: 'error' });
const K = await import(pathToFileURL(join(process.cwd(), lib)).href);

const dir = mkdtempSync(join(tmpdir(), 'bench-wake-'));
let seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
function say(text, speed = 130, pitch = 50, noise = 0) {
  const f = join(dir, 'x.wav');
  execFileSync('espeak-ng', ['-v', 'ko', '-s', String(speed), '-p', String(pitch), '-a', '160', '-w', f, text]);
  const a = K.resample(K.decodeWav(readFileSync(f)), 16000);
  const s = new Float32Array(a.samples.length + 16000 * 0.3);
  s.set(a.samples, 8000 * 0.3);
  for (let i = 0; i < s.length; i++) s[i] += noise * (rnd() * 2 - 1);
  return { wav: K.encodeWav({ sampleRate: 16000, samples: s }), sec: s.length / 16000 };
}
// 정답: true = "자비스"를 부른 소리, false = 다른 소리
const CASES = [
  ['자비스', true, 130, 50, 0], ['자비스', true, 110, 40, 0], ['자비스', true, 160, 60, 0], ['자비스', true, 130, 30, 0.02],
  ['자비스야', true, 130, 50, 0], ['자비스, 오늘 날씨 알려줘', true, 140, 50, 0], ['자비스 있어?', true, 130, 50, 0.01],
  ['서비스 센터에 전화했어', false, 130, 50, 0], ['오늘 날씨 정말 좋다', false, 130, 50, 0], ['자전거 타러 가자', false, 130, 50, 0],
  ['내일 아침에 회의가 있습니다', false, 140, 50, 0], ['뉴스를 전해 드리겠습니다', false, 150, 50, 0.01], ['차 비싸다', false, 130, 50, 0],
];
const clips = CASES.map(([t, yes, sp, p, n]) => ({ text: t, yes, ...say(t, sp, p, n) }));
// 사용자가 목소리 등록으로 저장했을 법한 발음 (espeak의 "자비스"는 "차비스"처럼 들림)
const variants = ['차비스', '차비수'];

function cpuMs(pid) {
  try { const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' '); return (Number(f[11]) + Number(f[12])) * 10; } catch { return NaN; }
}

async function startServer(model) {
  const port = 18300 + Math.floor(rnd() * 500);
  const p = spawn(BIN, ['-m', join(MODELS, model), '--host', '127.0.0.1', '--port', String(port), '-l', 'ko', '-nt', '-t', '4'], { stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) { try { await fetch(url + '/'); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
  return { p, url };
}

async function recognize(url, c, audioCtx) {
  const fd = new FormData();
  fd.append('file', new Blob([c.wav], { type: 'audio/wav' }), 'a.wav');
  for (const [k, v] of Object.entries({ language: 'ko', response_format: 'json', temperature: '0.0', temperature_inc: '0.2', best_of: '1', no_timestamps: 'true', suppress_nst: 'true' })) fd.append(k, v);
  if (audioCtx) fd.append('audio_ctx', String(audioCtx(c.sec)));
  const j = await (await fetch(url + '/inference', { method: 'POST', body: fd })).json();
  const text = K.postProcessTranscript(j.text ?? '', { dictionary: variants.map((h) => ({ heard: h, intended: '자비스', confirmed: true })) }).text;
  return { text, wake: K.detectWakeWord(text, variants) };
}

/** 두 단계: 가벼운 모델로 먼저 걸러내고, 호출어로 들렸거나 애매하면(근접 점수) 정확한 모델로 다시 확인 */
async function runTwoStage(light, heavy) {
  const a = await startServer(light), b = await startServer(heavy);
  const res = [];
  for (const c of clips) {
    const ca = cpuMs(a.p.pid), cb = cpuMs(b.p.pid), t0 = Date.now();
    let r = await recognize(a.url, c);
    let confirmed = false;
    if (r.wake.found || r.wake.score >= NEAR) {
      const light = r;
      r = await recognize(b.url, c); confirmed = true;
      // 서버와 같은 규칙: 짧게 호출어만 들렸고 주 모델도 짧고 비슷하면(0.6 이상) 인정
      const short = (t) => t.replace(/[\s.,!?~…]/g, '').length <= 6;
      if (!r.wake.found && light.wake.found && short(light.text) && short(r.text) && r.wake.score >= 0.6) r = light;
    }
    res.push({ ...c, ms: Date.now() - t0, cpu: cpuMs(a.p.pid) - ca + cpuMs(b.p.pid) - cb, text: r.text + (confirmed ? ' (확인)' : ''), found: r.wake.found });
  }
  a.p.kill(); b.p.kill();
  await new Promise((r) => setTimeout(r, 500));
  return res;
}

const NEAR = Number(process.env.NEAR ?? 0.5);

async function run(model, audioCtx) {
  const { p, url } = await startServer(model);
  const res = [];
  for (const c of clips) {
    const c0 = cpuMs(p.pid), t0 = Date.now();
    const r = await recognize(url, c, audioCtx);
    res.push({ ...c, ms: Date.now() - t0, cpu: cpuMs(p.pid) - c0, text: r.text, found: r.wake.found, score: r.wake.score });
  }
  p.kill();
  await new Promise((r) => setTimeout(r, 500));
  return res;
}

// audio_ctx(인코더 창 줄이기)는 측정 결과 모든 모델에서 더 느리고 부정확해 비교에서 뺐다 (AUDIO_CTX=1로 다시 측정 가능)
const ctxModes = process.env.AUDIO_CTX ? [['기본(30초 창)', null], ['audio_ctx 맞춤', (sec) => Math.min(1500, Math.ceil(sec * 50) + 64)]] : [['기본', null]];
const summarize = (label, name, r) => {
  const pos = r.filter((x) => x.yes), neg = r.filter((x) => !x.yes);
  return { 모델: label, 방식: name, '평균 ms': Math.round(r.reduce((a, x) => a + x.ms, 0) / r.length), '평균 CPU ms': Math.round(r.reduce((a, x) => a + x.cpu, 0) / r.length), '다른 말 CPU ms(대기 중 대부분)': Math.round(neg.reduce((a, x) => a + x.cpu, 0) / neg.length), '호출어 CPU ms': Math.round(pos.reduce((a, x) => a + x.cpu, 0) / pos.length), 감지: `${pos.filter((x) => x.found).length}/${pos.length}`, 오감지: `${neg.filter((x) => x.found).length}/${neg.length}` };
};
const rows = [];
for (const m of models) {
  if (!existsSync(join(MODELS, m))) { console.log('건너뜀(없음):', m); continue; }
  for (const [name, fn] of ctxModes) {
    const r = await run(m, fn);
    rows.push(summarize(m.replace('ggml-', '').replace('.bin', ''), name, r));
    console.log(JSON.stringify(rows.at(-1)), '\n  ' + r.map((x) => `${x.yes ? 'O' : 'X'} "${x.text}"${x.found ? '✓' : ''} (${x.score?.toFixed(2)})`).join(' | '));
  }
}
if (existsSync(join(MODELS, 'ggml-base.bin')) && existsSync(join(MODELS, 'ggml-small.bin'))) {
  const r = await runTwoStage('ggml-base.bin', 'ggml-small.bin');
  rows.push(summarize('base → small 확인', `두 단계(근접 ${NEAR})`, r));
  console.log(JSON.stringify(rows.at(-1)), '\n  ' + r.map((x) => `${x.yes ? 'O' : 'X'} "${x.text}"${x.found ? '✓' : ''}`).join(' | '));
}
console.table(rows);
rmSync(dir, { recursive: true, force: true });
rmSync(lib, { force: true });
