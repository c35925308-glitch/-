// 화자 판단 검증용 2인 대화 테스트 영상 만들기 (정답 포함)
// 사용 권한이 확보된 영상(예: Meta Seamless Interaction, CC BY-NC 4.0)의 한 사람씩 찍힌 세로 영상 두 개와
// 각 영상의 대사 기록(JSON: metadata:transcript / metadata:vad)으로,
// 왼쪽 A·오른쪽 B가 번갈아 말하는 16:9 영상을 만든다. 말하는 사람의 실제 음성만 들리고, 듣는 사람은 실제로 말하지 않는 순간을 쓴다.
// 사용법: node scripts/global-shorts-dialogue-fixture.mjs <A.mp4> <B.mp4> <출력폴더> [턴 수=6]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [aPath, bPath, outDirArg, turnsArg] = process.argv.slice(2);
if (!aPath || !bPath || !outDirArg) { console.error('사용법: node scripts/global-shorts-dialogue-fixture.mjs <A.mp4> <B.mp4> <출력폴더> [턴 수]'); process.exit(1); }
const outDir = resolve(outDirArg); mkdirSync(outDir, { recursive: true });
const turns = Number(turnsArg ?? 6);
const ff = process.env.FFMPEG_BIN ?? 'ffmpeg';

function load(p) {
  const j = JSON.parse(readFileSync(p.replace(/\.mp4$/, '.json'), 'utf8'));
  const segs = j['metadata:transcript'].map((s) => ({ start: s.start ?? s.words[0].start, end: s.end ?? s.words.at(-1).end, text: s.transcript ?? s.words.map((w) => w.word).join(' ') }));
  return { path: p, segs, vad: j['metadata:vad'] };
}
const A = load(resolve(aPath)); const B = load(resolve(bPath));

/** 말하는 구간: 2.5~5.5초 길이의 한 문장 (이미 쓴 구간과 떨어진 것) */
function speaking(P, used) {
  return P.segs.filter((s) => s.end - s.start >= 2.5 && s.end - s.start <= 5.5 && !used.some((u) => s.start < u.end + 2 && s.end > u.start - 2));
}
/** 듣는 구간: VAD상 말하지 않는 dur초 (앞뒤 0.5초 여유) */
function silent(P, dur, used) {
  const gaps = []; let last = 0.5;
  for (const v of [...P.vad].sort((a, b) => a.start - b.start)) { if (v.start - last >= dur + 1) gaps.push([last + 0.5, v.start - 0.5]); last = Math.max(last, v.end); }
  for (const [s, e] of gaps) { for (let t = s; t + dur <= e; t += dur + 0.5) if (!used.some((u) => t < u.end && t + dur > u.start)) return t; }
  return null;
}

const usedA = []; const usedB = []; const truth = []; const parts = [];
let t = 0;
for (let i = 0; i < turns; i++) {
  const spk = i % 2 === 0 ? A : B; const lis = spk === A ? B : A;
  const su = spk === A ? usedA : usedB; const lu = spk === A ? usedB : usedA;
  const cand = speaking(spk, su);
  if (!cand.length) break;
  const seg = cand[Math.floor(cand.length * (i / turns))] ?? cand[0];
  const s0 = seg.start - 0.3; const dur = seg.end - seg.start + 0.6;
  const ls = silent(lis, dur, lu);
  if (ls == null) break;
  su.push({ start: s0, end: s0 + dur }); lu.push({ start: ls, end: ls + dur });
  const [aStart, bStart] = spk === A ? [s0, ls] : [ls, s0];
  const out = join(outDir, `turn_${i}.mp4`);
  const r = spawnSync(ff, ['-hide_banner', '-v', 'error', '-y', '-ss', aStart.toFixed(3), '-t', dur.toFixed(3), '-i', A.path, '-ss', bStart.toFixed(3), '-t', dur.toFixed(3), '-i', B.path,
    '-filter_complex', `color=c=0x3a3d42:s=1920x1080:r=30:d=${dur.toFixed(3)}[bg];[0:v]scale=-2:1080,setsar=1[a];[1:v]scale=-2:1080,setsar=1[b];[bg][a]overlay=200:0[t1];[t1][b]overlay=1112:0,format=yuv420p[v];[${spk === A ? 0 : 1}:a]aresample=48000,aformat=channel_layouts=stereo[aud]`,
    '-map', '[v]', '-map', '[aud]', '-t', dur.toFixed(3), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-r', '30', '-c:a', 'aac', '-b:a', '160k', out], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(1);
  parts.push(out);
  truth.push({ start: t + 0.3, end: t + 0.3 + (seg.end - seg.start), speaker: spk === A ? 'left' : 'right', text: seg.text });
  t += dur;
}
writeFileSync(join(outDir, 'list.txt'), parts.map((p) => `file '${p}'`).join('\n'));
const fixture = join(outDir, 'dialogue_fixture.mp4');
const c = spawnSync(ff, ['-hide_banner', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', join(outDir, 'list.txt'), '-c', 'copy', fixture], { stdio: 'inherit' });
if (c.status !== 0) process.exit(1);
writeFileSync(join(outDir, 'truth.json'), JSON.stringify({ video: fixture, left: A.path, right: B.path, turns: truth }, null, 2));
console.log(`만들었습니다: ${fixture} (${truth.length}턴, ${t.toFixed(1)}초)`);
