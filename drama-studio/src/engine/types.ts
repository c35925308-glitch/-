// ASTRA DRAMA SHORTS - 공통 형식

export interface Segment { start: number; end: number; text: string; /** 화자 번호 (0=인물 A) */ speaker?: number }

export interface MediaInfo {
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

export interface Analysis extends MediaInfo {
  /** 장면 전환 시각(초) */
  scenes: number[];
  /** 0.5초 단위 소리 크기(dBFS RMS). 소리가 없으면 -90 */
  loudness: number[];
  /** 무음 구간 */
  silences: Array<[number, number]>;
  /** 대사 (음성 인식 또는 사용자가 준 자막) */
  segments: Segment[];
  /** 대사 출처: whisper.cpp / 사용자 자막 / 없음 */
  dialogueSource: string;
}

export type SectionId = 'hook' | 'setup' | 'conflict' | 'rising' | 'climax' | 'ending';

export const SECTION_LABEL: Record<SectionId, string> = {
  hook: '후킹', setup: '사건의 시작', conflict: '갈등 발생', rising: '긴장감 상승', climax: '핵심 하이라이트', ending: '여운과 마무리',
};

/** 원본에서 고른 이야기 단위 (대사 묶음) */
export interface Beat {
  start: number;
  end: number;
  segments: Segment[];
  text: string;
  score: number;
  /** 점수 근거 (분석 보고서용) */
  reasons: string[];
}

export interface Narration {
  text: string;
  /** 내레이션 음성 파일 (합성 후 채움) */
  file?: string;
  /** 음성 길이(초) */
  duration: number;
}

/** 완성 영상의 한 조각 */
export interface TimelineItem {
  index: number;
  section: SectionId;
  /** 원본 구간 */
  srcStart: number;
  srcEnd: number;
  /** 재생 속도 (1.0 ~ 1.2) */
  speed: number;
  /** 원본 화면이 모자랄 때 첫 프레임을 멈춘 채로 보여주는 시간 */
  freeze: number;
  /** 완성 영상에서 시작 시각과 길이 */
  outStart: number;
  outDuration: number;
  /** 앞 조각과 부드럽게 겹치는 시간 (0이면 바로 전환) */
  transitionIn: number;
  /** 이 조각 앞부분에 겹치는 내레이션 */
  narration?: Narration;
  /** 천천히 확대 (핵심 장면에만) */
  zoom: boolean;
  /** 후킹용으로 뒤 장면을 먼저 보여줌 */
  flashForward: boolean;
  /** 이 조각에 들어 있는 대사 */
  dialogue: Segment[];
  /** 선택 이유 */
  reasons: string[];
  /** 슬로모션 반응 컷 (원본 소리 대신 배경음악) */
  slowmo?: boolean;
  /** 인물 중심 크롭의 가로 중심 (원본 비율 0~1) */
  focusX?: number;
}

export interface Timeline {
  duration: number;
  speed: number;
  hookText: string;
  items: TimelineItem[];
  /** 마지막 조각 뒤 여운(내레이션) — 마지막 조각에 포함되어 있으면 undefined */
  notes: string[];
}

export interface StoryScript {
  /** 첫 화면에 크게 보이는 후킹 문구 */
  hookText: string;
  /** 구간별 내레이션 (빈 문자열이면 생략) */
  narration: Partial<Record<SectionId, string>>;
  /** 출처: ollama / template / user */
  source: string;
}

export interface Metadata {
  hookTexts: string[];
  titles: string[];
  bestTitle: string;
  description: string;
  hashtags: string[];
  searchTags: string[];
  pinnedComments: string[];
  thumbnailTexts: string[];
  source: string;
}
