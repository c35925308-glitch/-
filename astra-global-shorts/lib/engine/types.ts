// ASTRA GLOBAL SHORTS AI 5.0 - 공용 데이터 형식
// 시간 단위는 모두 초(second). 좌표는 별도 표기가 없으면 원본 영상 픽셀.

export type Mode =
  | 'funny' | 'compilation' | 'animal' | 'touching' | 'twist' | 'amazing'
  | 'drama' | 'movie' | 'lifehack' | 'sports' | 'curious' | 'fails';

export const MODE_LABELS: Record<Mode, string> = {
  funny: '해외 웃긴 영상',
  compilation: '해외 짜집기',
  animal: '동물 영상',
  touching: '감동 영상',
  twist: '반전 영상',
  amazing: '놀라운 순간',
  drama: '해외 드라마',
  movie: '해외 영화',
  lifehack: '생활 아이디어',
  sports: '스포츠 재미있는 순간',
  curious: '신기한 영상',
  fails: '실수 모음',
};
export const MODES = Object.keys(MODE_LABELS) as Mode[];

export type OutputFormat = '9x16' | '16x9' | '1x1';
export const FORMAT_SIZE: Record<OutputFormat, { w: number; h: number; label: string }> = {
  '9x16': { w: 1080, h: 1920, label: '쇼츠 9:16 (1080×1920)' },
  '16x9': { w: 1920, h: 1080, label: '일반 유튜브 16:9 (1920×1080)' },
  '1x1': { w: 1080, h: 1080, label: '정사각형 1:1 (1080×1080)' },
};

export const DURATION_CHOICES = [15, 20, 25, 30, 40, 45, 50, 60, 90, 120] as const;

export interface MediaInfo {
  path: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  size: number;
  /** 크기+앞/뒤 4MB 의 SHA-256 (중복 영상 감지) */
  hash: string;
  videoCodec: string;
}

export interface Word { text: string; start: number; end: number; p: number }

/** whisper.cpp 가 실제로 인식한 대사 한 구간 */
export interface SpeechSegment {
  id: string;
  start: number;
  end: number;
  text: string;
  lang: string;
  words: Word[];
  /** 토큰 확률 평균 (0~1) */
  confidence: number;
}

/** 대사가 아닌 소리 표시 ([Laughter], (applause) 등) - 말풍선에 쓰지 않고 장면 점수에만 씀 */
export interface SoundEvent { t: number; end: number; kind: 'laugh' | 'applause' | 'music' | 'scream' | 'other'; raw: string }

export interface FaceBox {
  x: number; y: number; w: number; h: number;
  score: number;
  /** 눈R, 눈L, 코, 입R, 입L (x,y) * 5 */
  lm: number[];
}

export interface FaceSample { t: number; box: FaceBox; mouth: number }

export interface FaceTrack { id: number; start: number; end: number; samples: FaceSample[] }

export interface Scene { start: number; end: number }

export type MomentKind = 'laugh' | 'loud' | 'motion' | 'applause' | 'scream' | 'cut' | 'quiet';
export interface Moment { t: number; kind: MomentKind; score: number }

export interface ModeGuess { mode: Mode; confidence: number; reasons: string[]; source: 'heuristic' | 'ollama' | 'user' }

export interface Analysis {
  version: number;
  media: MediaInfo;
  language: string | null;
  segments: SpeechSegment[];
  sounds: SoundEvent[];
  tracks: FaceTrack[];
  scenes: Scene[];
  /** 0.1초 간격 음량(dBFS) */
  loudness: number[];
  /** 분석 샘플 간격의 화면 움직임 (0~1) */
  motion: { step: number; values: number[] };
  moments: Moment[];
  mode: ModeGuess;
  sampleFps: number;
  /** 분석 단계별 상태 (사용 못 한 도구 등 정직한 표시) */
  notes: string[];
  analyzedAt: string;
}

export type LineDisplay = 'bubble' | 'subtitle' | 'hidden';
export type TranslationSource = 'ollama' | 'onnx' | 'manual' | 'none' | 'same-language';

/** 말풍선/자막 한 줄 = 실제 대사 한 덩어리 */
export interface Line {
  id: string;
  sourceId: string;
  segId: string;
  start: number;
  end: number;
  /** 원문 (whisper 인식 결과 또는 사용자 수정) */
  text: string;
  /** 한국어 번역 */
  ko: string;
  translation: TranslationSource;
  speakerTrack: number | null;
  speakerLabel: string;
  speakerConfidence: number;
  display: LineDisplay;
  /** 사용자 조정 */
  dx: number; dy: number;
  opacity: number | null;
  tail: TailDir | 'auto';
  position: BubblePosition;
  edited: boolean;
}

export type TailDir = 'up' | 'down' | 'left' | 'right' | 'none';
export type BubblePosition = 'auto' | 'above' | 'left' | 'right' | 'below';

export interface BubbleStyle {
  enabled: boolean;
  /** 배경 불투명도 0~100 (기본 0 = 완전 투명) */
  bgOpacity: number;
  bgColor: string;
  fontSize: number;
  textColor: string;
  outlineColor: string;
  outlineWidth: number;
  borderColor: string;
  borderWidth: number;
  radius: number;
  position: BubblePosition;
  tail: TailDir | 'auto';
  fadeMs: number;
  /** 표시 시간 보정: 대사 끝난 뒤 추가로 유지 (최대 0.4초) */
  holdSec: number;
  /** 원문을 작게 함께 표시 */
  showOriginal: boolean;
}

export const DEFAULT_BUBBLE: BubbleStyle = {
  enabled: true, bgOpacity: 0, bgColor: '#000000', fontSize: 54, textColor: '#FFFFFF',
  outlineColor: '#000000', outlineWidth: 4, borderColor: '#FFFFFF', borderWidth: 3, radius: 36,
  position: 'auto', tail: 'auto', fadeMs: 160, holdSec: 0.2, showOriginal: false,
};

export interface TitleStyle {
  enabled: boolean;
  text: string;
  color: string;
  /** 0 = 자동 */
  fontSize: number;
  position: 'top' | 'upper' | 'bottom';
  start: number;
  /** 0 = 끝까지 */
  duration: number;
}

export type Transition = 'cut' | 'fade' | 'slide' | 'zoom';

export interface Clip {
  id: string;
  sourceId: string;
  in: number;
  out: number;
  speed: number;
  role: 'hook' | 'main' | 'slowmo';
  transition: Transition;
  /** 세로/정사각 크롭 중심 (0~1, 원본 기준). null = 흐림 배경으로 전체 표시 */
  cropCx: number | null;
  cropCy: number | null;
  /** 표정/행동 강조용 확대 (1.0~1.25) */
  zoom: number;
  /** 클립 속 얼굴 너비 (원본 너비 대비, 크롭 판단용) */
  faceW?: number | null;
  reason: string;
  muted: boolean;
}

export type NarrationVoice = 'none' | 'ko_male_deep' | 'ko_female' | 'variety' | 'touching' | 'thriller' | 'typecast';
export const NARRATION_LABELS: Record<NarrationVoice, string> = {
  none: '내레이션 없음 (원본 소리만)', ko_male_deep: '한국어 남성 중저음', ko_female: '한국어 여성 음성',
  variety: '예능 스타일', touching: '감동 스타일', thriller: '스릴러 스타일', typecast: 'Typecast 음성 파일 가져오기',
};

export interface NarrationItem { id: string; t: number; text: string; file: string | null; duration: number }

export type BgmKind = 'none' | 'comic' | 'touching' | 'tension' | 'library';
export type SfxKind = 'comic' | 'twist' | 'surprise' | 'whoosh';

export interface SfxItem { id: string; t: number; kind: SfxKind; file: string | null }

export interface AudioMix { original: number; narration: number; bgm: number; sfx: number }

export interface Timeline {
  version: number;
  clips: Clip[];
  lines: Line[];
  bubble: BubbleStyle;
  title: TitleStyle;
  narration: { voice: NarrationVoice; items: NarrationItem[] };
  bgm: { kind: BgmKind; file: string | null; license: string };
  sfx: SfxItem[];
  mix: AudioMix;
  targetDuration: number;
}

export type OutputFile =
  | 'shorts_9x16.mp4' | 'youtube_16x9.mp4' | 'square_1x1.mp4'
  | 'original_subtitles.srt' | 'korean_subtitles.srt' | 'subtitles.ass'
  | 'speech_bubbles.json' | 'speaker_tracking.json' | 'timeline.json' | 'sources.json'
  | 'thumbnail.jpg' | 'youtube_titles.txt' | 'description.txt' | 'hashtags.txt'
  | 'search_tags.txt' | 'pinned_comments.txt' | 'capcut_guide.txt' | 'ASTRA_PROJECT.zip'
  | 'CAPCUT_PACK.zip';

export const ALL_OUTPUTS: OutputFile[] = [
  'shorts_9x16.mp4', 'youtube_16x9.mp4', 'square_1x1.mp4', 'original_subtitles.srt', 'korean_subtitles.srt',
  'subtitles.ass', 'speech_bubbles.json', 'speaker_tracking.json', 'timeline.json', 'sources.json', 'thumbnail.jpg',
  'youtube_titles.txt', 'description.txt', 'hashtags.txt', 'search_tags.txt', 'pinned_comments.txt',
  'capcut_guide.txt', 'CAPCUT_PACK.zip', 'ASTRA_PROJECT.zip',
];

export const DEFAULT_OUTPUTS: OutputFile[] = ALL_OUTPUTS.filter((o) => o !== 'square_1x1.mp4' && o !== 'youtube_16x9.mp4');

export interface ProjectOptions {
  mode: Mode | 'auto';
  duration: number | 'auto';
  outputs: OutputFile[];
  narration: NarrationVoice;
  typecastFile: string | null;
  /** auto = 제작 모드에 맞춰 (웃긴 영상 → 코믹, 감동 → 잔잔한 패드 …) */
  bgm: BgmKind | 'auto';
  sfx: boolean;
  hook: boolean;
  titleEnabled: boolean;
  bubble: BubbleStyle;
  translate: 'auto' | 'ollama' | 'onnx' | 'none';
  encoder: 'auto' | 'cpu';
  /** 원문 언어 지정 (auto = 자동 인식) */
  language: string;
}

export const DEFAULT_OPTIONS: ProjectOptions = {
  mode: 'auto', duration: 'auto', outputs: DEFAULT_OUTPUTS, narration: 'none', typecastFile: null,
  bgm: 'none', sfx: false, hook: true, titleEnabled: true, bubble: DEFAULT_BUBBLE, translate: 'auto',
  encoder: 'auto', language: 'auto',
};

/** 원본 영상 출처 + 사용 권한 */
export interface SourceRights {
  origin: 'upload' | 'youtube' | 'tiktok' | 'instagram' | 'reddit' | 'pexels' | 'pixabay' | 'wikimedia' | 'other';
  url: string | null;
  author: string | null;
  license: string | null;
  /** verified = 라이선스가 API 로 확인됨 / user-confirmed = 사용자가 권한 보유를 직접 확인 / unknown */
  status: 'verified' | 'user-confirmed' | 'unknown';
  note: string;
}

export interface Metadata {
  shortsTitles: string[];
  hookTitles: string[];
  recommended: string;
  description: string;
  hashtags: string[];
  searchTags: string[];
  pinnedComments: string[];
  source: 'ollama' | 'template';
}

export interface JobProgress { stage: string; percent: number; message: string }
