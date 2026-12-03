// 후킹 제목 5종 + 유튜브 업로드 정보 (쇼츠/일반 제목, 설명, 해시태그, 검색 태그, 고정 댓글, 썸네일 문구, 작품명·회차)
// 원본 대사만 인용하고, 원본에 없는 인용이 들어간 AI 문장은 버린다. 확인되지 않은 작품명·회차는 "확인 불가"로 표시한다.
import { generateJson } from './ai';
import { GENRE_LABEL, type Genre } from './options';
import { GENRE_PROFILES } from './genres';
import { groundedQuote } from './script';
import { fixKorean, keywordHits, shortQuote, visualLen } from './text';
import type { SectionId } from './types';

export type HookType = 'thriller' | 'curiosity' | 'twist' | 'cider' | 'touching';
export const HOOK_TYPE_LABEL: Record<HookType, string> = { thriller: '스릴러형', curiosity: '궁금증형', twist: '반전형', cider: '사이다형', touching: '감동형' };
export const HOOK_TYPES = Object.keys(HOOK_TYPE_LABEL) as HookType[];

export interface HookTitle { type: HookType; label: string; text: string }

export interface UploadPack {
  hookTitles: HookTitle[];
  recommendedHook: number;
  shortsTitles: string[];
  longTitles: string[];
  bestTitle: string;
  description: string;
  hashtags: string[];
  searchTags: string[];
  pinnedComments: string[];
  thumbnailTexts: string[];
  narration: Partial<Record<SectionId, string>>;
  workTitle: string;
  episode: string;
  source: string;
}

export interface MetaContext {
  genre: Genre;
  /** 후킹 대사 (원본 그대로) */
  hookLine: string;
  /** 가장 강한 장면 대사 */
  climaxLine: string;
  lastLine: string;
  allText: string;
  workTitle: string;
  episode: string;
  credit: string;
  sourceUrl?: string;
}

const uniq = <T>(xs: T[]) => [...new Set(xs)];
const q = (s: string, n = 14) => (s ? shortQuote(s, n) : '');

/** 원본 대사 인용 기반 기본 문안 (AI 없이도 동작) */
export function templatePack(c: MetaContext): UploadPack {
  const hq = q(c.hookLine), cq = q(c.climaxLine), lq = q(c.lastLine);
  const work = c.workTitle.trim() || '확인 불가';
  const ep = c.episode.trim() || '확인 불가';
  const hookTitles: HookTitle[] = [
    { type: 'thriller', label: HOOK_TYPE_LABEL.thriller, text: hq ? `"${hq}" 그 말의 진짜 의미` : '모두가 숨기고 있던 단 하나' },
    { type: 'curiosity', label: HOOK_TYPE_LABEL.curiosity, text: '이 한마디가 모든 걸 바꿨다' },
    { type: 'twist', label: HOOK_TYPE_LABEL.twist, text: cq ? `"${cq}" 아무도 예상 못 했다` : '마지막에 모든 게 뒤집힌다' },
    { type: 'cider', label: HOOK_TYPE_LABEL.cider, text: '참고 참다 결국 터졌다' },
    { type: 'touching', label: HOOK_TYPE_LABEL.touching, text: lq ? `"${lq}" 끝내 전한 진심` : '끝내 전하지 못한 진심' },
  ];
  const favored: Record<Genre, HookType> = {
    thriller: 'thriller', crime: 'thriller', horror: 'thriller', medical: 'curiosity', action: 'cider', revenge: 'cider', cider: 'cider',
    twist: 'twist', affair: 'twist', touching: 'touching', family: 'touching', romance: 'touching', comedy: 'curiosity', historical: 'curiosity', trailer: 'thriller',
  };
  const recommendedHook = HOOK_TYPES.indexOf(favored[c.genre]);
  const g = GENRE_LABEL[c.genre];
  const shortsTitles = [
    hookTitles[recommendedHook].text,
    cq ? `"${cq}" 이 말이 나온 순간` : '모든 것이 바뀐 순간',
    hq ? `"${hq}" 끝까지 봐야 하는 이유` : '끝까지 봐야 하는 이유',
    `${g} 드라마 명장면, 결말을 예상하셨나요?`,
    lq ? `"${lq}" 마지막 한마디` : '마지막 한마디의 의미',
  ].map((t) => (visualLen(t) > 45 ? t.slice(0, 44) : t));
  const workTag = work !== '확인 불가' ? `${work}${ep !== '확인 불가' ? ' ' + ep : ''} ` : '';
  const longTitles = [
    `${workTag}${g} 명장면 몰아보기 | ${cq ? `"${cq}"` : '모든 것이 바뀐 순간'}`,
    `${workTag}핵심 장면 정리 | 이 장면이 레전드인 이유`,
    `${workTag}${hq ? `"${hq}"` : '그 한마디'} 이후 벌어진 일`,
    `${workTag}${g} 드라마 하이라이트 | 결말까지 한 번에`,
    `${workTag}명장면 다시보기 | 여러분의 선택은?`,
  ];
  const kws = uniq(keywordHits(c.allText)).filter((k) => k.length >= 2).slice(0, 6);
  const hashtags = uniq(['#shorts', '#쇼츠', '#드라마', '#드라마쇼츠', '#명장면', '#드라마명장면', `#${g.replace(/\s/g, '')}`, '#kdrama',
    ...(work !== '확인 불가' ? ['#' + work.replace(/\s/g, '')] : []), ...kws.map((k) => '#' + k.replace(/\s/g, '')),
    '#드라마추천', '#레전드장면', '#몰입', '#하이라이트', '#드라마클립', '#한국드라마', '#명대사', '#드라마리뷰', '#koreandrama', '#드라마장면']).slice(0, 15);
  const searchTags = uniq(['드라마', '드라마 쇼츠', '드라마 명장면', `${g} 드라마`, '한국 드라마', 'kdrama', '명장면', '드라마 하이라이트',
    ...(work !== '확인 불가' ? [work, `${work} 명장면`, `${work} ${ep !== '확인 불가' ? ep : '하이라이트'}`] : []),
    ...kws.map((k) => '드라마 ' + k), '드라마 요약', '드라마 추천', '드라마 결말', '레전드 장면', '몰입감', '드라마 클립', 'shorts', '쇼츠', '명장면 모음', '명대사', '드라마 명대사', '드라마 장면', 'korean drama', '드라마 리뷰']).slice(0, 20);
  const pinnedComments = [
    '여러분이라면 이 상황에서 어떤 선택을 하셨을까요?',
    cq ? `"${cq}" 이 대사, 어떻게 들리셨나요?` : '가장 기억에 남는 장면은 무엇이었나요?',
    '다음 명장면이 궁금하다면 구독하고 기다려 주세요.',
  ];
  const thumbnailTexts = uniq([cq ? q(c.climaxLine, 9) : '그 한마디', '이 말의 의미는?', '결말 주의']).slice(0, 3);
  const prof = GENRE_PROFILES[c.genre];
  return {
    hookTitles, recommendedHook, shortsTitles, longTitles, bestTitle: shortsTitles[0],
    description: description(c, hookTitles[recommendedHook].text, hq, cq, hashtags),
    hashtags, searchTags, pinnedComments, thumbnailTexts,
    narration: { ...prof.lines },
    workTitle: work, episode: ep, source: 'template',
  };
}

function description(c: MetaContext, lead: string, hq: string, cq: string, tags: string[]): string {
  const work = c.workTitle.trim() || '확인 불가';
  const ep = c.episode.trim() || '확인 불가';
  return [
    lead + '.',
    hq ? `"${hq}"` : '',
    cq && cq !== hq ? `그리고 이어지는 한마디, "${cq}"` : '',
    '',
    '원본 장면의 순서와 대사를 바꾸지 않고 핵심만 모아 편집했습니다.',
    '여러분이라면 어떤 선택을 하셨을지 댓글로 알려주세요.',
    '',
    `작품명: ${work}`,
    `회차: ${ep}`,
    c.credit ? `원작 표기: ${c.credit}` : '원작 표기: (업로드 전에 방송사·제작사를 꼭 채워 주세요)',
    c.sourceUrl ? `원본 링크: ${c.sourceUrl}` : '',
    '',
    tags.slice(0, 5).join(' '),
  ].filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n').trim();
}

interface AiPack {
  hookTitles?: Partial<Record<HookType, string>>; narration?: Partial<Record<SectionId, string>>; shortsTitles?: string[]; longTitles?: string[];
  description?: string; hashtags?: string[]; searchTags?: string[]; pinnedComments?: string[]; thumbnailTexts?: string[];
}

/** Ollama로 내용에 맞게 다시 쓰기. 규칙 위반(원본에 없는 인용, 너무 긴 문장)은 기본 문안으로 대체 */
export async function aiPack(url: string, model: string, c: MetaContext, scenes: string[], base: UploadPack, warn: (s: string) => void): Promise<UploadPack> {
  const prompt = `너는 한국 드라마 쇼츠 편집자다. 아래는 원본에서 고른 장면의 실제 대사다(음성 인식이라 오타가 있을 수 있다). 장르: ${GENRE_LABEL[c.genre]}.
규칙:
- 대사에 없는 사건, 인물 이름, 관계, 결말을 절대 만들지 마라. 확실하지 않으면 일반적인 표현을 써라.
- 대사를 인용할 때는 아래 대사를 글자 그대로 큰따옴표로 인용하라.
- 과장·낚시성 허위 금지. 인사말 금지.
- 후킹 제목은 각 25자 이내, 내레이션 한 줄은 25자 이내.

후킹 대사: ${c.hookLine || '(없음)'}
장면 대사:
${scenes.join('\n')}

JSON 하나만 출력:
{"hookTitles":{"thriller":"스릴러형","curiosity":"궁금증형","twist":"반전형","cider":"사이다형","touching":"감동형"},
"narration":{"setup":"","conflict":"","rising":"","climax":"","ending":"여운+시청자 반응 유도"},
"shortsTitles":["쇼츠 제목 5개, 40자 이내"],"longTitles":["일반 영상 제목 5개, 60자 이내"],
"description":"설명글 3~5줄","hashtags":["#로 시작 15개"],"searchTags":["20개"],"pinnedComments":["3개"],"thumbnailTexts":["10자 이내 3개"]}`;
  try {
    const o = await generateJson<AiPack>(url, model, prompt, { temperature: 0.5, maxTokens: 2000 });
    const ok = (s: unknown, max: number): s is string => typeof s === 'string' && s.trim() !== '' && visualLen(s) <= max && groundedQuote(s, c.allText);
    const clean = (s: string) => fixKorean(s.trim()).text;
    const list = (xs: unknown, n: number, max: number, fb: string[]) => uniq([...(Array.isArray(xs) ? xs.filter((x) => ok(x, max)).map((x) => clean(x as string)) : []), ...fb]).slice(0, n);
    let rejected = 0;
    const hookTitles = base.hookTitles.map((h) => {
      const v = o.hookTitles?.[h.type];
      if (ok(v, 28)) return { ...h, text: clean(v) };
      if (v) rejected++;
      return h;
    });
    const narration: Partial<Record<SectionId, string>> = { ...base.narration };
    for (const s of ['setup', 'conflict', 'rising', 'climax', 'ending'] as SectionId[]) {
      const v = o.narration?.[s];
      if (ok(v, 34)) narration[s] = clean(v); else if (v) rejected++;
    }
    if (rejected) warn(`AI 문장 ${rejected}개가 너무 길거나 원본에 없는 인용을 담고 있어 기본 문장으로 바꿨습니다.`);
    const shortsTitles = list(o.shortsTitles, 5, 45, base.shortsTitles);
    const hashtags = list((o.hashtags ?? []).map((h) => ('#' + String(h).replace(/^#/, '')).replace(/\s/g, '')), 15, 30, base.hashtags);
    const desc = typeof o.description === 'string' && groundedQuote(o.description, c.allText) && o.description.trim().length > 10
      ? description({ ...c }, clean(o.description).replace(/\.$/, ''), '', '', hashtags) : base.description;
    return {
      ...base, hookTitles, narration, shortsTitles, bestTitle: shortsTitles[0],
      longTitles: list(o.longTitles, 5, 70, base.longTitles), description: desc, hashtags,
      searchTags: list(o.searchTags, 20, 30, base.searchTags), pinnedComments: list(o.pinnedComments, 3, 80, base.pinnedComments),
      thumbnailTexts: list(o.thumbnailTexts, 3, 12, base.thumbnailTexts), source: 'ollama:' + model,
    };
  } catch (e) {
    warn(`Ollama 문안 작성 실패 (${(e as Error).message}) — 원본 대사 인용 기본 문안을 사용합니다.`);
    return base;
  }
}

export function packTexts(p: UploadPack): Record<string, string> {
  const n = (xs: string[]) => xs.map((t, i) => `${i + 1}. ${t}`).join('\n');
  return {
    'youtube_titles.txt': `[후킹 제목 5개]\n${p.hookTitles.map((h, i) => `${i + 1}. (${h.label}) ${h.text}`).join('\n')}\n\n[쇼츠 제목 5개]\n${n(p.shortsTitles)}\n\n[일반 영상 제목 5개]\n${n(p.longTitles)}\n\n[추천 제목]\n${p.bestTitle}\n\n[썸네일 문구 3개]\n${n(p.thumbnailTexts)}\n\n[작품명] ${p.workTitle}\n[회차] ${p.episode}\n\n(작성: ${p.source === 'template' ? '원본 대사 인용 기본 문안' : p.source})\n`,
    'youtube_description.txt': p.description + '\n',
    'hashtags.txt': p.hashtags.join(' ') + '\n',
    'search_tags.txt': p.searchTags.join(', ') + '\n',
    'pinned_comment.txt': n(p.pinnedComments) + '\n',
    'thumbnail_texts.txt': n(p.thumbnailTexts) + '\n',
  };
}
