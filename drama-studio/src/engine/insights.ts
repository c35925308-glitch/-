// 영상 정밀 분석: 장면 전환·소리·대사·화자·얼굴·감정 곡선·지루한 구간·하이라이트·후킹 후보·장르 추천
// 원칙: 측정한 값과 실제 인식된 대사만 쓴다. 분석하지 못한 항목은 "분석 못함"으로 남기고 지어내지 않는다.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectScenes, detectSilences, measureLoudness, probe, transcribeLang } from './analyze';
import { describeFrames, ollamaInfo, translateLines } from './ai';
import { mustRun } from './exec';
import { focusX, trackFaces, findCascade, type FaceTrack } from './faces';
import { GENRE_PROFILES, recommendGenres, type GenreScore } from './genres';
import type { Genre, StudioOptions } from './options';
import { diarize, speakerName } from './speakers';
import { buildBeats, scoreRange } from './story';
import { cleanSegments, parseSrt, toSrt } from './text';
import type { Analysis, Segment } from './types';

export interface CurvePoint { t: number; tension: number; action: number; touching: number; cider: number; twist: number; emotion: number }
export interface Moment { start: number; end: number; text: string; score: number; reasons: string[]; kind: string }

export interface StudioAnalysis extends Analysis {
  version: number;
  sourceKey: string;
  language: string;
  /** 번역 전 원문 대사 (번역했을 때만) */
  originalSegments: Segment[] | null;
  translated: number;
  speakers: number[];
  speakerCount: number;
  speakerDetail: string;
  faces: FaceTrack;
  curve: CurvePoint[];
  boring: Array<[number, number]>;
  highlights: Moment[];
  hookCandidates: Moment[];
  genres: GenreScore[];
  recommendedGenre: Genre;
  expressions: Array<{ t: number; emotion: string; expression: string; people: number }>;
  expressionDetail: string;
  notes: string[];
}

export interface AnalyzeDeps {
  ffmpeg: string; ffprobe: string; whisper: string | null; whisperModel: string | null; threads: number;
  log: (s: string) => void; warn: (s: string) => void; progress: (p: number, label: string) => void;
}

const ANALYSIS_VERSION = 3;

export function sourceKey(file: string, o: Pick<StudioOptions, 'dialogueSrt' | 'subtitles' | 'ai'>): string {
  const st = statSync(file);
  return JSON.stringify([ANALYSIS_VERSION, st.size, Math.round(st.mtimeMs), o.dialogueSrt ?? '', o.subtitles.translate, o.ai.enabled]);
}

/** 같은 원본·같은 설정이면 저장된 분석을 재사용 (작업 복구·재제작이 빨라진다) */
/** 장르 추천 (실제 대사 단어 + 컷 속도 + 소리 변화). 계산이 가벼워 저장된 분석에도 매번 최신 기준으로 다시 계산한다 */
export function genreFor(a: Pick<Analysis, 'duration' | 'loudness' | 'scenes' | 'silences' | 'segments'>): { genres: GenreScore[]; recommendedGenre: Genre } {
  const voiced = a.loudness.filter((x) => x > -80);
  const meanL = voiced.reduce((s, x) => s + x, 0) / Math.max(1, voiced.length);
  const loudVar = voiced.reduce((s, x) => s + (x - meanL) ** 2, 0) / Math.max(1, voiced.length);
  const genres = recommendGenres(a.segments.map((s) => s.text).join(' '), {
    cutRate: a.scenes.length / Math.max(1, a.duration / 10), loudVar, quietRatio: a.silences.reduce((s, [x, y]) => s + y - x, 0) / Math.max(1, a.duration),
  });
  return { genres, recommendedGenre: genres[0]?.score > 0.5 ? genres[0].genre : 'thriller' };
}

export function loadCachedAnalysis(path: string, key: string): StudioAnalysis | null {
  try {
    if (!existsSync(path)) return null;
    const a = JSON.parse(readFileSync(path, 'utf8')) as StudioAnalysis;
    if (a.sourceKey !== key) return null;
    return { ...a, ...genreFor(a) };
  } catch { return null; }
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** 초 단위 감정·긴장감 곡선 (소리 크기, 컷 밀도, 실제 대사 단어로 계산) */
export function buildCurve(a: Pick<Analysis, 'duration' | 'loudness' | 'scenes' | 'segments'>): CurvePoint[] {
  const N = Math.max(1, Math.ceil(a.duration));
  const voiced = a.loudness.filter((x) => x > -80).sort((p, q) => p - q);
  const med = voiced.length ? voiced[Math.floor(voiced.length / 2)] : -30;
  const p90 = voiced.length ? voiced[Math.floor(voiced.length * 0.9)] : -20;
  const words = (g: Genre) => GENRE_PROFILES[g].words;
  const has = (text: string, ws: string[]) => ws.filter((w) => text.includes(w)).length;
  const raw: CurvePoint[] = [];
  for (let s = 0; s < N; s++) {
    const l = Math.max(a.loudness[s * 2] ?? -90, a.loudness[s * 2 + 1] ?? -90);
    const loud = l > -80 ? clamp01((l - med) / Math.max(3, p90 - med) * 0.7 + 0.3) : 0;
    const cuts = a.scenes.filter((t) => t >= s - 1.5 && t < s + 1.5).length;
    const cut = clamp01(cuts / 3);
    const text = a.segments.filter((x) => x.end > s && x.start < s + 1).map((x) => x.text).join(' ');
    const bang = (text.match(/!/g) ?? []).length, ask = (text.match(/\?/g) ?? []).length;
    const thr = has(text, [...words('thriller'), ...words('crime')]);
    const tension = clamp01(0.45 * loud + 0.3 * cut + 0.12 * Math.min(2, bang + ask) + 0.1 * Math.min(2, thr));
    const action = clamp01(0.5 * cut + 0.35 * (loud > 0.75 ? loud : loud * 0.5) + 0.15 * Math.min(2, has(text, words('action'))));
    const touching = clamp01(0.35 * Math.min(2, has(text, [...words('touching'), ...words('family')])) + (text && loud < 0.5 ? 0.2 : 0));
    const cider = clamp01(0.3 * Math.min(2, has(text, [...words('cider'), ...words('revenge')])) + 0.25 * Math.min(2, bang) * loud);
    const twist = clamp01(0.35 * Math.min(2, has(text, words('twist'))) + 0.15 * Math.min(2, ask));
    raw.push({ t: s, tension, action, touching, cider, twist, emotion: 0 });
  }
  // 3초 이동 평균으로 부드럽게
  const keys = ['tension', 'action', 'touching', 'cider', 'twist'] as const;
  return raw.map((p, i) => {
    const w = raw.slice(Math.max(0, i - 1), i + 2);
    const o = { t: p.t } as CurvePoint;
    for (const k of keys) o[k] = Math.round((w.reduce((s, x) => s + x[k], 0) / w.length) * 1000) / 1000;
    o.emotion = Math.max(o.tension, o.action, o.touching, o.cider, o.twist);
    return o;
  });
}

/** 지루한 구간: 4초 이상 대사·컷이 없고 긴장감이 낮은 곳 (편집에서 빼거나 줄인다) */
export function findBoring(curve: CurvePoint[], a: Pick<Analysis, 'segments' | 'scenes'>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let start = -1;
  const quiet = (t: number) => curve[t].tension < 0.22 && !a.segments.some((s) => s.end > t && s.start < t + 1) && !a.scenes.some((c) => c >= t && c < t + 1);
  for (let t = 0; t <= curve.length; t++) {
    if (t < curve.length && quiet(t)) { if (start < 0) start = t; }
    else if (start >= 0) { if (t - start >= 4) out.push([start, t]); start = -1; }
  }
  return out;
}

const KIND_LABEL: Record<string, string> = { tension: '긴장감', action: '액션', touching: '감동', cider: '사이다', twist: '반전' };

function kindOf(curve: CurvePoint[], a: number, b: number): string {
  const pts = curve.slice(Math.floor(a), Math.ceil(b) + 1);
  if (!pts.length) return '긴장감';
  const avg = (k: keyof CurvePoint) => pts.reduce((s, p) => s + (p[k] as number), 0) / pts.length;
  const ks = ['tension', 'action', 'touching', 'cider', 'twist'] as const;
  const best = ks.map((k) => [k, avg(k) * (k === 'tension' ? 0.8 : 1)] as const).sort((x, y) => y[1] - x[1])[0];
  return KIND_LABEL[best[0]];
}

export function findHighlights(an: Analysis, curve: CurvePoint[], boring: Array<[number, number]>, n = 8): Moment[] {
  const beats = buildBeats(an).map((b) => {
    const s = scoreRange(an, b.start, b.end, b.text);
    const inBoring = boring.some(([x, y]) => b.start >= x && b.end <= y);
    const peak = Math.max(0, ...curve.slice(Math.floor(b.start), Math.ceil(b.end) + 1).map((p) => p.emotion));
    return { start: b.start, end: b.end, text: b.text, score: Math.round((s.score + peak * 2 - (inBoring ? 2 : 0)) * 100) / 100, reasons: s.reasons, kind: kindOf(curve, b.start, b.end) };
  });
  return beats.sort((x, y) => y.score - x.score).slice(0, n).sort((x, y) => x.start - y.start);
}

/** 첫 1~3초에 쓸 후킹 장면 후보 5개 (실제 대사 한 줄 또는 대사가 없으면 가장 강렬한 장면) */
export function findHookCandidates(an: Analysis, curve: CurvePoint[], n = 5): Moment[] {
  const segs = an.segments;
  const cands: Moment[] = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const d = s.end - s.start;
    if (d < 0.7 || d > 4.5) continue;
    const prevEnd = i > 0 ? segs[i - 1].end : 0;
    const nextStart = i < segs.length - 1 ? segs[i + 1].start : an.duration;
    const sc = scoreRange(an, s.start, s.end, s.text);
    const peak = Math.max(0, ...curve.slice(Math.floor(s.start), Math.ceil(s.end) + 1).map((p) => p.emotion));
    cands.push({ start: Math.max(prevEnd + 0.02, s.start - 0.1), end: Math.min(nextStart - 0.03, s.end + 0.25), text: s.text,
      score: Math.round((sc.score + peak * 1.5 + (d <= 3.2 ? 0.3 : 0)) * 100) / 100, reasons: sc.reasons, kind: kindOf(curve, s.start, s.end) });
  }
  cands.sort((x, y) => y.score - x.score);
  const out: Moment[] = [];
  for (const c of cands) { if (out.length >= n) break; if (!out.some((o) => Math.abs(o.start - c.start) < 3)) out.push(c); }
  // 대사 후보가 모자라면 감정 곡선이 가장 높은 장면 3초
  const peaks = [...curve].sort((x, y) => y.emotion - x.emotion);
  for (const p of peaks) {
    if (out.length >= n) break;
    const st = Math.max(0, Math.min(an.duration - 3, p.t - 1));
    if (out.some((o) => Math.abs(o.start - st) < 3)) continue;
    out.push({ start: st, end: Math.min(an.duration, st + 3), text: '', score: Math.round(p.emotion * 300) / 100, reasons: ['감정 곡선이 가장 높은 장면 (대사 없음)'], kind: kindOf(curve, st, st + 3) });
  }
  return out;
}

async function grabJpeg(ffmpeg: string, file: string, t: number, work: string, k: number): Promise<string> {
  const out = join(work, `expr_${k}.jpg`);
  await mustRun('표정 분석용 장면 추출', ffmpeg, ['-y', '-v', 'error', '-ss', t.toFixed(2), '-i', file, '-frames:v', '1', '-vf', 'scale=512:-2', '-q:v', '4', out]);
  return readFileSync(out).toString('base64');
}

export async function analyzeDeep(src: string, work: string, opts: StudioOptions, d: AnalyzeDeps): Promise<StudioAnalysis> {
  const notes: string[] = [];
  const info = await probe(d.ffprobe, src);
  d.log(`원본: ${info.width}x${info.height}, ${info.fps.toFixed(2)}fps, ${info.duration.toFixed(1)}초, 소리 ${info.hasAudio ? '있음' : '없음'}`);
  d.progress(0.05, '장면 전환·소리 분석');
  const [scenes, loudness, silences] = await Promise.all([
    detectScenes(d.ffmpeg, src),
    info.hasAudio ? measureLoudness(d.ffmpeg, src) : Promise.resolve([] as number[]),
    info.hasAudio ? detectSilences(d.ffmpeg, src) : Promise.resolve([] as Array<[number, number]>),
  ]);
  d.log(`장면 전환 ${scenes.length}곳, 무음 구간 ${silences.length}곳`);

  d.progress(0.2, '대사 인식');
  let segments: Segment[] = [];
  let dialogueSource = '없음';
  let language = 'ko';
  let originalSegments: Segment[] | null = null;
  let translated = 0;
  if (opts.dialogueSrt) {
    segments = parseSrt(readFileSync(opts.dialogueSrt, 'utf8'));
    dialogueSource = '사용자 자막';
    d.log(`대사: 사용자 자막 ${segments.length}줄`);
  } else if (!info.hasAudio) {
    d.warn('원본에 소리가 없어 대사를 분석할 수 없습니다. 화면 변화만으로 장면을 고릅니다.');
  } else if (d.whisper && d.whisperModel) {
    d.log('대사 인식: whisper.cpp (언어 자동 감지)');
    const r = await transcribeLang(d.ffmpeg, d.whisper, d.whisperModel, src, work, d.threads, [], opts.subtitles.translate ? 'auto' : 'ko');
    segments = r.segments; language = r.language;
    dialogueSource = `whisper.cpp ${d.whisperModel.split(/[\\/]/).pop()} (언어: ${language})`;
  } else {
    d.warn('whisper.cpp 또는 모델을 찾지 못해 대사 인식을 건너뜁니다. 설정 > 도구에서 whisper.cpp를 설치하거나 대사 자막(SRT)을 넣어 주세요.');
  }
  segments = cleanSegments(segments).filter((s) => s.start < info.duration);
  if (language !== 'ko' && segments.length && opts.subtitles.translate) {
    const ai = opts.ai.enabled ? await ollamaInfo(opts.ai.url, opts.ai.model) : null;
    if (ai?.model) {
      d.progress(0.35, '한국어 자막 번역');
      originalSegments = segments.map((s) => ({ ...s }));
      const tr = await translateLines(opts.ai.url, ai.model, segments.map((s) => s.text), language);
      segments = segments.map((s, i) => ({ ...s, text: tr.out[i] }));
      translated = tr.translated;
      d.log(`한국어 번역: ${translated}/${segments.length}줄 (Ollama ${ai.model})`);
      if (translated < segments.length) d.warn(`${segments.length - translated}줄은 번역하지 못해 원문으로 둡니다.`);
    } else d.warn(`원본 언어(${language})가 한국어가 아니지만 Ollama가 없어 번역하지 못했습니다. 자막은 원문으로 나옵니다.`);
  }
  writeFileSync(join(work, 'transcript.srt'), toSrt(segments), 'utf8');

  d.progress(0.45, '등장인물(목소리) 구분');
  const sp = info.hasAudio && segments.length ? await diarize(d.ffmpeg, src, segments) : { labels: [], count: 0, detail: '대사가 없어 화자 구분 안 함', features: [] };
  d.log(sp.detail);

  d.progress(0.5, '얼굴 위치 분석');
  let faces: FaceTrack = { fps: 0, frames: [], detail: '' };
  try {
    faces = await trackFaces(d.ffmpeg, src, info, findCascade(), (p) => d.progress(0.5 + p * 0.3, '얼굴 위치 분석'));
  } catch (e) {
    if ((e as Error).name === 'CancelledError') throw e;
    faces = { fps: 0, frames: [], detail: '얼굴 분석 실패: ' + (e as Error).message };
  }
  d.log(faces.detail);
  if (!faces.frames.some((f) => f.faces.length)) notes.push('얼굴을 찾지 못해 인물 중심 크롭·말풍선은 화면 가운데 기준으로 배치합니다.');

  d.progress(0.82, '감정·긴장감·하이라이트 분석');
  const base: Analysis = { ...info, scenes, loudness, silences, segments, dialogueSource };
  const curve = buildCurve(base);
  const boring = findBoring(curve, base);
  const highlights = findHighlights(base, curve, boring);
  const hookCandidates = findHookCandidates(base, curve);
  const { genres, recommendedGenre } = genreFor({ duration: info.duration, loudness, scenes, silences, segments });
  if (!(genres[0]?.score > 0.5)) notes.push('대사 단어로 장르를 판단하기 어려워 기본 장르(스릴러)를 추천합니다. 직접 바꿀 수 있습니다.');

  // 표정 분석: 비전 모델이 있을 때만 (없으면 분석하지 않았다고 표시)
  let expressions: StudioAnalysis['expressions'] = [];
  let expressionDetail = '';
  const ai = opts.ai.enabled ? await ollamaInfo(opts.ai.url, opts.ai.model, opts.ai.visionModel) : null;
  if (ai?.vision) {
    d.progress(0.9, '표정 분석 (AI 비전)');
    const ts = highlights.slice(0, 5).map((h) => {
      const fx = focusX(faces, h.start, h.end);
      return { t: (h.start + h.end) / 2, fx };
    });
    const imgs: Array<{ t: number; jpg: string }> = [];
    for (let k = 0; k < ts.length; k++) imgs.push({ t: ts[k].t, jpg: await grabJpeg(d.ffmpeg, src, ts[k].t, work, k) });
    expressions = await describeFrames(opts.ai.url, ai.vision, imgs);
    expressionDetail = `비전 모델 ${ai.vision}로 하이라이트 ${expressions.length}장면의 표정 분석`;
  } else {
    expressionDetail = '표정 분석 안 함 — 로컬 비전 AI 모델이 없습니다 (Ollama에서 "ollama pull llava" 설치 시 사용). 대신 목소리 크기·대사로 감정 곡선을 계산했습니다.';
  }
  d.log(expressionDetail);

  return {
    ...base, version: ANALYSIS_VERSION, sourceKey: sourceKey(src, opts), language, originalSegments, translated,
    speakers: sp.labels, speakerCount: sp.count, speakerDetail: sp.detail, faces, curve, boring, highlights, hookCandidates,
    genres: genres.slice(0, 5), recommendedGenre, expressions, expressionDetail, notes,
  };
}

/** 사람이 읽는 분석 보고서 */
export function analysisReport(a: StudioAnalysis): string {
  const c = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(1).padStart(4, '0')}`;
  const L: string[] = ['ASTRA DRAMA STUDIO — 영상 분석 보고서', ''];
  L.push(`[기본] ${a.width}x${a.height}, ${a.fps.toFixed(2)}fps, ${a.duration.toFixed(1)}초, 대사 ${a.segments.length}줄 (${a.dialogueSource})`);
  L.push(`[장면 전환] ${a.scenes.length}곳`, `[등장인물] ${a.speakerDetail}`, `[얼굴] ${a.faces.detail}`, `[표정] ${a.expressionDetail}`);
  for (const e of a.expressions) L.push(`   ${c(e.t)} 사람 ${e.people}명, 표정: ${e.expression}, 감정: ${e.emotion}`);
  L.push('', '[장르 추천] (대사에 실제로 나온 단어 근거)');
  for (const g of a.genres) L.push(`   ${g.genre} 점수 ${g.score}${g.hits.length ? ' — ' + g.hits.slice(0, 6).join(', ') : ''}`);
  L.push('', '[핵심 하이라이트]');
  for (const h of a.highlights) L.push(`   ${c(h.start)}~${c(h.end)} [${h.kind}] 점수 ${h.score} ${h.text ? `"${h.text.slice(0, 40)}"` : '(대사 없음)'} ${h.reasons.join(', ')}`);
  L.push('', '[후킹 장면 후보 5개]');
  a.hookCandidates.forEach((h, i) => L.push(`   ${i + 1}. ${c(h.start)} [${h.kind}] ${h.text ? `"${h.text}"` : '(대사 없음)'} 점수 ${h.score}`));
  L.push('', '[지루한 구간 — 편집에서 제외]', ...(a.boring.length ? a.boring.map(([x, y]) => `   ${c(x)}~${c(y)}`) : ['   없음']));
  const peak = (k: keyof CurvePoint) => [...a.curve].sort((x, y) => (y[k] as number) - (x[k] as number))[0];
  L.push('', '[감정 곡선 최고점]');
  for (const [k, lab] of [['tension', '긴장감'], ['action', '액션'], ['touching', '감동'], ['cider', '사이다'], ['twist', '반전']] as const) {
    const p = peak(k);
    L.push(`   ${lab}: ${p ? `${c(p.t)} (${(p[k] * 100).toFixed(0)}점)` : '없음'}`);
  }
  if (a.segments.length && a.speakers.length) {
    L.push('', '[대사 (화자 추정)]');
    a.segments.forEach((s, i) => L.push(`   ${c(s.start)} ${speakerName(a.speakers[i] ?? 0)}: ${s.text}`));
  }
  if (a.notes.length) L.push('', '[참고]', ...a.notes.map((n) => '   - ' + n));
  return L.join('\n') + '\n';
}
