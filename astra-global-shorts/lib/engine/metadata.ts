// 유튜브 업로드 자료: 영상 분석 결과(실제 대사·모드·출처)만 근거로 만든다.
// 조회수 보장, 확인하지 않은 사실, 영상과 관계없는 과장 문구는 쓰지 않는다.
import type { Line, Metadata, Mode, SourceRights } from './types.ts';
import { MODE_LABELS } from './types.ts';
import { ollamaJson, ollamaModels, pickOllamaModel, langName } from './translate.ts';

export interface MetaInput {
  mode: Mode; language: string | null; lines: Line[]; /** 결과 영상에 실제로 쓰인 대사 */ usedLineIds: Set<string>;
  sources: Array<{ name: string; rights: SourceRights; title?: string | null }>; duration: number; speakers: number;
}

const MODE_TAGS: Record<Mode, string[]> = {
  funny: ['웃긴영상', '해외웃긴영상', '코미디', '유머'], compilation: ['짜집기', '해외영상모음', '모음집', '하이라이트'],
  animal: ['동물', '동물영상', '귀여운동물', '반려동물'], touching: ['감동', '감동영상', '따뜻한영상', '힐링'],
  twist: ['반전', '반전영상', '예상밖', '결말'], amazing: ['놀라운순간', '신기한영상', '대박장면', '레전드'],
  drama: ['해외드라마', '드라마', '명장면', '대사'], movie: ['해외영화', '영화', '명장면', '영화리뷰'],
  lifehack: ['생활꿀팁', '생활아이디어', '꿀팁', '라이프해킹'], sports: ['스포츠', '스포츠하이라이트', '명장면', '경기'],
  curious: ['신기한영상', '흥미로운영상', '궁금증', '세상에이런일이'], fails: ['실수모음', '몸개그', '웃긴실수', '실패영상'],
};

const STOP = new Set('the and that this with have from they what will your just about there their would been were when which them than then into more some very also said like only over even most such much many make well does here know think going want need those these because could should while where after before other being still really right people things time year years'.split(' '));

function keywords(lines: Line[], n: number): string[] {
  const cnt = new Map<string, number>();
  for (const l of lines) for (const w of l.text.toLowerCase().match(/[a-z][a-z']{3,}/g) ?? []) if (!STOP.has(w)) cnt.set(w, (cnt.get(w) ?? 0) + 1);
  return [...cnt.entries()].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, n).map(([w]) => w);
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trim() + '…' : s);

/** 영상에 실제로 나온 한국어 대사 중 제목에 쓸 만한 짧은 문장 */
function quotes(lines: Line[]): string[] {
  // 완결된 문장(원문이 문장부호로 끝나고 번역이 종결어미로 끝남)을 우선 - 잘린 조각 문장은 제목에 쓰지 않음
  const score = (l: Line) => {
    const k = (l.ko || '').trim(); const o = l.text.trim();
    let sc = -Math.abs(k.length - 16) / 8;
    if (/[.!?。！？]["')\]]?$/.test(o)) sc += 2;
    if (/^[A-Z0-9"'¿¡]/.test(o) || !/[a-z]/i.test(o)) sc += 0.5;
    if (/(다|요|까|죠|네|자|어|아|지|니)[.!?~…]*$/.test(k) || /[!?]$/.test(k)) sc += 2;
    if (/^\d/.test(k)) sc -= 1;
    return sc;
  };
  const seen = new Set<string>();
  return lines.filter((l) => { const k = (l.ko || '').trim(); return k.length >= 6 && k.length <= 28; })
    .sort((x, y) => score(y) - score(x)).map((l) => l.ko.trim()).filter((k) => (seen.has(k) ? false : (seen.add(k), true))).slice(0, 5);
}

export function templateMetadata(m: MetaInput): Metadata {
  const used = m.lines.filter((l) => m.usedLineIds.has(l.id));
  const label = MODE_LABELS[m.mode];
  const q = quotes(used);
  const lang = m.language && m.language !== 'ko' ? langName(m.language) : null;
  const srcTitle = m.sources.find((s) => s.title)?.title ?? null;
  const shortsTitles = [
    q[0] ? `"${clip(q[0], 26)}" | ${label}` : `${label} 한 장면`,
    `${label}${lang ? ` (${lang} 대사 한국어 자막)` : ''}`,
    q[1] ? `"${clip(q[1], 24)}" 이 한마디` : `${label} 핵심 장면 ${Math.round(m.duration)}초 요약`,
    srcTitle ? clip(`${srcTitle} | 한국어 자막`, 60) : `해외 영상 ${Math.round(m.duration)}초 요약 | 실제 대사 말풍선`,
    `${label} | 실제 대사 그대로 번역`,
  ].map((t) => clip(t, 70));
  // 후킹 제목은 잘린 문장(…)을 쓰지 않음: 화면에 2줄로 다 들어가는 실제 대사만 사용
  const shortQ = q.filter((x) => x.length <= 22);
  const hookTitles = [
    shortQ[0] ?? label,
    label,
    m.speakers >= 2 ? '두 사람의 대화' : m.speakers === 1 ? '이 사람의 한마디' : '이 장면을 보세요',
    shortQ[1] ?? '끝까지 보세요',
    lang ? `${lang} 대사 번역` : '해외 영상 한 장면',
  ];
  const credit = m.sources.map((s) => `- ${s.rights.url ?? s.name}${s.rights.author ? ` (제작: ${s.rights.author})` : ''}${s.rights.license ? ` / 라이선스: ${s.rights.license}` : ''}`).join('\n');
  const description = [
    `${label} 영상입니다.${lang ? ` 원본 ${lang} 대사를 한국어로 옮겨 말풍선/자막으로 넣었습니다.` : ''}`,
    q.length ? `\n영상 속 대사:\n${q.slice(0, 3).map((x) => `· "${x}"`).join('\n')}` : '',
    `\n원본 출처:\n${credit || '- (출처 정보 없음 - 업로드 전에 직접 입력하세요)'}`,
    `\n※ 자막은 자동 인식·번역 후 검수한 내용이며, 원문과 차이가 있을 수 있습니다.`,
  ].join('\n').trim();
  const kw = keywords(used, 6);
  const base = ['쇼츠', 'shorts', '해외영상', '한국어자막', '번역', ...MODE_TAGS[m.mode], ...(lang ? [`${lang}`] : []), '말풍선자막', '해외반응', '짧은영상'];
  const hashtags = [...new Set([...base, ...kw].map((t) => t.replace(/\s+/g, '')))].slice(0, 15).map((t) => `#${t}`);
  while (hashtags.length < 15) hashtags.push(`#${['영상요약', '하이라이트', '명장면', '자막영상', '추천영상'][hashtags.length % 5]}${hashtags.length}`);
  const searchTags = [...new Set([...MODE_TAGS[m.mode], label, '해외 영상', '한국어 자막', '번역 영상', '쇼츠', '해외 쇼츠', '말풍선 자막', ...(lang ? [`${lang} 번역`, `${lang} 영상`] : []), ...kw, '영상 요약', '하이라이트', '명장면', '짧은 영상', '자막 영상', '해외 이슈', '해외 클립'])].slice(0, 20);
  const pinnedComments = [
    q[0] ? `영상 속 "${clip(q[0], 30)}" 이 대사, 여러분은 어떻게 들으셨나요?` : '이 장면 보고 어떤 생각이 드셨나요? 댓글로 알려주세요.',
    `원본 출처는 설명란에 적어 두었습니다. 번역이 어색한 부분이 있으면 댓글로 알려주세요.`,
    `다음에 보고 싶은 ${label} 주제가 있다면 남겨주세요.`,
  ];
  return { shortsTitles, hookTitles, recommended: shortsTitles[0], description, hashtags, searchTags, pinnedComments, source: 'template' };
}

/** Ollama 가 있으면 더 자연스러운 문장으로 다듬는다 (근거 자료만 제공, 형식 검사 후 사용) */
export async function generateMetadata(m: MetaInput, ollamaModel?: string | null): Promise<Metadata> {
  const base = templateMetadata(m);
  const models = await ollamaModels();
  const model = models ? pickOllamaModel(models, ollamaModel) : null;
  if (!model) return base;
  const used = m.lines.filter((l) => m.usedLineIds.has(l.id)).slice(0, 40);
  try {
    const j = await ollamaJson<Partial<Metadata>>(model,
      '너는 한국 유튜브 쇼츠 편집자다. 주어진 근거(영상 속 실제 대사, 제작 모드)만 사용한다. 금지: 조회수 보장, 확인 안 된 사실, 근거에 없는 사건, 과장/낚시, 실존 인물 비방. JSON 으로만 답한다: {"shortsTitles":[5개, 각 40자 이내],"hookTitles":[5개, 각 16자 이내],"recommended":"1개","pinnedComments":[3개]}',
      `제작 모드: ${MODE_LABELS[m.mode]}\n원문 언어: ${langName(m.language)}\n영상 길이: ${Math.round(m.duration)}초\n등장 화자 수(추정): ${m.speakers}\n실제 대사(원문 → 한국어):\n${used.map((l) => `- ${l.text} → ${l.ko || '(번역 없음)'}`).join('\n')}`);
    const ok = (a: unknown, n: number, max: number) => Array.isArray(a) && a.length >= n && a.every((x) => typeof x === 'string' && x.trim() && x.length <= max);
    if (!ok(j.shortsTitles, 5, 60) || !ok(j.hookTitles, 5, 24) || !ok(j.pinnedComments, 3, 200)) return base;
    const banned = /조회수|100만|보장|역대급|충격|경악|실화냐/;
    const clean = (a: string[]) => a.map((x) => x.trim()).filter((x) => !banned.test(x));
    const st = clean(j.shortsTitles as string[]); const ht = clean(j.hookTitles as string[]);
    if (st.length < 5 || ht.length < 5) return base;
    return { ...base, shortsTitles: st.slice(0, 5), hookTitles: ht.slice(0, 5), recommended: typeof j.recommended === 'string' && !banned.test(j.recommended) ? j.recommended : st[0], pinnedComments: (j.pinnedComments as string[]).slice(0, 3), source: 'ollama' };
  } catch { return base; }
}
