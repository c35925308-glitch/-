// 오래 켜 두기 시험: 몇 초마다 "호출 → 질문 → AI 답변 → 음성 합성"을 반복하며 메모리·CPU·엔진 재시작·응답 시간을 기록
// 사용법: WHISPER_SERVER_BIN=<whisper-server> MODELS_DIR=<모델 폴더> node --expose-gc scripts/soak.mjs [--minutes 20] [--interval 10] [--ollama http://127.0.0.1:11434 --model exaone3.5:2.4b] [--out 결과.json]
//   --ollama를 주지 않으면 가짜 AI(즉시 답변)를 써서 서버·음성 인식·음성 합성만 오래 돌린다.
// 판정: 앞 10%(준비)를 뺀 구간에서 서버 힙 증가가 시간당 20MB 미만, 오류 0, 엔진이 멈추지 않음
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';

const ROOT = resolve(import.meta.dirname, '..');
const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
const minutes = Number(args.minutes ?? 20), intervalMs = Number(args.interval ?? 10) * 1000;
const MODELS = process.env.MODELS_DIR;
if (!process.env.WHISPER_SERVER_BIN || !MODELS) { console.error('WHISPER_SERVER_BIN, MODELS_DIR 환경 변수가 필요합니다'); process.exit(1); }
if (!global.gc) { console.error('node --expose-gc 로 실행하세요 (메모리를 정확히 재기 위해)'); process.exit(1); }

mkdirSync(join(ROOT, 'node_modules', '.cache'), { recursive: true });
const lib = join(ROOT, 'node_modules', '.cache', 'soak-lib.mjs');
await build({ stdin: { contents: "export * from './src/server/server'; export * from './src/shared/wav';", resolveDir: ROOT, loader: 'ts' }, outfile: lib, bundle: true, format: 'esm', platform: 'node', logLevel: 'error', packages: 'external' });
const K = await import(pathToFileURL(lib).href);

// 가짜 AI: 한 문장씩 흘려 보내는 답변 (실제 Ollama를 주면 그것을 사용)
let fakeAi = null;
if (!args.ollama) {
  fakeAi = http.createServer((req, res) => {
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] }));
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      for (const p of ['오늘은 맑고 ', '기온은 십오 도입니다. ', '우산은 필요 없습니다.']) res.write(JSON.stringify({ message: { content: p }, done: false }) + '\n');
      res.end(JSON.stringify({ message: { content: '' }, done: true }) + '\n');
    });
  });
  await new Promise((r) => fakeAi.listen(0, '127.0.0.1', r));
}

const dir = mkdtempSync(join(tmpdir(), 'jarvis-soak-'));
mkdirSync(join(dir, 'models'));
for (const m of ['ggml-small.bin', 'ggml-base.bin']) if (existsSync(join(resolve(MODELS), m))) symlinkSync(join(resolve(MODELS), m), join(dir, 'models', m));
const saved = process.env.WHISPER_MODEL; delete process.env.WHISPER_MODEL;
const srv = await K.createJarvisServer({
  dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
  wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
  whisperUrl: 'http://127.0.0.1:18700', modelsDir: join(dir, 'models'), log: () => {}, updateSchedule: false,
});
if (saved) process.env.WHISPER_MODEL = saved;
srv.db.updateSection('ai', args.ollama ? { ollamaUrl: args.ollama, model: args.model ?? 'exaone3.5:2.4b' } : { ollamaUrl: `http://127.0.0.1:${fakeAi.address().port}` });
srv.db.updateSection('voice', { ttsEngine: 'espeak' });
srv.db.addDictionary('차비스', '자비스'); // espeak의 "자비스"는 "차비스"처럼 들림
await srv.whisper.ensureRunning();

const say = (text) => {
  const f = join(dir, 'say.wav');
  execFileSync('espeak-ng', ['-v', 'ko', '-s', '130', '-w', f, text]);
  return K.encodeWav(K.resample(K.decodeWav(readFileSync(f)), 16000));
};
const WAKE = say('자비스'), QUESTIONS = ['오늘 뭐 하면 좋을까', '내일 일정 알려줘', '점심 메뉴 추천해 줘'].map(say);
const H = { 'x-jarvis-token': srv.desktopToken };
// 화면처럼 WebSocket을 계속 연결해 둠 (방송 메시지도 받음)
const ws = new WebSocket(srv.desktopUrl.replace('http', 'ws') + '/ws?token=' + srv.desktopToken);
let wsMessages = 0;
ws.on('message', () => wsMessages++);

const rssOf = (pid) => { try { return Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) / 1024; } catch { return NaN; } };
const cpuOf = (pid) => { try { const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' '); return (Number(f[11]) + Number(f[12])) * 10; } catch { return NaN; } };

async function cycle(i) {
  const t = { wake: 0, stt: 0, chat: 0, tts: 0 };
  let s = performance.now();
  const w = await (await fetch(`${srv.desktopUrl}/api/stt?mode=wake`, { method: 'POST', body: WAKE, headers: { ...H, 'content-type': 'audio/wav' } })).json();
  t.wake = performance.now() - s;
  if (!w.wake?.found) throw new Error('호출어를 못 알아들음: ' + w.text);
  s = performance.now();
  const q = await (await fetch(`${srv.desktopUrl}/api/stt?mode=utterance`, { method: 'POST', body: QUESTIONS[i % QUESTIONS.length], headers: { ...H, 'content-type': 'audio/wav' } })).json();
  t.stt = performance.now() - s;
  s = performance.now();
  const chat = await (await fetch(`${srv.desktopUrl}/api/chat`, { method: 'POST', body: JSON.stringify({ text: q.text || '점심 메뉴 추천해 줘' }), headers: { ...H, 'content-type': 'application/json' } })).text();
  t.chat = performance.now() - s;
  const reply = chat.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.type === 'done')?.reply;
  if (!reply) throw new Error('AI 답변 없음: ' + chat.slice(0, 200));
  s = performance.now();
  const r = await fetch(`${srv.desktopUrl}/api/tts`, { method: 'POST', body: JSON.stringify({ text: reply + ` (${i})` }), headers: { ...H, 'content-type': 'application/json' } });
  await r.arrayBuffer();
  t.tts = performance.now() - s;
  // 하루 동안 생길 법한 일: 메모·알림 추가와 삭제
  if (i % 5 === 0) {
    const m = await (await fetch(`${srv.desktopUrl}/api/memos`, { method: 'POST', body: JSON.stringify({ text: '시험 메모 ' + i }), headers: { ...H, 'content-type': 'application/json' } })).json();
    await fetch(`${srv.desktopUrl}/api/memos/${m.id}`, { method: 'DELETE', headers: H });
  }
  return t;
}

const t0 = Date.now(), cpu0 = process.cpuUsage(), samples = [], errors = [];
let i = 0;
const end = t0 + minutes * 60000;
while (Date.now() < end) {
  const start = Date.now();
  let t = null;
  try { t = await cycle(i); } catch (e) { errors.push({ at: Math.round((Date.now() - t0) / 1000), error: String(e.message ?? e) }); }
  global.gc();
  const mu = process.memoryUsage();
  const pid = srv.whisper.pid;
  samples.push({
    sec: Math.round((Date.now() - t0) / 1000), cycle: i,
    heapMB: +(mu.heapUsed / 1048576).toFixed(1), rssMB: +(mu.rss / 1048576).toFixed(1),
    whisperRssMB: pid ? +rssOf(pid).toFixed(0) : null, whisperCpuMs: pid ? cpuOf(pid) : null,
    restarts: srv.whisper.restarts, timeouts: srv.whisper.timeouts, ms: t && Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Math.round(v)])),
  });
  if (i % 10 === 0) console.log(JSON.stringify(samples.at(-1)));
  i++;
  await new Promise((r) => setTimeout(r, Math.max(0, intervalMs - (Date.now() - start))));
}

// 결과: 앞 10%는 준비 구간으로 빼고 선형 회귀로 시간당 증가량
const tail = samples.slice(Math.floor(samples.length * 0.1));
const slope = (k) => {
  const xs = tail.map((s) => s.sec / 3600), ys = tail.map((s) => s[k]).filter((y) => y != null);
  if (ys.length < 3) return 0;
  const n = ys.length, mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n;
  return xs.reduce((a, x, j) => a + (x - mx) * (ys[j] - my), 0) / Math.max(1e-9, xs.reduce((a, x) => a + (x - mx) ** 2, 0));
};
const med = (k) => { const v = samples.map((s) => s.ms?.[k]).filter((x) => x != null).sort((a, b) => a - b); return v[Math.floor(v.length / 2)] ?? 0; };
const cpu = process.cpuUsage(cpu0);
const summary = {
  minutes, cycles: samples.length, errors: errors.length,
  heapMB: { start: samples[0]?.heapMB, end: samples.at(-1)?.heapMB, perHour: +slope('heapMB').toFixed(1) },
  rssMB: { start: samples[0]?.rssMB, end: samples.at(-1)?.rssMB, perHour: +slope('rssMB').toFixed(1) },
  whisperRssMB: { start: samples[0]?.whisperRssMB, end: samples.at(-1)?.whisperRssMB, perHour: +slope('whisperRssMB').toFixed(1) },
  whisperRestarts: srv.whisper.restarts, whisperTimeouts: srv.whisper.timeouts,
  medianMs: { wake: med('wake'), stt: med('stt'), chat: med('chat'), tts: med('tts') },
  serverCpuSec: +((cpu.user + cpu.system) / 1e6).toFixed(1), wsMessages, ttsCache: srv.tts.cacheSize,
};
const pass = summary.errors === 0 && summary.heapMB.perHour < 20 && samples.length > 3;
console.log('\n결과', JSON.stringify(summary, null, 2), '\n판정:', pass ? '통과' : '실패');
if (errors.length) console.log('오류:', errors.slice(0, 5));
// 표로 정리 (GitHub Actions에서는 실행 요약에도 남김)
const mb = (o) => `${o.start} → ${o.end} MB (시간당 ${o.perHour >= 0 ? '+' : ''}${o.perHour} MB)`;
const table = [
  '| 항목 | 결과 |', '|---|---|',
  `| 시간 · 반복 | ${minutes}분 · ${summary.cycles}번 |`,
  `| 오류 | ${summary.errors} |`,
  `| 서버 힙 | ${mb(summary.heapMB)} |`,
  `| 서버 RSS | ${mb(summary.rssMB)} |`,
  `| whisper-server RSS | ${mb(summary.whisperRssMB)} |`,
  `| 엔진 시작 · 시간 초과 | ${summary.whisperRestarts}번 · ${summary.whisperTimeouts}번 |`,
  `| 응답 시간 중앙값 (호출어 / 질문 인식 / AI / 음성 합성) | ${summary.medianMs.wake} / ${summary.medianMs.stt} / ${summary.medianMs.chat} / ${summary.medianMs.tts} ms |`,
  `| 음성 캐시 | ${summary.ttsCache.entries}개 · ${(summary.ttsCache.bytes / 1048576).toFixed(1)} MB |`,
  `| 판정 | ${pass ? '✅ 통과' : '❌ 실패'} |`,
].join('\n');
console.log('\n' + table);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '## 오래 켜 두기 시험\n\n' + table + '\n');
if (args.out) writeFileSync(args.out, JSON.stringify({ summary, pass, errors, samples }, null, 2));
ws.close();
await srv.close();
fakeAi?.close();
rmSync(dir, { recursive: true, force: true });
rmSync(lib, { force: true });
process.exit(pass ? 0 : 1);
