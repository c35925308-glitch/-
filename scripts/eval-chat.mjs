// 자비스 대화 품질·속도 평가 (로컬 Ollama만 사용, 유료 API 없음)
// 사용법: node scripts/eval-chat.mjs --model exaone3.5:2.4b [--ollama http://127.0.0.1:11434] [--prompt <파일>] [--history 12] [--temperature 0.6] [--prefill 대화수] [--out 결과.json] [--only id1,id2]
// 질문마다 기록을 비우고(서로 영향 없게) 자비스 서버의 /api/chat으로 물어본 뒤, 첫 문장까지 시간·전체 시간·채점 결과를 표로 보여 준다.
import { build } from 'esbuild';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
if (!args.model) { console.error('--model 이 필요합니다 (예: exaone3.5:2.4b)'); process.exit(1); }

mkdirSync(join(ROOT, 'node_modules', '.cache'), { recursive: true });
const lib = join(ROOT, 'node_modules', '.cache', 'eval-lib.mjs');
await build({
  stdin: { contents: "export * from './src/server/server'; export * from './src/shared/eval'; export * from './src/shared/assistant';", resolveDir: ROOT, loader: 'ts' },
  outfile: lib, bundle: true, format: 'esm', platform: 'node', logLevel: 'error', packages: 'external',
});
const K = await import(pathToFileURL(lib).href);

const items = JSON.parse(readFileSync(join(ROOT, 'scripts', 'eval', 'questions.json'), 'utf8')).items.filter((it) => !args.only || args.only.split(',').includes(it.id));
const dir = mkdtempSync(join(tmpdir(), 'jarvis-eval-'));
const srv = await K.createJarvisServer({
  dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
  wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
  whisperUrl: 'http://127.0.0.1:1', log: () => {}, updateSchedule: false,
});
const ai = { ollamaUrl: args.ollama ?? 'http://127.0.0.1:11434', model: args.model };
if (args.prompt) ai.systemPrompt = readFileSync(args.prompt, 'utf8').trim();
if (args.history) ai.historyTurns = Number(args.history);
if (args.temperature) ai.temperature = Number(args.temperature);
srv.db.updateSection('ai', ai);
const H = { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' };

async function ask(text) {
  const t0 = performance.now();
  let first = 0, reply = '', error = '';
  const r = await fetch(srv.desktopUrl + '/api/chat', { method: 'POST', headers: H, body: JSON.stringify({ text }) });
  if (!r.ok) return { reply: '', firstMs: 0, totalMs: 0, error: (await r.json()).error };
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const m = JSON.parse(line);
      if (m.type === 'sentence' && !first) first = performance.now() - t0;
      if (m.type === 'done') reply = m.reply;
      if (m.type === 'error') error = m.message;
    }
  }
  return { reply, firstMs: Math.round(first), totalMs: Math.round(performance.now() - t0), error };
}

// 모델을 미리 메모리에 올림 (첫 질문만 느려지는 것을 빼고 잼)
await ask('안녕하세요');
const rows = [];
for (const item of items) {
  srv.db.clearHistory();
  srv.db.clearMemories();
  for (const m of item.memories ?? []) srv.db.addMemory(m, 3);
  // --prefill N: 앞선 대화 N번을 미리 넣어 대화가 길어졌을 때의 속도를 잰다
  for (let k = 0; k < Number(args.prefill ?? 0); k++) { srv.db.addHistory('user', `예전 질문 ${k + 1}번입니다. 오늘 날씨와 일정에 대해 알려 주세요.`, 'desktop'); srv.db.addHistory('assistant', `예전 답변 ${k + 1}번입니다. 오늘은 맑고 오후 세 시에 회의가 있습니다. 우산은 필요 없습니다.`, 'desktop'); }
  // 앱과 같은 순서: 계산·시간·날짜처럼 바로 답하는 질문은 AI에 보내지 않는다
  const intent = K.parseAssistantIntent(item.q);
  const local = intent ? (intent.kind === 'calc' ? K.answerCalc(intent) : K.answerTimeIntent(intent)) : null;
  const r = local ? { reply: local, firstMs: 0, totalMs: 0, error: '', local: true } : await ask(item.q);
  const grade = r.error ? { pass: false, reasons: ['오류: ' + r.error], sentences: 0 } : K.gradeAnswer(r.reply, item);
  rows.push({ item, grade, firstMs: r.firstMs, totalMs: r.totalMs, reply: r.reply, local: !!r.local });
  console.log(`${grade.pass ? '통과' : '실패'}${r.local ? '(즉시)' : ''} ${item.id} ${String(r.firstMs).padStart(5)}ms/${String(r.totalMs).padStart(5)}ms  ${r.reply.replace(/\s+/g, ' ').slice(0, 90)}${grade.pass ? '' : '  ← ' + grade.reasons.join(', ')}`);
}
const sum = K.summarize(rows);
console.log(`\n모델 ${args.model}: 통과 ${sum.pass}/${sum.total} (${sum.rate}%), 첫 문장까지 중앙값 ${sum.firstMsMedian}ms (최대 ${sum.firstMsMax}ms), 전체 중앙값 ${sum.totalMsMedian}ms`);
for (const [c, v] of Object.entries(sum.byCat)) console.log(`  ${c}: ${v.pass}/${v.total}`);
if (args.out) writeFileSync(args.out, JSON.stringify({ model: args.model, summary: sum, rows }, null, 2));
await srv.close();
rmSync(dir, { recursive: true, force: true });
rmSync(lib, { force: true });
