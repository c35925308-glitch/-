// 원본 영상 전체 분석: 정보 → 음성 → 음량 → 장면 전환 → 얼굴/입/움직임 → 실제 대사 → 중요 순간 → 제작 모드
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { probe } from './probe.ts';
import { extractWav16k, loudnessCurve, percentile } from './audio.ts';
import { detectCuts, cutsToScenes } from './scenes.ts';
import { framePass } from './faces.ts';
import { transcribe, whisperStatus } from './transcribe.ts';
import { faceModel } from './config.ts';
import type { Analysis, Mode, ModeGuess, Moment, SoundEvent, SpeechSegment } from './types.ts';
import { MODE_LABELS } from './types.ts';

export const ANALYSIS_VERSION = 4;

export type Progress = (stage: string, percent: number, message: string) => void;

export async function analyzeSource(input: string, workDir: string, opts: { language?: string; hint?: string; progress?: Progress; signal?: AbortSignal; force?: boolean } = {}): Promise<Analysis> {
  mkdirSync(workDir, { recursive: true });
  const cacheFile = join(workDir, 'analysis.json');
  if (!opts.force && existsSync(cacheFile)) {
    try { const a = JSON.parse(readFileSync(cacheFile, 'utf8')) as Analysis; if (a.version === ANALYSIS_VERSION) return a; } catch { /* 다시 분석 */ }
  }
  const P = opts.progress ?? (() => {});
  const notes: string[] = [];
  P('영상 정보', 1, '영상 정보를 읽는 중');
  const media = await probe(input);

  // 1) 음성 + 음량
  let loudness: number[] = [];
  let wav: string | null = null;
  if (media.hasAudio) {
    P('소리 분석', 4, '음성을 추출하는 중');
    wav = await extractWav16k(input, join(workDir, 'audio16k.wav'));
    loudness = loudnessCurve(wav);
  } else notes.push('원본에 소리 트랙이 없습니다 (대사 인식 생략).');

  // 2) 장면 전환
  P('장면 전환', 8, '장면 전환을 찾는 중');
  const cuts = await detectCuts(input, 12, (t) => P('장면 전환', 8 + Math.min(10, (t / media.duration) * 10), `${t.toFixed(0)}초까지 확인`));
  const scenes = cutsToScenes(cuts, media.duration);

  // 3) 얼굴/입/움직임
  let tracks: Analysis['tracks'] = [];
  let motion: Analysis['motion'] = { step: 1 / 6, values: [] };
  let sampleFps = 6;
  if (faceModel()) {
    P('인물 분석', 20, '얼굴·표정·입 움직임을 분석하는 중');
    const fp = await framePass(media, cuts, { signal: opts.signal, onProgress: (t) => P('인물 분석', 20 + Math.min(40, (t / media.duration) * 40), `${t.toFixed(0)} / ${media.duration.toFixed(0)}초`) });
    tracks = fp.tracks; motion = fp.motion; sampleFps = fp.sampleFps;
    if (!tracks.length) notes.push('영상에서 얼굴을 찾지 못했습니다 → 대사는 일반 자막으로 표시합니다.');
  } else notes.push('얼굴 인식 모델이 없어 화자 추적을 하지 않았습니다 → 대사는 일반 자막으로 표시합니다.');

  // 4) 실제 대사
  let segments: SpeechSegment[] = [];
  let sounds: SoundEvent[] = [];
  let language: string | null = null;
  if (wav) {
    const ws = whisperStatus();
    if (ws.ok) {
      P('대사 인식', 62, 'whisper.cpp 로 실제 대사를 인식하는 중');
      const tr = await transcribe(wav, join(workDir, 'whisper'), { language: opts.language, loudness, signal: opts.signal, onProgress: (p) => P('대사 인식', 62 + p * 0.3, `${p}%`) });
      segments = tr.segments; sounds = tr.sounds; language = tr.language;
      if (tr.dropped.length) notes.push(`인식 결과 중 ${tr.dropped.length}개는 실제 대사가 아닌 것으로 판단해 제외했습니다 (${[...new Set(tr.dropped.map((d) => d.reason.split(' (')[0]))].join(', ')}).`);
      if (!segments.length) notes.push('실제 대사가 없는 영상입니다 → 말풍선을 만들지 않습니다.');
    } else notes.push(`대사 인식 불가: ${ws.detail}`);
  }

  P('중요 순간', 94, '재미·감동·반전 순간을 찾는 중');
  const moments = findMoments(loudness, motion, sounds, cuts);
  const mode = guessMode({ hint: opts.hint ?? input, segments, sounds, tracks, motion, loudness, scenes: scenes.length, duration: media.duration });

  const a: Analysis = {
    version: ANALYSIS_VERSION, media, language, segments, sounds, tracks, scenes, loudness, motion, moments, mode, sampleFps, notes, analyzedAt: new Date().toISOString(),
  };
  writeFileSync(cacheFile, JSON.stringify(a));
  P('분석 완료', 100, `대사 ${segments.length}개, 인물 추적 ${tracks.length}개, 장면 ${scenes.length}개`);
  return a;
}

/** 큰 소리·웃음·박수·비명·움직임 급증을 "중요 순간"으로 표시 */
export function findMoments(loudness: number[], motion: Analysis['motion'], sounds: SoundEvent[], cuts: number[]): Moment[] {
  const out: Moment[] = [];
  if (loudness.length) {
    const p50 = percentile(loudness, 0.5); const p95 = percentile(loudness, 0.95);
    const thr = Math.max(p95, p50 + 8, -32);
    for (let i = 0; i < loudness.length; i++) {
      if (loudness[i] >= thr && (i === 0 || loudness[i - 1] < thr)) out.push({ t: i * 0.1, kind: 'loud', score: Math.min(1, (loudness[i] - p50) / 25) });
    }
  }
  if (motion.values.length > 4) {
    const p50 = percentile(motion.values, 0.5); const p97 = percentile(motion.values, 0.97);
    const thr = Math.max(p97, p50 * 3, 0.04);
    for (let i = 1; i < motion.values.length; i++) {
      if (motion.values[i] >= thr && motion.values[i - 1] < thr) out.push({ t: i * motion.step, kind: 'motion', score: Math.min(1, motion.values[i] / (thr * 2)) });
    }
  }
  for (const s of sounds) {
    if (s.kind === 'laugh') out.push({ t: s.t, kind: 'laugh', score: 0.9 });
    else if (s.kind === 'applause') out.push({ t: s.t, kind: 'applause', score: 0.7 });
    else if (s.kind === 'scream') out.push({ t: s.t, kind: 'scream', score: 0.8 });
  }
  for (const c of cuts) out.push({ t: c, kind: 'cut', score: 0.15 });
  return out.sort((a, b) => a.t - b.t);
}

const KEYWORDS: Array<[Mode, RegExp]> = [
  ['animal', /\b(cat|cats|kitten|dog|dogs|puppy|puppies|pet|pets|animal|animals|bird|parrot|hamster|bear|horse|cow|goat|duck|monkey|fox|otter|panda)\b|猫|犬|ペット|动物|猫咪|狗|동물|고양이|강아지/i],
  ['sports', /\b(goal|soccer|football|basketball|nba|nfl|mlb|baseball|tennis|golf|hockey|skate|surf|sport|sports|match|dunk|olympic)\b|サッカー|野球|足球|篮球|스포츠|축구|농구|야구/i],
  ['fails', /\b(fail|fails|blooper|bloopers|oops|mistake|epic fail|crash)\b|失敗|失败|실수|몸개그/i],
  ['lifehack', /\b(hack|hacks|diy|tip|tips|trick|tricks|how to|tutorial|recipe|cleaning|organiz)\b|ライフハック|妙招|생활|꿀팁/i],
  ['movie', /\b(movie|film|trailer|cinema|scene from)\b|映画|电影|영화/i],
  ['drama', /\b(drama|episode|series|sitcom|kdrama|soap|debate|interview)\b|ドラマ|电视剧|드라마/i],
  ['touching', /\b(touching|wholesome|emotional|heartwarming|reunion|surprise[d]? (mom|dad|family)|cry|tears|kindness)\b|感動|感动|감동/i],
  ['twist', /\b(twist|plot twist|unexpected|wait for it|didn'?t see|prank)\b|まさか|反转|반전/i],
  ['amazing', /\b(amazing|incredible|insane|unbelievable|wow|satisfying|skill|talent)\b|すごい|厉害|놀라운|대박/i],
  ['curious', /\b(weird|strange|mystery|curious|odd|science|experiment|rare)\b|不思議|奇怪|신기/i],
  ['funny', /\b(funny|lol|lmao|hilarious|comedy|joke|laugh|meme|prank)\b|面白い|搞笑|웃긴|코미디/i],
];

export function guessMode(f: { hint: string; segments: SpeechSegment[]; sounds: SoundEvent[]; tracks: Analysis['tracks']; motion: Analysis['motion']; loudness: number[]; scenes: number; duration: number }): ModeGuess {
  const reasons: string[] = [];
  const scores = new Map<Mode, number>();
  const add = (m: Mode, v: number, why: string) => { scores.set(m, (scores.get(m) ?? 0) + v); if (v > 0.2) reasons.push(`${MODE_LABELS[m]}: ${why}`); };
  // 제목/파일 이름의 단어는 강한 근거, 대사 속 단어는 약한 근거 (대사에 "fail" 이 나온다고 실수 영상은 아님)
  const speech = f.segments.map((s) => s.text).join(' ').slice(0, 20000);
  const count = (re: RegExp, t: string) => (t.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')) ?? []).length;
  for (const [m, re] of KEYWORDS) {
    const th = count(re, f.hint.replace(/[_\-.]/g, ' '));
    if (th) add(m, Math.min(1.4, 0.7 + th * 0.2), `제목/파일 이름에 관련 단어 ${th}회`);
    const sh = count(re, speech);
    if (sh) add(m, Math.min(0.3, sh * 0.05), `대사에 관련 단어 ${sh}회`);
  }
  const speechSec = f.segments.reduce((a, s) => a + (s.end - s.start), 0);
  const speechRatio = speechSec / Math.max(1, f.duration);
  const laughs = f.sounds.filter((s) => s.kind === 'laugh').length;
  const faceSec = f.tracks.reduce((a, t) => a + (t.end - t.start), 0) / Math.max(1, f.duration);
  const mv = f.motion.values.length ? f.motion.values.reduce((a, b) => a + b, 0) / f.motion.values.length : 0;
  const cutRate = f.scenes / Math.max(1, f.duration / 60);
  if (laughs) add('funny', 0.4 + Math.min(0.6, laughs * 0.15), `웃음소리 ${laughs}회 감지`);
  if (speechRatio > 0.55 && faceSec > 0.5) add('drama', 0.5, `대사 비율 ${(speechRatio * 100).toFixed(0)}%, 인물 중심`);
  if (speechRatio < 0.15 && mv > 0.03) add('amazing', 0.35, '대사 없이 움직임이 큼');
  if (speechRatio < 0.15 && mv <= 0.03) add('curious', 0.25, '대사 없는 조용한 영상');
  if (cutRate > 25) add('compilation', 0.35, `장면 전환이 잦음 (분당 ${cutRate.toFixed(0)}회)`);
  let best: Mode = 'funny'; let bestV = 0;
  for (const [m, v] of scores) if (v > bestV) { best = m; bestV = v; }
  if (bestV === 0) { reasons.push('뚜렷한 근거가 없어 기본값(해외 웃긴 영상)으로 선택 - 직접 바꿀 수 있습니다'); return { mode: 'funny', confidence: 0.2, reasons, source: 'heuristic' }; }
  return { mode: best, confidence: Number(Math.min(0.95, bestV / 1.5).toFixed(2)), reasons: reasons.slice(0, 6), source: 'heuristic' };
}
