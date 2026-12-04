// 후킹 문구·내레이션·유튜브 업로드 자료 작성
// Ollama(로컬 AI)가 있으면 실제 대사를 바탕으로 쓰고, 없으면 원본 대사를 인용하는 기본 문장을 쓴다.
// 어느 쪽이든 원본에 없는 사건·이름·대사를 만들지 않도록 검사한다.
import { fixKorean, keywordHits, shortQuote, visualLen } from './text';
import type { Beat, Metadata, SectionId, StoryScript } from './types';

export interface StoryContext {
  hook: { text: string };
  picked: Beat[];
  sections: SectionId[];
  allText: string;
}

const NAR_SECTIONS: SectionId[] = ['setup', 'conflict', 'rising', 'climax', 'ending'];

function quoteOf(ctx: StoryContext, sec: SectionId): string {
  const i = ctx.sections.indexOf(sec);
  if (i < 0) return '';
  const b = ctx.picked[i];
  return b.text ? shortQuote(b.text, 16) : '';
}

function topBeat(ctx: StoryContext): Beat | undefined {
  return [...ctx.picked].sort((a, b) => b.score - a.score)[0];
}

/** 원본 대사만으로 만드는 기본 대본 (사실을 지어내지 않는 범위의 해설) */
export function templateScript(ctx: StoryContext): StoryScript {
  const h = ctx.hook.text;
  const hookText = /\?/.test(h) ? '이 질문 하나로 모든 것이 흔들립니다'
    : /!/.test(h) ? '참아왔던 감정이 터지는 순간'
      : '아무도 예상하지 못한 한마디였습니다';
  const narration: Partial<Record<SectionId, string>> = {
    setup: '모든 것은 이 대화에서 시작됩니다.',
    conflict: '하지만 여기서부터 상황이 달라집니다.',
    rising: '말 한마디 한마디가 점점 무거워집니다.',
    climax: '그리고 마침내, 이 순간이 찾아옵니다.',
    ending: '이 선택이 옳았을까요? 여러분의 생각을 댓글로 남겨주세요.',
  };
  // 구간 구성은 길이 맞춤 중에 바뀔 수 있으므로 다섯 줄을 모두 준비한다 (쓰이지 않는 줄은 들어가지 않음)
  return { hookText, narration, source: 'template' };
}

export function templateMetadata(ctx: StoryContext, script: StoryScript): Metadata {
  const top = topBeat(ctx);
  const climaxQ = top?.text ? shortQuote(top.text, 16) : '';
  const hookQ = ctx.hook.text ? shortQuote(ctx.hook.text, 16) : '';
  const lastQ = ctx.picked.length ? shortQuote(ctx.picked[ctx.picked.length - 1].text, 16) : '';
  const kws = [...new Set(keywordHits(ctx.allText))].filter((k) => k.length >= 2 && !/^(안 돼|그만|몰라|처음|마지막|시작|어쩔 수 없)$/.test(k));
  const titles = [
    climaxQ ? `"${climaxQ}" 이 말이 나온 순간` : '모든 것이 바뀐 순간',
    hookQ ? `"${hookQ}" 끝까지 봐야 하는 이유` : '끝까지 봐야 하는 이유',
    '모두가 끝났다고 생각한 바로 그때',
    '결말을 예상하셨나요? 마지막 한마디',
    lastQ ? `"${lastQ}" 마지막 한마디의 의미` : '마지막 한마디의 의미',
  ];
  const hashtags = uniq(['#shorts', '#쇼츠', '#드라마', '#드라마쇼츠', '#명장면', '#드라마명장면', '#한국드라마', '#kdrama',
    ...kws.slice(0, 5).map((k) => '#' + k.replace(/\s/g, '')), '#반전', '#스릴러', '#긴장감', '#몰입', '#드라마추천', '#드라마리뷰']).slice(0, 15);
  const searchTags = uniq(['드라마', '드라마 쇼츠', '드라마 명장면', '한국 드라마', 'kdrama', '명장면', '반전', '스릴러 드라마', '긴장감',
    '드라마 요약', '드라마 하이라이트', '드라마 추천', '드라마 결말', '몰입감', '드라마 클립', ...kws.map((k) => '드라마 ' + k), 'shorts', '쇼츠']).slice(0, 20);
  const description = [
    script.hookText + '.',
    hookQ ? `"${hookQ}"` : '',
    climaxQ && climaxQ !== hookQ ? `그리고 이어지는 한마디, "${climaxQ}"` : '',
    '',
    '원본 장면의 순서와 대사를 바꾸지 않고 핵심만 모아 편집했습니다.',
    '여러분이라면 어떤 선택을 하셨을지 댓글로 알려주세요.',
    '',
    '원작: [작품명 / 방송사 / 회차]  ← 업로드 전에 꼭 채워 주세요',
    '',
    hashtags.slice(0, 5).join(' '),
  ].filter((l, i, arr) => !(l === '' && arr[i - 1] === '')).join('\n');
  return {
    hookTexts: uniq([script.hookText, '아무도 예상하지 못한 한마디였습니다', '모두가 끝났다고 생각한 바로 그 순간', '그날의 선택은 모든 것을 바꿔놓았습니다', hookQ ? `"${hookQ}"` : '끝까지 보면 의미가 달라집니다']).slice(0, 5),
    titles,
    bestTitle: titles[0],
    description,
    hashtags,
    searchTags,
    pinnedComments: [
      '여러분이라면 이 상황에서 어떤 선택을 하셨을까요?',
      climaxQ ? `"${climaxQ}" 이 대사, 어떻게 들리셨나요?` : '가장 기억에 남는 장면은 무엇이었나요?',
      '다음 이야기가 궁금하다면 구독하고 기다려 주세요.',
    ],
    thumbnailTexts: uniq([climaxQ ? shortQuote(top!.text, 10) : '그 한마디', '이 말의 의미는?', '끝까지 보세요']).slice(0, 3),
    source: 'template',
  };
}

const uniq = <T>(xs: T[]) => [...new Set(xs)];

/** AI가 쓴 문장이 원본에 없는 인용을 담고 있으면 거부 */
export function groundedQuote(line: string, allText: string): boolean {
  const norm = (s: string) => s.replace(/[\s.,!?…~'"“”]/g, '');
  const src = norm(allText);
  for (const m of line.matchAll(/["“]([^"”]{2,})["”]/g)) {
    const q = norm(m[1].replace(/…$/, ''));
    if (q && !src.includes(q)) return false;
  }
  return true;
}

interface AiOut {
  hookText?: string; narration?: Partial<Record<SectionId, string>>; hookTexts?: string[]; titles?: string[]; bestTitle?: string;
  description?: string; hashtags?: string[]; searchTags?: string[]; pinnedComments?: string[]; thumbnailTexts?: string[];
}

export async function aiScript(url: string, model: string, ctx: StoryContext, fallback: { script: StoryScript; meta: Metadata }, warn: (s: string) => void): Promise<{ script: StoryScript; meta: Metadata }> {
  const lines = ctx.picked.map((b, i) => `[${ctx.sections[i]}] ${b.text || '(대사 없음)'}`).join('\n');
  const prompt = `너는 드라마 쇼츠 영상의 내레이션 작가다. 아래는 원본 드라마에서 고른 장면의 실제 대사다(음성 인식이라 오타가 있을 수 있다).
규칙:
- 대사에 나오지 않는 사건, 인물 이름, 관계, 결말을 절대 만들지 마라. 확실하지 않으면 일반적인 표현을 써라.
- 화면에 보이는 행동을 반복 설명하지 말고, 사건의 의미와 인물의 선택, 궁금증을 전달하라.
- 진지하고 차분한 영화 해설 말투. 과장 금지. 인사말 금지.
- 내레이션 한 줄은 25자 이내(약 3초).
- 대사를 인용할 때는 아래 대사를 글자 그대로 큰따옴표로 인용하라.

후킹 대사: ${ctx.hook.text || '(없음)'}
장면 대사:
${lines}

다음 JSON 하나만 출력하라:
{"hookText":"첫 화면 후킹 문구(20자 이내)","narration":{"setup":"","conflict":"","rising":"","climax":"","ending":"마지막 여운 + 시청자 반응 유도"},
"hookTexts":["5개"],"titles":["쇼츠 제목 5개, 40자 이내, 내용과 일치하면서 궁금증 유발"],"bestTitle":"",
"description":"유튜브 설명글 3~5줄","hashtags":["#로 시작 15개"],"searchTags":["20개"],"pinnedComments":["3개"],"thumbnailTexts":["12자 이내 3개"]}`;
  try {
    const r = await fetch(url + '/api/generate', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, prompt, stream: false, format: 'json', options: { temperature: 0.5, num_predict: 1500 } }),
      signal: AbortSignal.timeout(180000),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = (await r.json()) as { response: string };
    const o = JSON.parse(j.response) as AiOut;
    const ok = (s: unknown, max: number): s is string => typeof s === 'string' && s.trim() !== '' && visualLen(s) <= max && groundedQuote(s, ctx.allText);
    const clean = (s: string) => fixKorean(s).text;
    const list = (xs: unknown, n: number, max: number, fb: string[]) => {
      const good = Array.isArray(xs) ? xs.filter((x) => ok(x, max)).map((x) => clean(x as string)) : [];
      return uniq([...good, ...fb]).slice(0, n);
    };
    const narration: Partial<Record<SectionId, string>> = {};
    let rejected = 0;
    for (const s of NAR_SECTIONS) {
      const v = o.narration?.[s];
      if (ok(v, 34)) narration[s] = clean(v);
      else { if (v) rejected++; if (fallback.script.narration[s]) narration[s] = fallback.script.narration[s]; }
    }
    if (rejected) warn(`AI 내레이션 ${rejected}줄이 너무 길거나 원본에 없는 인용을 담고 있어 기본 문장으로 바꿨습니다.`);
    const hookText = ok(o.hookText, 22) ? clean(o.hookText) : fallback.script.hookText;
    const titles = list(o.titles, 5, 45, fallback.meta.titles);
    const hashtags = list((o.hashtags ?? []).map((h) => (String(h).startsWith('#') ? String(h) : '#' + h).replace(/\s/g, '')), 15, 30, fallback.meta.hashtags);
    return {
      script: { hookText, narration, source: 'ollama:' + model },
      meta: {
        hookTexts: list(o.hookTexts, 5, 30, fallback.meta.hookTexts),
        titles,
        bestTitle: ok(o.bestTitle, 45) ? clean(o.bestTitle) : titles[0],
        description: typeof o.description === 'string' && groundedQuote(o.description, ctx.allText)
          ? o.description.trim() + '\n\n원작: [작품명 / 방송사 / 회차]  ← 업로드 전에 꼭 채워 주세요' : fallback.meta.description,
        hashtags,
        searchTags: list(o.searchTags, 20, 30, fallback.meta.searchTags),
        pinnedComments: list(o.pinnedComments, 3, 80, fallback.meta.pinnedComments),
        thumbnailTexts: list(o.thumbnailTexts, 3, 14, fallback.meta.thumbnailTexts),
        source: 'ollama:' + model,
      },
    };
  } catch (e) {
    warn(`Ollama 대본 작성 실패 (${(e as Error).message}) — 기본 문장을 사용합니다.`);
    return fallback;
  }
}

/** 사용자가 고친 대본 파일(narration_script.json)을 적용 */
export function applyUserScript(base: StoryScript, user: Partial<StoryScript>): StoryScript {
  const narration = { ...base.narration };
  for (const s of NAR_SECTIONS) {
    const v = user.narration?.[s];
    if (typeof v === 'string') { if (v.trim()) narration[s] = fixKorean(v).text; else delete narration[s]; }
  }
  return { hookText: typeof user.hookText === 'string' && user.hookText.trim() ? fixKorean(user.hookText).text : base.hookText, narration, source: 'user' };
}
