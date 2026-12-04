// 영상 내용 분석: 분위기(웃김/감동/반전…), 재미있는·감동적인·반전 순간, 등장인물, 요약
import { MOODS, type ContentAnalysis, type Moment, type Mood, type SourceAnalysis, type Utterance } from './types';
import { meanDb, percentileDb } from './media';
import { chatJson, type Llm } from './llm';

const CUE_WORDS: Record<Exclude<Mood, 'calm'>, RegExp> = {
  funny: /\b(ha(ha)+|lol|lmao|hilarious|funny|joke|kidding|laugh\w*|silly|ridiculous|crazy|weird)\b|ㅋㅋ|하하/i,
  touching: /\b(love|miss(ed)?|thank you so much|grateful|proud|cry|crying|tears|hug|family|mom|dad|mother|father|sorry|forgive|dream|never forget|means a lot)\b|사랑|고마워|미안|감동/i,
  twist: /\b(but then|turns out|actually|suddenly|plot twist|no way|wait|what\?|you won'?t believe|it was|surprise|shocked|realized|didn'?t expect)\b|반전|알고 보니|갑자기/i,
  informative: /\b(because|so that|for example|the reason|how to|you can|you should|first|second|basically|means)\b/i,
};
const LAUGH_CUE = /laugh|chuckl|giggl|웃음/i;

function emptyScores(): Record<Mood, number> { return { funny: 0, touching: 0, twist: 0, informative: 0, calm: 0 }; }

/** 신호(대사 단어, 웃음 주석, 음량, 움직임)만으로 계산한 분위기 점수와 순간들 */
export function heuristicAnalysis(sources: SourceAnalysis[]): { scores: Record<Mood, number>; moments: Moment[] } {
  const scores = emptyScores();
  const moments: Moment[] = [];
  let total = 0;
  for (const s of sources) {
    const loud = percentileDb(s.audio, 0.92);
    for (const u of s.utterances) {
      total++;
      const lab: Array<[Moment['kind'], number, string]> = [];
      for (const m of ['funny', 'touching', 'twist', 'informative'] as const) {
        if (CUE_WORDS[m].test(u.text)) { scores[m] += 1; if (m !== 'informative') lab.push([m, 0.5, `대사 단서: "${u.text.slice(0, 40)}"`]); }
      }
      if (u.cues.some((c) => LAUGH_CUE.test(c))) { scores.funny += 2; lab.push(['funny', 0.8, '웃음소리']); }
      const db = meanDb(s.audio, u.start, u.end);
      if (db >= loud) lab.push(['highlight', 0.4, '목소리가 크게 올라감']);
      if (/[!?]{1}$/.test(u.text)) lab.push(['highlight', 0.25, '감탄/질문']);
      for (const [kind, score, reason] of lab) moments.push({ start: u.start, end: u.end, kind, score, reason, source: s.index });
    }
    // 대사가 없는데 소리가 큰 순간 (웃음, 환호, 놀람)
    const speechAt = (t: number) => s.utterances.some((u) => t >= u.start - 0.3 && t <= u.end + 0.3);
    const a = s.audio;
    for (let i = 0; i < a.db.length; i += 10) {
      const t = i * a.hop;
      if (a.db[i] >= loud && !speechAt(t)) moments.push({ start: Math.max(0, t - 0.5), end: Math.min(s.probe.duration, t + 1.0), kind: 'highlight', score: 0.35, reason: '대사 없이 큰 소리 (웃음·반응)', source: s.index });
    }
    // 화면 움직임이 큰 순간 (행동)
    const mot = s.frames.map((f) => f.motion).sort((x, y) => x - y);
    const mth = mot[Math.floor(mot.length * 0.97)] ?? Infinity;
    for (const f of s.frames) if (f.motion >= mth && f.motion > 0.02) moments.push({ start: Math.max(0, f.t - 0.6), end: Math.min(s.probe.duration, f.t + 0.8), kind: 'highlight', score: 0.3, reason: '큰 동작', source: s.index });
  }
  const n = Math.max(1, total);
  scores.funny /= n; scores.touching /= n; scores.twist /= n; scores.informative /= n;
  scores.calm = Math.max(0, 0.15 - (scores.funny + scores.touching + scores.twist) / 3);
  return { scores, moments: mergeMoments(moments) };
}

/** 겹치는 같은 종류의 순간을 합친다 */
export function mergeMoments(ms: Moment[]): Moment[] {
  const sorted = [...ms].sort((a, b) => a.source - b.source || a.start - b.start);
  const out: Moment[] = [];
  for (const m of sorted) {
    const prev = out.find((o) => o.source === m.source && o.kind === m.kind && m.start <= o.end + 0.3);
    if (prev) { prev.end = Math.max(prev.end, m.end); prev.score = Math.min(1, Math.max(prev.score, m.score) + 0.1); if (!prev.reason.includes(m.reason)) prev.reason += ' / ' + m.reason; }
    else out.push({ ...m });
  }
  return out;
}

interface LlmAnalysis {
  summary?: string; atmosphere?: string; mood?: string; mood_scores?: Partial<Record<Mood, number>>;
  keywords?: string[]; people?: Array<{ id?: string; label?: string }>;
  moments?: Array<{ from?: number; to?: number; kind?: string; score?: number; reason?: string }>;
}

const SYSTEM = `당신은 숏폼 영상 편집자입니다. 실제 대사 기록과 영상 신호를 보고 영상을 분석합니다.
대사 기록에 없는 사건이나 대사를 지어내지 않습니다. 확실하지 않으면 약하게 평가합니다.
JSON으로만 답합니다:
{"summary":"영상 전체 내용 한국어 2~3문장","atmosphere":"전체 분위기 한 문장","mood":"funny|touching|twist|informative|calm",
"mood_scores":{"funny":0~1,"touching":0~1,"twist":0~1,"informative":0~1,"calm":0~1},
"keywords":["한국어 핵심어 5~8개"],"people":[{"id":"P1","label":"인물 설명 (대사로 알 수 있는 것만)"}],
"moments":[{"from":대사번호,"to":대사번호,"kind":"funny|touching|twist|highlight|hook","score":0~1,"reason":"이유"}]}
moments에는 가장 재미있는 순간, 감동적인 순간, 반전, 첫 3초에 쓰기 좋은 강한 대사(hook)를 고릅니다 (최대 8개).`;

export function personLabel(u: Utterance): string { return u.speaker?.trackId != null ? `P${u.source + 1}-${u.speaker.trackId}` : '?'; }

export async function analyzeContent(llm: Llm | null, sources: SourceAnalysis[], opts: { signal?: AbortSignal } = {}): Promise<ContentAnalysis> {
  const h = heuristicAnalysis(sources);
  const all = sources.flatMap((s) => s.utterances);
  const people = sources.flatMap((s) => s.tracks.map((tr) => {
    const screenTime = tr.points.length / 10;
    const talkTime = s.utterances.filter((u) => u.speaker?.trackId === tr.id).reduce((a, u) => a + u.end - u.start, 0);
    return { source: s.index, trackId: tr.id, label: `인물 ${s.index + 1}-${tr.id}`, screenTime, talkTime };
  })).filter((p) => p.screenTime >= 2).sort((a, b) => b.talkTime - a.talkTime || b.screenTime - a.screenTime);

  let res: LlmAnalysis | null = null;
  if (llm && all.length) {
    // 너무 길면 고르게 줄여 보낸다
    const step = Math.max(1, Math.ceil(all.length / 80));
    const lines = all.map((u, i) => ({ u, i })).filter((x) => x.i % step === 0)
      .map(({ u, i }) => `${i}. [${u.start.toFixed(1)}s ${personLabel(u)}${u.cues.length ? ' (' + u.cues.join(',') + ')' : ''}] ${u.text}`);
    const sig = sources.map((s) => `영상${s.index + 1}: 길이 ${s.probe.duration.toFixed(0)}초, 말하는 비율 ${(s.speechRatio * 100).toFixed(0)}%, 인물 ${s.tracks.length}명, 장면 전환 ${s.sceneCuts.length}번`).join('\n');
    res = await chatJson<LlmAnalysis>(llm, SYSTEM, `영상 신호:\n${sig}\n신호 기반 분위기 점수: ${JSON.stringify(h.scores)}\n\n대사 기록:\n${lines.join('\n')}`, { signal: opts.signal, numPredict: 900, timeoutMs: 300000 });
  }

  const scores = emptyScores();
  const llmScores = res?.mood_scores ?? {};
  const hMax = Math.max(1e-6, ...Object.values(h.scores));
  for (const m of MOODS) {
    const ls = Number(llmScores[m]); const hs = h.scores[m] / hMax;
    scores[m] = res && Number.isFinite(ls) ? 0.65 * Math.min(1, Math.max(0, ls)) + 0.35 * hs : hs;
  }
  if (res && MOODS.includes(res.mood as Mood)) scores[res.mood as Mood] += 0.15;
  if (!all.length) scores.calm += 0.5;
  const mood = (MOODS as Mood[]).reduce((a, b) => (scores[b] > scores[a] ? b : a), 'calm' as Mood);

  const moments = [...h.moments];
  for (const m of res?.moments ?? []) {
    const a = all[Number(m.from)]; const b = all[Number(m.to ?? m.from)];
    const kind = ['funny', 'touching', 'twist', 'highlight', 'hook'].includes(String(m.kind)) ? (m.kind as Moment['kind']) : 'highlight';
    if (!a || !b || a.source !== b.source || b.end < a.start || b.end - a.start > 20) continue;
    moments.push({ start: a.start, end: b.end, kind, score: Math.min(1, Math.max(0.3, Number(m.score) || 0.6)), reason: 'AI 분석: ' + String(m.reason ?? '').slice(0, 80), source: a.source });
  }
  for (const p of people) {
    const l = res?.people?.find((x) => x.id === `P${p.source + 1}-${p.trackId}`)?.label;
    if (l) p.label = String(l).slice(0, 40);
  }
  const summary = typeof res?.summary === 'string' && res.summary.trim() ? res.summary.trim() : fallbackSummary(sources, mood);
  return {
    summary, mood, moodScores: scores, people, moments: mergeMoments(moments),
    atmosphere: typeof res?.atmosphere === 'string' ? res.atmosphere : moodAtmosphere(mood),
    keywords: Array.isArray(res?.keywords) ? res!.keywords!.filter((k) => typeof k === 'string').slice(0, 8) : [],
    method: res ? 'ollama' : 'heuristic',
  };
}

function moodAtmosphere(m: Mood): string {
  return { funny: '가볍고 유쾌한 분위기', touching: '따뜻하고 진솔한 분위기', twist: '긴장감과 반전이 있는 분위기', informative: '차분하게 이야기를 나누는 분위기', calm: '잔잔한 분위기' }[m];
}

function fallbackSummary(sources: SourceAnalysis[], mood: Mood): string {
  const n = sources.reduce((a, s) => a + s.utterances.length, 0);
  const ppl = sources.reduce((a, s) => a + s.tracks.length, 0);
  const first = sources.flatMap((s) => s.utterances).find((u) => u.ko && u.translationOk)?.ko;
  return `${ppl ? `인물 ${ppl}명이 등장하는` : '인물이 거의 보이지 않는'} 영상으로, 대사 ${n}문장이 인식되었습니다.${first ? ` 첫 대사: "${first}"` : ''} 분위기는 ${moodAtmosphere(mood)}입니다.`;
}
