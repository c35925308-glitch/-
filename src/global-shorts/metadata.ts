// 유튜브 업로드 자료: 제목 5, 후킹 제목 5, 추천 제목 1, 설명글, 해시태그 15, 검색 태그 20, 고정 댓글 3, 썸네일 후보 3
import type { ContentAnalysis, EditPlan, SourceAnalysis, YoutubePackage } from './types';
import { MOOD_KO } from './types';
import { chatJson, type Llm } from './llm';

const SYSTEM = `당신은 한국 유튜브 쇼츠 채널 운영자입니다. 아래 영상 분석과 실제 한국어 자막만 근거로 업로드 자료를 만듭니다.
규칙: 영상에 없는 사건, 숫자, 인물 정보, 결말을 지어내지 않습니다. 원본 의미를 과장하거나 왜곡하지 않습니다. 낚시성 거짓 제목 금지.
JSON으로만 답합니다:
{"titles":[5개, 40자 이내],"hook_titles":[5개, 궁금증을 주는 20자 이내],"recommended":"추천 제목 1개",
"description":"설명글 3~5문장 (원본 출처 표기 줄 포함)","hashtags":[15개, #으로 시작],"tags":[검색 태그 20개],
"pinned_comments":[고정 댓글 3개, 시청자 참여 질문 포함],"thumbnail_texts":[썸네일 문구 3개, 12자 이내]}`;

/** 모델이 붙이는 '추천 제목:' 같은 머리말, 번호, 감싼 따옴표 제거 */
export const clean = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().replace(/^(\d+[.)]\s*|[-•]\s*)/, '').replace(/^(추천\s*제목|제목|후킹\s*제목|썸네일\s*문구)\s*[:：]\s*/, '').replace(/^['"“‘「](.*?)['"”’」](?=\s*[-–—|]|$)/, '$1').trim() : '');
const HANGUL = /[\uac00-\ud7a3]/;

/** 목록을 정확한 개수로 맞춘다 (중복 제거, 부족하면 보충) */
export function fitList(list: unknown, n: number, fill: string[], map: (s: string) => string = (s) => s): string[] {
  const out: string[] = [];
  for (const x of [...(Array.isArray(list) ? list : []), ...fill]) {
    const v = map(clean(x));
    if (v && !out.includes(v)) out.push(v);
    if (out.length >= n) break;
  }
  return out;
}

const hashtag = (s: string) => {
  const v = s.replace(/^#+/, '').replace(/[^\p{L}\p{N}_]/gu, '');
  return v ? '#' + v : '';
};

/** 숫자는 영상(대사·요약)에 있는 것만 허용: 없는 숫자가 들어간 제목은 버린다 */
export function factCheck(text: string, corpus: string): boolean {
  const nums = text.match(/\d+/g) ?? [];
  return nums.every((n) => corpus.includes(n));
}

export async function buildYoutubePackage(llm: Llm | null, content: ContentAnalysis, plan: EditPlan, sources: SourceAnalysis[], opts: { sourceNote?: string; signal?: AbortSignal } = {}): Promise<Omit<YoutubePackage, 'thumbnails'> & { thumbnailTexts: string[] }> {
  const lines = plan.clips.flatMap((c) => sources[c.source].utterances.filter((u) => u.start >= c.start - 0.05 && u.end <= c.end + 0.05)).map((u) => u.ko ?? u.text);
  const corpus = [content.summary, ...lines, ...sources.flatMap((s) => s.utterances.map((u) => u.text))].join(' ');
  const moodKo = MOOD_KO[content.mood];
  const kw = content.keywords.length ? content.keywords : [moodKo.replace(' 영상', ''), '해외반응', '쇼츠'];
  const firstLine = lines[0] ?? '';
  const fallback = {
    titles: [`${kw[0]} | ${moodKo} 한 장면`, `해외 영상: ${firstLine.slice(0, 24)}`, `끝까지 보면 이해되는 ${moodKo}`, `${kw.slice(0, 2).join(' · ')} 이야기`, `해외 쇼츠 | ${plan.hookTitle || kw[0]}`],
    hook: [`이 말 듣고 다들 멈췄다`, `마지막 한마디가 핵심`, `${plan.hookTitle.slice(0, 16) || '이 장면 주목'}`, `처음엔 몰랐던 이야기`, `대화의 흐름이 바뀐 순간`],
    tags: ['쇼츠', '해외영상', '해외반응', '자막', '한글자막', '번역', '대화', '실제대사', '숏츠', '유튜브쇼츠', '인터뷰', '토크', '오늘의영상', '추천영상', '화제', '해외', '영어', '영어회화', '리얼', '공감'],
  };
  let r: Record<string, unknown> | null = null;
  if (llm) {
    const user = `분위기: ${moodKo} (${content.atmosphere})\n요약: ${content.summary}\n핵심어: ${kw.join(', ')}\n후킹 대사: ${plan.hookTitle}\n영상 길이: ${plan.duration.toFixed(0)}초\n실제 한국어 자막(영상에 나오는 순서):\n${lines.slice(0, 40).map((l) => '- ' + l).join('\n')}`;
    r = await chatJson<Record<string, unknown>>(llm, SYSTEM, user, { signal: opts.signal, numPredict: 2000, temperature: 0.5, timeoutMs: 300000 });
  }
  const ok = (s: string) => factCheck(s, corpus);
  const korean = (arr: unknown) => (Array.isArray(arr) ? arr.filter((x) => HANGUL.test(clean(x))) : []);
  const titles = fitList(korean(r?.titles).filter((x) => ok(clean(x))), 5, fallback.titles, (s) => s.slice(0, 60));
  const hookTitles = fitList(korean(r?.hook_titles).filter((x) => ok(clean(x))), 5, fallback.hook, (s) => s.slice(0, 30));
  const recommended = HANGUL.test(clean(r?.recommended)) && ok(clean(r?.recommended)) ? clean(r?.recommended).slice(0, 60) : titles[0];
  const note = opts.sourceNote?.trim() || '사용 권한을 확인한 영상 (원본 출처를 여기에 적어 주세요)';
  // AI가 쓴 출처 문장은 지어낸 것일 수 있어 지우고, 사용자가 적은 출처를 넣는다. 내부 인물 표시(P1-2 등)도 지운다
  let description = (typeof r?.description === 'string' ? r.description : '').replace(/[^.!?\n]*(출처|원본 영상)[^.!?\n]*[.!?]?/g, '').replace(/\bP\d+(-\d+)?\b(이|가|은|는|의)?/g, '한 사람이').replace(/\s+\n/g, '\n').trim()
    || `${content.summary}\n\n실제 대사를 한국어로 번역한 자막입니다.`;
  description += `\n\n출처: ${note}`;
  description += '\n※ 대사는 영상 속 실제 음성을 인식해 번역했습니다. 번역은 자연스러운 한국어로 다듬었습니다.';
  const hashtags = fitList([...korean(r?.hashtags)], 15, ['#쇼츠', '#Shorts', ...kw.map((k) => '#' + k), ...fallback.tags.map((t) => '#' + t)], hashtag).filter(Boolean).slice(0, 15);
  const tags = fitList(korean(r?.tags), 20, [...kw, ...fallback.tags], (s) => s.replace(/^#/, '').slice(0, 30));
  const pinnedComments = fitList(korean(r?.pinned_comments), 3, [`여러분이라면 이 상황에서 뭐라고 했을 것 같나요? 댓글로 알려 주세요!`, `번역이 어색한 부분이 있다면 알려 주세요. 다음 영상에 반영하겠습니다.`, `이 영상에서 가장 기억에 남는 한마디는? 👇`]);
  const thumbnailTexts = fitList((r?.thumbnail_texts as unknown[] | undefined)?.filter((x) => ok(clean(x))), 3, [...hookTitles.map((h) => h.slice(0, 12)), kw[0]], (s) => s.slice(0, 14));
  return { titles, hookTitles, recommendedTitle: recommended, description, hashtags, tags, pinnedComments, thumbnailTexts, method: r ? 'ollama' : 'template' };
}
