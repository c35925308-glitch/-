// ASTRA DRAMA STUDIO 8.0 — 제작 설정 (화면 설정창과 명령줄이 같은 형식을 쓴다)

export type Ratio = '9x16' | '16x9' | '1x1';
export const RATIO_SIZE: Record<Ratio, { w: number; h: number; file: string; label: string }> = {
  '9x16': { w: 1080, h: 1920, file: 'shorts_9x16.mp4', label: '9:16 유튜브 쇼츠' },
  '16x9': { w: 1920, h: 1080, file: 'youtube_16x9.mp4', label: '16:9 유튜브 일반 영상' },
  '1x1': { w: 1080, h: 1080, file: 'sns_1x1.mp4', label: '1:1 SNS 영상' },
};

export type Genre = 'thriller' | 'action' | 'revenge' | 'cider' | 'touching' | 'twist' | 'romance' | 'comedy'
  | 'historical' | 'medical' | 'crime' | 'family' | 'affair' | 'horror' | 'trailer';

export const GENRE_LABEL: Record<Genre, string> = {
  thriller: '스릴러', action: '액션', revenge: '복수', cider: '사이다', touching: '감동', twist: '반전', romance: '로맨스',
  comedy: '코미디', historical: '사극', medical: '의학', crime: '범죄', family: '가족', affair: '불륜', horror: '공포', trailer: '영화 예고편 스타일',
};
export const GENRES = Object.keys(GENRE_LABEL) as Genre[];

export type NarrationStyle = 'male_deep' | 'female' | 'thriller' | 'touching' | 'trailer' | 'funny';
export const NARRATION_LABEL: Record<NarrationStyle, string> = {
  male_deep: '남성 중저음 (기본)', female: '여성 음성', thriller: '스릴러 음성', touching: '감동 음성', trailer: '영화 예고편 음성', funny: '재미있는 해설 음성',
};

export type MusicMode = 'auto' | 'file' | 'none' | 'original_only';
export type SubPosition = 'auto' | 'top' | 'middle' | 'bottom';

export interface TitleStyle {
  enabled: boolean;
  /** 비우면 자동 생성된 추천 제목 사용 */
  text: string;
  position: 'top' | 'bottom';
  /** 글자 크기 (1080 폭 기준 px) */
  size: number;
  color: string;
  outline: string;
  outlineWidth: number;
  /** 배경 상자 불투명도 0~1 (0 = 투명) */
  bgOpacity: number;
  bgColor: string;
}

export interface StudioOptions {
  /** 완성 길이(초): 15, 20, 30, 40, 45, 50, 60, 90 또는 사용자 지정 */
  duration: number;
  ratios: Ratio[];
  genre: Genre | 'auto';
  /** 9:16/1:1 화면 배치: blur = 원본 전체 + 흐린 배경, face = 인물 중심 전체 화면 크롭 */
  crop: 'blur' | 'face';
  /** 최대 재생 속도 1.0~1.2 */
  maxSpeed: number;
  slowmo: boolean;
  /** true면 원본 프레임 수 유지, false면 30fps */
  keepFps: boolean;
  narration: { enabled: boolean; style: NarrationStyle; speed: number; volume: number };
  subtitles: { enabled: boolean; bubble: boolean; fontScale: number; position: SubPosition; emphasis: boolean; translate: boolean; speakerColors: boolean };
  title: TitleStyle;
  music: { mode: MusicMode; file?: string; license?: string; volume: number; sfx: boolean };
  rights: 'own' | 'licensed' | 'official_clip' | 'unknown';
  credit: string;
  workTitle: string;
  episode: string;
  sourceUrl?: string;
  dialogueSrt?: string;
  ai: { enabled: boolean; url: string; model: string; visionModel: string };
  /** 완성 영상 재인식 검사 (시간이 걸림) */
  syncCheck: boolean;
}

export const DEFAULT_TITLE: TitleStyle = {
  enabled: true, text: '', position: 'top', size: 78, color: '#FFFFFF', outline: '#000000', outlineWidth: 5, bgOpacity: 0.35, bgColor: '#0A1A3A',
};

export const DEFAULT_OPTIONS: StudioOptions = {
  duration: 60,
  ratios: ['9x16', '16x9'],
  genre: 'auto',
  crop: 'blur',
  maxSpeed: 1.2,
  slowmo: true,
  keepFps: false,
  narration: { enabled: true, style: 'male_deep', speed: 1.0, volume: 1.0 },
  subtitles: { enabled: true, bubble: true, fontScale: 1.0, position: 'auto', emphasis: true, translate: true, speakerColors: true },
  title: DEFAULT_TITLE,
  music: { mode: 'auto', volume: 1.0, sfx: true },
  rights: 'unknown',
  credit: '',
  workTitle: '',
  episode: '',
  ai: { enabled: true, url: 'http://127.0.0.1:11434', model: 'exaone3.5:7.8b', visionModel: '' },
  syncCheck: false,
};

export const DURATION_CHOICES = [15, 20, 30, 40, 45, 50, 60, 90];

/** 화면이나 파일에서 받은 설정을 안전한 범위로 정리 */
export function normalizeOptions(o: Partial<StudioOptions> | undefined): StudioOptions {
  const d = DEFAULT_OPTIONS;
  const x = o ?? {};
  const clamp = (v: unknown, lo: number, hi: number, def: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def);
  const ratios = (Array.isArray(x.ratios) ? x.ratios : d.ratios).filter((r): r is Ratio => r in RATIO_SIZE);
  const hex = (v: unknown, def: string) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toUpperCase() : def);
  return {
    ...d,
    ...x,
    duration: clamp(x.duration, 10, 600, d.duration),
    ratios: ratios.length ? [...new Set(ratios)] : ['9x16'],
    genre: x.genre === 'auto' || (x.genre && x.genre in GENRE_LABEL) ? x.genre : 'auto',
    crop: x.crop === 'face' ? 'face' : 'blur',
    maxSpeed: clamp(x.maxSpeed, 1.0, 1.2, d.maxSpeed),
    slowmo: x.slowmo ?? d.slowmo,
    keepFps: !!x.keepFps,
    narration: { ...d.narration, ...x.narration, speed: clamp(x.narration?.speed, 0.7, 1.3, 1), volume: clamp(x.narration?.volume, 0, 2, 1),
      style: x.narration?.style && x.narration.style in NARRATION_LABEL ? x.narration.style : 'male_deep' },
    subtitles: { ...d.subtitles, ...x.subtitles, fontScale: clamp(x.subtitles?.fontScale, 0.6, 1.6, 1) },
    title: { ...d.title, ...x.title, size: clamp(x.title?.size, 40, 140, d.title.size), outlineWidth: clamp(x.title?.outlineWidth, 0, 12, d.title.outlineWidth),
      bgOpacity: clamp(x.title?.bgOpacity, 0, 1, d.title.bgOpacity), color: hex(x.title?.color, d.title.color), outline: hex(x.title?.outline, d.title.outline),
      bgColor: hex(x.title?.bgColor, d.title.bgColor), position: x.title?.position === 'bottom' ? 'bottom' : 'top' },
    music: { ...d.music, ...x.music, volume: clamp(x.music?.volume, 0, 2, 1) },
    ai: { ...d.ai, ...x.ai },
  };
}

/** #RRGGBB + 불투명도 → ASS 색 (&HAABBGGRR, AA는 투명도) */
export function assColor(hex: string, opacity = 1): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex) ?? ['', 'FF', 'FF', 'FF'];
  const a = Math.round((1 - Math.max(0, Math.min(1, opacity))) * 255);
  const h = (n: number | string) => (typeof n === 'number' ? n.toString(16) : n).padStart(2, '0').toUpperCase();
  return `&H${h(a)}${h(m[3])}${h(m[2])}${h(m[1])}`;
}
