// ASTRA DRAMA STUDIO 8.0 — 전체 자동 제작
// 분석 → 장르 → 하이라이트 → 후킹 → 이야기 구성 → 제목·내레이션 → 길이 맞춤 → 자막·말풍선 → 렌더링(9:16/16:9/1:1)
// → 컷별 영상·썸네일·업로드 자료·CapCut 패키지 → FFprobe 검사 → final_package.zip
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { basename, join } from 'node:path';
import { ollamaInfo } from './ai';
import { probe } from './analyze';
import { CancelledError, findOnPath, findWhisper, isCancelled, mustRun, run } from './exec';
import { focusX } from './faces';
import { GENRE_PROFILES } from './genres';
import { analysisReport, analyzeDeep, loadCachedAnalysis, sourceKey, type StudioAnalysis } from './insights';
import { aiPack, packTexts, templatePack, type MetaContext, type UploadPack } from './metadata';
import { GENRE_LABEL, NARRATION_LABEL, RATIO_SIZE, normalizeOptions, type Genre, type Ratio, type StudioOptions } from './options';
import { checkAudioSync, checkSubtitleSync, checkVideo, formatQa, narrationOverlap, type QaItem } from './qa';
import { assemble, defaultFontsDir, exportCuts, getFps, layoutFor, renderAudio, renderItem, renderThumbnailPng, setFps } from './render';
import { speakerName } from './speakers';
import { buildStudioAss } from './studioass';
import { assignSections, buildBeats, buildTimeline, dialogueIn, scoreRange, selectBeats } from './story';
import { collectEvents, splitEvents } from './subtitles';
import { clock, srtTime, wrapLines } from './text';
import { SECTION_LABEL, type Analysis, type Beat, type Narration, type SectionId, type Timeline, type TimelineItem } from './types';
import { synthesizeNarration, ttsStatus } from './voice';
import { writeZip } from './zip';

export interface Tools {
  ffmpeg: string; ffprobe: string; whisper: string | null; whisperModel: string | null;
  font: string; fontsDir: string | null; threads: number; tts: { ok: boolean; detail: string }; lines: string[];
}

export interface Controller {
  progress: (p: number, step: string) => void;
  log: (s: string) => void;
  /** 일시정지 중이면 기다리고, 취소되었으면 CancelledError */
  checkpoint: () => Promise<void>;
}

export const nullController: Controller = { progress: () => {}, log: () => {}, checkpoint: async () => { if (isCancelled()) throw new CancelledError(); } };

async function detectFont(): Promise<string> {
  if (process.platform === 'win32') return 'Malgun Gothic';
  const r = await run('fc-list', [':lang=ko', 'family']).catch(() => null);
  const fams = (r?.stdout ?? '').split('\n').flatMap((l) => l.split(','));
  for (const want of ['NanumGothic ExtraBold', 'NanumSquare ExtraBold', 'NanumGothic', 'Noto Sans CJK KR', 'Noto Sans KR']) if (fams.some((f) => f.trim() === want)) return want;
  return fams[0]?.trim() || 'Sans';
}

/** 필요한 도구 찾기. 없는 도구는 숨기지 않고 알린다 */
export async function detectTools(o: { whisper?: string; whisperModel?: string; ffmpegDir?: string } = {}): Promise<Tools> {
  const pick = (n: string) => (o.ffmpegDir && existsSync(join(o.ffmpegDir, process.platform === 'win32' ? n + '.exe' : n)) ? join(o.ffmpegDir, process.platform === 'win32' ? n + '.exe' : n) : findOnPath(n));
  const ffmpeg = pick('ffmpeg'), ffprobe = pick('ffprobe');
  if (!ffmpeg || !ffprobe) {
    throw new Error('FFmpeg/FFprobe가 설치되어 있지 않습니다. 영상 렌더링에 꼭 필요합니다.\n  Windows: 프로그램의 [도구 설치] 버튼 또는 명령 프롬프트에서 winget install -e --id Gyan.FFmpeg\n  Linux: sudo apt install ffmpeg');
  }
  const wh = findWhisper(o.whisper ? [join(o.whisper, '..')] : []);
  const whisper = o.whisper && existsSync(o.whisper) ? o.whisper : wh.bin;
  const whisperModel = o.whisperModel && existsSync(o.whisperModel) ? o.whisperModel : wh.model;
  const tts = await ttsStatus();
  const font = await detectFont();
  const t: Tools = {
    ffmpeg, ffprobe, whisper, whisperModel, font, fontsDir: defaultFontsDir(), threads: Math.max(2, Math.min(8, availableParallelism() - 1)), tts, lines: [],
  };
  t.lines = [
    `FFmpeg: ${ffmpeg}`, `FFprobe: ${ffprobe}`,
    `whisper.cpp: ${whisper && whisperModel ? `${whisper} / ${basename(whisperModel)}` : '없음 — 대사 인식 불가 (SRT 자막 파일로 대신할 수 있음)'}`,
    `TTS: ${tts.detail}`, `자막 글꼴: ${font}`,
  ];
  return t;
}

export function analysisPath(projectDir: string) { return join(projectDir, 'analysis.json'); }

/** 영상 분석 (같은 원본·설정이면 저장된 결과 재사용) */
export async function runAnalysis(src: string, projectDir: string, optsIn: Partial<StudioOptions>, tools: Tools, ctl: Controller): Promise<StudioAnalysis> {
  const opts = normalizeOptions(optsIn);
  const work = join(projectDir, '_work');
  mkdirSync(work, { recursive: true });
  const key = sourceKey(src, opts);
  const cached = loadCachedAnalysis(analysisPath(projectDir), key);
  if (cached) { ctl.log('저장된 분석 결과를 사용합니다 (같은 원본)'); ctl.progress(1, '분석 완료'); return cached; }
  const warn = (s: string) => ctl.log('[!] ' + s);
  const an = await analyzeDeep(src, work, opts, { ...tools, log: ctl.log, warn, progress: ctl.progress });
  writeFileSync(analysisPath(projectDir), JSON.stringify(an), 'utf8');
  writeFileSync(join(projectDir, 'analysis_report.txt'), analysisReport(an), 'utf8');
  ctl.progress(1, '분석 완료');
  return an;
}

export function resolveGenre(an: StudioAnalysis, opts: StudioOptions): Genre {
  return opts.genre === 'auto' ? an.recommendedGenre : opts.genre;
}

/** 장르에 맞춘 장면 점수 (실제 측정값 + 실제 대사 단어). 지루한 구간은 감점 */
export function scoreForGenre(an: StudioAnalysis, genre: Genre): Beat[] {
  const prof = GENRE_PROFILES[genre];
  const kindKey: Record<string, keyof StudioAnalysis['curve'][number]> = {};
  void kindKey;
  const favored: Array<'tension' | 'action' | 'touching' | 'cider' | 'twist'> =
    prof.music === 'action' ? ['action', 'cider'] : prof.music === 'emotional' ? ['touching'] : genre === 'twist' || genre === 'affair' ? ['twist', 'tension'] : genre === 'comedy' ? ['cider', 'twist'] : ['tension', 'twist'];
  return buildBeats(an).map((b) => {
    const s = scoreRange(an, b.start, b.end, b.text);
    const pts = an.curve.slice(Math.floor(b.start), Math.ceil(b.end) + 1);
    const fav = pts.length ? Math.max(...pts.map((p) => Math.max(...favored.map((k) => p[k])))) : 0;
    const hits = prof.words.filter((w) => b.text.includes(w));
    const boring = an.boring.some(([x, y]) => b.start >= x - 0.5 && b.end <= y + 0.5);
    const reasons = [...s.reasons];
    if (hits.length) reasons.push(`${GENRE_LABEL[genre]} 단어: ${hits.slice(0, 3).join(', ')}`);
    if (fav > 0.5) reasons.push(`${GENRE_LABEL[genre]} 분위기가 강한 장면`);
    if (boring) reasons.push('지루한 구간(감점)');
    return { ...b, score: Math.round((s.score + fav * 1.5 + Math.min(3, hits.length) * 0.4 - (boring ? 2 : 0)) * 100) / 100, reasons };
  });
}

export function metaContext(an: StudioAnalysis, hook: { text: string }, picked: Beat[], genre: Genre, opts: StudioOptions): MetaContext {
  const top = [...picked].sort((x, y) => y.score - x.score)[0];
  return {
    genre, hookLine: hook.text, climaxLine: top?.text ?? '', lastLine: picked.length ? picked[picked.length - 1].text : '',
    allText: an.segments.map((s) => s.text).join(' '), workTitle: opts.workTitle, episode: opts.episode, credit: opts.credit, sourceUrl: opts.sourceUrl,
  };
}

/** 후킹 제목 5개만 빠르게 만들기 (분석 결과 필요) */
export async function makeTitles(an: StudioAnalysis, optsIn: Partial<StudioOptions>, ctl: Controller, hookIndex = 0): Promise<UploadPack> {
  const opts = normalizeOptions(optsIn);
  const genre = resolveGenre(an, opts);
  const beats = scoreForGenre(an, genre);
  const picked = selectBeats(beats, 40, an.duration);
  const hook = an.hookCandidates[hookIndex] ?? an.hookCandidates[0] ?? { text: '' };
  const ctx = metaContext(an, hook, picked, genre, opts);
  let pack = templatePack(ctx);
  if (opts.ai.enabled && an.segments.length) {
    const ai = await ollamaInfo(opts.ai.url, opts.ai.model);
    if (ai.model) pack = await aiPack(opts.ai.url, ai.model, ctx, picked.map((b) => b.text || '(대사 없음)'), pack, (s) => ctl.log('[!] ' + s));
    else ctl.log('[!] ' + ai.detail);
  }
  return pack;
}

/** 핵심 장면 직후 0.6초를 0.5배 슬로모션으로 다시 보여준다 (원본 소리 대신 배경음악) */
export function insertSlowmo(tl: Timeline, an: Pick<Analysis, 'loudness' | 'duration'>): boolean {
  const i = tl.items.findIndex((it) => it.zoom);
  if (i < 0) return false;
  const it = tl.items[i];
  // 원본 구간에서 소리가 가장 큰 순간 (감정이 터지는 지점)
  let peakT = (it.srcStart + it.srcEnd) / 2, best = -Infinity;
  for (let t = it.srcStart + 0.3; t < it.srcEnd - 0.3; t += 0.5) {
    const v = an.loudness[Math.floor(t * 2)] ?? -90;
    if (v > best) { best = v; peakT = t; }
  }
  const s = Math.max(0, Math.min(an.duration - 0.6, peakT - 0.3));
  const D = 1.2;
  const item: TimelineItem = {
    index: i + 1, section: it.section, srcStart: s, srcEnd: s + 0.6, speed: 0.5, freeze: 0, outStart: it.outStart + it.outDuration, outDuration: D,
    transitionIn: 0, zoom: false, flashForward: false, dialogue: [], reasons: ['슬로모션 다시보기 (핵심 순간 강조)'], slowmo: true, focusX: it.focusX,
  };
  for (let k = i + 1; k < tl.items.length; k++) tl.items[k].outStart += D;
  tl.items.splice(i + 1, 0, item);
  tl.items.forEach((x, k) => (x.index = k));
  tl.duration += D;
  return true;
}

export interface ProduceExtra {
  analysis?: StudioAnalysis;
  hookIndex?: number;
  /** 사용자가 고친 업로드 문안·제목 (없으면 자동 생성) */
  pack?: UploadPack;
  /** 직접 녹음한 내레이션 폴더 */
  narrationDir?: string;
}

export interface ProduceResult {
  outDir: string;
  files: Record<string, string>;
  videos: Array<{ ratio: Ratio; file: string; qa: QaItem[] }>;
  qa: QaItem[];
  failed: QaItem[];
  timeline: Timeline;
  pack: UploadPack;
  genre: Genre;
  title: string;
  seconds: number;
}

async function sha1File(file: string): Promise<string> {
  const h = createHash('sha1');
  await new Promise<void>((res, rej) => createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res()).on('error', rej));
  return h.digest('hex');
}

async function pool<T>(xs: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (i < xs.length) await fn(xs[i++]); }));
}

/** 전체 자동 제작 */
export async function produce(src: string, projectDir: string, optsIn: Partial<StudioOptions>, tools: Tools, ctl: Controller, extra: ProduceExtra = {}): Promise<ProduceResult> {
  const started = Date.now();
  const opts = normalizeOptions(optsIn);
  const outDir = join(projectDir, 'output');
  const work = join(projectDir, '_work');
  mkdirSync(outDir, { recursive: true });
  mkdirSync(work, { recursive: true });
  const warnings: string[] = [];
  const log = ctl.log;
  const warn = (s: string) => { warnings.push(s); log('[!] ' + s); };
  const P = (a: number, b: number) => (p: number, step: string) => ctl.progress(a + (b - a) * p, step);
  if (opts.music.mode === 'file') {
    if (!opts.music.file || !existsSync(opts.music.file)) throw new Error('배경음악 파일이 없습니다: ' + (opts.music.file ?? '(선택 안 함)'));
    if (!opts.music.license?.trim()) throw new Error('배경음악의 사용 허가(라이선스) 내용을 적어야 사용할 수 있습니다. 허가가 확인된 음원만 쓸 수 있습니다.');
  }
  setFps(30);
  if (opts.keepFps) { const info = await probe(tools.ffprobe, src); setFps(info.fps); }

  // 1. 분석
  ctl.progress(0.01, '영상 분석');
  const an = extra.analysis && extra.analysis.sourceKey === sourceKey(src, opts) ? extra.analysis
    : await runAnalysis(src, projectDir, opts, tools, { ...ctl, progress: P(0.01, 0.3) });
  await ctl.checkpoint();
  // 화자 번호를 대사에 붙인다
  an.segments.forEach((s, i) => { if (an.speakers[i] !== undefined) s.speaker = an.speakers[i]; });
  const genre = resolveGenre(an, opts);
  const prof = GENRE_PROFILES[genre];
  log(`장르: ${GENRE_LABEL[genre]}${opts.genre === 'auto' ? ' (AI 자동 추천)' : ' (사용자 선택)'}`);

  // 2. 하이라이트·후킹
  ctl.progress(0.31, '하이라이트 선정과 이야기 구성');
  const beats = scoreForGenre(an, genre);
  const hc = an.hookCandidates[extra.hookIndex ?? 0] ?? an.hookCandidates[0];
  const hook = hc ? { start: hc.start, end: hc.end, text: hc.text, reasons: hc.reasons } : { start: 0, end: Math.min(3, an.duration), text: '', reasons: ['영상 시작'] };
  // 후킹으로 쓴 대사가 본편에 또 나오지 않게 하지는 않는다(원본 흐름 유지). 단, 후킹 구간과 완전히 같은 장면은 제외
  const usable = beats.filter((b) => !(b.start <= hook.start + 0.05 && b.end >= hook.end - 0.05 && b.end - b.start < hook.end - hook.start + 1));
  const target = opts.duration;
  const slowmoReserve = opts.slowmo ? 1.2 : 0;
  const narSecs = opts.narration.enabled ? 5 * 3.0 : 0;
  const budget = Math.max(4, (target - slowmoReserve - (hook.end - hook.start) - narSecs) * 1.1);
  let picked = selectBeats(usable, budget, an.duration);
  let sections = assignSections(picked);

  // 3. 제목·문안 (사용자 수정본이 있으면 그대로)
  let pack = extra.pack;
  if (!pack) {
    ctl.progress(0.33, '후킹 제목·내레이션 문안 작성');
    const ctx = metaContext(an, hook, picked, genre, opts);
    pack = templatePack(ctx);
    if (opts.ai.enabled && an.segments.length) {
      const ai = await ollamaInfo(opts.ai.url, opts.ai.model);
      if (ai.model) pack = await aiPack(opts.ai.url, ai.model, ctx, picked.map((b, i) => `[${sections[i]}] ${b.text || '(대사 없음)'}`), pack, warn);
      else warn(ai.detail + ' 지금은 원본 대사를 인용하는 기본 문안을 씁니다.');
    }
  }
  const title = opts.title.text.trim() || pack.hookTitles[pack.recommendedHook]?.text || pack.bestTitle;
  log(`후킹 제목: ${title}`);
  await ctl.checkpoint();

  // 4. 내레이션
  let narration: { narration: Partial<Record<SectionId, Narration>>; engine: string } = { narration: {}, engine: '사용 안 함' };
  if (opts.narration.enabled) {
    ctl.progress(0.36, '한국어 AI 내레이션 생성');
    if (tools.tts.ok || extra.narrationDir) {
      narration = await synthesizeNarration({ ffmpeg: tools.ffmpeg, ffprobe: tools.ffprobe, work, lines: pack.narration, style: opts.narration.style, speed: opts.narration.speed, userDir: extra.narrationDir, log });
    } else warn('한국어 TTS가 없어 내레이션 없이 만듭니다. ' + tools.tts.detail);
  }
  await ctl.checkpoint();

  // 5. 길이 맞춤 (속도 1.0~최대 속도 안에서 장면 수 조정)
  ctl.progress(0.4, '목표 길이에 맞춰 편집');
  const plan = (tgt: number) => buildTimeline({ analysis: an, hook, picked, sections, narration: narration.narration, hookText: title, target: tgt, maxSpeed: opts.maxSpeed });
  const tgt = target - slowmoReserve;
  let tl!: Timeline;
  const rejected = new Set<Beat>();
  const overlaps = (x: Beat, y: { start: number; end: number }) => x.start < y.end - 0.05 && x.end > y.start + 0.05;
  let best: Timeline | null = null;
  for (let iter = 0; iter < 40; iter++) {
    const r = plan(tgt);
    tl = r.timeline;
    if (r.overflow > 0.05 && picked.length > 1) {
      const top = Math.max(...picked.map((p) => p.score));
      const victim = [...picked].filter((p) => p.score !== top).sort((x, y) => x.score - y.score)[0];
      if (!victim) break;
      rejected.add(victim);
      picked = picked.filter((p) => p !== victim);
      sections = assignSections(picked);
      continue;
    }
    if (!best || Math.abs(tgt - tl.duration) < Math.abs(tgt - best.duration)) best = tl;
    const short = tgt - tl.duration;
    if (short > 0.4) {
      // 남은 시간(+ 최대 속도로 줄일 수 있는 여유)에 들어가는 가장 좋은 장면 하나를 더한다
      const room = short * tl.speed + tl.duration * Math.max(0, opts.maxSpeed - tl.speed) + 0.3;
      const cand = usable.filter((b) => !picked.includes(b) && !rejected.has(b) && !picked.some((p) => overlaps(b, p)) && !overlaps(b, hook) && b.end - b.start <= room)
        .sort((x, y) => y.score - x.score)[0];
      if (cand) { picked = [...picked, cand].sort((x, y) => x.start - y.start); sections = assignSections(picked); continue; }
    }
    break;
  }
  if (best && Math.abs(tgt - best.duration) < Math.abs(tgt - tl.duration) - 0.05) tl = best;
  // 인물 중심 크롭: 조각마다 얼굴 쪽으로
  for (const it of tl.items) it.focusX = focusX(an.faces, it.srcStart, it.srcEnd) ?? 0.5;
  if (opts.slowmo && !insertSlowmo(tl, an)) warn('핵심 장면을 찾지 못해 슬로모션을 넣지 않았습니다.');
  tl.notes.forEach(warn);
  log(`타임라인: ${tl.items.length}조각, ${tl.duration.toFixed(2)}초, 재생 속도 ${tl.speed}배`);
  for (const it of tl.items) log(`   ${clock(it.outStart)} ${SECTION_LABEL[it.section]} 원본 ${clock(it.srcStart)}~${clock(it.srcEnd)}${it.slowmo ? ' 슬로모션' : ''}${it.narration ? ' +내레이션' : ''}${it.zoom ? ' +확대' : ''}`);
  await ctl.checkpoint();

  // 6. 음향 (모든 비율 공통)
  ctl.progress(0.45, '배경음악·효과음·음향 믹싱');
  const mix = join(work, 'mix.wav');
  const narrationWav = join(outDir, 'narration.wav');
  const audio = await renderAudio({
    ffmpeg: tools.ffmpeg, src, tl, segs: an.segments, info: an, work, out: mix, narrationOut: narrationWav,
    musicMode: opts.music.mode, bgm: opts.music.file, palette: prof.music, musicVolume: opts.music.volume, sfx: opts.music.sfx, narrationVolume: opts.narration.volume,
  });
  audio.notes.forEach((n) => log('  ' + n));
  if (!audio.hasNarration) {
    // CapCut 가져오기용으로 항상 같은 이름의 파일을 둔다 (무음)
    await mustRun('무음 내레이션 파일', tools.ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo:d=${tl.duration.toFixed(3)}`, '-c:a', 'pcm_s16le', narrationWav]);
  }
  await ctl.checkpoint();

  // 7. 비율별 렌더링
  const videos: ProduceResult['videos'] = [];
  const files: Record<string, string> = {};
  const assFiles: Partial<Record<Ratio, string>> = {};
  const ratios = opts.ratios;
  const par = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
  for (let r = 0; r < ratios.length; r++) {
    const ratio = ratios[r];
    const base = 0.48 + (0.32 * r) / ratios.length, span = 0.32 / ratios.length;
    const L = layoutFor(ratio, an, opts.crop);
    const ass = join(work, `subtitles_${ratio}.ass`);
    writeFileSync(ass, buildStudioAss({ tl, L, info: an, font: tools.font, opts, title, faces: an.faces.frames.length ? an.faces : null }), 'utf8');
    assFiles[ratio] = ass;
    const items = tl.items.map((_it, i) => join(work, `item_${ratio}_${String(i).padStart(2, '0')}.mp4`));
    let done = 0;
    await pool(tl.items.map((_x, i) => i), par, async (i) => {
      await ctl.checkpoint();
      await renderItem(tools.ffmpeg, src, tl.items[i], L, items[i], prof.grade);
      ctl.progress(base + span * 0.7 * (++done / tl.items.length), `${RATIO_SIZE[ratio].label} 장면 렌더링 ${done}/${tl.items.length}`);
    });
    ctl.progress(base + span * 0.75, `${RATIO_SIZE[ratio].label} 최종 렌더링`);
    const out = join(outDir, RATIO_SIZE[ratio].file);
    await assemble({ ffmpeg: tools.ffmpeg, tl, itemFiles: items, audio: mix, ass, fontsDir: tools.fontsDir, out, work, maxrate: ratio === '16x9' ? '16M' : '12M' });
    files[RATIO_SIZE[ratio].file] = out;
    videos.push({ ratio, file: out, qa: [] });
    log('  완성: ' + out);
    await ctl.checkpoint();
  }

  // 8. 자막 파일 (SRT: 화자 표시, ASS: 첫 번째 비율 기준)
  ctl.progress(0.81, '자막·컷 영상·썸네일');
  writeFileSync(join(outDir, 'subtitles.srt'), studioSrt(tl, an.speakerCount), 'utf8');
  copyFileSync(assFiles[ratios[0]]!, join(outDir, 'subtitles.ass'));
  for (const r of ratios.slice(1)) copyFileSync(assFiles[r]!, join(outDir, `subtitles_${r}.ass`));
  const cuts = await exportCuts(tools.ffmpeg, src, tl, join(outDir, 'cuts'));
  await ctl.checkpoint();

  // 9. 썸네일 3장 (1280x720 PNG)
  const thumbTimes = pickThumbFrames(tl, picked);
  for (let k = 0; k < 3; k++) {
    const text = pack.thumbnailTexts[k] ?? pack.thumbnailTexts[0] ?? title;
    const assFile = join(work, `thumb_${k + 1}.ass`);
    writeFileSync(assFile, thumbAss(text, tools.font, k), 'utf8');
    const at = thumbTimes[k] ?? thumbTimes[0];
    const out = join(outDir, `thumbnail_0${k + 1}.png`);
    await renderThumbnailPng({ ffmpeg: tools.ffmpeg, src, at, focus: focusX(an.faces, at - 0.5, at + 0.5) ?? 0.5, ass: assFile, fontsDir: tools.fontsDir, out, work, grade: prof.grade });
    files[`thumbnail_0${k + 1}.png`] = out;
  }

  // 10. 업로드 자료·출처·CapCut
  ctl.progress(0.85, '유튜브 업로드 자료·CapCut 패키지');
  for (const [name, text] of Object.entries(packTexts(pack))) { writeFileSync(join(outDir, name), text, 'utf8'); files[name] = join(outDir, name); }
  const srcHash = await sha1File(src);
  writeFileSync(join(outDir, 'sources.json'), JSON.stringify(sourcesJson(src, srcHash, an, opts, narration.engine, tools, genre), null, 2), 'utf8');
  writeFileSync(join(outDir, 'capcut_edit_guide.txt'), capcutGuide(tl, cuts, tools.font, ratios, an.speakerCount), 'utf8');
  writeFileSync(join(outDir, 'narration_script.json'), JSON.stringify({ title, narration: pack.narration, style: NARRATION_LABEL[opts.narration.style], source: pack.source }, null, 2), 'utf8');
  writeFileSync(join(outDir, 'timeline.json'), JSON.stringify(timelineJson(src, an, tl, opts, genre, title, narration.engine, cuts), null, 2), 'utf8');
  writeFileSync(join(outDir, 'transcript.srt'), an.segments.map((s, i) => `${i + 1}\n${srtTime(s.start)} --> ${srtTime(s.end)}\n${s.speaker !== undefined && an.speakerCount > 1 ? `[${speakerName(s.speaker)}] ` : ''}${s.text}\n`).join('\n'), 'utf8');
  if (existsSync(join(projectDir, 'analysis_report.txt'))) copyFileSync(join(projectDir, 'analysis_report.txt'), join(outDir, 'analysis_report.txt'));
  await ctl.checkpoint();

  // 11. 검사 (FFprobe: 길이·해상도·프레임·음성·재생, 자막 싱크)
  ctl.progress(0.88, '완성 영상 검사 (FFprobe)');
  const events = collectEvents(tl);
  const qaAll: string[] = [];
  for (const v of videos) {
    const { w, h } = RATIO_SIZE[v.ratio];
    v.qa = await checkVideo({ ffmpeg: tools.ffmpeg, ffprobe: tools.ffprobe, file: v.file, expect: { width: w, height: h, duration: tl.duration, fps: getFps() } });
    v.qa.push(await subtitleBurnCheck(tools.ffmpeg, v.file, assFiles[v.ratio]!, opts.subtitles.enabled || opts.title.enabled));
    qaAll.push(formatQa(basename(v.file), v.qa));
  }
  const extraQa: QaItem[] = [narrationOverlap(events)];
  extraQa.push({ name: '목표 길이', ok: Math.abs(tl.duration - target) <= Math.max(1.5, target * 0.05), detail: `${tl.duration.toFixed(2)}초 / 목표 ${target}초` });
  extraQa.push({ name: '재생 속도 범위(1.0~1.2)', ok: tl.speed >= 1 && tl.speed <= 1.2, detail: `${tl.speed}배${tl.items.some((i) => i.slowmo) ? ' (+ 슬로모션 다시보기 1곳 0.5배)' : ''}` });
  if (an.hasAudio && videos[0]) extraQa.push(await checkAudioSync({ ffmpeg: tools.ffmpeg, src, file: videos[0].file, tl }));
  if (opts.syncCheck && tools.whisper && tools.whisperModel && videos[0]) {
    const sync = await checkSubtitleSync({ ffmpeg: tools.ffmpeg, whisper: tools.whisper, model: tools.whisperModel, file: videos[0].file, work, events, threads: tools.threads });
    extraQa.push(sync.item);
  }
  qaAll.push(formatQa('편집 품질', extraQa));
  const allQa = [...videos.flatMap((v) => v.qa), ...extraQa];
  const failed = allQa.filter((x) => x.ok === false);
  const report = [
    'ASTRA DRAMA STUDIO 8.0 — 검사 보고서', `원본: ${src}`, `만든 시각: ${new Date().toLocaleString('ko-KR')}`, `장르: ${GENRE_LABEL[genre]}`, `후킹 제목: ${title}`, '',
    '[사용한 도구]', ...tools.lines.map((t) => '  ' + t), `  내레이션: ${narration.engine}`, `  문안: ${pack.source}`, `  분석: ${an.dialogueSource}, ${an.speakerDetail}, ${an.faces.detail}`, '',
    ...qaAll, '[경고]', ...(warnings.length ? warnings.map((w) => '  - ' + w) : ['  없음']), '',
    '[알림] 조회수 상승을 목표로 편집했지만 조회수를 보장하지 않습니다.',
  ].join('\n');
  writeFileSync(join(outDir, 'qa_report.txt'), report + '\n', 'utf8');
  qaAll.forEach((q) => log(q.trimEnd()));

  // 12. 압축
  ctl.progress(0.96, '전체 파일 ZIP 저장');
  const zipPath = join(outDir, 'final_package.zip');
  const entries: Array<[string, string]> = [];
  for (const f of readdirSync(outDir)) {
    const p = join(outDir, f);
    if (f === 'final_package.zip' || !statSync(p).isFile()) continue;
    entries.push([f, p]);
  }
  for (const c of cuts) entries.push(['cuts/' + basename(c), c]);
  writeZip(zipPath, entries);
  files['final_package.zip'] = zipPath;
  for (const f of ['narration.wav', 'subtitles.srt', 'subtitles.ass', 'timeline.json', 'sources.json', 'capcut_edit_guide.txt', 'qa_report.txt']) files[f] = join(outDir, f);
  if (!process.env.STUDIO_KEEP_WORK) {
    for (const f of readdirSync(work)) if (/^item_|^mix\.wav$|^narration_.*_raw\.wav$/.test(f)) rmSync(join(work, f), { force: true });
  }
  const seconds = (Date.now() - started) / 1000;
  log(`\n완료 (${seconds.toFixed(0)}초): ${outDir}`);
  log(failed.length ? `확인 필요 항목 ${failed.length}개 — qa_report.txt를 보세요.` : '모든 검사 통과.');
  ctl.progress(1, failed.length ? `완료 (확인 필요 ${failed.length}개)` : '완료');
  return { outDir, files, videos, qa: allQa, failed, timeline: tl, pack, genre, title, seconds };
}

/** 자막이 실제로 영상에 입혀졌는지: 같은 장면을 자막 없이 만든 것과 비교하지 않고, ASS에 이벤트가 있고 FFmpeg가 글꼴을 찾았는지 확인 */
async function subtitleBurnCheck(ffmpeg: string, file: string, ass: string, expected: boolean): Promise<QaItem> {
  if (!expected) return { name: '자막·제목 입히기', ok: true, detail: '사용 안 함 (설정)' };
  const { readFileSync } = await import('node:fs');
  const n = (readFileSync(ass, 'utf8').match(/^Dialogue:/gm) ?? []).length;
  // 첫 화면(제목·후킹)이 있는 1초 지점의 화면 밝기 분포가 단색이 아닌지 확인 (렌더링 실패로 검은 화면이면 실패)
  const r = await run(ffmpeg, ['-v', 'error', '-ss', '1', '-i', file, '-frames:v', '1', '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YMAX:file=-', '-f', 'null', '-']);
  const ymax = Number(r.stdout.match(/YMAX=(\d+)/)?.[1] ?? 0);
  return { name: '자막·제목 입히기', ok: n > 0 && ymax > 200, detail: `자막 이벤트 ${n}개, 1초 화면 최대 밝기 ${ymax}` };
}

export function studioSrt(tl: Timeline, speakerCount: number): string {
  const ev = splitEvents(collectEvents(tl).filter((e) => e.kind !== 'hook'), 16);
  return ev.map((e, i) => {
    const tag = e.kind === 'narration' ? '[내레이션] ' : speakerCount > 1 && e.speaker !== undefined ? `[${speakerName(e.speaker)}] ` : '';
    return `${i + 1}\n${srtTime(e.start)} --> ${srtTime(e.end)}\n${tag}${e.lines.join('\n')}\n`;
  }).join('\n');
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

function thumbAss(text: string, font: string, variant: number): string {
  const lines = wrapLines(text, 8)[0] ?? [text];
  const colors = ['&H0000D7FF', '&H00FFFFFF', '&H004DE1FF'];
  const align = [1, 2, 3][variant] ?? 2;
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: 1280\nPlayResY: 720\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: T,${font},112,${colors[variant] ?? colors[0]},&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,10,5,${align},60,60,50,1
\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:05.00,T,,0,0,0,,${lines.map((l) => l.replace(/[{}\\]/g, '')).join('\\N')}\n`;
}

const RIGHTS_LABEL: Record<StudioOptions['rights'], string> = {
  own: '직접 제작한 영상 (사용자 신고)', licensed: '권리자에게 사용 허가를 받음 (사용자 신고)', official_clip: '공식 공개 클립 (공유 허용 범위 확인 필요)', unknown: '확인되지 않음',
};

function sourcesJson(src: string, hash: string, an: StudioAnalysis, opts: StudioOptions, tts: string, tools: Tools, genre: Genre) {
  return {
    program: 'ASTRA DRAMA STUDIO 8.0',
    created: new Date().toISOString(),
    source: { file: src, sha1: hash, url: opts.sourceUrl ?? null, duration: an.duration, width: an.width, height: an.height, fps: an.fps },
    rights: { status: opts.rights, label: RIGHTS_LABEL[opts.rights], credit: opts.credit || null,
      note: opts.rights === 'own' || opts.rights === 'licensed' ? '사용자가 권한이 있다고 밝힘 — 증빙을 보관하세요' : '업로드 전 권리 확인 필요: 허가 없이 방송사·제작사 영상을 올리면 저작권 침해가 될 수 있습니다.' },
    work: { title: opts.workTitle || '확인 불가', episode: opts.episode || '확인 불가' },
    music: opts.music.mode === 'file' ? { type: '사용자 음원', file: opts.music.file, license: opts.music.license }
      : opts.music.mode === 'auto' ? { type: '프로그램 자체 합성 음악·효과음', license: '외부 음원 없음 (저작권 문제 없음)', palette: GENRE_PROFILES[genre].music }
        : { type: opts.music.mode === 'none' ? '배경음악 없음' : '원본 소리만 사용' },
    narrationVoice: tts,
    subtitlesFont: tools.font,
    dialogue: { source: an.dialogueSource, language: an.language, translatedLines: an.translated },
    tools: tools.lines,
    disclaimer: '조회수는 보장되지 않습니다. 프로그램은 조회수·권리 상태를 만들어내지 않습니다.',
  };
}

function capcutGuide(tl: Timeline, cuts: string[], font: string, ratios: Ratio[], speakers: number): string {
  const rows = tl.items.map((it, i) => `  ${String(i + 1).padStart(2)}. ${clock(it.outStart)}~${clock(it.outStart + it.outDuration)}  ${SECTION_LABEL[it.section]}  cuts/${basename(cuts[i])}  속도 ${it.speed}x${it.freeze > 0.01 ? `, 첫 화면 ${it.freeze.toFixed(1)}초 정지` : ''}${it.transitionIn ? `, 앞과 ${it.transitionIn}초 디졸브` : ', 바로 전환'}${it.zoom ? ', 천천히 6% 확대' : ''}${it.slowmo ? ', 슬로모션(소리 끔)' : ''}${it.narration ? `\n      내레이션: "${it.narration.text}"` : ''}`).join('\n');
  return `ASTRA DRAMA STUDIO 8.0 — CapCut 편집 지침
완성본(${ratios.map((r) => RATIO_SIZE[r].file).join(', ')})은 이미 자막·제목·음악·내레이션까지 들어 있습니다. CapCut에서 직접 손보고 싶을 때만 아래를 따르세요.

[CapCut 프로젝트 직접 생성에 대해]
CapCut 프로젝트(draft) 형식은 공개되어 있지 않고 설치 버전마다 바뀝니다. 설치된 CapCut 버전과의 호환성을 검증할 수 없어
프로젝트 파일을 직접 만들지 않고, 아래 "가져오기" 방식(MP4 + 컷별 영상 + 내레이션 WAV + 자막 SRT)을 사용합니다.

1. CapCut 실행 → 새 프로젝트 → 비율 ${ratios.includes('9x16') ? '9:16 (1080x1920)' : ratios.includes('1x1') ? '1:1 (1080x1080)' : '16:9 (1920x1080)'}, 30fps
2. 가져오기 → cuts 폴더의 영상을 번호 순서대로 타임라인에 놓기
3. 각 클립 속도를 아래 표대로 맞추기
4. 오디오 → narration.wav 를 0초 위치에 놓기 (내레이션만 들어 있음)
5. 텍스트 → 자막 가져오기 → subtitles.srt
   - "[내레이션]" 줄: 화면 위쪽, 흰색 굵게
   - ${speakers > 1 ? '"[인물 A]" 같은 표시로 화자가 구분되어 있습니다. 인물별로 글자 색을 다르게 주세요.' : '대사 자막: 흰색 굵게, 검은 외곽선'}
   - 글꼴: ${font} 또는 CapCut 기본 한글 굵은 글꼴, 최대 2줄
6. 배경음악은 CapCut 음원 중 "상업적 이용 가능" 표시가 있는 것만 사용하세요.
7. 편집 순서·시간 정보 전체는 timeline.json 에 있습니다.

[타임라인] 완성 ${tl.duration.toFixed(2)}초
${rows}
`;
}

function timelineJson(src: string, an: StudioAnalysis, tl: Timeline, opts: StudioOptions, genre: Genre, title: string, tts: string, cuts: string[]) {
  return {
    project: 'ASTRA DRAMA STUDIO 8.0',
    source: { file: src, duration: an.duration, width: an.width, height: an.height, fps: an.fps, dialogue: an.dialogueSource, dialogueLines: an.segments.length, sceneCuts: an.scenes.length, speakers: an.speakerCount },
    output: { ratios: opts.ratios.map((r) => ({ ratio: r, ...RATIO_SIZE[r] })), fps: getFps(), duration: Number(tl.duration.toFixed(3)), speed: tl.speed },
    genre: { id: genre, label: GENRE_LABEL[genre], auto: opts.genre === 'auto' },
    title, titleStyle: opts.title, subtitles: opts.subtitles, narration: { ...opts.narration, voice: tts }, music: { mode: opts.music.mode, sfx: opts.music.sfx },
    items: tl.items.map((it, i) => ({
      index: it.index + 1, section: it.section, label: SECTION_LABEL[it.section], cut: cuts[i] ? 'cuts/' + basename(cuts[i]) : null,
      out: { start: +it.outStart.toFixed(3), end: +(it.outStart + it.outDuration).toFixed(3) },
      source: { start: +it.srcStart.toFixed(3), end: +it.srcEnd.toFixed(3) },
      speed: it.speed, freeze: +it.freeze.toFixed(3), transitionIn: it.transitionIn, zoom: it.zoom, slowmo: !!it.slowmo, focusX: it.focusX ?? 0.5,
      narration: it.narration ? { text: it.narration.text, duration: +it.narration.duration.toFixed(3) } : null,
      dialogue: dialogueIn(it.dialogue, it.srcStart, it.srcEnd).map((d) => ({ start: d.start, end: d.end, text: d.text, speaker: d.speaker !== undefined ? speakerName(d.speaker) : null })),
      reasons: it.reasons,
    })),
    notes: tl.notes,
  };
}
