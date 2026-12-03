// 장르별 편집 성격: 장르 판별 단어, 장면 점수 가중치, 색감, 배경음악 종류, 기본 내레이션 문장
import type { Genre, NarrationStyle } from './options';

export type MusicPalette = 'tense' | 'action' | 'emotional' | 'light' | 'trailer' | 'dark';

export interface GenreProfile {
  /** 장르 판별에 쓰는 대사 단어 (실제 대사에 나와야 점수가 오른다) */
  words: string[];
  /** 장면 점수: 목소리 크기·빠른 컷·질문·감정 대사에 대한 가중치 */
  weights: { loud: number; cuts: number; ask: number; bang: number; quiet: number };
  /** FFmpeg 색감 (과하지 않게) */
  grade: string;
  music: MusicPalette;
  voice: NarrationStyle;
  /** 내용을 지어내지 않는 범위의 일반 해설 문장 (구간별) */
  lines: { setup: string; conflict: string; rising: string; climax: string; ending: string };
}

const BASE_GRADE = 'eq=contrast=1.06:saturation=1.05:gamma=0.98';

export const GENRE_PROFILES: Record<Genre, GenreProfile> = {
  thriller: {
    words: ['죽었', '죽인', '죽일', '범인', '의심', '비밀', '증거', '숨기', '사라', '거짓말', '누구', '왜', '진실', '위험', '조심', '쫓', '감시'],
    weights: { loud: 1.0, cuts: 1.2, ask: 1.3, bang: 1.0, quiet: 0.2 },
    grade: 'eq=contrast=1.10:saturation=0.88:gamma=0.95,colorbalance=bs=0.05:bm=0.03', music: 'tense', voice: 'thriller',
    lines: { setup: '평범해 보였던 대화, 하지만 뭔가 이상합니다.', conflict: '그 순간, 의심이 시작됩니다.', rising: '숨겨진 무언가가 조금씩 드러납니다.', climax: '그리고 마침내, 감춰진 진실이 드러납니다.', ending: '이 사람을 믿어도 될까요? 여러분의 생각은요?' },
  },
  action: {
    words: ['싸워', '싸움', '도망', '잡아', '쏴', '총', '칼', '빨리', '막아', '공격', '뛰어', '엎드려', '터졌', '터진다', '부숴', '전쟁'],
    weights: { loud: 1.4, cuts: 1.6, ask: 0.6, bang: 1.2, quiet: 0 },
    grade: 'eq=contrast=1.12:saturation=1.08:gamma=0.97', music: 'action', voice: 'male_deep',
    lines: { setup: '모든 것은 한순간에 시작됐습니다.', conflict: '더 이상 물러설 곳이 없습니다.', rising: '숨 돌릴 틈도 없이 상황이 몰아칩니다.', climax: '드디어 정면 승부의 순간입니다.', ending: '이 싸움의 끝은 어디일까요?' },
  },
  revenge: {
    words: ['복수', '용서', '갚', '대가', '배신', '당신 때문', '죗값', '잊지', '기억해', '똑같이', '무너', '끝장'],
    weights: { loud: 1.1, cuts: 0.9, ask: 0.8, bang: 1.4, quiet: 0.3 },
    grade: 'eq=contrast=1.10:saturation=0.92:gamma=0.96,colorbalance=rs=0.03:bs=0.04', music: 'dark', voice: 'male_deep',
    lines: { setup: '모든 것을 잃은 그날을 잊지 않았습니다.', conflict: '이제 돌려줄 차례입니다.', rising: '계획은 조용히, 하지만 확실하게 다가갑니다.', climax: '드디어 그 순간이 왔습니다.', ending: '복수의 끝에는 무엇이 남을까요?' },
  },
  cider: {
    words: ['사과해', '당장', '무릎', '나가', '해고', '감히', '네가 뭔데', '끝났', '두고 봐', '증거', '경찰', '책임'],
    weights: { loud: 1.3, cuts: 0.9, ask: 0.6, bang: 1.6, quiet: 0 },
    grade: 'eq=contrast=1.08:saturation=1.10:gamma=0.98', music: 'action', voice: 'male_deep',
    lines: { setup: '참고 또 참았던 시간이 있었습니다.', conflict: '하지만 이번엔 다릅니다.', rising: '분위기가 완전히 뒤집히기 시작합니다.', climax: '드디어 속 시원한 한마디가 터집니다.', ending: '이 장면, 여러분도 속이 시원하셨나요?' },
  },
  touching: {
    words: ['미안', '고마', '사랑', '눈물', '보고 싶', '엄마', '아빠', '괜찮아', '행복', '기다렸', '함께', '약속', '울지', '울었', '울어'],
    weights: { loud: 0.5, cuts: 0.4, ask: 0.6, bang: 0.6, quiet: 1.2 },
    grade: 'eq=contrast=1.03:saturation=1.04:gamma=1.01,colorbalance=rs=0.04:rm=0.02', music: 'emotional', voice: 'touching',
    lines: { setup: '말하지 못한 마음이 있었습니다.', conflict: '서로를 향한 마음이 엇갈립니다.', rising: '조금씩 진심이 전해지기 시작합니다.', climax: '그리고 마침내, 그 마음이 닿습니다.', ending: '여러분에게도 이런 순간이 있었나요?' },
  },
  twist: {
    words: ['사실은', '진실', '알고 보니', '설마', '처음부터', '속였', '거짓말', '정체', '누구', '그럴 리', '말도 안 돼', '비밀'],
    weights: { loud: 0.9, cuts: 1.0, ask: 1.5, bang: 1.2, quiet: 0.3 },
    grade: BASE_GRADE + ',colorbalance=bs=0.04', music: 'tense', voice: 'thriller',
    lines: { setup: '모두가 알고 있다고 생각했습니다.', conflict: '하지만 작은 단서 하나가 모든 걸 흔듭니다.', rising: '퍼즐 조각이 하나씩 맞춰집니다.', climax: '그리고 드러난 진실, 아무도 예상하지 못했습니다.', ending: '이 반전, 예상하셨나요?' },
  },
  romance: {
    words: ['사랑', '좋아', '보고 싶', '설레', '데이트', '결혼', '키스', '마음', '고백', '헤어', '같이', '기다'],
    weights: { loud: 0.5, cuts: 0.5, ask: 0.8, bang: 0.7, quiet: 1.0 },
    grade: 'eq=contrast=1.03:saturation=1.06:gamma=1.02,colorbalance=rs=0.05:rh=0.03', music: 'emotional', voice: 'female',
    lines: { setup: '우연처럼 시작된 만남이었습니다.', conflict: '하지만 마음은 생각처럼 쉽지 않습니다.', rising: '두 사람의 거리가 조금씩 가까워집니다.', climax: '그리고 그 순간, 진심이 전해집니다.', ending: '두 사람, 이대로 괜찮을까요?' },
  },
  comedy: {
    words: ['웃기', '웃겨', '미쳤', '뭐야', '대박', '진짜', '어이없', '장난', '헐', '아니', '배고', '왜 이래', '어떡해'],
    weights: { loud: 0.9, cuts: 1.0, ask: 1.0, bang: 1.2, quiet: 0.2 },
    grade: 'eq=contrast=1.05:saturation=1.12:gamma=1.0', music: 'light', voice: 'funny',
    lines: { setup: '평화로운 하루가 시작됩니다. 아마도요.', conflict: '그런데 일이 이상하게 꼬이기 시작합니다.', rising: '수습하려 할수록 더 커집니다.', climax: '결국 이렇게 되고 맙니다.', ending: '이 상황, 여러분이라면 어떻게 하셨을까요?' },
  },
  historical: {
    words: ['전하', '마마', '저하', '대감', '나으리', '소인', '역모', '어명', '궁궐', '폐하', '세자', '중전', '목숨', '충성'],
    weights: { loud: 1.0, cuts: 0.8, ask: 0.8, bang: 1.1, quiet: 0.5 },
    grade: 'eq=contrast=1.06:saturation=0.96:gamma=0.99,colorbalance=rs=0.05:gs=0.02:bs=-0.03', music: 'trailer', voice: 'male_deep',
    lines: { setup: '궁궐에 조용한 바람이 불기 시작합니다.', conflict: '권력 앞에서 모두의 마음이 흔들립니다.', rising: '누구도 믿을 수 없는 시간이 이어집니다.', climax: '그리고 운명을 가를 순간이 찾아옵니다.', ending: '역사는 이 선택을 어떻게 기억할까요?' },
  },
  medical: {
    words: ['환자', '수술', '선생님', '병원', '응급', '심장', '맥박', '살려', '의사', '진단', '혈압', '보호자', '교수'],
    weights: { loud: 1.0, cuts: 1.1, ask: 0.9, bang: 1.0, quiet: 0.4 },
    grade: 'eq=contrast=1.06:saturation=0.97:gamma=0.99,colorbalance=bs=0.04:gs=0.02', music: 'tense', voice: 'male_deep',
    lines: { setup: '평범한 하루, 응급 상황이 찾아옵니다.', conflict: '판단 하나에 생명이 걸려 있습니다.', rising: '시간은 점점 줄어듭니다.', climax: '마지막 선택의 순간입니다.', ending: '여러분이라면 어떤 선택을 하셨을까요?' },
  },
  crime: {
    words: ['경찰', '형사', '검사', '범인', '살인', '사건', '증거', '체포', '피해자', '수사', '용의자', '자백', '기록'],
    weights: { loud: 1.0, cuts: 1.1, ask: 1.3, bang: 1.0, quiet: 0.3 },
    grade: 'eq=contrast=1.10:saturation=0.90:gamma=0.96,colorbalance=bs=0.05', music: 'tense', voice: 'thriller',
    lines: { setup: '이 사건, 처음부터 뭔가 이상했습니다.', conflict: '그리고 단서 하나가 모든 것을 바꿉니다.', rising: '진실에 다가갈수록 위험해집니다.', climax: '마침내 숨겨진 얼굴이 드러납니다.', ending: '정의는 끝내 이길 수 있을까요?' },
  },
  family: {
    words: ['엄마', '아빠', '아버지', '어머니', '아들', '딸', '가족', '형님', '누나', '언니', '동생', '할머니', '미안'],
    weights: { loud: 0.8, cuts: 0.5, ask: 0.8, bang: 0.9, quiet: 0.9 },
    grade: 'eq=contrast=1.04:saturation=1.03:gamma=1.0,colorbalance=rs=0.03', music: 'emotional', voice: 'touching',
    lines: { setup: '가장 가까운 사이라서 더 어려운 말이 있습니다.', conflict: '오래 쌓인 마음이 터져 나옵니다.', rising: '서로의 진심이 조금씩 보이기 시작합니다.', climax: '그리고 마침내, 그 한마디가 나옵니다.', ending: '여러분은 가족에게 이 말을 해보셨나요?' },
  },
  affair: {
    words: ['바람', '여자', '남자', '이혼', '남편', '아내', '내연', '속였', '배신', '호텔', '문자', '거짓말', '그 사람'],
    weights: { loud: 1.2, cuts: 0.8, ask: 1.1, bang: 1.4, quiet: 0.3 },
    grade: 'eq=contrast=1.08:saturation=0.98:gamma=0.97,colorbalance=rs=0.04:bs=0.03', music: 'dark', voice: 'female',
    lines: { setup: '평온해 보이던 일상에 금이 가기 시작합니다.', conflict: '믿었던 사람의 거짓말이 드러납니다.', rising: '감정은 점점 걷잡을 수 없이 커집니다.', climax: '결국 모든 것이 폭발합니다.', ending: '이 관계, 다시 돌아갈 수 있을까요?' },
  },
  horror: {
    words: ['귀신', '무서', '이상한 소리', '누구야', '살려', '피가', '피를', '어둠', '거기 누구', '들려', '저주', '비명', '죽었'],
    weights: { loud: 1.3, cuts: 0.9, ask: 1.1, bang: 1.1, quiet: 0.8 },
    grade: 'eq=contrast=1.14:saturation=0.75:gamma=0.90:brightness=-0.03,colorbalance=bs=0.06:gs=0.02', music: 'dark', voice: 'thriller',
    lines: { setup: '그날 밤, 무언가 달랐습니다.', conflict: '설명할 수 없는 일이 일어나기 시작합니다.', rising: '그것은 점점 가까워집니다.', climax: '그리고 마침내, 그것과 마주합니다.', ending: '여러분이라면 끝까지 볼 수 있었을까요?' },
  },
  trailer: {
    words: ['운명', '세상', '마지막', '모든 것', '시작', '끝', '절대', '선택', '진실', '전쟁', '목숨'],
    weights: { loud: 1.2, cuts: 1.3, ask: 1.0, bang: 1.2, quiet: 0.3 },
    grade: 'eq=contrast=1.12:saturation=0.95:gamma=0.96,colorbalance=bs=0.05:rh=0.03', music: 'trailer', voice: 'trailer',
    lines: { setup: '그 누구도 예상하지 못했습니다.', conflict: '모든 것이 바뀌는 순간.', rising: '되돌릴 수 없는 선택.', climax: '이제, 진실과 마주할 시간.', ending: '끝까지 지켜보십시오.' },
  },
};

export interface GenreScore { genre: Genre; score: number; hits: string[] }

/** 실제 대사 단어와 소리·컷 통계로 장르를 추천한다 (근거 단어 포함). 대사가 없으면 화면 통계만으로 약하게 추천 */
export function recommendGenres(text: string, stats: { cutRate: number; loudVar: number; quietRatio: number }): GenreScore[] {
  const out: GenreScore[] = [];
  for (const [g, p] of Object.entries(GENRE_PROFILES) as Array<[Genre, GenreProfile]>) {
    const hits = p.words.filter((w) => text.includes(w));
    let count = 0;
    for (const w of hits) count += Math.min(4, text.split(w).length - 1);
    let score = count * 1.0 + hits.length * 0.8;
    // 컷 속도·소리 변화는 보조 근거: 대사 근거보다 커지지 않게 ±1.5로 제한 (대사 근거가 없으면 절반)
    const stat = stats.cutRate * 2 * (p.weights.cuts - 1) + Math.min(60, stats.loudVar) * 0.03 * (p.weights.loud - 1) + stats.quietRatio * 2 * (p.weights.quiet - 0.5);
    score += Math.max(-1.5, Math.min(1.5, stat)) * (hits.length ? 1 : 0.5);
    if (g === 'trailer') score *= 0.6; // 형식 장르: 내용 장르가 뚜렷하지 않을 때만 위로
    out.push({ genre: g, score: Math.round(score * 100) / 100, hits });
  }
  return out.sort((a, b) => b.score - a.score);
}
