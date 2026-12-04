// whisper.cpp(whisper-cli)로 실제 대사 인식 — 단어 단위 시각, 환각 걸러내기
import { existsSync, readFileSync, rmSync } from 'node:fs';
import type { AudioStat, Utterance, Word } from './types';
import { meanDb, percentileDb } from './media';
import { runOk, type ShortsTools } from './tools';

interface WhisperJson {
  result?: { language?: string };
  transcription?: Array<{ offsets: { from: number; to: number }; text: string; tokens?: Array<{ text: string; p: number; offsets?: { from: number; to: number } }> }>;
}

/** 자막에 넣지 않는 주석: [Music], (laughs), ♪ 등 */
const ANNOT_RE = /[[(（【♪*]([^\])）】♪*]{0,40})[\])）】♪*]/g;

/** whisper가 조용한 구간에서 자주 지어내는 문장 */
const HALLUCINATIONS = [
  /thank(s| you) for watching/i, /please subscribe/i, /subtitles? (by|created)/i, /amara\.org/i, /^\s*you\s*$/i,
  /시청해 ?주셔서 감사합니다/, /구독과 좋아요/, /MBC 뉴스/, /字幕/, /ご視聴ありがとう/, /^\W+$/,
];

export function isHallucination(text: string): boolean {
  const s = text.trim();
  if (!s) return true;
  if (HALLUCINATIONS.some((r) => r.test(s))) return true;
  // 같은 글자/단어 반복 (예: "ᴀ ᴀ ᴀ ᴀ", "the the the the")
  const toks = s.toLowerCase().split(/\s+/).filter(Boolean);
  if (toks.length >= 4 && new Set(toks).size / toks.length < 0.3) return true;
  if (/(.)\1{7,}/u.test(s.replace(/\s/g, ''))) return true;
  // 문자가 거의 없는 기호 덩어리
  const letters = (s.match(/\p{L}/gu) ?? []).length;
  return letters < Math.max(1, s.replace(/\s/g, '').length * 0.4);
}

/** wordMode(-ml 1 -sow): 구간 하나가 단어 하나이고 구간 시각이 정확하다 — 토큰 시각은 쓰지 않는다 */
export function parseWhisperWords(j: WhisperJson, wordMode = false): { words: Word[]; lang: string } {
  const words: Word[] = [];
  for (const seg of j.transcription ?? []) {
    const text = seg.text.trim();
    if (!text) continue;
    const start = seg.offsets.from / 1000; const end = seg.offsets.to / 1000;
    const toks = (seg.tokens ?? []).filter((tk) => !/^\[_|^<\|/.test(tk.text) && tk.text.length);
    const first = words.length;
    if (!wordMode && toks.length && toks.every((tk) => tk.offsets)) {
      // 토큰 시각이 구간 기준(상대값)으로 나오는 경우를 바로잡는다
      const rel = toks[toks.length - 1].offsets!.to / 1000 < start - 1;
      const at = (ms: number) => (rel ? start : 0) + ms / 1000;
      let cur: Word | null = null; let ps: number[] = [];
      for (const tk of toks) {
        const newWord = /^\s/.test(tk.text) || !cur || (/^[A-Za-z0-9]/.test(tk.text) && /[.!?]$/.test(cur.text));
        if (newWord) {
          if (cur) { cur.p = ps.reduce((x, y) => x + y, 0) / ps.length; words.push(cur); }
          cur = { text: tk.text.trim(), start: at(tk.offsets!.from), end: at(tk.offsets!.to), p: 0 }; ps = [tk.p];
        } else { cur!.text += tk.text; cur!.end = Math.max(cur!.end, at(tk.offsets!.to)); ps.push(tk.p); }
      }
      if (cur) { cur.p = ps.reduce((x, y) => x + y, 0) / ps.length; words.push(cur); }
    } else {
      const p = toks.length ? toks.reduce((s, tk) => s + tk.p, 0) / toks.length : 0.5;
      const parts = text.split(/\s+/);
      const totalLen = parts.reduce((s, w) => s + w.length, 0) || 1;
      let tt = start;
      for (const w of parts) { const d = ((end - start) * w.length) / totalLen; words.push({ text: w, start: tt, end: Math.max(tt + d, tt + 0.05), p }); tt += d; }
    }
    // whisper가 나눈 구간의 첫 단어 = 문장 경계 (말하는 사람이 바뀌는 곳과 잘 맞음)
    if (words.length > first) words[first].segStart = true;
    for (let i = first; i < words.length; i++) { if (words[i].text === '') words.splice(i--, 1); }
  }
  // 단어 시각 정리: 시작이 끝보다 늦거나 0길이인 것
  for (const w of words) if (w.end <= w.start) w.end = w.start + 0.05;
  return { words, lang: j.result?.language ?? 'auto' };
}

/**
 * 단어를 문장(자막 단위)으로 묶는다. 문장부호, 0.7초 이상 쉼, 최대 길이 기준.
 * 실제 대사가 아닌 것(주석, 환각, 소리가 거의 없는 구간)은 버린다.
 */
export function groupUtterances(words: Word[], lang: string, source: number, audio: AudioStat | null, opts: { maxDur?: number; maxChars?: number; gap?: number } = {}): { utterances: Utterance[]; dropped: Array<{ text: string; reason: string; start: number }> } {
  const maxDur = opts.maxDur ?? 5.5; const maxChars = opts.maxChars ?? 80; const gap = opts.gap ?? 0.7;
  const groups: Word[][] = [];
  let cur: Word[] = [];
  const curText = () => cur.map((w) => w.text).join(' ');
  for (const w of words) {
    if (cur.length) {
      const last = cur[cur.length - 1];
      const tooLong = w.end - cur[0].start > maxDur || curText().length + w.text.length > maxChars;
      // 문장부호가 없어도: 짧게 쉰 뒤 대문자로 새 문장이 시작하면 나눈다 (빠른 대화에서 화자가 바뀌는 지점)
      const newSentence = w.start - last.end >= 0.25 && /^[A-Z]/.test(w.text) && !/^I('|$)/.test(w.text) && !/[,;:-]$/.test(last.text) && last.end - cur[0].start >= 0.8;
      if (w.segStart || w.start - last.end > gap || tooLong || newSentence) { groups.push(cur); cur = []; }
    }
    cur.push(w);
    if (/[.!?。？！]["')\]]?$/.test(w.text) && w.end - cur[0].start > 0.6) { groups.push(cur); cur = []; }
  }
  if (cur.length) groups.push(cur);
  // 너무 짧게 끊긴 꼬리(한두 단어)는 앞 문장과 합친다 (쉼이 짧을 때)
  for (let i = groups.length - 1; i > 0; i--) {
    const g = groups[i]; const prev = groups[i - 1];
    // 소문자로 이어지는 짧은 조각(예: "the time")은 앞 문장의 끝 — 따로 번역하면 뜻이 바뀐다
    if (g.length <= 3 && !(/^[A-Z]/.test(g[0].text) && !/^I('|$)/.test(g[0].text)) && !/[.!?。？！]['")\]]?$/.test(prev[prev.length - 1].text) && g[0].start - prev[prev.length - 1].end < 0.35 && g[g.length - 1].end - prev[0].start <= maxDur + 1.5) { prev.push(...g); groups.splice(i, 1); }
  }
  const noise = audio && audio.db.length ? percentileDb(audio, 0.1) : -100;
  const utterances: Utterance[] = [];
  const dropped: Array<{ text: string; reason: string; start: number }> = [];
  let n = 0;
  for (const g of groups) {
    const raw = g.map((w) => w.text).join(' ').replace(/\s+([,.!?;:])/g, '$1');
    const cues: string[] = [];
    const text = raw.replace(ANNOT_RE, (_m, inner: string) => { if (inner.trim()) cues.push(inner.trim().toLowerCase()); return ' '; }).replace(/\s+/g, ' ').trim();
    const start = g[0].start; const end = g[g.length - 1].end;
    const p = g.reduce((s, w) => s + w.p, 0) / g.length;
    if (!text) {
      // 주석만 있는 조각(예: [laughs])은 바로 앞 대사의 단서로 붙인다 (웃음 등 분위기 판단에 사용)
      const last = utterances[utterances.length - 1];
      if (cues.length && last && start - last.end < 1.5) last.cues.push(...cues); else if (cues.length) dropped.push({ text: raw, reason: 'annotation', start });
      continue;
    }
    if (isHallucination(text)) { dropped.push({ text: raw, reason: 'hallucination-pattern', start }); continue; }
    if (p < 0.3) { dropped.push({ text: raw, reason: `low-confidence ${p.toFixed(2)}`, start }); continue; }
    // 실제 소리가 없는 곳의 대사는 만들어 낸 것으로 본다
    if (audio && audio.db.length && meanDb(audio, start, end) < noise + 6) { dropped.push({ text: raw, reason: 'no-audio-energy', start }); continue; }
    utterances.push({ id: `s${source}u${n++}`, source, start, end, text, words: g, lang, cues });
  }
  return { utterances, dropped };
}

async function whisperPass(t: ShortsTools, wav: string, outBase: string, wordMode: boolean, opts: { signal?: AbortSignal; language?: string }): Promise<{ words: Word[]; lang: string }> {
  if (!t.whisperCli || !t.whisperModel) throw new Error('whisper.cpp(whisper-cli)와 모델이 필요합니다. 설치 프로그램을 실행하거나 WHISPER_CLI_BIN / SHORTS_WHISPER_MODEL을 지정하세요.');
  const args = ['-m', t.whisperModel, '-f', wav, '-l', opts.language ?? 'auto', '-t', String(t.threads), '-np', '-ojf', '-of', outBase,
    // 온도 올려 다시 시도하는 기능은 잡음에서 환각을 늘리고 매우 느려진다
    '-tpi', '0', '-nth', '0.6'];
  if (wordMode) args.push('-ml', '1', '-sow');
  if (t.vadModel) args.push('--vad', '-vm', t.vadModel, '-vp', '200', '-vspd', '200');
  await runOk(t.whisperCli, args, { signal: opts.signal });
  const jf = outBase + '.json';
  if (!existsSync(jf)) throw new Error('whisper 결과 파일이 만들어지지 않았습니다');
  const j = JSON.parse(readFileSync(jf, 'utf8')) as WhisperJson;
  rmSync(jf, { force: true });
  return parseWhisperWords(j, wordMode);
}

const normW = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

/** 문장 단위 인식 결과(sentences)의 문장 첫 단어를, 단어 단위 결과(words)에서 같은 순서의 단어에 표시 */
export function markSentenceStarts(words: Word[], sentences: Word[]): void {
  for (const w of words) w.segStart = false;
  const A = words.map((w) => normW(w.text)); const B = sentences.map((w) => normW(w.text));
  const n = A.length; const m = B.length;
  if (!n || !m || n * m > 4e7) return;
  // 메모리를 아끼기 위해 방향만 저장하는 LCS
  const dir = new Uint8Array((n + 1) * (m + 1));
  let prev = new Uint32Array(m + 1); let cur = new Uint32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      if (A[i - 1] && A[i - 1] === B[j - 1]) { cur[j] = prev[j - 1] + 1; dir[i * (m + 1) + j] = 1; }
      else if (prev[j] >= cur[j - 1]) { cur[j] = prev[j]; dir[i * (m + 1) + j] = 2; } else { cur[j] = cur[j - 1]; dir[i * (m + 1) + j] = 3; }
    }
    [prev, cur] = [cur, prev]; cur.fill(0);
  }
  for (let i = n, j = m; i > 0 && j > 0;) {
    const d = dir[i * (m + 1) + j];
    if (d === 1) { if (sentences[j - 1].segStart) words[i - 1].segStart = true; i--; j--; } else if (d === 2) i--; else j--;
  }
}

export async function transcribe(t: ShortsTools, wav: string, outBase: string, opts: { signal?: AbortSignal; language?: string; sentences?: boolean } = {}): Promise<{ words: Word[]; lang: string }> {
  // 1) 단어 단위(-ml 1): 단어 시각이 정확함 (실제 정답과 평균 0.09초 차이)
  const w = await whisperPass(t, wav, outBase + '_w', true, opts);
  for (const x of w.words) x.segStart = false;
  if (opts.sentences === false || !w.words.length) return w;
  // 2) 문장 단위: 문장 경계(말하는 사람이 바뀌는 곳)가 잘 맞음 — 시각은 1)을 쓰고 경계만 가져온다
  const s = await whisperPass(t, wav, outBase + '_s', false, { ...opts, language: w.lang && w.lang !== 'auto' ? w.lang : opts.language });
  markSentenceStarts(w.words, s.words);
  return w;
}

/** 두 문장의 단어 겹침 정도 (0~1) — 검수에서 다시 인식한 대사와 비교할 때 사용 */
export function wordOverlap(a: string, b: string): number {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean);
  const A = norm(a); const B = norm(b);
  if (!A.length || !B.length) return 0;
  const bag = new Map<string, number>();
  for (const w of B) bag.set(w, (bag.get(w) ?? 0) + 1);
  let hit = 0;
  for (const w of A) { const c = bag.get(w) ?? 0; if (c > 0) { hit++; bag.set(w, c - 1); } }
  return hit / Math.max(A.length, B.length);
}
