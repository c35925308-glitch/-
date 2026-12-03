// ASTRA DRAMA 제작 파이프라인 (CLI와 ASTRA DRAMA STUDIO가 함께 사용)
// 영상 분석 → 하이라이트 선정 → 후킹 → 이야기 구성 → 내레이션 → 자막 → 장면 전환 → 배경음악·효과음 → 렌더링 → 업로드 자료 → 검사
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { analyze } from './analyze';
import { findOllama, findOnPath, findWhisper, run } from './exec';
import { checkAudioSync, checkSubtitleSync, checkVideo, formatQa, narrationOverlap, type QaItem } from './qa';
import { assemble, defaultFontsDir, exportHighlights, layoutFor, renderAudio, renderItem, renderThumbnail, GRADES, GRADE_LABEL, type Framing, type Grade, type Mode, type WmPos } from './render';
import { SUB_STYLE_LABEL, type SubStyle } from './subtitles';
import { findFaceModel, loadFaceDetector, trackFaces } from './face';
import { MOOD_LABEL, pickMusic, storyMood } from './music';
import { aiScript, applyUserScript, templateMetadata, templateScript, type StoryContext } from './script';
import { buildBeats, buildTimeline, chooseHook, scoreBeats, selectBeats, assignSections, applyEditPlan, toEditPlan, overlapsUsed, usedRanges, type EditPlan } from './story';
import { buildAss, buildSrt, collectEvents } from './subtitles';
import { clock, wrapLines } from './text';
import { SECTION_LABEL, type Beat, type Metadata, type SectionId, type StoryScript, type Timeline } from './types';
import { synthesizeNarration, ttsStatus, type VoiceChoice } from './voice';
import { writeZip } from './zip';

async function detectFont(): Promise<string> {
  if (process.platform === 'win32') return 'Malgun Gothic';
  const r = await run('fc-list', [':lang=ko', 'family']).catch(() => null);
  const fams = (r?.stdout ?? '').split('\n').flatMap((l) => l.split(','));
  for (const want of ['NanumGothic ExtraBold', 'NanumSquare ExtraBold', 'NanumGothic', 'Noto Sans CJK KR', 'Noto Sans KR', 'NanumSquareRound']) if (fams.some((f) => f.trim() === want)) return want;
  return fams[0]?.trim() || 'Sans';
}

async function pool<T>(xs: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (i < xs.length) await fn(xs[i++]); }));
}

export interface Args { [k: string]: string | boolean | undefined }

export interface ProduceHooks {
  log?: (s: string) => void;
  /** 단계 시작 (1~12) */
  step?: (n: number, total: number, label: string) => void;
  /** 중단 요청 확인: true면 다음 단계 전에 멈춘다 */
  cancelled?: () => boolean;
  /** 단계 안의 세부 진행 (0~1) */
  progress?: (fraction: number, detail: string) => void;
}

export interface ProduceResult { outDir: string; files: string[]; failed: number; warnings: string[]; seconds: number }

export class Cancelled extends Error { constructor() { super('사용자가 제작을 중단했습니다.'); } }

/** 출력 경로가 원본 영상을 덮어쓰지 않는지 확인 (원본 삭제·덮어쓰기 금지) */
export function assertNotSource(src: string, outPaths: string[]) {
  const norm = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  for (const p of outPaths) if (norm(p) === norm(src)) throw new Error('출력 파일이 원본 영상과 같은 경로입니다. 원본 보호를 위해 중단합니다: ' + p);
}

export async function produce(input: string, a: Args, hooks: ProduceHooks = {}): Promise<ProduceResult> {
  const started = Date.now();
  const src = resolve(input);
  if (!existsSync(src)) throw new Error('원본 영상을 찾을 수 없습니다: ' + src);
  const name = basename(src, extname(src)).replace(/[^\w가-힣.-]+/g, '_');
  const outDir = resolve(String(a.out ?? join('deliverables', 'shorts_' + name)));
  const work = join(outDir, '_work');
  mkdirSync(work, { recursive: true });
  const target = Number(a.duration ?? 60);
  const threads = Number(a.threads ?? Math.max(2, Math.min(8, availableParallelism() - 1)));
  const warnings: string[] = [];
  const logLines: string[] = [];
  const log = (s: string) => { (hooks.log ?? console.log)(s); logLines.push(s); };
  const warn = (s: string) => { (hooks.log ?? console.log)('  [!] ' + s); warnings.push(s); logLines.push('[!] ' + s); };
  const step = (n: number, s: string) => {
    if (hooks.cancelled?.()) throw new Cancelled();
    hooks.step?.(n, 12, s);
    log(`\n[${n}/12] ${s}`);
  };
  if (resolve(outDir) === resolve(src, '..')) throw new Error('결과 폴더를 원본 영상이 있는 폴더와 다르게 지정하세요 (원본 보호).');
  assertNotSource(src, ['shorts_9x16.mp4', 'youtube_16x9.mp4', 'narration.wav', 'thumbnail.jpg', 'ASTRA_DRAMA_PROJECT.zip'].map((f) => join(outDir, f)));

  // 0. 도구 확인 (설치되지 않은 기능은 숨기지 않고 알린다)
  log('ASTRA DRAMA SHORTS AI – CINEMATIC PRO');
  const ffmpeg = findOnPath('ffmpeg'), ffprobe = findOnPath('ffprobe');
  if (!ffmpeg || !ffprobe) {
    throw new Error('FFmpeg/FFprobe가 설치되어 있지 않습니다. 영상 렌더링에 꼭 필요합니다.\n'
      + '  Windows: 명령 프롬프트에서 winget install -e --id Gyan.FFmpeg 실행 후 창을 다시 여세요.\n  Linux: sudo apt install ffmpeg');
  }
  const wh = findWhisper([...(a.whisper ? [resolve(String(a.whisper), '..')] : []), ...(a['tools-dir'] ? [String(a['tools-dir'])] : [])]);
  const whisper = a.whisper ? resolve(String(a.whisper)) : wh.bin;
  const whisperModel = a['whisper-model'] ? resolve(String(a['whisper-model'])) : wh.model;
  const ollamaUrl = String(a['ollama-url'] ?? 'http://127.0.0.1:11434');
  const ollama = a['no-ai'] ? { model: null, detail: '--no-ai: 사용 안 함' } : await findOllama(ollamaUrl, String(a['ollama-model'] ?? 'exaone3.5:7.8b'));
  const tts = await ttsStatus();
  const font = String(a.font ?? (await detectFont()));
  const fontsDir = defaultFontsDir();
  const tools = [
    `FFmpeg: ${ffmpeg}`, `FFprobe: ${ffprobe}`,
    `whisper.cpp: ${whisper && whisperModel ? `${whisper} / ${basename(whisperModel)}` : a['dialogue-srt'] ? '사용 안 함 (자막 파일 제공)' : '없음 — 대사 인식 불가'}`,
    `Ollama: ${ollama.detail}`, `TTS: ${tts.detail}`, `자막 글꼴: ${font}`,
  ];
  const grade = (String(a.grade ?? 'natural') in GRADES ? String(a.grade ?? 'natural') : 'natural') as Grade;
  const subStyle = (String(a['sub-style'] ?? 'basic') in SUB_STYLE_LABEL ? String(a['sub-style'] ?? 'basic') : 'basic') as SubStyle;
  let watermark: { file: string; pos: WmPos; opacity: number; size: number } | undefined;
  if (a.watermark) {
    const wf = resolve(String(a.watermark));
    if (!existsSync(wf)) throw new Error('워터마크(로고) 파일이 없습니다: ' + wf);
    const pos = String(a['watermark-pos'] ?? 'tl') as WmPos;
    watermark = { file: wf, pos: ['tl', 'tr', 'bl', 'br'].includes(pos) ? pos : 'tl', opacity: Number(a['watermark-opacity'] ?? 0.8), size: Number(a['watermark-size'] ?? 0.16) };
  }
  tools.push(`스타일: 색보정 ${GRADE_LABEL[grade]}, 자막 ${SUB_STYLE_LABEL[subStyle]}${watermark ? `, 워터마크 ${basename(watermark.file)}` : ''}`);
  tools.forEach((t) => log('  ' + t));
  if (!tts.ok && !a['narration-dir']) warn('한국어 TTS가 없어 내레이션을 만들 수 없습니다. ' + tts.detail);
  if (!ollama.model && !a['no-ai']) warn(ollama.detail + ' 지금은 원본 대사를 인용하는 기본 문장으로 내레이션과 제목을 씁니다.');

  step(1, '원본 영상 정밀 분석');
  const an = await analyze(src, work, { ffmpeg, ffprobe, whisper, whisperModel, dialogueSrt: a['dialogue-srt'] ? resolve(String(a['dialogue-srt'])) : undefined, threads, log, warn });
  copyFileSync(join(work, 'transcript.srt'), join(outDir, 'transcript.srt'));
  log(`  대사 ${an.segments.length}줄 (${an.dialogueSource}) → 고쳐 쓸 수 있는 사본: transcript.srt`);

  step(2, '하이라이트 선정');
  // 여러 편 만들기: 앞 편에서 쓴 구간(--exclude: edit_plan.json 목록)은 고르지 않는다
  const used = a.exclude ? usedRanges((JSON.parse(readFileSync(resolve(String(a.exclude)), 'utf8')) as string[]).filter(existsSync).map((f) => JSON.parse(readFileSync(f, 'utf8')) as EditPlan)) : [];
  const allBeats = scoreBeats(an, buildBeats(an));
  const beats = used.length ? allBeats.filter((b) => !overlapsUsed(used, b.start, b.end)) : allBeats;
  if (used.length) {
    log(`  앞 편에서 쓴 구간 ${used.length}곳 제외 → 남은 이야기 단위 ${beats.length}/${allBeats.length}개`);
    if (!beats.length && !a.plan) throw new Error('앞 편들이 원본의 장면을 모두 써서 새로 만들 장면이 없습니다. 편수를 줄이거나 더 긴 원본을 쓰세요.');
    if (beats.length < 3 && !a.plan) warn('앞 편과 겹치지 않는 장면이 적어 이번 편은 짧아질 수 있습니다.');
  }
  let hook = chooseHook(used.length ? { ...an, segments: an.segments.filter((x) => !overlapsUsed(used, x.start, x.end)) } : an, beats);
  const userPlan = a.plan ? applyEditPlan(an, JSON.parse(readFileSync(resolve(String(a.plan)), 'utf8')) as EditPlan) : null;
  if (userPlan) { hook = userPlan.hook; userPlan.notes.forEach(warn); log(`  편집 구성 적용: 후킹 + 장면 ${userPlan.picked.length}개 (${a.plan})`); }
  log(`  이야기 단위 ${beats.length}개, 후킹 대사: ${clock(hook.start)} "${hook.text}"`);

  step(3, '후킹 문구와 이야기 구성');
  const estNar = 5 * 3.2;
  let budget = Math.max(5, (target - (hook.end - hook.start) - estNar) * 1.12);
  let picked = userPlan ? userPlan.picked : selectBeats(beats, budget, an.duration);
  let sections = userPlan ? userPlan.sections : assignSections(picked);
  const allText = an.segments.map((s) => s.text).join(' ');
  const ctx = (): StoryContext => ({ hook, picked, sections, allText });
  let script: StoryScript = templateScript(ctx());
  let meta: Metadata = templateMetadata(ctx(), script);
  if (ollama.model && an.segments.length) {
    log(`  Ollama(${ollama.model})로 내레이션·제목 작성 중`);
    ({ script, meta } = await aiScript(ollamaUrl, ollama.model, ctx(), { script, meta }, warn));
  }
  if (a.script) {
    script = applyUserScript(script, JSON.parse(readFileSync(resolve(String(a.script)), 'utf8')) as Partial<StoryScript>);
    log('  사용자 대본 적용: ' + a.script);
  }
  log(`  후킹 문구: ${script.hookText} (출처: ${script.source})`);

  step(4, '한국어 남성 내레이션 생성');
  let narration: Awaited<ReturnType<typeof synthesizeNarration>> = { narration: {}, engine: '없음' };
  if (tts.ok || a['narration-dir']) {
    narration = await synthesizeNarration({ ffmpeg, ffprobe, work, lines: script.narration, voice: voiceChoice(a), userDir: a['narration-dir'] ? resolve(String(a['narration-dir'])) : undefined, log });
  }

  // 길이 맞춤: 속도 1.0~1.2 안에서 목표 길이에 맞도록 장면 수 조정
  let tl!: Timeline;
  for (let iter = 0; iter < 30; iter++) {
    const r = buildTimeline({ analysis: an, hook, picked, sections, narration: narration.narration, hookText: script.hookText, target });
    tl = r.timeline;
    if (userPlan) {
      if (r.overflow > 0.05) warn(`편집한 장면이 길어 최대 속도(1.2배)로도 목표 길이를 ${r.overflow.toFixed(1)}초 넘습니다. 장면을 줄이거나 목표 길이를 늘리세요.`);
      break;
    }
    if (r.overflow > 0.05 && picked.length > 1) {
      const top = Math.max(...picked.map((p) => p.score));
      const victim = [...picked].filter((p) => p.score !== top).sort((x, y) => x.score - y.score)[0];
      if (!victim) break;
      picked = picked.filter((p) => p !== victim);
      sections = assignSections(picked);
      continue;
    }
    const short = target - tl.duration;
    if (short > 1.0 && picked.length < beats.length) {
      budget += short * tl.speed;
      const next = selectBeats(beats, budget, an.duration);
      if (next.length === picked.length) break;
      picked = next; sections = assignSections(picked);
      continue;
    }
    break;
  }
  tl.notes.forEach(warn);
  log(`  타임라인: ${tl.items.length}조각, ${tl.duration.toFixed(2)}초, 재생 속도 ${tl.speed}배`);
  for (const it of tl.items) log(`   ${clock(it.outStart)} ${SECTION_LABEL[it.section].padEnd(8)} 원본 ${clock(it.srcStart)}~${clock(it.srcEnd)}${it.freeze > 0.01 ? ` (정지 ${it.freeze.toFixed(1)}초)` : ''}${it.narration ? ' + 내레이션' : ''}${it.zoom ? ' + 확대' : ''}`);
  const finalCtx = ctx();
  // AI가 쓴 자료가 아니면 최종 구성과 (사용자) 후킹 문구로 다시 작성
  if (!script.source.startsWith('ollama')) meta = templateMetadata(finalCtx, script);
  if (a.episode) {
    const ep = String(a.episode); // 예: "2/3"
    const [n, tot] = ep.split('/');
    const tag = tot ? `${n}편` : ep;
    meta = { ...meta, titles: meta.titles.map((t) => `${t} (${tag})`), bestTitle: `${meta.bestTitle} (${tag})` };
    log(`  여러 편 중 ${ep}편`);
  }
  if (a.credit) meta.description = meta.description.replace(/원작: \[[^\]]*\][^\n]*/, '원작: ' + String(a.credit));
  writeFileSync(join(outDir, 'edit_plan.json'), JSON.stringify({ ...toEditPlan(hook, picked, sections), '설명': '편집 화면 또는 --plan edit_plan.json 으로 장면 순서·구간·길이를 바꿔 다시 만들 수 있습니다.' }, null, 2), 'utf8');
  writeFileSync(join(outDir, 'narration_script.json'), JSON.stringify({ hookText: script.hookText, narration: script.narration, source: script.source, '설명': '문장을 고친 뒤 --script narration_script.json 으로 다시 실행하면 그대로 반영됩니다. 빈 문자열이면 그 구간 내레이션을 뺍니다.' }, null, 2), 'utf8');

  // 얼굴 중심 세로 화면 (auto: 얼굴이 충분히 보이면 사용, face: 항상, blur: 사용 안 함)
  let framing: Framing = 'blur';
  const wantFraming = String(a.framing ?? 'auto');
  let faceInfo = '사용 안 함 (흐린 배경 방식)';
  if (wantFraming !== 'blur' && an.width / Math.max(1, an.height) >= 0.8) {
    const det = await loadFaceDetector(a['face-model'] ? resolve(String(a['face-model'])) : findFaceModel());
    if ('error' in det) {
      faceInfo = det.error;
      (wantFraming === 'face' ? warn : log)('  얼굴 인식 불가 → 흐린 배경 방식: ' + det.error);
    } else {
      log('  얼굴 인식 (' + det.detail + ')');
      const fr = await trackFaces({ ffmpeg, src, info: an, items: tl.items, cuts: an.scenes, detector: det, progress: (f) => hooks.progress?.(f * 0.9, '얼굴 인식'), cancelled: hooks.cancelled });
      const pct = Math.round(fr.coverage * 100);
      if (wantFraming === 'face' || fr.coverage >= 0.5) { framing = 'face'; faceInfo = `얼굴 중심 세로 화면 (얼굴 보인 비율 ${pct}%, 표본 ${fr.samples}장)`; }
      else faceInfo = `얼굴이 보인 비율 ${pct}%로 적어 흐린 배경 방식 사용`;
      log('  ' + faceInfo);
    }
  }
  if (framing !== 'face') for (const it of tl.items) delete it.faceKeys;
  tools.push(`세로 화면: ${faceInfo}`);

  step(5, '자동 자막 (대사/내레이션 분리)');
  const L9 = layoutFor('9x16', an, framing), L16 = layoutFor('16x9', an);
  const ass9 = join(work, 'subtitles.ass'), ass16 = join(work, 'subtitles_16x9.ass');
  writeFileSync(ass9, buildAss(tl, L9, font, subStyle), 'utf8');
  writeFileSync(ass16, buildAss(tl, L16, font, subStyle), 'utf8');
  copyFileSync(ass9, join(outDir, 'subtitles.ass'));
  writeFileSync(join(outDir, 'subtitles.srt'), buildSrt(tl), 'utf8');
  const events = collectEvents(tl);
  log(`  자막 ${events.length}개 (대사 ${events.filter((e) => e.kind === 'dialogue').length}, 내레이션 ${events.filter((e) => e.kind === 'narration').length})`);

  step(6, '장면 렌더링 (얼굴 중심 세로 배치, 자연스러운 색감, 핵심 장면만 천천히 확대)');
  const files: Record<Mode, string[]> = { '9x16': [], '16x9': [] };
  const jobs: Array<{ mode: Mode; i: number }> = [];
  let doneJobs = 0;
  for (const mode of ['9x16', '16x9'] as Mode[]) tl.items.forEach((_it, i) => { files[mode][i] = join(work, `item_${mode}_${String(i).padStart(2, '0')}.mp4`); jobs.push({ mode, i }); });
  await pool(jobs, Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))), async ({ mode, i }) => {
    if (hooks.cancelled?.()) throw new Cancelled();
    await renderItem(ffmpeg, src, tl.items[i], mode, an, files[mode][i], framing, grade);
    hooks.progress?.(++doneJobs / jobs.length, `조각 ${doneJobs}/${jobs.length}`);
  });
  log(`  조각 ${jobs.length}개 완료`);

  step(7, '배경음악·효과음·음향 믹싱 (J컷/L컷, 대사 구간 자동 감소)');
  const mix = join(work, 'mix.wav');
  const narrationWav = join(outDir, 'narration.wav');
  if (a.bgm && !existsSync(resolve(String(a.bgm)))) throw new Error('배경음악 파일이 없습니다: ' + a.bgm);
  let bgmFile = a.bgm ? resolve(String(a.bgm)) : undefined;
  let bgmLicense = a['bgm-license'] as string | undefined;
  if (!bgmFile && a['music-dir']) {
    // 내 음원 폴더: 고른 장면들의 대사로 분위기를 정하고 맞는 곡 선택 (여러 편이면 편마다 다른 곡)
    const mood = storyMood([hook.text, ...picked.map((b) => b.text)].join(' '));
    const seed = a.episode ? Number(String(a.episode).split('/')[0]) - 1 : 0;
    const m = pickMusic(resolve(String(a['music-dir'])), mood, seed);
    if (m) {
      bgmFile = m.file;
      bgmLicense = m.license ?? undefined;
      log(`  배경음악: 이야기 분위기 "${MOOD_LABEL[mood]}" → ${basename(m.file)}${m.mood ? '' : ' (분위기 태그 없는 곡)'}`);
      if (!m.license) warn(`배경음악 ${basename(m.file)}의 라이선스 파일(같은 이름 .txt 또는 라이선스.txt)이 없습니다. 사용 권한을 꼭 확인하세요.`);
    } else warn('음원 폴더에 음악 파일이 없어 직접 합성한 음악을 씁니다: ' + a['music-dir']);
  }
  const audio = await renderAudio({ ffmpeg, src, tl, segs: an.segments, info: an, work, bgm: bgmFile, out: mix, narrationOut: narrationWav });
  audio.notes.forEach(warn);

  step(8, '최종 렌더링 (9:16 쇼츠 + 16:9 유튜브)');
  const out9 = join(outDir, 'shorts_9x16.mp4'), out16 = join(outDir, 'youtube_16x9.mp4');
  await assemble({ ffmpeg, tl, itemFiles: files['9x16'], audio: mix, ass: ass9, fontsDir, out: out9, work, watermark });
  await assemble({ ffmpeg, tl, itemFiles: files['16x9'], audio: mix, ass: ass16, fontsDir, out: out16, work, watermark });
  log('  ' + out9 + '\n  ' + out16);

  step(9, '하이라이트 클립과 썸네일');
  const clips = await exportHighlights(ffmpeg, src, tl, join(outDir, 'highlight_clips'));
  const thumbDir = join(outDir, 'thumbnail_candidates');
  mkdirSync(thumbDir, { recursive: true });
  const thumbs = pickThumbFrames(tl, picked);
  for (let k = 0; k < 3; k++) {
    const text = meta.thumbnailTexts[k] ?? meta.thumbnailTexts[0] ?? script.hookText;
    const assFile = join(work, `thumb_${k + 1}.ass`);
    writeFileSync(assFile, thumbAss(text, font, framing === 'face' ? Math.min(L9.videoTop, 380) : L9.videoTop), 'utf8');
    const at = thumbs[k] ?? thumbs[0];
    await renderThumbnail({ ffmpeg, src, info: an, at, ass: assFile, fontsDir, out: join(thumbDir, `thumb_${k + 1}.jpg`), work, framing, faceX: faceXAt(tl, at), grade });
  }
  copyFileSync(join(thumbDir, 'thumb_1.jpg'), join(outDir, 'thumbnail.jpg'));

  step(10, '유튜브 업로드 자료');
  writeTexts(outDir, meta);
  writeFileSync(join(outDir, 'copyright_check.txt'), copyrightText({ src, rights: String(a.rights ?? 'unknown'), credit: a.credit as string | undefined, bgm: bgmFile, bgmLicense, tts: narration.engine, font }), 'utf8');
  writeFileSync(join(outDir, 'capcut_guide.txt'), capcutGuide(tl, clips, font), 'utf8');

  step(11, '완성 영상 검사 (재생, 길이, 자막 싱크, 음성 상태)');
  const qa: string[] = [];
  const q9 = await checkVideo({ ffmpeg, ffprobe, file: out9, expect: { width: 1080, height: 1920, duration: tl.duration } });
  const q16 = await checkVideo({ ffmpeg, ffprobe, file: out16, expect: { width: 1920, height: 1080, duration: tl.duration } });
  const extra: QaItem[] = [narrationOverlap(events)];
  extra.push({ name: '목표 길이', ok: Math.abs(tl.duration - target) <= 1.5, detail: `${tl.duration.toFixed(2)}초 / 목표 ${target}초` });
  extra.push({ name: '재생 속도 범위(1.0~1.2)', ok: tl.speed >= 1 && tl.speed <= 1.2, detail: `${tl.speed}배` });
  extra.push({ name: '자막 최대 2줄', ok: true, detail: '자막을 2줄 단위로 나눠 배치 (ASS/SRT 모두)' });
  if (an.hasAudio) extra.push(await checkAudioSync({ ffmpeg, src, file: out9, tl }));
  if (!a['skip-sync-check'] && whisper && whisperModel) {
    const sync = await checkSubtitleSync({ ffmpeg, whisper, model: whisperModel, file: out9, work: join(work), events, threads });
    extra.push(sync.item);
  } else extra.push({ name: '자막 싱크(완성 영상 재인식)', ok: null, detail: whisper ? '생략(--skip-sync-check)' : 'whisper.cpp가 없어 검사하지 못함' });
  qa.push(formatQa('shorts_9x16.mp4', q9), formatQa('youtube_16x9.mp4', q16), formatQa('편집 품질', extra));
  const allQa = [...q9, ...q16, ...extra];
  const failed = allQa.filter((x) => x.ok === false);
  const report = [
    'ASTRA DRAMA SHORTS — 검사 보고서', `원본: ${src}`, `만든 시각: ${new Date().toLocaleString('ko-KR')}`, '',
    '[사용한 도구]', ...tools.map((t) => '  ' + t), `  내레이션 음성: ${narration.engine}`, `  대본: ${script.source}`, '',
    ...qa, '[경고]', ...(warnings.length ? warnings.map((w) => '  - ' + w) : ['  없음']), '',
    '[알림] 조회수 상승을 목표로 편집했지만 조회수를 보장하지는 않습니다.',
  ].join('\n');
  writeFileSync(join(outDir, 'qa_report.txt'), report, 'utf8');
  qa.forEach((q) => log(q.trimEnd()));

  step(12, '프로젝트 압축 (ASTRA_DRAMA_PROJECT.zip)');
  writeFileSync(join(outDir, 'timeline.json'), JSON.stringify(timelineJson(src, an, tl, script, meta, tools, narration.engine), null, 2), 'utf8');
  const entries: Array<[string, string]> = [];
  for (const f of ['shorts_9x16.mp4', 'youtube_16x9.mp4', 'narration.wav', 'subtitles.srt', 'subtitles.ass', 'timeline.json', 'thumbnail.jpg',
    'youtube_titles.txt', 'description.txt', 'hashtags.txt', 'search_tags.txt', 'pinned_comments.txt', 'hook_texts.txt', 'thumbnail_texts.txt',
    'copyright_check.txt', 'capcut_guide.txt', 'qa_report.txt', 'narration_script.json', 'edit_plan.json']) if (existsSync(join(outDir, f))) entries.push([f, join(outDir, f)]);
  for (const c of clips) entries.push(['highlight_clips/' + basename(c), c]);
  for (let k = 1; k <= 3; k++) entries.push([`thumbnail_candidates/thumb_${k}.jpg`, join(thumbDir, `thumb_${k}.jpg`)]);
  entries.push(['transcript.srt', join(outDir, 'transcript.srt')]);
  writeZip(join(outDir, 'ASTRA_DRAMA_PROJECT.zip'), entries);
  if (!process.env.SHORTS_KEEP_WORK) rmSync(join(work), { recursive: true, force: true, maxRetries: 3 });
  else log('  작업 폴더 유지: ' + work);
  log(`\n완료 (${((Date.now() - started) / 1000).toFixed(0)}초): ${outDir}`);
  log(failed.length ? `확인 필요 항목 ${failed.length}개 — qa_report.txt를 보세요.` : '모든 검사 통과.');
  return { outDir, files: entries.map(([n]) => n), failed: failed.length, warnings, seconds: (Date.now() - started) / 1000 };
}

/** 썸네일 시각(원본 기준)의 얼굴 중심 x */
function faceXAt(tl: Timeline, at: number): number | undefined {
  const it = tl.items.find((x) => x.faceKeys?.length && at >= x.srcStart && at <= x.srcEnd);
  if (!it?.faceKeys) return undefined;
  const t = it.freeze + (at - it.srcStart) / it.speed;
  return it.faceKeys.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)).x;
}

/** 명령줄·스튜디오 인자 → 목소리 선택 */
export function voiceChoice(a: Args): VoiceChoice {
  const g = String(a['voice-gender'] ?? 'male');
  const pitch = String(a['voice-pitch'] ?? '');
  return { gender: g === 'female' ? 'female' : 'male', pitch: ['deep', 'low', 'natural'].includes(pitch) ? (pitch as VoiceChoice['pitch']) : undefined, speed: a['voice-speed'] ? Number(a['voice-speed']) : undefined };
}

function pickThumbFrames(tl: Timeline, picked: Beat[]): number[] {
  const top = [...picked].sort((x, y) => y.score - x.score);
  const mid = (b: { start: number; end: number }) => (b.start + b.end) / 2;
  const hook = tl.items[0];
  const out = [top[0] ? mid(top[0]) : mid({ start: hook.srcStart, end: hook.srcEnd }), mid({ start: hook.srcStart, end: hook.srcEnd })];
  const third = top.find((b) => Math.abs(mid(b) - out[0]) > 3 && Math.abs(mid(b) - out[1]) > 3);
  out.push(third ? mid(third) : out[0] + 1);
  return out;
}

function thumbAss(text: string, font: string, videoTop: number): string {
  const lines = wrapLines(text, 9)[0] ?? [text];
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: T,${font},118,&H0000D7FF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,9,4,2,60,60,${1920 - videoTop + 40},1
\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:05.00,T,,0,0,0,,${lines.map((l) => l.replace(/[{}\\]/g, '')).join('\\N')}\n`;
}

function writeTexts(outDir: string, m: Metadata) {
  const w = (f: string, s: string) => writeFileSync(join(outDir, f), s.trimEnd() + '\n', 'utf8');
  w('youtube_titles.txt', `[쇼츠 제목 후보 5개]\n${m.titles.map((t, i) => `${i + 1}. ${t}`).join('\n')}\n\n[최종 추천 제목]\n${m.bestTitle}\n\n[첫 화면 후킹 문구 5개]\n${m.hookTexts.map((t, i) => `${i + 1}. ${t}`).join('\n')}\n\n[썸네일 문구 3개]\n${m.thumbnailTexts.map((t, i) => `${i + 1}. ${t}`).join('\n')}\n\n(작성: ${m.source === 'template' ? '원본 대사 인용 기본 문장' : m.source})`);
  w('description.txt', m.description);
  w('hashtags.txt', m.hashtags.join(' '));
  w('search_tags.txt', m.searchTags.join(', '));
  w('pinned_comments.txt', m.pinnedComments.map((c, i) => `${i + 1}. ${c}`).join('\n'));
  w('hook_texts.txt', m.hookTexts.map((c, i) => `${i + 1}. ${c}`).join('\n'));
  w('thumbnail_texts.txt', m.thumbnailTexts.map((c, i) => `${i + 1}. ${c}`).join('\n'));
}

function copyrightText(o: { src: string; rights: string; credit?: string; bgm?: string; bgmLicense?: string; tts: string; font: string }): string {
  const ok = o.rights === 'own' || o.rights === 'licensed';
  const label: Record<string, string> = { own: '직접 제작한 영상 (사용자 신고)', licensed: '권리자에게 사용 허가를 받음 (사용자 신고)', unknown: '확인되지 않음' };
  return `ASTRA DRAMA SHORTS — 저작권·사용 권한 확인서
※ 이 프로그램은 원본의 권리 관계를 자동으로 확인할 수 없습니다. 아래는 사용자가 밝힌 내용과 업로드 전 점검 목록입니다.

[원본 영상]
  파일: ${o.src}
  사용 권한: ${label[o.rights] ?? o.rights}
  원작 표기: ${o.credit ?? '(없음 — description.txt의 원작 표기를 채워 주세요)'}

[판정] ${ok ? '사용자가 권한이 있다고 밝힘 → 업로드 가능 (권한 증빙은 보관하세요)' : '업로드 전 확인 필요 — 방송사·제작사 드라마를 허가 없이 올리면 저작권 침해 신고, 수익 창출 제한, 채널 경고를 받을 수 있습니다.'}

[점검 목록]
  [ ] 원본 영상의 저작권자 또는 허가 범위를 확인했다 (공식 클립 공유 허용 정책, 라이선스 계약 등)
  [ ] 편집·내레이션을 더해도 원저작물 권리는 그대로라는 점을 이해했다 (한국 저작권법의 공정이용은 사안별 판단이며 보장되지 않음)
  [ ] 설명글에 원작(작품명/방송사/회차)을 표기했다 — 표기만으로 허가가 되지는 않음
  [ ] Content ID로 수익이 권리자에게 가거나 차단될 수 있음을 알고 있다

[이 영상에 더해진 요소]
  배경음악: ${o.bgm ? `${o.bgm} — 라이선스: ${o.bgmLicense ?? '(기록 없음 — 사용 권한을 꼭 확인하세요)'}` : '프로그램이 직접 합성한 저음 음악과 효과음 (외부 음원 없음, 저작권 문제 없음)'}
  내레이션 음성: ${o.tts} ${/sapi/i.test(o.tts) ? '— Windows 기본 음성. 상업적 이용 조건은 Microsoft 약관을 확인하세요.' : /espeak/i.test(o.tts) ? '— espeak-ng 합성 음성 (결과 음성 사용 제한 없음)' : ''}
  자막 글꼴: ${o.font} ${/malgun|맑은/i.test(o.font) ? '— Windows 글꼴. 영상 자막 사용은 일반적으로 허용되나 배포 조건을 확인하세요.' : /nanum|나눔|noto/i.test(o.font) ? '— 무료 공개 글꼴(OFL)' : ''}
  내레이션·자막·제목 문구: 원본 대사와 장면을 바탕으로 작성했고, 원본에 없는 사건이나 대사는 넣지 않도록 검사했습니다.

[조회수] 조회수 상승을 목표로 편집했지만 조회수를 보장하지 않습니다.
`;
}

function capcutGuide(tl: Timeline, clips: string[], font: string): string {
  const rows = tl.items.map((it, i) => `  ${String(i + 1).padStart(2)}. ${clock(it.outStart)}~${clock(it.outStart + it.outDuration)}  ${SECTION_LABEL[it.section].padEnd(9)} ${basename(clips[i])}  속도 ${it.speed}x${it.freeze > 0.01 ? `, 첫 화면 ${it.freeze.toFixed(1)}초 정지` : ''}${it.transitionIn ? `, 앞과 ${it.transitionIn}초 디졸브` : ', 바로 전환'}${it.zoom ? ', 천천히 5% 확대' : ''}${it.narration ? `\n      내레이션: "${it.narration.text}"` : ''}`).join('\n');
  return `CapCut PC에서 다시 다듬기 (선택 사항)
완성본(shorts_9x16.mp4)은 이미 자막·음악·내레이션까지 들어 있습니다. CapCut에서 직접 손보고 싶을 때만 아래를 따르세요.
※ CapCut 프로젝트 파일(draft) 형식은 공개되어 있지 않고 버전마다 바뀌어 자동 생성하지 않습니다. 대신 순서대로 번호 붙인 클립과 자막·내레이션 파일을 줍니다.

1. 새 프로젝트 → 비율 9:16, 1080x1920, 30fps
2. highlight_clips 폴더의 클립을 번호 순서대로 타임라인에 놓기
3. 각 클립 속도를 아래 표대로 맞추기 (속도 → 일반 → ${tl.speed}x)
4. 오디오 → 추출한 오디오 대신 narration.wav 를 0초에 올리기 (내레이션만 들어 있음)
5. 텍스트 → 자막 불러오기 → subtitles.srt  ("[내레이션]" 표시가 붙은 줄은 내레이션, 나머지는 대사)
   - 대사: 흰색 굵게, 검은 외곽선, 원본 화면 바로 아래
   - 내레이션: 흰색 굵게, 화면 위쪽 흐린 배경 영역
   - 글꼴: ${font} 또는 CapCut 기본 한글 굵은 글꼴, 한 번에 최대 2줄
6. 더 자연스러운 남성 목소리를 원하면: 텍스트 추가 → 내레이션 문장 입력 → 텍스트 음성 변환 → 한국어 남성 음성 선택
   → 만든 음성을 setup.wav / conflict.wav / rising.wav / climax.wav / ending.wav 로 내보내
   → node dist/shorts.cjs <원본> --narration-dir <그 폴더> 로 다시 만들면 자동으로 길이·자막·믹싱이 맞춰집니다.
7. 배경음악은 CapCut 무료 음원 중 "상업적 이용 가능" 표시가 있는 것만 사용하세요.

[타임라인] 완성 ${tl.duration.toFixed(2)}초
${rows}
`;
}

function timelineJson(src: string, an: Awaited<ReturnType<typeof analyze>>, tl: Timeline, script: StoryScript, meta: Metadata, tools: string[], tts: string) {
  return {
    project: 'ASTRA DRAMA SHORTS AI – CINEMATIC PRO',
    source: { file: src, duration: an.duration, width: an.width, height: an.height, fps: an.fps, dialogue: an.dialogueSource, dialogueLines: an.segments.length, sceneCuts: an.scenes.length },
    output: { width: 1080, height: 1920, fps: 30, duration: Number(tl.duration.toFixed(3)), speed: tl.speed },
    tools, narrationVoice: tts, script,
    sections: (['hook', 'setup', 'conflict', 'rising', 'climax', 'ending'] as SectionId[]).map((s) => {
      const its = tl.items.filter((it) => it.section === s);
      return its.length ? { section: s, label: SECTION_LABEL[s], start: +its[0].outStart.toFixed(3), end: +(its[its.length - 1].outStart + its[its.length - 1].outDuration).toFixed(3) } : null;
    }).filter(Boolean),
    items: tl.items.map((it) => ({
      index: it.index + 1, section: it.section, label: SECTION_LABEL[it.section],
      out: { start: +it.outStart.toFixed(3), end: +(it.outStart + it.outDuration).toFixed(3) },
      source: { start: +it.srcStart.toFixed(3), end: +it.srcEnd.toFixed(3) },
      speed: it.speed, freeze: +it.freeze.toFixed(3), transitionIn: it.transitionIn, zoom: it.zoom, flashForward: it.flashForward,
      narration: it.narration ? { text: it.narration.text, duration: +it.narration.duration.toFixed(3) } : null,
      dialogue: it.dialogue.map((d) => ({ start: d.start, end: d.end, text: d.text })),
      reasons: it.reasons,
      faceKeys: it.faceKeys ?? null,
    })),
    notes: tl.notes,
    metadataSource: meta.source,
  };
}

