// 개인 기억: 사용자가 직접 말한 사실을 (동의를 받아) 저장하고, AI 답변에 반영한다.
import { compact, normalizeSpaces, similarity } from './korean';

export type MemoryIntent =
  | { kind: 'mem_add'; text: string }
  | { kind: 'mem_list' }
  | { kind: 'mem_delete'; query: string }
  | { kind: 'mem_clear' };

const SAVE_WORDS = /\s*(?:이?라고\s*)?(?:꼭\s*)?(?:기억해\s*(?:줘|둬|두세요|주세요|줄래)?|기억\s*해\s*(?:줘|둬)|기억해둬|기억하세요|잊지\s*마)\s*$/;

export function parseMemoryIntent(text: string): MemoryIntent | null {
  const raw = normalizeSpaces(text.replace(/[.!?~]+$/g, ''));
  const c = compact(raw);
  if (!c) return null;
  if (/^(내|제|나에\s*대한|나에\s*관한)?\s*기억(을|를)?\s*(다|전부|모두)\s*(지워|삭제|잊어)/.test(raw)) return { kind: 'mem_clear' };
  if (/^(내|제)\s*기억(을|를)?\s*(다\s*|전부\s*)?(알려|말해|읽어|보여|들려)|^(나에\s*대해|나에\s*대해서)\s*(뭘|무엇을|뭐)\s*(알아|기억해)|^뭐\s*기억하고\s*있어|^기억\s*목록/.test(raw)) return { kind: 'mem_list' };
  const del = raw.match(/^(.+?)\s*(?:라는|이라는|에\s*대한|관련)?\s*기억(?:을|를)?\s*(?:지워|삭제해|잊어)\s*(?:줘|버려|주세요)?$/);
  if (del && del[1] && !/^(내|제|다|전부|모두)$/.test(del[1].trim())) return { kind: 'mem_delete', query: del[1].trim() };
  if (SAVE_WORDS.test(raw)) {
    const body = raw.replace(SAVE_WORDS, '').replace(/(이?라고|을|를|것을|걸)$/, '').trim();
    // "내 이름 기억해?"는 저장하라는 말이 아니라 기억하는지 묻는 말 (물음표, 또는 "내 ○○"뿐이고 내용이 없음)
    if (/[?？]\s*$/.test(text) || /^(내|제|나의|저의)\s*\S+$/.test(body)) return null;
    // "기억해"만 말한 경우나 너무 짧은 내용은 제외
    if (compact(body).length >= 3) return { kind: 'mem_add', text: body };
  }
  return null;
}

/**
 * 대화 중 사용자가 자기 자신에 대해 말한 사실인지 판단 (질문·명령은 제외).
 * 이런 문장은 자동 저장하지 않고 "기억해 둘까요?"라고 물어본다.
 */
export function detectPersonalFact(text: string): string | null {
  const t = normalizeSpaces(text.replace(/[.!~]+$/g, ''));
  if (!t || /[?？]$/.test(t)) return null;
  if (compact(t).length < 5 || compact(t).length > 60) return null;
  // 질문/요청 어미 제외
  if (/(까|니|냐|나요|래|줘|주세요|줄래|할까|어때|뭐야|뭐지|알려|해봐|해줘|할래)$/.test(t)) return null;
  if (/(누구|언제|어디|무엇|뭐|왜|어떻게|몇)/.test(t)) return null;
  // 나/저에 대한 서술: "나는 ~", "내 ~", "저는 ~", "제 ~", "나 ~ 해"
  if (!/^(나는|난|나|내가|내|저는|전|저|제가|제|우리\s*(집|가족|아이|엄마|아빠|강아지|고양이))\s/.test(t + ' ')) return null;
  // 서술형 어미 (평서문)
  if (!/(다|야|이야|요|어|아|해|돼|거든|있어|없어|좋아|싫어|가|와|해요|예요|이에요|입니다|습니다|했어|할거야|할 거야)$/.test(t)) return null;
  return t;
}

/** AI에게 줄 형태로 바꾸기: "내 이름은 동준이야" → "사용자 이름은 동준이야" */
export function toPromptFact(text: string): string {
  return text
    .replace(/^(나는|난|저는|전)\s+/, '사용자는 ')
    .replace(/^(내가|제가)\s+/, '사용자가 ')
    .replace(/^(내|제)\s+/, '사용자의 ')
    .replace(/^(나|저)\s+/, '사용자는 ');
}

export interface MemoryRow { id: number; text: string; importance: number; created: number; lastUsed: number }

/** 중요도 → 최근 순으로 최대 n개 */
export function pickMemories(rows: MemoryRow[], n = 20): MemoryRow[] {
  return [...rows].sort((a, b) => b.importance - a.importance || b.lastUsed - a.lastUsed || b.id - a.id).slice(0, n);
}

export function memoryPrompt(rows: MemoryRow[], summary?: string): string {
  const parts: string[] = [];
  if (rows.length) parts.push('사용자에 대해 기억하고 있는 사실 (필요할 때만 자연스럽게 활용):\n' + pickMemories(rows).map((r) => '- ' + toPromptFact(r.text)).join('\n'));
  if (summary) parts.push('이전 대화 요약:\n' + summary);
  return parts.join('\n\n');
}

/** "매운 음식 기억 지워" → 가장 비슷한 기억 찾기 */
export function findMemory(rows: MemoryRow[], query: string): MemoryRow | null {
  const q = compact(query);
  let best: { r: MemoryRow; s: number } | null = null;
  for (const r of rows) {
    const s = compact(r.text).includes(q) ? 1 : similarity(query, r.text);
    if (!best || s > best.s) best = { r, s };
  }
  return best && best.s >= 0.45 ? best.r : null;
}
