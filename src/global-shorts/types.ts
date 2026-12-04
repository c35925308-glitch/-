// ASTRA GLOBAL SHORTS AI 4.2 — 공통 자료형

export type Mood = 'funny' | 'touching' | 'twist' | 'informative' | 'calm';
export const MOODS: Mood[] = ['funny', 'touching', 'twist', 'informative', 'calm'];
export const MOOD_KO: Record<Mood, string> = { funny: '웃긴 영상', touching: '감동 영상', twist: '반전 영상', informative: '정보·대화 영상', calm: '잔잔한 영상' };

export interface ProbeInfo {
  path: string;
  duration: number;
  /** 회전을 반영한 실제 화면 크기 */
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  videoCodec: string;
  audioCodec: string | null;
}

export interface Word { text: string; start: number; end: number; p: number; /** whisper 구간의 첫 단어 (문장 경계) */ segStart?: boolean }

/** 한 사람이 말한 한 문장(또는 짧은 자막 단위) */
export interface Utterance {
  id: string;
  /** 입력 영상 번호 (짜집기: 여러 영상) */
  source: number;
  start: number;
  end: number;
  text: string;
  words: Word[];
  lang: string;
  /** 대괄호/괄호 주석에서 읽은 단서 (예: laughs, music) — 자막에는 넣지 않는다 */
  cues: string[];
  ko?: string;
  translationOk?: boolean;
  speaker?: SpeakerAssignment;
}

export interface SpeakerAssignment {
  trackId: number | null;
  confidence: number;
  /** 'lip' 입 움직임으로 판단, 'single' 화면에 한 명, 'none' 판단 불가 */
  method: 'lip' | 'single' | 'none';
  reason: string;
}

export interface Box { x: number; y: number; w: number; h: number }
export interface FaceBox extends Box { score: number; /** 오른눈, 왼눈, 코, 오른입꼬리, 왼입꼬리 (x,y)×5 */ kps: number[] }

export interface TrackPoint { t: number; box: FaceBox; /** 입 주변 움직임 */ lip: number; /** 눈 주변 움직임 (머리 흔들림 기준값) */ eye: number }
export interface Track { id: number; points: TrackPoint[] }

export interface FrameStat { t: number; /** 화면 전체 움직임 */ motion: number; /** 직전 장면과의 차이 (장면 전환) */ cut: number; luma: number }

export interface AudioStat { /** 50ms 단위 음량(dB) */ hop: number; db: number[] }

export interface Moment { start: number; end: number; kind: 'funny' | 'touching' | 'twist' | 'highlight' | 'hook'; score: number; reason: string; source: number }

export interface SourceAnalysis {
  index: number;
  probe: ProbeInfo;
  utterances: Utterance[];
  tracks: Track[];
  frames: FrameStat[];
  sceneCuts: number[];
  audio: AudioStat;
  /** 음성 구간 (VAD/에너지) */
  speechRatio: number;
  wordsPerSecond: number;
  warnings: string[];
}

export interface ContentAnalysis {
  summary: string;
  mood: Mood;
  moodScores: Record<Mood, number>;
  people: Array<{ source: number; trackId: number; label: string; screenTime: number; talkTime: number }>;
  moments: Moment[];
  atmosphere: string;
  keywords: string[];
  method: 'ollama' | 'heuristic';
}

export interface EditStyle {
  mood: Mood;
  speed: number;
  /** 기본 확대 배율 (1 = 화면에 맞춤) */
  baseZoom: number;
  /** 강조 장면 확대 배율 */
  punchZoom: number;
  fadeInOut: boolean;
  /** 강조 장면에서 쓸 효과 (내용에 맞는 것만) */
  accent: 'punch-zoom' | 'slow-push' | 'hold' | 'none';
  maxGap: number;
  description: string;
}

/** 편집 계획의 한 조각 (원본 영상의 [start,end] 구간) */
export interface PlanClip {
  source: number;
  start: number;
  end: number;
  speed: number;
  zoom: number;
  role: 'hook' | 'setup' | 'core' | 'payoff' | 'ending';
  /** 화면 중심을 따라갈 인물 */
  focusTrack: number | null;
  /** 출력 영상에서의 시작 시각 (계산 후 채움) */
  outStart: number;
  outEnd: number;
  /** 원본→출력 화면 변환: 원본 좌표의 자르기 창 (시간에 따라 변할 수 있음) */
  crop: CropKey[];
  layout: 'crop' | 'fit-blur';
}
export interface CropKey { t: number; x: number; y: number; w: number; h: number }

export interface EditPlan {
  clips: PlanClip[];
  duration: number;
  targetDuration: number;
  style: EditStyle;
  hookTitle: string;
  notes: string[];
}

export interface BubbleCue {
  utteranceId: string;
  /** 출력 영상 시각 */
  start: number;
  end: number;
  text: string;
  lines: string[];
  kind: 'bubble' | 'subtitle';
  speakerTrack: number | null;
  /** 시간 조각별 위치 (인물이 움직이면 여러 개) */
  frames: BubbleFrame[];
  fontSize: number;
  /** 처음 계산한 시작 시각 (검수에서 시각을 맞출 때 너무 멀리 옮기지 않도록) */
  origStart?: number;
}
export interface BubbleFrame { start: number; end: number; box: Box; tail: { side: 'top' | 'bottom' | 'left' | 'right'; at: number; tip: { x: number; y: number } } | null; mouth: { x: number; y: number } | null; faces: Box[] }

export interface QaIssue { level: 'error' | 'warn' | 'info'; code: string; message: string; utteranceId?: string; fixed?: boolean }
export interface QaReport { ok: boolean; issues: QaIssue[]; checks: Record<string, number | string | boolean>; iterations: number }

export interface ShortsSettings {
  /** 'auto' 또는 15~90초 */
  length: 'auto' | number;
  width: number;
  height: number;
  fps: number;
  narration: boolean;
  bubbles: boolean;
  /** 말풍선 배경 불투명도 0(완전 투명)~1 */
  bubbleOpacity: number;
  translate: boolean;
  targetLang: 'ko';
  speed: 'auto' | number;
  hookTitleOverlay: boolean;
}

export const DEFAULT_SETTINGS: ShortsSettings = {
  length: 'auto', width: 1080, height: 1920, fps: 30, narration: false, bubbles: true, bubbleOpacity: 0,
  translate: true, targetLang: 'ko', speed: 'auto', hookTitleOverlay: true,
};

export interface YoutubePackage {
  titles: string[];
  hookTitles: string[];
  recommendedTitle: string;
  description: string;
  hashtags: string[];
  tags: string[];
  pinnedComments: string[];
  thumbnails: Array<{ file: string; time: number; source: number; text: string; reason: string }>;
  method: 'ollama' | 'template';
}

export type Progress = (step: string, pct: number, detail?: string) => void;
