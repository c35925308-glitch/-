// 실제 렌더링 시험: 30초·60초 영상을 만들고 FFprobe로 길이·해상도·소리·자막·재생 가능 여부를 따로 확인한다.
// 사용: node scripts/render-test.mjs [영상파일] [--durations 30,60] [--whisper 경로 --whisper-model 경로]
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const video = resolve(args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--'))) ?? 'samples/sample_drama.mp4');
const durations = opt('--durations', '30,60').split(',').map(Number);
const extra = [];
for (const k of ['--whisper', '--whisper-model', '--dialogue-srt']) if (opt(k)) extra.push(k, opt(k));
const ffprobe = process.env.FFPROBE ?? 'ffprobe';
const ffmpeg = process.env.FFMPEG ?? 'ffmpeg';

if (!existsSync(video)) {
  if (video.endsWith(join('samples', 'sample_drama.mp4'))) { console.log('시험용 영상을 만듭니다 (npm run sample)...'); execFileSync('node', ['scripts/make-sample.mjs'], { stdio: 'inherit' }); }
  else { console.error('영상 파일이 없습니다: ' + video); process.exit(1); }
}

const REQUIRED = ['shorts_9x16.mp4', 'youtube_16x9.mp4', 'narration.wav', 'subtitles.srt', 'subtitles.ass', 'timeline.json', 'thumbnail_01.png', 'thumbnail_02.png', 'thumbnail_03.png',
  'youtube_titles.txt', 'youtube_description.txt', 'hashtags.txt', 'pinned_comment.txt', 'capcut_edit_guide.txt', 'sources.json', 'final_package.zip'];

const probe = (f) => JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', f]).toString());
let fail = 0;
const check = (ok, name, detail) => { console.log(`  [${ok ? '통과' : '실패'}] ${name}: ${detail}`); if (!ok) fail++; };

for (const d of durations) {
  const out = resolve('test-output', `render_${d}s`);
  console.log(`\n=== ${d}초 제작 시험 → ${out}`);
  const t0 = Date.now();
  const r = spawnSync('node', ['dist/cli.cjs', video, '--out', out, '--duration', String(d), ...extra], { stdio: 'inherit' });
  console.log(`  제작 시간 ${Math.round((Date.now() - t0) / 1000)}초, 종료 코드 ${r.status}`);
  const dir = join(out, 'output');
  for (const f of REQUIRED) check(existsSync(join(dir, f)) && statSync(join(dir, f)).size > 0, '파일', f);
  for (const [file, w, h] of [['shorts_9x16.mp4', 1080, 1920], ['youtube_16x9.mp4', 1920, 1080]]) {
    const p = join(dir, file);
    if (!existsSync(p)) continue;
    const j = probe(p);
    const v = j.streams.find((s) => s.codec_type === 'video'), a = j.streams.find((s) => s.codec_type === 'audio');
    const dur = Number(j.format.duration);
    check(Math.abs(dur - d) <= Math.max(1.5, d * 0.05), `${file} 길이`, `${dur.toFixed(2)}초 (목표 ${d}초)`);
    check(v?.width === w && v?.height === h, `${file} 해상도`, `${v?.width}x${v?.height}`);
    check(v?.codec_name === 'h264' && a?.codec_name === 'aac', `${file} 코덱`, `${v?.codec_name}/${a?.codec_name}`);
    check(!!a && Number(a.channels) >= 1, `${file} 소리`, a ? `${a.sample_rate}Hz ${a.channels}ch` : '없음');
    const dec = spawnSync(ffmpeg, ['-v', 'error', '-i', p, '-f', 'null', '-'], { encoding: 'utf8' });
    check(dec.status === 0 && !dec.stderr.trim(), `${file} 재생(전체 디코딩)`, dec.stderr.trim().slice(0, 200) || '오류 없음');
  }
  const srt = existsSync(join(dir, 'subtitles.srt')) ? readFileSync(join(dir, 'subtitles.srt'), 'utf8') : '';
  const cues = (srt.match(/-->/g) ?? []).length;
  check(cues > 0, '자막(SRT)', `${cues}줄`);
  const ass = existsSync(join(dir, 'subtitles.ass')) ? readFileSync(join(dir, 'subtitles.ass'), 'utf8') : '';
  check(/Style: Bubble/.test(ass) && /Dialogue:/.test(ass), '자막(ASS, 말풍선)', `${(ass.match(/^Dialogue:/gm) ?? []).length}개 이벤트`);
  const qa = existsSync(join(dir, 'qa_report.txt')) ? readFileSync(join(dir, 'qa_report.txt'), 'utf8') : '';
  check(!/\[(실패|확인 필요)\]/.test(qa), '프로그램 자체 품질 검사', qa ? (qa.match(/\[(실패|확인 필요)\][^\n]*/g) ?? ['모두 통과']).join(' / ') : 'qa_report.txt 없음');
}
console.log(fail ? `\n실패 ${fail}개` : '\n모든 렌더링 시험 통과');
process.exit(fail ? 1 : 0);
