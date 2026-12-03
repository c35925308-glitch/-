// ASTRA DRAMA STUDIO 8.0 — 명령줄 제작기 (화면 없이 전체 자동 제작 / 시험용)
// 사용: node dist/cli.cjs <원본영상> [--duration 30] [--ratios 9x16,16x9] [--genre auto] [--out 폴더] [--no-ai] [--rights licensed]
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { CancelledError } from './exec';
import { normalizeOptions, type Ratio, type StudioOptions } from './options';
import { detectTools, produce, runAnalysis, makeTitles, type Controller } from './pipeline';

const HELP = `ASTRA DRAMA STUDIO 8.0 — 명령줄 제작기
  node dist/cli.cjs <원본영상> [옵션]
  --out <폴더>            프로젝트 폴더 (기본 projects/<파일이름>)
  --duration <초>         15 20 30 40 45 50 60 90 또는 직접 입력 (기본 60)
  --ratios 9x16,16x9,1x1  만들 비율 (기본 9x16,16x9)
  --genre <장르|auto>     thriller action revenge cider touching twist romance comedy historical medical crime family affair horror trailer
  --crop blur|face        9:16 화면 배치 (흐린 배경 / 인물 중심 크롭)
  --voice <스타일>        male_deep female thriller touching trailer funny | none
  --music auto|none|original_only|<음원파일>  (--music-license "출처" 필수)
  --no-bubble --no-subtitles --no-title --no-slowmo --no-ai --keep-fps --sync-check
  --title "<제목>"        직접 쓴 후킹 제목
  --rights own|licensed|official_clip|unknown   --credit "원작 표기"  --work "작품명" --episode "회차"
  --dialogue-srt <파일>   음성 인식 대신 대사 자막 사용
  --narration-dir <폴더>  직접 녹음한 내레이션 사용 (setup/conflict/rising/climax/ending.wav)
  --options <json파일>    화면 설정과 같은 형식의 설정 파일
  --analyze-only          분석과 후킹 제목 5개만
`;

function parse(argv: string[]) {
  const a: Record<string, string | boolean> = {};
  let input: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x.startsWith('--')) {
      const k = x.slice(2);
      if (k.startsWith('no-') || ['keep-fps', 'sync-check', 'analyze-only', 'help'].includes(k)) a[k] = true; else a[k] = argv[++i];
    } else if (!input) input = x;
  }
  return { input, a };
}

export async function main(argv = process.argv.slice(2)) {
  const { input, a } = parse(argv);
  if (!input || a.help) { console.log(HELP); process.exitCode = input ? 0 : 1; return; }
  const src = resolve(input);
  if (!existsSync(src)) throw new Error('원본 영상을 찾을 수 없습니다: ' + src);
  const base: Partial<StudioOptions> = a.options ? JSON.parse(readFileSync(String(a.options), 'utf8')) : {};
  const o = normalizeOptions(base);
  if (a.duration) o.duration = Number(a.duration);
  if (a.ratios) o.ratios = String(a.ratios).split(',') as Ratio[];
  if (a.genre) o.genre = String(a.genre) as StudioOptions['genre'];
  if (a.crop) o.crop = a.crop === 'face' ? 'face' : 'blur';
  if (a.voice) { if (a.voice === 'none') o.narration.enabled = false; else o.narration.style = String(a.voice) as StudioOptions['narration']['style']; }
  if (a.music) {
    const m = String(a.music);
    if (m === 'auto' || m === 'none' || m === 'original_only') o.music.mode = m; else { o.music.mode = 'file'; o.music.file = resolve(m); o.music.license = String(a['music-license'] ?? ''); }
  }
  if (a['no-bubble']) o.subtitles.bubble = false;
  if (a['no-subtitles']) o.subtitles.enabled = false;
  if (a['no-title']) o.title.enabled = false;
  if (a['no-slowmo']) o.slowmo = false;
  if (a['no-ai']) o.ai.enabled = false;
  if (a['keep-fps']) o.keepFps = true;
  if (a['sync-check']) o.syncCheck = true;
  if (a.title) o.title.text = String(a.title);
  if (a.rights) o.rights = String(a.rights) as StudioOptions['rights'];
  if (a.credit) o.credit = String(a.credit);
  if (a.work) o.workTitle = String(a.work);
  if (a.episode) o.episode = String(a.episode);
  if (a['dialogue-srt']) o.dialogueSrt = resolve(String(a['dialogue-srt']));
  const opts = normalizeOptions(o);
  const name = basename(src, extname(src)).replace(/[^\w가-힣.-]+/g, '_');
  const projectDir = resolve(String(a.out ?? join('projects', name)));
  mkdirSync(projectDir, { recursive: true });
  let lastPct = -1;
  const ctl: Controller = {
    log: (s) => console.log(s),
    progress: (p, step) => { const pct = Math.floor(p * 100); if (pct !== lastPct && pct % 5 === 0) { lastPct = pct; console.log(`  [${String(pct).padStart(3)}%] ${step}`); } },
    checkpoint: async () => {},
  };
  const tools = await detectTools({ whisper: a.whisper as string | undefined, whisperModel: a['whisper-model'] as string | undefined });
  tools.lines.forEach((l) => console.log('  ' + l));
  if (a['analyze-only']) {
    const an = await runAnalysis(src, projectDir, opts, tools, ctl);
    const pack = await makeTitles(an, opts, ctl);
    console.log('\n[후킹 제목 5개]');
    pack.hookTitles.forEach((h, i) => console.log(`  ${i + 1}. (${h.label}) ${h.text}`));
    console.log('\n분석 보고서: ' + join(projectDir, 'analysis_report.txt'));
    return;
  }
  const r = await produce(src, projectDir, opts, tools, ctl, a['narration-dir'] ? { narrationDir: resolve(String(a['narration-dir'])) } : {});
  console.log('\n결과 폴더: ' + r.outDir);
  if (r.failed.length) { console.log('확인 필요:', r.failed.map((f) => `${f.name}: ${f.detail}`).join(' / ')); process.exitCode = 2; }
}

main().catch((e) => { console.error('\n[오류] ' + (e instanceof CancelledError ? e.message : (e as Error).stack ?? e)); process.exitCode = 1; });
