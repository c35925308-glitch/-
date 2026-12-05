// 원클릭 자동 제작 파이프라인
// 영상 분석 → 실제 대사 인식 → 한국어 번역 → 화자 추적 → 하이라이트 선정 → 후킹 → 편집 → 투명 말풍선 → 음성·효과음
// → 썸네일 → 유튜브 자료 → MP4 렌더링 → 결과 저장
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sub, koreanFont } from '../engine/config.ts';
import { analyzeSource } from '../engine/analyze.ts';
import { buildLines, speakerReasons } from '../engine/lines.ts';
import { translateBySegment } from '../engine/translate.ts';
import { buildTimeline } from '../engine/timeline.ts';
import { buildAss, buildSrt, layoutBubbles, type SourceGeo } from '../engine/bubbles.ts';
import { renderVideo, type RenderSource } from '../engine/render.ts';
import { builtinBgm, builtinSfx, defaultBgmFor, planSfx, BUILTIN_LICENSE } from '../engine/audiofx.ts';
import { importVoiceFile, narrationTexts, placeNarration, synthesize, ttsStatus } from '../engine/narration.ts';
import { generateMetadata } from '../engine/metadata.ts';
import { makeThumbnails, pickThumbnailTimes } from '../engine/thumbnail.ts';
import { buildCapcutPack, capcutGuide, CAPCUT_NOTE } from '../engine/capcut.ts';
import { writeZip } from '../engine/zip.ts';
import { calibrateFont } from '../engine/fontmetrics.ts';
import { clipStarts, timelineLength } from '../engine/geom.ts';
import type { Analysis, Line, Metadata, Mode, OutputFile, OutputFormat, Timeline } from '../engine/types.ts';
import { DEFAULT_BUBBLE, MODE_LABELS } from '../engine/types.ts';
import { addLog, getProject, getSetting, getSource, updateProject, updateSource, type ProjectRow, type SourceRow } from './db.ts';

export interface Ctx { progress: (stage: string, percent: number, message: string) => void; signal: AbortSignal; jobId: string }

export function projectDir(id: string, ...p: string[]) { return sub('projects', id, ...p); }

export function loadAnalysis(src: SourceRow): Analysis | null {
  if (!src.analysis || !existsSync(src.analysis)) return null;
  try { return JSON.parse(readFileSync(src.analysis, 'utf8')) as Analysis; } catch { return null; }
}

function chooseMode(project: ProjectRow, analyses: Analysis[]): { mode: Mode; why: string } {
  if (project.options.mode !== 'auto') return { mode: project.options.mode, why: '사용자 선택' };
  if (analyses.length > 1) {
    const modes = new Set(analyses.map((a) => a.mode.mode));
    if (modes.size === 1) return { mode: analyses[0].mode.mode, why: `모든 영상이 ${MODE_LABELS[analyses[0].mode.mode]}` };
    return { mode: 'compilation', why: '서로 다른 종류의 영상 여러 개 → 해외 짜집기' };
  }
  const g = analyses[0].mode;
  return { mode: g.mode, why: g.reasons.join(' / ') };
}

/** 1~5단계: 분석과 편집 계획 (타임라인·메타데이터를 프로젝트에 저장) */
export async function prepareProject(projectId: string, ctx: Ctx): Promise<void> {
  const log = (m: string, level: 'info' | 'warn' = 'info') => addLog(level, m, projectId, ctx.jobId);
  await calibrateFont();
  const project = getProject(projectId)!;
  const sources = project.sourceIds.map((id) => getSource(id)).filter((s): s is SourceRow => !!s);
  if (!sources.length) throw new Error('원본 영상이 없습니다.');
  const opts = project.options;
  const analyses: Record<string, Analysis> = {};

  // 1) 분석 (영상마다 캐시)
  for (let i = 0; i < sources.length; i++) {
    const s = sources[i];
    const base = (i / sources.length) * 45;
    const a = await analyzeSource(s.path, sub('sources', s.id), {
      language: opts.language, hint: `${s.name} ${s.rights.url ?? ''} ${s.rights.note ?? ''}`, signal: ctx.signal,
      progress: (stage, p, m) => ctx.progress(`영상 분석 ${i + 1}/${sources.length}: ${stage}`, base + (p / 100) * (45 / sources.length), m),
    });
    updateSource(s.id, { analysis: join(sub('sources', s.id), 'analysis.json') });
    analyses[s.id] = a;
    for (const n of a.notes) log(`[${s.name}] ${n}`, 'warn');
    log(`[${s.name}] 대사 ${a.segments.length}개 (${a.language ?? '언어 없음'}), 얼굴 추적 ${a.tracks.length}개, 장면 ${a.scenes.length}개, 추천 모드: ${MODE_LABELS[a.mode.mode]} (${Math.round(a.mode.confidence * 100)}%)`);
  }

  // 2) 대사 → 말풍선 줄 + 화자 + 번역
  ctx.progress('한국어 번역', 46, '실제 대사를 한국어로 옮기는 중');
  const lines: Line[] = [];
  for (const s of sources) {
    const a = analyses[s.id];
    const ls = buildLines(s.id, a);
    const reasons = speakerReasons();
    const tr = await translateBySegment(ls, a.language, opts.translate, { ollamaModel: getSetting<string | null>('ollamaModel', null), allowDownload: getSetting('allowModelDownload', true), onProgress: (d, n) => ctx.progress('한국어 번역', 46 + (d / Math.max(1, n)) * 8, `[${s.name}] ${d}/${n} 문장 번역 중`) });
    ls.forEach((l, k) => { l.ko = tr.texts[k] ?? ''; l.translation = tr.source; });
    log(`[${s.name}] 말풍선 ${ls.filter((l) => l.display === 'bubble').length}줄 / 일반 자막 ${ls.filter((l) => l.display === 'subtitle').length}줄, 번역: ${tr.engine}${tr.note ? ` (${tr.note})` : ''}`, tr.source === 'none' && ls.length ? 'warn' : 'info');
    writeFileSync(join(projectDir(projectId), `speaker_reasons_${s.id.slice(0, 8)}.json`), JSON.stringify(reasons));
    lines.push(...ls);
  }

  // 3) 모드 + 타임라인 (하이라이트, 후킹, 속도, 크롭)
  ctx.progress('하이라이트 선정', 55, '영상에 맞는 편집 타임라인을 만드는 중');
  const { mode, why } = chooseMode(project, Object.values(analyses));
  log(`제작 모드: ${MODE_LABELS[mode]} (${why})`);
  const built = buildTimeline(sources.map((s) => ({ sourceId: s.id, analysis: analyses[s.id], lines: lines.filter((l) => l.sourceId === s.id) })),
    { mode, duration: opts.duration, hook: opts.hook, slowmo: true });
  for (const w of built.warnings) log(w, 'warn');
  log(`영상 길이: ${built.durationReason}, 클립 ${built.clips.length}개, 결과 ${timelineLength(built.clips).toFixed(1)}초`);

  // 4) 유튜브 자료 (후킹 제목을 영상 제목으로)
  ctx.progress('유튜브 자료', 57, '제목·설명·해시태그를 만드는 중');
  const used = new Set<string>();
  for (const c of built.clips) for (const l of lines) if (l.sourceId === c.sourceId && l.start < c.out && l.end > c.in) used.add(l.id);
  const meta: Metadata = await generateMetadata({
    mode, language: analyses[sources[0].id].language, lines, usedLineIds: used, duration: timelineLength(built.clips),
    sources: sources.map((s) => ({ name: s.name, rights: s.rights, title: s.rights.note || null })), speakers: new Set(lines.filter((l) => used.has(l.id) && l.speakerTrack !== null).map((l) => `${l.sourceId}:${l.speakerTrack}`)).size,
  }, getSetting<string | null>('ollamaModel', null));

  const tl: Timeline = {
    version: 1, clips: built.clips, lines, bubble: { ...DEFAULT_BUBBLE, ...opts.bubble },
    title: { enabled: opts.titleEnabled, text: meta.hookTitles[0] ?? '', color: '#FFE14D', fontSize: 0, position: 'top', start: 0, duration: 0 },
    narration: { voice: opts.narration, items: [] }, bgm: { kind: 'none', file: null, license: '' }, sfx: [],
    mix: { original: 1, narration: 1, bgm: 0.22, sfx: 0.7 }, targetDuration: built.targetDuration,
  };

  // 5) 소리: 내레이션(선택) · 효과음 · 배경음악
  ctx.progress('음성·효과음', 59, '내레이션과 효과음을 준비하는 중');
  await prepareAudio(projectId, tl, mode, analyses, opts.narration, opts.typecastFile, opts.sfx, opts.bgm === 'none' ? 'none' : opts.bgm, log);
  updateProject(projectId, { timeline: tl, metadata: meta, status: 'working' }, '자동 제작');
}

export async function prepareAudio(projectId: string, tl: Timeline, mode: Mode, analyses: Record<string, Analysis>, voice: Timeline['narration']['voice'], typecastFile: string | null, sfx: boolean, bgm: Timeline['bgm']['kind'] | 'auto', log: (m: string, l?: 'info' | 'warn') => void) {
  const adir = projectDir(projectId, 'audio');
  tl.narration = { voice, items: [] };
  if (voice === 'typecast') {
    if (typecastFile && existsSync(typecastFile)) {
      const r = await importVoiceFile(typecastFile, join(adir, 'narration_typecast.wav'));
      const p = placeNarration([{ text: '(가져온 음성 파일)', file: r.file, duration: r.duration }], tl.clips, tl.lines);
      tl.narration.items = p.placed;
      if (p.skipped.length) log(`가져온 음성(${r.duration.toFixed(1)}초)이 들어갈 대사 없는 빈 구간이 없어 넣지 않았습니다. 편집 화면에서 위치를 정하세요.`, 'warn');
    } else log('Typecast 음성 파일을 선택하지 않아 내레이션을 넣지 않았습니다.', 'warn');
  } else if (voice !== 'none') {
    const st = await ttsStatus();
    if (!st.ok) log(`내레이션을 만들 수 없습니다: ${st.detail}`, 'warn');
    else {
      const made = [];
      for (const [i, text] of narrationTexts(mode).entries()) made.push({ text, ...(await synthesize(text, voice, join(adir, `narration_${i + 1}.wav`), st)) });
      const p = placeNarration(made, tl.clips, tl.lines);
      tl.narration.items = p.placed;
      log(`내레이션 ${p.placed.length}개를 대사 없는 구간에 넣었습니다${p.skipped.length ? ` (자리가 없어 ${p.skipped.length}개 생략)` : ''}.`);
    }
  }
  tl.sfx = [];
  if (sfx) {
    const plan = planSfx(mode, tl.clips, analyses, tl.lines);
    for (const s of plan) tl.sfx.push({ ...s, file: await builtinSfx(s.kind) });
    log(plan.length ? `효과음 ${plan.length}개 (영상의 실제 순간에 맞춤, ${BUILTIN_LICENSE})` : '영상 내용에 어울리는 효과음 자리가 없어 넣지 않았습니다.');
  }
  const kind = bgm === 'auto' ? defaultBgmFor(mode) : bgm;
  if (kind !== 'none' && kind !== 'library') tl.bgm = { kind, file: await builtinBgm(kind), license: BUILTIN_LICENSE };
  else if (kind === 'none') tl.bgm = { kind: 'none', file: null, license: '' };
}

function speechIntervals(tl: Timeline): Array<[number, number]> {
  const st = clipStarts(tl.clips); const out: Array<[number, number]> = [];
  tl.clips.forEach((c, i) => { for (const l of tl.lines) if (l.sourceId === c.sourceId && l.display !== 'hidden' && l.start < c.out && l.end > c.in) out.push([st[i] + (Math.max(l.start, c.in) - c.in) / c.speed, st[i] + (Math.min(l.end, c.out) - c.in) / c.speed]); });
  return out;
}

const FMT_FILE: Record<OutputFormat, OutputFile> = { '9x16': 'shorts_9x16.mp4', '16x9': 'youtube_16x9.mp4', '1x1': 'square_1x1.mp4' };

/** 6~7단계: 렌더링과 결과 파일 (편집 화면에서 "다시 만들기" 도 이 함수를 쓴다) */
export async function renderProject(projectId: string, ctx: Ctx, opts: { startPercent?: number } = {}): Promise<Record<string, string>> {
  const log = (m: string, level: 'info' | 'warn' = 'info') => addLog(level, m, projectId, ctx.jobId);
  await calibrateFont();
  const project = getProject(projectId)!;
  const tl = project.timeline; const meta = project.metadata;
  if (!tl || !tl.clips.length) throw new Error('편집 타임라인이 없습니다. 먼저 자동 제작을 실행하세요.');
  const want = new Set(project.options.outputs);
  const sources: Record<string, SourceRow> = {};
  for (const id of new Set(tl.clips.map((c) => c.sourceId))) { const s = getSource(id); if (!s || !existsSync(s.path)) throw new Error(`원본 영상 파일이 없습니다: ${s?.path ?? id}`); sources[id] = s; }
  const analyses: Record<string, Analysis> = {};
  for (const s of Object.values(sources)) { const a = loadAnalysis(s); if (a) analyses[s.id] = a; }
  const geo: Record<string, SourceGeo> = {};
  const rsrc: Record<string, RenderSource> = {};
  for (const s of Object.values(sources)) {
    geo[s.id] = { width: s.info.width, height: s.info.height, tracks: analyses[s.id]?.tracks ?? [] };
    rsrc[s.id] = { id: s.id, path: s.path, width: s.info.width, height: s.info.height, hasAudio: s.info.hasAudio };
  }
  const work = projectDir(projectId, 'work');
  const outDir = projectDir(projectId, 'output');
  rmSync(outDir, { recursive: true, force: true }); mkdirSync(outDir, { recursive: true });
  const files: Record<string, string> = {};
  const font = koreanFont();
  const total = timelineLength(tl.clips);
  const fmts = (['9x16', '16x9', '1x1'] as OutputFormat[]).filter((f) => want.has(FMT_FILE[f]));
  // 말풍선/자막 자료는 영상이 선택되지 않아도 9:16 기준으로 만든다
  const layoutFmts = fmts.length ? fmts : ['9x16' as OutputFormat];
  const base = opts.startPercent ?? 62;
  const span = 90 - base;
  let firstEvents: ReturnType<typeof layoutBubbles> = [];
  for (const [k, fmt] of layoutFmts.entries()) {
    const events = layoutBubbles({ clips: tl.clips, lines: tl.lines, geo, style: tl.bubble, fmt, title: tl.title });
    if (k === 0) firstEvents = events;
    const assFile = join(work, `subtitles_${fmt}.ass`);
    writeFileSync(assFile, buildAss(events, { fmt, style: tl.bubble, title: tl.title, fontName: font.name, duration: total }));
    if (k === 0 && want.has('subtitles.ass')) { copyFileSync(assFile, join(outDir, 'subtitles.ass')); files['subtitles.ass'] = join(outDir, 'subtitles.ass'); }
    if (!fmts.includes(fmt)) continue;
    const out = join(outDir, FMT_FILE[fmt]);
    const r = await renderVideo({
      fmt, clips: tl.clips, sources: rsrc, assFile, workDir: work, outFile: out, narration: tl.narration.items, bgmFile: tl.bgm.file, sfx: tl.sfx, mix: tl.mix,
      speechIntervals: speechIntervals(tl), encoder: project.options.encoder, signal: ctx.signal,
      onProgress: (p, m) => ctx.progress(`MP4 렌더링 ${FORMAT_LABEL[fmt]}`, base + (k + p / 100) / fmts.length * span, m),
    });
    for (const l of r.log) log(l, l.includes('실패') ? 'warn' : 'info');
    log(`${FMT_FILE[fmt]}: ${r.width}x${r.height}, ${r.fps}fps, ${r.duration.toFixed(1)}초, 인코더 ${r.encoder}${r.retriedOnCpu ? ' (GPU 실패 → CPU 재시도 성공)' : ''}`);
    files[FMT_FILE[fmt]] = out;
  }

  ctx.progress('결과 파일', 91, '자막·데이터·썸네일 저장 중');
  const write = (name: OutputFile, body: string) => { if (!want.has(name)) return; const p = join(outDir, name); writeFileSync(p, body); files[name] = p; };
  write('original_subtitles.srt', buildSrt(tl.clips, tl.lines, 'original'));
  write('korean_subtitles.srt', buildSrt(tl.clips, tl.lines, 'korean'));
  write('speech_bubbles.json', JSON.stringify({ format: layoutFmts[0], style: tl.bubble, events: firstEvents }, null, 1));
  const starts = clipStarts(tl.clips);
  write('speaker_tracking.json', JSON.stringify({
    note: '좌표는 결과 영상(첫 번째 화면 비율) 기준 픽셀, 시간은 결과 영상 기준 초',
    format: layoutFmts[0],
    lines: tl.lines.filter((l) => firstEvents.some((e) => e.lineId === l.id)).map((l) => ({ id: l.id, speaker: l.speakerLabel, track: l.speakerTrack, confidence: l.speakerConfidence, display: l.display, text: l.text, ko: l.ko })),
    bubbles: firstEvents.filter((e) => e.kind === 'bubble').map((e) => ({ lineId: e.lineId, speaker: e.speaker, keyframes: e.keyframes })),
    clips: tl.clips.map((c, i) => ({ ...c, outputStart: starts[i] })),
  }, null, 1));
  write('timeline.json', JSON.stringify({ ...tl, outputDuration: total, clips: tl.clips.map((c, i) => ({ ...c, outputStart: starts[i] })) }, null, 1));
  write('sources.json', JSON.stringify(Object.values(sources).map((s) => ({ name: s.name, file: s.path, duration: s.info.duration, size: `${s.info.width}x${s.info.height}`, hash: s.hash, rights: s.rights, permission: s.rights.status === 'verified' ? '라이선스 확인됨' : s.rights.status === 'user-confirmed' ? '사용자가 사용 권한 보유를 확인함' : '사용 권한 미확인 - 업로드 전에 확인 필요' })), null, 1));
  if (meta) {
    write('youtube_titles.txt', `[최종 추천 제목]\n${meta.recommended}\n\n[쇼츠 제목 5개]\n${meta.shortsTitles.map((t, i) => `${i + 1}. ${t}`).join('\n')}\n\n[후킹 제목 5개]\n${meta.hookTitles.map((t, i) => `${i + 1}. ${t}`).join('\n')}\n`);
    write('description.txt', meta.description);
    write('hashtags.txt', meta.hashtags.join(' '));
    write('search_tags.txt', meta.searchTags.join(', '));
    write('pinned_comments.txt', meta.pinnedComments.map((c, i) => `${i + 1}. ${c}`).join('\n\n'));
  }
  if (want.has('thumbnail.jpg')) {
    ctx.progress('썸네일', 93, '썸네일 후보 3개를 만드는 중');
    const picks = pickThumbnailTimes(tl.clips, analyses);
    const thumbs = await makeThumbnails(picks, Object.fromEntries(Object.values(sources).map((s) => [s.id, { path: s.path, width: s.info.width, height: s.info.height }])), meta?.hookTitles[0] ?? tl.title.text, join(work, 'thumbs'));
    thumbs.forEach((t, i) => { const p = join(outDir, `thumbnail_${i + 1}.jpg`); copyFileSync(t, p); files[`thumbnail_${i + 1}.jpg`] = p; });
    if (thumbs[0]) { copyFileSync(thumbs[0], join(outDir, 'thumbnail.jpg')); files['thumbnail.jpg'] = join(outDir, 'thumbnail.jpg'); }
  }
  write('capcut_guide.txt', capcutGuide({ fmt: layoutFmts[0], clips: tl.clips, events: firstEvents, narration: tl.narration.items, sfx: tl.sfx, bgm: tl.bgm.file }));
  if (want.has('CAPCUT_PACK.zip')) {
    ctx.progress('CapCut 자료', 95, CAPCUT_NOTE.split(':')[0]);
    await buildCapcutPack({ workDir: work, outZip: join(outDir, 'CAPCUT_PACK.zip'), fmt: layoutFmts[0], clips: tl.clips, sources: Object.fromEntries(Object.values(sources).map((s) => [s.id, { path: s.path, name: s.name }])), events: firstEvents, style: tl.bubble, fontName: font.name, files, narration: tl.narration.items, sfx: tl.sfx, bgm: tl.bgm.file },
      (p, m) => ctx.progress('CapCut 자료', 95 + p * 0.03, m));
    files['CAPCUT_PACK.zip'] = join(outDir, 'CAPCUT_PACK.zip');
  }
  if (want.has('ASTRA_PROJECT.zip')) {
    ctx.progress('프로젝트 ZIP', 98, '결과물을 하나로 묶는 중');
    const pj = join(work, 'project.json');
    writeFileSync(pj, JSON.stringify({ app: 'ASTRA GLOBAL SHORTS AI 5.0', project: { id: project.id, name: project.name, options: project.options, createdAt: project.createdAt }, timeline: tl, metadata: meta }, null, 1));
    const entries: Array<[string, string]> = Object.entries(files).filter(([n]) => n !== 'CAPCUT_PACK.zip').map(([n, f]) => [n, f]);
    entries.push(['project.json', pj]);
    writeZip(join(outDir, 'ASTRA_PROJECT.zip'), entries);
    files['ASTRA_PROJECT.zip'] = join(outDir, 'ASTRA_PROJECT.zip');
  }
  updateProject(projectId, { outputs: files, status: 'done', error: null });
  ctx.progress('완료', 100, `결과물 ${Object.keys(files).length}개 저장`);
  log(`완료: ${Object.keys(files).join(', ')}`);
  return files;
}

const FORMAT_LABEL: Record<OutputFormat, string> = { '9x16': '9:16', '16x9': '16:9', '1x1': '1:1' };

export async function runAuto(projectId: string, ctx: Ctx) {
  await prepareProject(projectId, ctx);
  return renderProject(projectId, ctx, { startPercent: 62 });
}
