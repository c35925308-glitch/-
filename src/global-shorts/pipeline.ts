// 원클릭 자동 제작: 영상 분석 → 내용 분석 → 편집 계획 → 번역 → 업로드 자료 → 말풍선 → 렌더링 → 검수·수정 → MP4
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { BubbleCue, ContentAnalysis, EditPlan, Progress, QaIssue, QaReport, ShortsSettings, SourceAnalysis, YoutubePackage } from './types';
import { DEFAULT_SETTINGS, MOOD_KO } from './types';
import { audioStatFromWav, extractSpeechWav, probe } from './media';
import { analyzeVideo, FaceDetector, facesAt } from './vision';
import { groupUtterances, transcribe } from './transcribe';
import { assignSpeakers, splitBySpeaker } from './speaker';
import { connectLlm, type Llm } from './llm';
import { translateUtterances } from './translate';
import { analyzeContent } from './analyze';
import { adaptiveZoom, buildPlan, cropFor } from './planner';
import { layoutCues, makeTransform } from './bubbles';
import { assTime, buildAss, buildSrt, escapeAss, fitTitle } from './ass';
import { concatClips, renderClips, renderFinal, renderThumbnail } from './render';
import { cueCheckTimes, observeOutput, verifyAndFix } from './verify';
import { buildYoutubePackage } from './metadata';
import { resolveTools, type ShortsTools } from './tools';

export interface ShortsResult {
  video: string;
  outDir: string;
  plan: EditPlan;
  content: ContentAnalysis;
  sources: SourceAnalysis[];
  cues: BubbleCue[];
  qa: QaReport;
  youtube: YoutubePackage;
  timings: Record<string, number>;
}

export interface RunOptions {
  inputs: string[];
  outDir: string;
  settings?: Partial<ShortsSettings>;
  tools?: ShortsTools;
  onProgress?: Progress;
  signal?: AbortSignal;
  /** 원본 출처 표기 (설명글에 들어감) */
  sourceNote?: string;
  /** 검수 단계에서 완성 영상을 다시 인식/검출 (기본 켬) */
  deepQa?: boolean;
  keepWork?: boolean;
}

export async function analyzeSource(t: ShortsTools, path: string, index: number, workDir: string, detector: FaceDetector | null, onP: (p: number, d?: string) => void, signal?: AbortSignal): Promise<SourceAnalysis> {
  const warnings: string[] = [];
  const pr = await probe(t, path);
  onP(0.02, `${basename(path)}: ${pr.width}x${pr.height}, ${pr.duration.toFixed(1)}초`);
  let utterances: SourceAnalysis['utterances'] = [];
  let audio = { hop: 0.05, db: [] as number[] };
  if (pr.hasAudio) {
    const wav = join(workDir, `src${index}_speech.wav`);
    await extractSpeechWav(t, path, wav, signal);
    audio = audioStatFromWav(wav);
    onP(0.08, '실제 대사 인식 중 (whisper.cpp)');
    const { words, lang } = await transcribe(t, wav, join(workDir, `src${index}_whisper`), { signal });
    const g = groupUtterances(words, lang, index, audio);
    utterances = g.utterances;
    if (g.dropped.length) warnings.push(`실제 대사가 아닌 인식 결과 ${g.dropped.length}개 제외 (${[...new Set(g.dropped.map((d) => d.reason.split(' ')[0]))].join(', ')})`);
  } else warnings.push('소리가 없는 영상입니다');
  onP(0.35, '인물·얼굴·장면 분석 중');
  const v = await analyzeVideo(t, pr, { signal, detector, onProgress: (p) => onP(0.35 + p * 0.6) });
  if (!v.faceModel) warnings.push('얼굴 검출 모델이 없어 말풍선 대신 일반 자막을 사용합니다');
  utterances = splitBySpeaker(utterances, v.tracks);
  assignSpeakers(utterances, v.tracks, { audio });
  const talk = utterances.reduce((a, u) => a + (u.end - u.start), 0);
  const words = utterances.reduce((a, u) => a + u.words.length, 0);
  return { index, probe: pr, utterances, tracks: v.tracks, frames: v.frames, sceneCuts: v.sceneCuts, audio, speechRatio: talk / pr.duration, wordsPerSecond: talk ? words / talk : 0, warnings };
}

export async function makeShorts(o: RunOptions): Promise<ShortsResult> {
  const t = o.tools ?? resolveTools();
  const s: ShortsSettings = { ...DEFAULT_SETTINGS, ...o.settings };
  const P: Progress = o.onProgress ?? (() => {});
  const timings: Record<string, number> = {};
  let t0 = Date.now();
  const lap = (k: string) => { const n = Date.now(); timings[k] = Math.round((n - t0) / 100) / 10; t0 = n; };
  if (!o.inputs.length) throw new Error('영상을 하나 이상 넣어 주세요');
  mkdirSync(o.outDir, { recursive: true });
  const work = join(o.outDir, 'work');
  mkdirSync(work, { recursive: true });

  // 1) 영상 분석 (입력마다)
  const detector = t.faceModel ? await FaceDetector.create(t.faceModel, Math.max(1, t.threads - 1)) : null;
  const sources: SourceAnalysis[] = [];
  for (let i = 0; i < o.inputs.length; i++) {
    const base = i / o.inputs.length; const span = 1 / o.inputs.length;
    sources.push(await analyzeSource(t, o.inputs[i], i, work, detector, (p, d) => P('영상 분석', Math.round((base + p * span) * 40), d), o.signal));
  }
  lap('analyze');

  // 2) 내용 분석 (원문 대사 기준)
  const llm: Llm | null = await connectLlm(t);
  const all = sources.flatMap((x) => x.utterances);
  P('내용 분석', 42, llm ? `Ollama ${llm.model} — 분위기·핵심 장면·반전 찾는 중` : 'Ollama 없음 — 신호 기반 분석');
  const content = await analyzeContent(llm, sources, { signal: o.signal });
  lap('content');

  // 3) 편집 계획 → 영상에 실제로 들어가는 대사만 번역 (시간 절약)
  const plan = buildPlan(sources, content, s);
  if (!plan.clips.length) throw new Error('편집할 장면을 찾지 못했습니다');
  P('편집 계획', 48, `${MOOD_KO[content.mood]} · ${plan.duration.toFixed(1)}초 · ${plan.style.speed}배속 · 조각 ${plan.clips.length}개`);
  const used = all.filter((u) => plan.clips.some((c) => c.source === u.source && u.start < c.end && u.end > c.start));
  P('번역', 50, `영상에 들어가는 대사 ${used.length}문장`);
  const tr = s.translate ? await translateUtterances(llm, used, { summary: content.summary, signal: o.signal, onProgress: (p) => P('번역', 50 + Math.round(p * 8)) })
    : { translated: 0, failed: 0, method: 'off' };
  if (!s.translate) for (const u of used) { u.ko = u.text; u.translationOk = true; }
  const hookClip0 = plan.clips[0]?.role === 'hook' ? plan.clips[0] : null;
  const hookUtt = hookClip0 ? used.find((u) => u.source === hookClip0.source && u.start >= hookClip0.start - 0.05 && u.end <= hookClip0.end + 0.05) : undefined;
  if (hookUtt?.ko && hookUtt.translationOk) plan.hookTitle = hookUtt.ko;
  lap('translate');
  const yt = await buildYoutubePackage(llm, content, plan, sources, { sourceNote: o.sourceNote, signal: o.signal });
  lap('plan+metadata');
  const hookClip = plan.clips[0]?.role === 'hook' ? plan.clips[0] : null;
  const hookDur = Math.min(3, hookClip ? hookClip.outEnd : 2.5);
  const hookTitle = s.hookTitleOverlay ? yt.hookTitles[0] : undefined;
  const reserve = hookTitle ? { until: hookDur, box: { x: 40, y: 120, w: s.width - 80, h: 260 } } : undefined;

  // 4) 말풍선 배치 + 렌더링
  const { cues, skipped } = layoutCues(plan, sources, s, { reserve });
  P('렌더링', 62, `말풍선 ${cues.filter((c) => c.kind === 'bubble').length}개, 일반 자막 ${cues.filter((c) => c.kind === 'subtitle').length}개`);
  const files = await renderClips(t, plan, sources, s, work, (p) => P('렌더링', 62 + Math.round(p * 18)), o.signal);
  const joined = join(work, 'joined.mp4');
  await concatClips(t, files, joined, work, o.signal);
  const assFile = join(o.outDir, 'subtitles_ko.ass');
  const final = join(o.outDir, 'shorts_final.mp4');
  const assOpts = { width: s.width, height: s.height, fontName: t.fontName, bubbleOpacity: s.bubbleOpacity, hookTitle, hookDuration: hookDur };
  writeFileSync(assFile, buildAss(cues, assOpts));
  await renderFinal(t, joined, assFile, final, s, o.signal);
  lap('render');

  // 5) 검수: 완성 영상을 다시 듣고 보며 확인 → 고칠 것이 있으면 자막만 다시 입혀 렌더링 (최대 2번)
  const issues: QaIssue[] = skipped.map((x) => ({ level: 'warn' as const, code: 'clip-boundary', message: x.reason, utteranceId: x.id }));
  if (tr.failed) issues.push({ level: llm ? 'warn' : 'error', code: 'translation', message: llm ? `번역 실패 ${tr.failed}문장 — 원문으로 표시` : 'Ollama가 실행되지 않아 번역하지 못했습니다 (원문 자막)' });
  for (const x of sources) for (const w of x.warnings) issues.push({ level: 'info', code: 'source', message: `영상 ${x.index + 1}: ${w}` });
  let checks: Record<string, number | string | boolean> = {};
  let iterations = 0;
  const lang = all.find((u) => u.lang)?.lang ?? 'auto';
  for (let it = 0; it < 3; it++) {
    iterations++;
    P('검수', 82 + it * 5, it ? `수정 후 다시 확인 (${it}회)` : '완성 영상의 대사·말풍선 위치·타이밍 확인');
    const obs = o.deepQa === false ? null : await observeOutput(t, final, joined, cueCheckTimes(cues), work, lang, detector, o.signal);
    const v = verifyAndFix(cues, plan, sources, s, obs);
    checks = v.checks;
    // 같은 문제를 반복해서 쌓지 않도록, 마지막 확인 결과 + 고친 내역만 남긴다
    for (const i of v.issues) if (i.fixed || it === 2 || !v.changed) issues.push(i);
    if (!v.changed) break;
    writeFileSync(assFile, buildAss(cues, assOpts));
    await renderFinal(t, joined, assFile, final, s, o.signal);
  }
  lap('qa');
  const qa: QaReport = { ok: !issues.some((i) => i.level === 'error' && !i.fixed), issues: dedupe(issues), checks, iterations };

  // 6) 썸네일 후보 3장
  P('업로드 자료', 96, '썸네일 만드는 중');
  const thumbs = await makeThumbnails(t, plan, content, sources, s, yt.thumbnailTexts, o.outDir);
  const youtube: YoutubePackage = { titles: yt.titles, hookTitles: yt.hookTitles, recommendedTitle: yt.recommendedTitle, description: yt.description, hashtags: yt.hashtags, tags: yt.tags, pinnedComments: yt.pinnedComments, thumbnails: thumbs, method: yt.method };
  lap('thumbnails');

  // 7) 결과 저장
  writeFileSync(join(o.outDir, 'subtitles_ko.srt'), buildSrt(cues));
  writeFileSync(join(o.outDir, 'youtube.json'), JSON.stringify(youtube, null, 2));
  writeFileSync(join(o.outDir, 'youtube.txt'), youtubeText(youtube));
  writeFileSync(join(o.outDir, 'analysis.json'), JSON.stringify(analysisJson(sources, content, plan, cues, tr), null, 2));
  writeFileSync(join(o.outDir, 'qa.json'), JSON.stringify(qa, null, 2));
  writeFileSync(join(o.outDir, 'report.md'), reportMd(sources, content, plan, cues, qa, youtube, timings));
  if (!o.keepWork) {
    // CapCut 내보내기용 조각은 남기고 나머지 임시 파일 정리
    mkdirSync(join(o.outDir, 'clips'), { recursive: true });
    files.forEach((f, i) => copyFileSync(f, join(o.outDir, 'clips', `clip_${String(i + 1).padStart(2, '0')}.mp4`)));
    rmSync(work, { recursive: true, force: true });
  }
  P('완료', 100, final);
  return { video: final, outDir: o.outDir, plan, content, sources, cues, qa, youtube, timings };
}

function dedupe(issues: QaIssue[]): QaIssue[] {
  const seen = new Set<string>();
  return issues.filter((i) => { const k = i.code + '|' + i.message; if (seen.has(k)) return false; seen.add(k); return true; });
}

async function makeThumbnails(t: ShortsTools, plan: EditPlan, content: ContentAnalysis, sources: SourceAnalysis[], s: ShortsSettings, texts: string[], outDir: string): Promise<YoutubePackage['thumbnails']> {
  // 후보: 점수 높은 순간 중 얼굴이 보이는 시각 (서로 3초 이상 떨어지게)
  const cands: Array<{ source: number; time: number; score: number; reason: string; clip: EditPlan['clips'][number] }> = [];
  for (const clip of plan.clips) {
    for (const m of content.moments) if (m.source === clip.source && m.start < clip.end && m.end > clip.start) {
      const time = Math.min(clip.end - 0.1, Math.max(clip.start + 0.1, (Math.max(m.start, clip.start) + Math.min(m.end, clip.end)) / 2));
      const faces = facesAt(sources[clip.source].tracks, time).length;
      cands.push({ source: clip.source, time, score: m.score + (faces ? 0.3 : 0) + (clip.role === 'payoff' || clip.role === 'hook' ? 0.2 : 0), reason: m.reason, clip });
    }
    const mid = (clip.start + clip.end) / 2;
    cands.push({ source: clip.source, time: mid, score: 0.1 + (facesAt(sources[clip.source].tracks, mid).length ? 0.3 : 0), reason: '편집 장면', clip });
  }
  cands.sort((a, b) => b.score - a.score);
  const picked: typeof cands = [];
  for (const c of cands) { if (picked.length >= 3) break; if (picked.every((p) => p.source !== c.source || Math.abs(p.time - c.time) >= 3)) picked.push(c); }
  const out: YoutubePackage['thumbnails'] = [];
  for (const [i, c] of picked.entries()) {
    const src = sources[c.source];
    const tf = makeTransform(c.clip, src, s.width, s.height);
    const k = tf.keyAt(c.time);
    // 전체 화면 장면은 가운데(사람 사이 빈 곳)가 아니라 보이는 얼굴을 중심으로 자른다
    const fv = facesAt(src.tracks, c.time).sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)[0];
    const crop = c.clip.layout === 'crop' ? { x: k.x, y: k.y, w: k.w, h: k.h } : fv ? cropFor(src.probe.width, src.probe.height, s.width / s.height, adaptiveZoom(src.probe.width, src.probe.height, s.width / s.height, fv.box.h), fv.box) : null;
    const text = texts[i] ?? texts[0] ?? '';
    const tt = fitTitle(text, s.width, 128, 3);
    // 글자가 얼굴을 가리지 않게: 얼굴이 화면 위쪽(40% 안)에 있으면 글자를 아래쪽에
    const cr = crop ?? cropFor(src.probe.width, src.probe.height, s.width / s.height, 1, null);
    const faceY = fv ? (fv.box.y + fv.box.h - cr.y) / cr.h : 1;
    const textY = Math.round(s.height * (faceY < 0.4 ? 0.68 : 0.1));
    const ass = join(outDir, `thumb_${i + 1}.ass`);
    writeFileSync(ass, buildAss([], { width: s.width, height: s.height, fontName: t.fontName, bubbleOpacity: 0 }).replace(/\n$/, '') + `\nDialogue: 3,${assTime(0)},${assTime(10)},Hook,,0,0,0,,{\\fs${tt.fs}\\bord10\\an8\\pos(${s.width / 2},${textY})\\1c&H00E5FF&}${tt.lines.map(escapeAss).join('\\N')}\n`);
    const file = join(outDir, `thumbnail_${i + 1}.jpg`);
    try { await renderThumbnail(t, src.probe.path, c.time, cr, ass, file, s); out.push({ file: basename(file), time: Math.round(c.time * 100) / 100, source: c.source, text, reason: c.reason }); }
    finally { rmSync(ass, { force: true }); }
  }
  return out;
}

export function youtubeText(y: YoutubePackage): string {
  return [
    '■ 추천 제목', y.recommendedTitle, '',
    '■ 유튜브 쇼츠 제목 5개', ...y.titles.map((x, i) => `${i + 1}. ${x}`), '',
    '■ 후킹 제목 5개', ...y.hookTitles.map((x, i) => `${i + 1}. ${x}`), '',
    '■ 설명글', y.description, '',
    '■ 해시태그 (15개)', y.hashtags.join(' '), '',
    '■ 검색 태그 (20개)', y.tags.join(', '), '',
    '■ 고정 댓글 3개', ...y.pinnedComments.map((x, i) => `${i + 1}. ${x}`), '',
    '■ 썸네일 후보 3개', ...y.thumbnails.map((x, i) => `${i + 1}. ${x.file} (${x.time}초, "${x.text}") — ${x.reason}`), '',
  ].join('\n');
}

function analysisJson(sources: SourceAnalysis[], content: ContentAnalysis, plan: EditPlan, cues: BubbleCue[], tr: { translated: number; failed: number; method: string }) {
  return {
    content, translation: tr,
    sources: sources.map((s) => ({
      index: s.index, file: basename(s.probe.path), probe: { ...s.probe, path: basename(s.probe.path) }, speechRatio: s.speechRatio, wordsPerSecond: s.wordsPerSecond, sceneCuts: s.sceneCuts, warnings: s.warnings,
      people: s.tracks.map((tr) => ({ id: tr.id, from: tr.points[0].t, to: tr.points[tr.points.length - 1].t, samples: tr.points.length })),
      utterances: s.utterances.map((u) => ({ id: u.id, start: u.start, end: u.end, text: u.text, ko: u.ko, translationOk: u.translationOk, cues: u.cues, speaker: u.speaker })),
    })),
    plan: { ...plan, clips: plan.clips.map((c) => ({ ...c, crop: c.crop.length > 3 ? [c.crop[0], `…${c.crop.length}개`, c.crop[c.crop.length - 1]] : c.crop })) },
    cues: cues.map((c) => ({ id: c.utteranceId, start: c.start, end: c.end, text: c.text, kind: c.kind, speaker: c.speakerTrack, positions: c.frames.map((f) => ({ start: f.start, end: f.end, box: f.box, tail: f.tail })) })),
  };
}

function reportMd(sources: SourceAnalysis[], content: ContentAnalysis, plan: EditPlan, cues: BubbleCue[], qa: QaReport, y: YoutubePackage, timings: Record<string, number>): string {
  const n = (v: number) => v.toFixed(2);
  const rows = cues.map((c) => `| ${n(c.start)}–${n(c.end)} | ${c.kind === 'bubble' ? '말풍선' : '자막'} | ${c.text.replace(/\|/g, '/')} |`);
  return `# 제작 보고서 — ASTRA GLOBAL SHORTS AI 4.2

## 영상 분석
- 입력 ${sources.length}개: ${sources.map((s) => `${basename(s.probe.path)} (${s.probe.width}x${s.probe.height}, ${n(s.probe.duration)}초, 대사 ${s.utterances.length}문장, 인물 ${s.tracks.length}명, 장면 전환 ${s.sceneCuts.length}번)`).join(' / ')}
- 내용: ${content.summary}
- 분위기: **${MOOD_KO[content.mood]}** (${content.atmosphere}) — 분석 방식 ${content.method}
- 분위기 점수: ${Object.entries(content.moodScores).map(([k, v]) => `${k} ${n(v)}`).join(', ')}
- 핵심 순간: ${content.moments.filter((m) => m.score >= 0.5).slice(0, 8).map((m) => `${m.kind}@${n(m.start)}s`).join(', ') || '없음'}

## 편집
- ${plan.style.description}
- 길이 ${n(plan.duration)}초 (목표 ${plan.targetDuration}초), 속도 ${plan.style.speed}배, 조각 ${plan.clips.length}개
${plan.notes.map((x) => '- ' + x).join('\n')}
${plan.clips.map((c, i) => `  ${i + 1}. [${c.role}] 영상${c.source + 1} ${n(c.start)}–${n(c.end)}초 → ${n(c.outStart)}–${n(c.outEnd)}초, 확대 ${n(c.zoom)}, ${c.layout === 'crop' ? '인물 중심' : '전체 화면'}`).join('\n')}

## 자막 (실제 대사)
| 시간 | 형태 | 한국어 |
|---|---|---|
${rows.join('\n')}

## 검수 (${qa.ok ? '통과' : '확인 필요'}, ${qa.iterations}회)
${Object.entries(qa.checks).map(([k, v]) => `- ${k}: ${v}`).join('\n')}
${qa.issues.map((i) => `- [${i.level}${i.fixed ? ', 수정됨' : ''}] ${i.message}`).join('\n') || '- 문제 없음'}

## 유튜브 업로드 자료
추천 제목: ${y.recommendedTitle}

처리 시간(초): ${Object.entries(timings).map(([k, v]) => `${k} ${v}`).join(', ')}
`;
}
