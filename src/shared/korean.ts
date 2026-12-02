// 한국어 음성 인식 후처리: 자모 분해 유사도, 호출어 감지, 문장 완결 판단,
// 반복어 정리, 환각(hallucination) 제거, 개인 발음 사전 적용.

const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
const JONG = ['', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ', 'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ', 'ㅄ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];

/** 한글 음절을 자모 문자열로 분해한다. (예: "자비스" → "ㅈㅏㅂㅣㅅㅡ") */
export function decompose(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.charCodeAt(0) - 0xac00;
    if (code >= 0 && code < 11172) {
      out += CHO[Math.floor(code / 588)] + JUNG[Math.floor((code % 588) / 28)] + JONG[code % 28];
    } else {
      out += ch.toLowerCase();
    }
  }
  return out;
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** 자모 단위 유사도 0~1. 발음이 조금 달라도 높은 값이 나온다. */
export function similarity(a: string, b: string): number {
  const ja = decompose(compact(a));
  const jb = decompose(compact(b));
  const max = Math.max(ja.length, jb.length);
  if (!max) return 1;
  return 1 - levenshtein(ja, jb) / max;
}

/** 공백과 문장부호 제거 */
export function compact(text: string): string {
  return text.replace(/[\s.,!?~…"'“”‘’·:;()\[\]-]+/g, '');
}

export function normalizeSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const WAKE_BASE = ['자비스', '쟈비스', '재비스', '자비쓰', '자빗스', '자부스', '저비스', 'jarvis', 'javis', 'jabis'];

export interface WakeResult {
  found: boolean;
  /** 호출어 뒤에 이어서 말한 내용 (예: "자비스 날씨 알려줘" → "날씨 알려줘") */
  rest: string;
  score: number;
}

/**
 * 호출어 감지. 정확히 "자비스"라고 발음하지 않아도 자모 유사도로 인식한다.
 * extraVariants: 사용자 발음 사전에서 '자비스'로 확인된 변형 발음.
 */
// 호출어와 비슷하지만 흔히 쓰이는 단어 (오작동 방지)
const WAKE_EXCLUDE = ['서비스', '써비스', '자비', '재비', '사비스', '바비스', '자비심'];

/**
 * wakeWords: 사용자가 정한 호출어 (기본 "자비스"). "자비스"가 들어 있으면 자주 틀리게 들리는 발음과
 * 헷갈리는 말("서비스")도 함께 쓴다. exclude: 사용자가 "이 말에는 깨지 마"라고 정한 발음.
 */
export function detectWakeWord(text: string, extraVariants: string[] = [], threshold = 0.72, wakeWords: string[] = ['자비스'], exclude: string[] = []): WakeResult {
  const own = wakeWords.map((w) => compact(w).toLowerCase()).filter(Boolean);
  const jarvis = own.includes('자비스');
  const variants = [...new Set([...own, ...(jarvis ? WAKE_BASE : []), ...extraVariants.map((v) => compact(v).toLowerCase())])].filter(Boolean);
  const excluded = new Set([...(jarvis ? WAKE_EXCLUDE : []), ...exclude.map((x) => compact(x).toLowerCase())].filter(Boolean));
  const longest = Math.max(5, ...variants.map((v) => v.length + 1));
  const words = normalizeSpaces(text.replace(/[.,!?~…"'“”]/g, ' ')).split(' ').filter(Boolean);
  let best: WakeResult = { found: false, rest: '', score: 0 };
  for (let i = 0; i < words.length; i++) {
    // 두 단어로 된 호출어("헤이 자비스")와 띄어 쓴 인식 결과("프라이 데이")도 찾도록 다음 단어와 붙여서도 검사
    for (const span of [1, 2]) {
      if (i + span > words.length) continue;
      const w = words.slice(i, i + span).join('').toLowerCase();
      // "자비스야", "자비스님", "자비스," 등 조사/호칭 허용: 앞부분을 검사
      const candidates = new Set<string>([w]);
      for (let len = 2; len <= Math.min(longest, w.length); len++) candidates.add(w.slice(0, len));
      for (const c of candidates) {
        if (excluded.has(c) || excluded.has(w)) continue;
        for (const v of variants) {
          const s = c === v ? 1 : similarity(c, v);
          if (s > best.score) {
            const suffix = w.slice(c.length).replace(/^(야|아|님|씨|요)/, '');
            const rest = normalizeSpaces([suffix, ...words.slice(i + span)].join(' '));
            best = { found: s >= threshold, rest, score: s };
          }
        }
      }
    }
    if (best.score >= 0.999) break;
  }
  if (!best.found) best.rest = '';
  return best;
}

/**
 * 호출어 등록: 들린 글에서 호출어에 가장 가까운 부분(한 단어 또는 붙은 두세 단어)을 찾는다.
 * 예: 호출어 "프라이데이", 들린 글 "브라이 데이" → { heard: "브라이 데이", score: 0.8 }
 */
export function bestWakeMatch(text: string, wakeWord: string): { heard: string; score: number } {
  const target = compact(wakeWord).toLowerCase();
  const words = normalizeSpaces(text.replace(/[.,!?~…"'“”]/g, ' ')).split(' ').filter(Boolean);
  let best = { heard: '', score: 0 };
  for (let i = 0; i < words.length; i++) {
    for (const span of [1, 2, 3]) {
      if (i + span > words.length) continue;
      const whole = words.slice(i, i + span).join(' ');
      // 부를 때 붙인 "야/님"은 떼고 비교 ("자비스야" → "자비스"). 단 호출어 자체가 그 글자로 끝나면("비서야") 떼지 않음
      for (const heard of new Set([whole, whole.replace(/(야|아|님|씨|요)$/, '')])) {
        if (!heard) continue;
        const c = compact(heard).toLowerCase();
        const s = c === target ? 1 : similarity(c, target);
        if (s > best.score || (s === best.score && heard.length > best.heard.length)) best = { heard, score: s };
      }
    }
  }
  return best;
}

/** 들린 그대로의 글(발음 사전으로 고치기 전)에 "깨지 않을 말"이 들어 있는지 (한 단어 또는 붙은 두 단어) */
export function hasExcludedWake(rawText: string, exclude: string[]): boolean {
  if (!exclude.length) return false;
  const ex = new Set(exclude.map((x) => compact(x).toLowerCase()).filter(Boolean));
  const words = normalizeSpaces(rawText.replace(/[.,!?~…"'“”]/g, ' ')).split(' ').filter(Boolean).map((w) => compact(w).toLowerCase());
  for (let i = 0; i < words.length; i++) {
    for (const w of [words[i], words[i] + (words[i + 1] ?? '')]) {
      if (ex.has(w) || ex.has(w.replace(/(야|아|님|씨|요)$/, ''))) return true;
    }
  }
  return false;
}

// 호출어로 쓰기에는 평소에 너무 자주 하는 말 (오작동 경고)
const COMMON_WORDS = ['안녕', '안녕하세요', '여보세요', '엄마', '아빠', '여보', '자기야', '오늘', '내일', '저기', '저기요', '여기요', '이봐', '야', '친구', '선생님', '사장님', '아니', '그래', '알았어', '좋아', '시작', '멈춰', '확인', '네', '응'];

/** 호출어 입력 정리: 앞뒤 공백, 연속 공백, 기호 제거. 한글·영문·숫자·공백만, 12자까지 */
export function normalizeWakeWord(s: string): string {
  return normalizeSpaces(String(s ?? '').replace(/[^\p{L}\p{N}\s]/gu, ' ')).slice(0, 12).trim();
}

/** 새 호출어에 대한 경고 (빈 배열이면 문제 없음) */
export function wakeWordWarnings(word: string): string[] {
  const w = compact(normalizeWakeWord(word));
  const out: string[] = [];
  if (!w) return ['호출어를 입력하세요.'];
  const hangul = (w.match(/[가-힣]/g) ?? []).length;
  const syllables = hangul + Math.ceil(w.replace(/[가-힣]/g, '').length / 2);
  if (syllables < 3) out.push('짧은 호출어는 다른 말에 잘못 반응하기 쉽습니다. 3음절 이상을 권합니다.');
  if (COMMON_WORDS.includes(w)) out.push('평소에 자주 하는 말이라 부르지 않았는데도 깨어날 수 있습니다.');
  else if (COMMON_WORDS.some((c) => c.length >= 2 && similarity(w, c) >= 0.8)) out.push('자주 하는 말과 발음이 비슷해 잘못 반응할 수 있습니다.');
  if (compact(w) !== '자비스' && similarity(w, '서비스') >= 0.72) out.push('"서비스"와 발음이 비슷합니다.');
  return out;
}

// 한국어 문장이 끝났다고 볼 수 있는 어미 (평서/의문/명령/청유)
const ENDINGS = [
  '요', '다', '까', '죠', '지', '니', '냐', '래', '줘', '봐', '해', '라', '자', '네', '군', '나', '야', '어', '아', '세요', '해줘', '알려줘',
  '할래', '거야', '건데', '했어', '했지', '맞아', '아니', '그래', '좋아', '싫어', '고마워', '감사', '끝', '됐어', '그만', '멈춰', '정지',
];
const DANGLING = ['그리고', '그래서', '근데', '그런데', '그러니까', '음', '어', '저', '그', '그게', '만약', '왜냐하면', '하고', '랑', '이랑', '에서', '으로', '를', '을', '이', '가', '은', '는', '의', '도', '와', '과'];

/**
 * 문장이 완결되었는지 추정. 미완결이면 사용자가 생각 중인 것으로 보고 설정된 대기 시간(기본 10초)까지 기다린다.
 */
export function isSentenceComplete(text: string): boolean {
  const t = normalizeSpaces(text);
  if (!t) return false;
  if (/[?!.]$/.test(t) && !/\.\.\.$|…$/.test(t)) {
    // 마침표가 있어도 마지막 단어가 접속사면 미완결
    const last = t.replace(/[?!.]+$/, '').split(' ').pop() ?? '';
    return !DANGLING.includes(last);
  }
  if (/(\.\.\.|…|,)$/.test(t)) return false;
  const words = t.split(' ');
  const last = words[words.length - 1];
  if (DANGLING.includes(last)) return false;
  // 짧은 명령/대답 (예: "응", "그만", "날씨")도 완결로 본다
  if (words.length === 1 && last.length <= 3) return true;
  return ENDINGS.some((e) => last.endsWith(e));
}

/** 반복되는 말 정리: "그 그 그거" → "그거", "날씨 날씨 알려줘" → "날씨 알려줘" */
export function collapseRepeats(text: string): string {
  const words = normalizeSpaces(text).split(' ').filter(Boolean);
  const out: string[] = [];
  for (const w of words) {
    const prev = out[out.length - 1];
    if (prev !== undefined && (prev === w || (w.startsWith(prev) && prev.length <= 2 && w.length > prev.length))) {
      // 같은 단어 반복이거나 말더듬("그 그거")이면 앞의 것을 대체
      out[out.length - 1] = w;
      continue;
    }
    out.push(w);
  }
  // 구 단위 반복 (whisper 반복 환각 포함): "A B A B A B" → "A B"
  let joined = out.join(' ');
  for (let n = 1; n <= 6; n++) {
    const re = new RegExp(`((?:\\S+\\s+){${n - 1}}\\S+)(?:\\s+\\1){1,}`, 'g');
    joined = joined.replace(re, '$1');
  }
  return joined;
}

// 무음/잡음에서 whisper가 자주 만들어내는 한국어 환각 문장
const HALLUCINATIONS = [
  '시청해주셔서 감사합니다', '시청해 주셔서 감사합니다', '구독과 좋아요', '구독 좋아요', 'mbc 뉴스', 'kbs 뉴스', '이 영상은',
  '자막 제공', '자막은', '다음 영상에서', '감사합니다 감사합니다', 'thank you for watching', '[음악]', '(음악)', '[박수]', '♪',
];

export function stripHallucinations(text: string): string {
  // 출력이 중간에 잘려 생긴 깨진 글자(�) 제거
  let t = text.replace(/\uFFFD+/g, ' ');
  for (const h of HALLUCINATIONS) {
    const re = new RegExp(h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    t = t.replace(re, ' ');
  }
  // [음악], (박수), (시청해 주시기 바랍니다) 같은 whisper의 괄호 주석은 사용자가 한 말이 아니므로 제거
  t = t.replace(/\[[^\]]*\]|\([^)]*\)|（[^）]*）|♪+/g, ' ');
  return normalizeSpaces(t);
}

export interface DictEntry {
  id?: number;
  heard: string;
  intended: string;
  confirmed?: boolean;
  count?: number;
}

export interface Correction {
  from: string;
  to: string;
  kind: 'dictionary' | 'fuzzy-dictionary' | 'phrase';
}

/**
 * 개인 발음 사전 적용.
 * 1) 사용자가 확인한 항목은 정확히 일치하면 치환
 * 2) 자모 유사도가 매우 높은 단어(0.85 이상)도 확인된 항목에 한해 치환
 * 3) 자주 쓰는 표현(phrases)과 문장 전체가 거의 같으면 그 표현으로 보정
 */
export function applyPersonalCorrections(
  text: string,
  dictionary: DictEntry[],
  phrases: string[] = [],
): { text: string; corrections: Correction[] } {
  const corrections: Correction[] = [];
  let out = text;
  const confirmed = dictionary.filter((d) => d.confirmed !== false && d.heard && d.intended);
  confirmed.sort((a, b) => b.heard.length - a.heard.length);
  for (const d of confirmed) {
    if (out.includes(d.heard)) {
      out = out.split(d.heard).join(d.intended);
      corrections.push({ from: d.heard, to: d.intended, kind: 'dictionary' });
    }
  }
  // 단어 단위 퍼지 보정 (2음절 이상 단어만, 오보정 방지)
  const words = out.split(' ');
  let changed = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (compact(w).length < 2) continue;
    for (const d of confirmed) {
      if (d.heard.includes(' ') || compact(d.heard).length < 2) continue;
      if (w === d.intended) continue;
      // 조사가 붙은 경우 ("자빗스야") 앞부분만 비교
      const core = w.slice(0, d.heard.length);
      const tail = w.slice(d.heard.length);
      if (core !== d.intended && similarity(core, d.heard) >= 0.85) {
        corrections.push({ from: core, to: d.intended, kind: 'fuzzy-dictionary' });
        words[i] = d.intended + tail;
        changed = true;
        break;
      }
    }
  }
  if (changed) out = words.join(' ');
  // 자주 쓰는 표현 보정: 짧은 문장(15자 이하)에서만, 유사도 0.8 이상
  if (compact(out).length <= 15) {
    let best = { p: '', s: 0 };
    for (const p of phrases) {
      const s = similarity(out, p);
      if (s > best.s) best = { p, s };
    }
    if (best.p && best.s >= 0.8 && best.s < 1 && compact(best.p) !== compact(out)) {
      corrections.push({ from: out, to: best.p, kind: 'phrase' });
      out = best.p;
    }
  }
  return { text: normalizeSpaces(out), corrections };
}

/** 전체 후처리 파이프라인 */
export function postProcessTranscript(
  raw: string,
  opts: { dictionary?: DictEntry[]; phrases?: string[]; correction?: boolean } = {},
): { text: string; corrections: Correction[] } {
  let t = stripHallucinations(raw);
  t = collapseRepeats(t);
  if (opts.correction === false) return { text: t, corrections: [] };
  return applyPersonalCorrections(t, opts.dictionary ?? [], opts.phrases ?? []);
}

/** 자비스 자신의 음성이 마이크로 다시 들어와 인식된 것인지 판단 (자체 음성 오인식 방지) */
export function isSelfEcho(transcript: string, recentJarvisSpeech: string[], threshold = 0.6): boolean {
  const t = compact(transcript);
  if (t.length < 4) return false;
  for (const said of recentJarvisSpeech) {
    const s = compact(said);
    if (!s) continue;
    if (s.includes(t)) return true;
    // 긴 답변의 일부만 들어온 경우: 슬라이딩 윈도우로 비교
    const win = t.length;
    for (let i = 0; i + win <= s.length + 2; i += Math.max(1, Math.floor(win / 3))) {
      if (similarity(t, s.slice(i, i + win)) >= threshold + 0.15) return true;
    }
    if (similarity(t, s) >= threshold + 0.2) return true;
  }
  return false;
}

/** 답변 텍스트를 TTS용 문장 단위로 나눈다 */
export function splitSentences(text: string): string[] {
  // 숫자 사이의 점(1.5, 0.033)은 문장 끝이 아님 (문장마다 음성을 만들 때 "1." / "5리터"로 나뉘던 문제)
  return (text.match(/(?:[^.!?。\n]|\.(?=\d))+[.!?。]*|\n+/g) ?? [])
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** 목소리 등록용 예문: 받침, 된소리, 긴 문장, 짧은 단어를 골고루 포함 */
export const ENROLL_SENTENCES = [
  '자비스, 오늘 날씨 알려줘.',
  '내일 아침 일곱 시에 깨워줘.',
  '음악 소리 조금만 줄여줘.',
  '어제 이야기한 내용 다시 설명해줘.',
  '고마워, 이제 대기 모드로 가.',
];

/**
 * 읽어야 할 문장(expected)과 실제 인식 결과(heard)를 단어 단위로 맞춰보고
 * 다르게 인식된 단어를 발음 사전 후보로 제안한다. (사용자 확인 후 저장)
 */
export function proposeCorrections(expected: string, heard: string): Array<{ heard: string; intended: string; score: number }> {
  const clean = (s: string) => normalizeSpaces(s.replace(/[.,!?~…"'“”]/g, ' ')).split(' ').filter(Boolean);
  const E = clean(expected);
  const H = clean(heard);
  const n = E.length, m = H.length;
  // DP 정렬: 치환 비용 = 1 - 유사도, 삽입/삭제 비용 = 0.8
  const D: number[][] = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j * 0.8 : j === 0 ? i * 0.8 : 0)));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    D[i][j] = Math.min(D[i - 1][j] + 0.8, D[i][j - 1] + 0.8, D[i - 1][j - 1] + (1 - similarity(E[i - 1], H[j - 1])));
  }
  const out: Array<{ heard: string; intended: string; score: number }> = [];
  let i = n, j = m;
  while (i > 0 && j > 0) {
    const sub = D[i - 1][j - 1] + (1 - similarity(E[i - 1], H[j - 1]));
    if (Math.abs(D[i][j] - sub) < 1e-9) {
      const e = E[i - 1], h = H[j - 1];
      const s = similarity(e, h);
      if (compact(e) !== compact(h) && s >= 0.35) out.unshift({ heard: h, intended: e, score: Math.round(s * 100) / 100 });
      i--; j--;
    } else if (Math.abs(D[i][j] - (D[i - 1][j] + 0.8)) < 1e-9) i--;
    else j--;
  }
  return out;
}

// ---------------- 반복 발화로 잘못 들은 단어 찾기 ----------------

/**
 * 사용자가 바로 이어서 거의 같은 문장을 다시 말했다면, 자비스가 처음 말을 잘못 알아들었을 가능성이 높다.
 * 두 인식 결과에서 발음이 비슷한데 다르게 적힌 단어 쌍을 돌려준다 (처음 들은 말 → 다시 들은 말).
 * 예: "오늘 날시 알려줘" → "오늘 날씨 알려줘"  ⇒ [{ heard: '날시', intended: '날씨' }]
 * "오늘 날씨" → "내일 날씨"처럼 발음이 다른 단어는 다른 질문으로 보고 제외한다.
 */
export function detectRepeatMisrecognition(first: string, second: string): Array<{ heard: string; intended: string; score: number }> | null {
  const a = compact(first), b = compact(second);
  if (!a || !b || a === b) return null;
  if (a.length < 3 || b.length < 3) return null;
  if (similarity(first, second) < 0.6) return null;
  const pairs = proposeCorrections(second, first).filter((p) => p.score >= 0.5 && compact(p.heard).length >= 1);
  return pairs.length ? pairs : null;
}

const YES = ['응', '어', '네', '예', '맞아', '맞아요', '맞습니다', '그래', '그래요', '응응', '네네', '맞아 그거', '그거야', '그렇지', '오케이'];
const NO = ['아니', '아니야', '아니요', '아뇨', '틀렸어', '아니에요', '노', '그거 아니야', '아닌데'];

/** 확인 질문에 대한 대답: true=예, false=아니요, null=판단 불가(새로운 말) */
export function parseYesNo(text: string): boolean | null {
  const t = compact(text);
  if (!t || t.length > 8) return null;
  if (NO.some((n) => t === compact(n) || t.startsWith(compact(n)))) return false;
  const yes = YES.map(compact);
  if (yes.includes(t)) return true;
  // "네 맞아요", "응 그래" 처럼 예+예 조합, 또는 "맞아요 그거" 처럼 두 글자 이상 예로 시작
  for (const y of yes) {
    if (!t.startsWith(y)) continue;
    const rest = t.slice(y.length);
    if (!rest || yes.includes(rest) || y.length >= 2) return true;
  }
  return null;
}

export interface RecognitionRow { raw: string; corrected: string; ts: number }

/**
 * 인식 기록에서 "추천 교정" 목록을 만든다.
 * 30초 안에 거의 같은 문장을 다시 말한 경우의 단어 차이를 모아 자주 나온 순서로 정렬한다.
 */
export function suggestCorrections(rows: RecognitionRow[], existingHeard: string[] = [], limit = 20, windowMs = 30000) {
  const sorted = [...rows].sort((x, y) => x.ts - y.ts);
  const map = new Map<string, { heard: string; intended: string; count: number; example: string }>();
  const skip = new Set(existingHeard.map((h) => compact(h)));
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1], cur = sorted[i];
    if (cur.ts - prev.ts > windowMs) continue;
    const pairs = detectRepeatMisrecognition(prev.corrected || prev.raw, cur.corrected || cur.raw);
    if (!pairs) continue;
    for (const p of pairs) {
      if (skip.has(compact(p.heard))) continue;
      const key = p.heard + '→' + p.intended;
      const e = map.get(key) ?? { heard: p.heard, intended: p.intended, count: 0, example: `${prev.corrected || prev.raw} → ${cur.corrected || cur.raw}` };
      e.count++;
      map.set(key, e);
    }
  }
  return [...map.values()].sort((x, y) => y.count - x.count).slice(0, limit);
}
