// 실제 동작 시험: 서버 API 로 영상 업로드 → 원클릭 자동 제작 → 결과 파일 검사
//   npm run e2e -- --name 시험 --mode auto --duration 30 --outputs all 영상1.mp4 [영상2.mp4 ...]
import { readFileSync, existsSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const opt = (k: string, d: string) => { const i = args.indexOf(k); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const base = opt('--base', 'http://localhost:3939');
const name = opt('--name', 'E2E 시험');
const mode = opt('--mode', 'auto');
const duration = opt('--duration', 'auto');
const outputs = opt('--outputs', 'default');
const narration = opt('--narration', 'none');
const files = args.filter((a) => !a.startsWith('--'));
if (!files.length) { console.error('영상 파일을 지정하세요.'); process.exit(2); }

async function api<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${base}/api/${path}`, { method: body ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); if (!r.ok) throw new Error(`${path}: ${(j as { error: string }).error}`); return j as T;
}

const t0 = Date.now();
const meta = await api<{ outputs: string[]; defaults: Record<string, unknown> }>('meta');
const ids: string[] = [];
for (const f of files) {
  const r = await fetch(`${base}/api/upload`, { method: 'POST', headers: { 'x-file-name': encodeURIComponent(basename(f)), 'x-rights': encodeURIComponent(JSON.stringify({ status: 'user-confirmed', license: 'Public Domain / CC (test)', url: null })) }, body: readFileSync(f) });
  const j = await r.json() as { source: { id: string; info: { duration: number } }; duplicate: boolean; error?: string };
  if (!r.ok) throw new Error(j.error);
  console.log(`업로드: ${basename(f)} → ${j.source.id.slice(0, 8)} (${j.source.info.duration.toFixed(1)}초${j.duplicate ? ', 중복 감지' : ''})`);
  ids.push(j.source.id);
}
const outs = outputs === 'all' ? meta.outputs : outputs === 'default' ? (meta.defaults.outputs as string[]) : outputs.split(',');
const { project, job } = await api<{ project: { id: string }; job: { id: string } }>('projects', { name, sourceIds: ids, options: { mode, duration: duration === 'auto' ? 'auto' : Number(duration), outputs: outs, narration }, auto: true });
console.log(`프로젝트 ${project.id} · 작업 ${job.id}`);
let last = '';
for (;;) {
  await new Promise((r) => setTimeout(r, 1500));
  const { jobs } = await api<{ jobs: Array<{ id: string; status: string; stage: string; percent: number; message: string; error: string | null }> }>('jobs');
  const j = jobs.find((x) => x.id === job.id)!;
  const line = `${j.status} ${Math.round(j.percent)}% ${j.stage} · ${j.message}`;
  if (line !== last) { console.log(`  ${line}`); last = line; }
  if (j.status === 'done') break;
  if (j.status === 'failed' || j.status === 'canceled') { console.error(`실패: ${j.error}`); process.exit(1); }
}
const d = await api<{ project: { outputs: Record<string, string>; timeline: { clips: unknown[]; lines: Array<{ display: string; ko: string; text: string; speakerLabel: string }>; targetDuration: number }; metadata: { recommended: string; hookTitles: string[] } } }>(`projects/${project.id}`);
const p = d.project;
console.log(`\n완료 ${((Date.now() - t0) / 1000).toFixed(0)}초 · 클립 ${p.timeline.clips.length}개 · 대사 ${p.timeline.lines.length}줄 (말풍선 ${p.timeline.lines.filter((l) => l.display === 'bubble').length}, 자막 ${p.timeline.lines.filter((l) => l.display === 'subtitle').length})`);
console.log(`추천 제목: ${p.metadata?.recommended}`);
let bad = 0;
for (const o of outs) {
  const f = p.outputs[o];
  if (!f || !existsSync(f)) { console.log(`  ✖ ${o} 없음`); bad++; continue; }
  let extra = `${(statSync(f).size / 1024).toFixed(0)}KB`;
  if (o.endsWith('.mp4')) {
    const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,r_frame_rate:format=duration', '-of', 'compact', f], { encoding: 'utf8' });
    extra += ' ' + r.stdout.trim().replace(/\n/g, ' | ');
  }
  console.log(`  ✔ ${o} ${extra}`);
}
console.log(bad ? `\n결과 파일 ${bad}개 누락` : '\n모든 결과 파일 확인');
console.log(`PROJECT_ID=${project.id}`);
process.exit(bad ? 1 : 0);
