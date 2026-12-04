// 한국어 문장 다듬기, 자막 나누기, 강조 단어, 시간 표기 (순수 함수)
import type { Segment } from './types';

/** 자주 틀리는 맞춤법 (확실한 것만. 문맥이 필요한 것은 고치지 않는다) */
const SPELLING: Array<[RegExp, string]> = [
  [/되요/g, '돼요'], [/됬/g, '됐'], [/할께/g, '할게'], [/갈께/g, '갈게'], [/몇일/g, '며칠'], [/어떻해/g, '어떡해'],
  [/웬지/g, '왠지'], [/금새/g, '금세'], [/오랫만/g, '오랜만'], [/희안/g, '희한'], [/어의없/g, '어이없'], [/설겆이/g, '설거지'],
];

export interface FixResult { text: string; changes: string[] }

/** 띄어쓰기·문장부호 정리와 확실한 맞춤법 교정. 바꾼 내용을 함께 돌려준다 */
export function fixKorean(input: string): FixResult {
  const changes: string[] = [];
  let t = input.replace(/[​﻿]/g, '').replace(/\s+/g, ' ').trim();
  const spaced = t.replace(/\s+([,.!?…~])/g, '$1').replace(/([,!?])(?=[가-힣A-Za-z0-9])/g, '$1 ').replace(/\.(?=[가-힣])/g, '. ');
  if (spaced !== t) { changes.push('띄어쓰기/문장부호'); t = spaced; }
  for (const [re, rep] of SPELLING) {
    const n = t.replace(re, rep);
    if (n !== t) { changes.push(`맞춤법 ${re.source}→${rep}`); t = n; }
  }
  t = t.replace(/([!?.])\1{2,}/g, '$1$1');
  return { text: t, changes };
}

/** 음성 인식이 무음에서 지어내는 흔한 문구 */
const HALLUCINATIONS = [/시청해\s*주셔서\s*감사합니다/, /구독과\s*좋아요/, /^\s*\[.*\]\s*$/, /^\s*\(.*\)\s*$/, /^[\s.…♪~-]*$/, /MBC|KBS|SBS 뉴스/];

export function cleanSegments(segs: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const s of segs) {
    const text = fixKorean(s.text).text;
    if (!text || HALLUCINATIONS.some((re) => re.test(text))) continue;
    if (s.end - s.start < 0.15) continue;
    const prev = out[out.length - 1];
    // 같은 문장이 연속으로 반복되면(인식 오류) 하나로 합친다
    if (prev && prev.text === text) { prev.end = Math.max(prev.end, s.end); continue; }
    out.push({ start: s.start, end: s.end, text });
  }
  return out;
}

/** 갈등·감정·반전 단어 (점수와 노란색 강조에 사용) */
export const KEYWORDS = [
  '죽', '살려', '살인', '범인', '배신', '복수', '거짓말', '비밀', '진실', '증거', '돈', '사랑', '미안', '용서', '왜', '안 돼', '그만',
  '끝', '마지막', '처음', '의심', '기록', '경찰', '검사', '형사', '사건', '피해자', '이혼', '결혼', '아이', '엄마', '아버지', '아빠', '회장',
  '해고', '복수', '협박', '납치', '도망', '숨기', '사라', '찾았', '몰라', '믿었', '어쩔 수 없', '시작', '절대', '약속', '눈물', '혼자',
];

export function keywordHits(text: string): string[] {
  return KEYWORDS.filter((k) => text.includes(k));
}

/** 강조할 단어 하나: 핵심 단어가 들어 있는 어절 (조사 포함) */
export function pickEmphasis(text: string): string | null {
  const words = text.split(/\s+/);
  for (const k of KEYWORDS) {
    const w = words.find((x) => x.includes(k) && x.replace(/[^가-힣A-Za-z0-9]/g, '').length >= 1);
    if (w) return w.replace(/[,.!?…"'“”]+$/g, '').replace(/^["'“”]+/, '');
  }
  return null;
}

/** 화면 폭에 맞게 최대 2줄로 나눈다. 넘치면 여러 조각으로 나눈다 */
export function wrapLines(text: string, maxChars: number): string[][] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? cur + ' ' + w : w;
    if (visualLen(next) > maxChars && cur) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  // 한 단어가 너무 길면 글자 단위로 자른다
  const fixed = lines.flatMap((l) => (visualLen(l) <= maxChars * 1.3 ? [l] : chunkChars(l, maxChars)));
  const chunks: string[][] = [];
  for (let i = 0; i < fixed.length; i += 2) chunks.push(fixed.slice(i, i + 2));
  // 마지막 조각이 한 줄짜리 짧은 꼬리면 앞 조각 균형을 맞추지 않고 그대로 둔다 (읽는 흐름 유지)
  return chunks;
}

function chunkChars(s: string, n: number): string[] {
  const out: string[] = [];
  const chars = [...s];
  for (let i = 0; i < chars.length; i += n) out.push(chars.slice(i, i + n).join(''));
  return out;
}

/** 한글은 1, 영문·숫자·공백은 0.55로 센다 (자막 폭 추정) */
export function visualLen(s: string): number {
  let n = 0;
  for (const ch of s) n += /[가-힣ㄱ-ㅎㅏ-ㅣ一-龥]/.test(ch) ? 1 : 0.55;
  return n;
}

/** 텍스트 조각들에 길이(글자 수) 비례로 시간을 나눈다 */
export function splitTiming(start: number, end: number, parts: string[]): Array<{ start: number; end: number; text: string }> {
  const total = parts.reduce((a, p) => a + Math.max(1, visualLen(p)), 0);
  let t = start;
  return parts.map((p, i) => {
    const d = ((end - start) * Math.max(1, visualLen(p))) / total;
    const seg = { start: t, end: i === parts.length - 1 ? end : t + d, text: p };
    t += d;
    return seg;
  });
}

export function srtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)},${String(ms % 1000).padStart(3, '0')}`;
}

export function assTime(sec: number): string {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000), m = Math.floor((cs % 360000) / 6000), s = Math.floor((cs % 6000) / 100);
  return `${h}:${pad(m)}:${pad(s)}.${pad(cs % 100)}`;
}

export function clock(sec: number): string {
  const s = Math.max(0, sec);
  return `${pad(Math.floor(s / 60))}:${(s % 60).toFixed(1).padStart(4, '0')}`;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function parseSrt(src: string): Segment[] {
  const out: Segment[] = [];
  const blocks = src.replace(/\r/g, '').replace(/^﻿/, '').split(/\n\s*\n/);
  const tm = (s: string) => {
    const m = s.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
    return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, '0').slice(0, 3) / 1000 : NaN;
  };
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => l.trim() !== '');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, z] = lines[i].split('-->');
    const start = tm(a), end = tm(z);
    const text = lines.slice(i + 1).join(' ').replace(/<[^>]+>/g, '').replace(/\{[^}]*\}/g, '').trim();
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && text) out.push({ start, end, text });
  }
  return out;
}

export function toSrt(entries: Array<{ start: number; end: number; text: string }>): string {
  return entries.map((e, i) => `${i + 1}\n${srtTime(e.start)} --> ${srtTime(e.end)}\n${e.text}\n`).join('\n');
}

/** 대사를 그대로 인용할 때 쓰는 짧은 구절 (문장 하나, 최대 n자) */
export function shortQuote(text: string, n = 18): string {
  const first = text.split(/(?<=[.!?])\s+/)[0].replace(/[.]+$/, '');
  if (visualLen(first) <= n) return first;
  const words = first.split(' ');
  let q = '';
  for (const w of words) { if (visualLen(q + ' ' + w) > n) break; q = q ? q + ' ' + w : w; }
  return (q || [...first].slice(0, n).join('')) + '…';
}
