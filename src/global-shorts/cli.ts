// 명령줄: node dist/global-shorts.cjs <명령>
//   serve [--port 17870] [--open]               웹 화면 (영상 올리고 "자동 제작" 버튼)
//   make <영상...> [--out 폴더] [--length auto|15~90] [--speed auto|1.0~1.2] [--opacity 0~1] [--no-bubbles] [--source "출처"]
//   check                                도구 상태 확인
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { checkTools, resolveTools } from './tools';
import { makeShorts } from './pipeline';
import { startShortsServer } from './server';

const argv = process.argv.slice(2);
const cmd = argv[0] ?? 'serve';
const opt = (name: string) => { const i = argv.indexOf(name); return i > 0 ? argv[i + 1] : undefined; };
const flag = (name: string) => argv.includes(name);

async function main() {
  const t = resolveTools();
  if (cmd === 'check') {
    for (const s of await checkTools(t)) console.log(`${s.ok ? '✔' : s.required ? '✖' : '△'} ${s.name}: ${s.detail}`);
    return;
  }
  if (cmd === 'make') {
    const vals = new Set(['--out', '--length', '--speed', '--opacity', '--source'].map((n) => opt(n)).filter(Boolean));
    const inputs = argv.slice(1).filter((a) => !a.startsWith('--') && !vals.has(a)).map((p) => resolve(p));
    const len = opt('--length') ?? 'auto';
    const speed = opt('--speed') ?? 'auto';
    const r = await makeShorts({
      inputs, outDir: resolve(opt('--out') ?? 'shorts_output'), sourceNote: opt('--source'), keepWork: flag('--keep-work'), deepQa: !flag('--no-qa'),
      settings: { length: len === 'auto' ? 'auto' : Number(len), speed: speed === 'auto' ? 'auto' : Number(speed), bubbleOpacity: Number(opt('--opacity') ?? 0), bubbles: !flag('--no-bubbles') },
      onProgress: (step, pct, d) => console.log(`[${String(pct).padStart(3)}%] ${step}${d ? ' — ' + d : ''}`),
    });
    console.log(`\n완성: ${r.video}\n분위기: ${r.content.mood}, 길이 ${r.plan.duration.toFixed(1)}초, 검수 ${r.qa.ok ? '통과' : '확인 필요'}`);
    for (const i of r.qa.issues.filter((x) => x.level !== 'info')) console.log(` - [${i.level}${i.fixed ? ', 수정됨' : ''}] ${i.message}`);
    return;
  }
  if (cmd === 'serve') {
    const s = await startShortsServer({ port: Number(opt('--port') ?? process.env.SHORTS_PORT ?? 17870) });
    console.log('ASTRA GLOBAL SHORTS AI 4.2 실행 중');
    console.log('브라우저에서 열기:', s.url);
    if (flag('--open')) {
      const [c0, a0] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', s.url]] : process.platform === 'darwin' ? ['open', [s.url]] : ['xdg-open', [s.url]];
      spawn(c0 as string, a0 as string[], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
    }
    const stop = () => s.close().then(() => process.exit(0));
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
    return;
  }
  console.log('사용법: serve | make <영상...> | check');
  process.exitCode = 1;
}

main().catch((e) => { console.error('오류:', e instanceof Error ? e.message : e); process.exit(1); });
