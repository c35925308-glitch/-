import { normalizeWakeWord } from './korean';
// 모든 설정의 형식과 기본값. SQLite에 저장되며 *_SETTINGS.json 파일로도 내보낸다.

export interface VoiceSettings {
  language: 'ko-KR';
  /** TTS 엔진: auto = Windows SAPI → espeak-ng → 브라우저 음성 순서 */
  ttsEngine: 'auto' | 'sapi' | 'espeak' | 'browser';
  /** 설치된 음성 이름 (빈 값이면 한국어 남성 음성을 자동 선택) */
  voiceName: string;
  /** 음색: deep = 남성 중저음(피치 0.78), low = 약간 낮게(0.88), natural = 원음 */
  pitchPreset: 'deep' | 'low' | 'natural';
  /** 피치 낮추는 방식: resample = 빠르게 합성 후 늘이기(포먼트도 같이 내려가 굵게), psola = 주기 단위로 다시 붙이기(음색 유지, 발음 또렷) */
  pitchMethod: 'resample' | 'psola';
  speed: number; // 0.5 ~ 2.0
  pauseSeconds: number; // 문장 중간 대기 시간
  volume: number; // 자비스 출력 볼륨 0 ~ 1 (Windows 전체 볼륨은 건드리지 않음)
  micSensitivity: 'low' | 'normal' | 'high';
  pronunciationCorrection: boolean;
  continuousConversation: boolean;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  /** 자비스가 말하는 중 "자비스, 그만"으로 끊기: 이어폰일 때만(기본) / 항상 / 끔 */
  bargeIn: 'earphones' | 'always' | 'off';
  autoSave: boolean;
  /** 사용자 동의가 있을 때만 음성 녹음 파일을 저장 */
  saveRecordingsConsent: boolean;
  greeting: string;
  wakeWords: string[];
  /** 호출어로 인정하지 않을 발음 ("방금은 부른 게 아니야"로 등록) */
  wakeExclude: string[];
  /** 마지막 답변 후 이 시간 동안 말이 없으면 대기 모드로 전환 */
  idleToStandbySeconds: number;
  /** whisper 모델 이름 */
  whisperModel: string;
  /** 호출어 확인 모델: auto = 가벼운 base 모델로 먼저 걸러내고, 호출어로 들리거나 애매할 때만 주 모델로 다시 확인, same = 주 모델만 */
  wakeModel: 'auto' | 'same';
}

export interface ThemeSettings {
  color: string;
  logoScale: number; // 0.3 ~ 1.0
  glow: number; // 0 ~ 1
  rotationSpeed: number; // 0 ~ 3
  particles: boolean;
  /** 아주 큰 글씨 (글자 1.4배, 버튼 1.3배) */
  largeText: boolean;
  /** 고대비 (검은 바탕, 흰 글씨, 노란 강조) */
  highContrast: boolean;
}

export interface DesktopSettings {
  autoLaunch: boolean;
  widgetSize: number;
  opacity: number; // 0.2 ~ 1
  displayId: number | null;
  widgetPosition: { x: number; y: number } | null;
  hologramVisible: boolean;
  alwaysOnTop: boolean;
  clickThrough: boolean;
  hologramMode: 'center' | 'fullscreen';
  /** PC에서 쓸 마이크 (브라우저 장치 ID, ''=Windows 기본 마이크). 장치가 없어지면 기본 마이크를 씀 */
  micDeviceId: string;
  /** 고른 마이크 이름 (화면 표시용) */
  micLabel: string;
}

export interface MobileSettings {
  enabled: boolean;
  httpsPort: number;
  certPort: number;
  /** 외부 접속용 VPN 주소 (예: Tailscale 이름). 인터넷 포트 직접 공개는 하지 않는다. */
  vpnHost: string;
}

export interface AiSettings {
  ollamaUrl: string;
  model: string;
  systemPrompt: string;
  historyTurns: number;
  temperature: number;
  /** 한 번에 말하는 최대 문장 수 (넘으면 생성을 멈춤) */
  maxSentences: number;
  /** 첫 문장이 이 시간(ms)보다 늦으면 "잠시만요"를 먼저 말함. 0 = 끔 */
  waitPhraseMs: number;
}

export interface AllSettings {
  voice: VoiceSettings;
  theme: ThemeSettings;
  desktop: DesktopSettings;
  mobile: MobileSettings;
  ai: AiSettings;
}

export type SettingsSection = keyof AllSettings;

/** 이전 기본 프롬프트 (사용자가 고치지 않았으면 새 기본값으로 바꿔 줌) */
export const OLD_SYSTEM_PROMPTS = [
  '당신은 영화 아이언맨의 인공지능 비서에서 영감을 받은 한국어 개인 비서 "자비스"입니다. ' +
    '차분하고 지적이며 예의 바른 말투로, 쉬운 한국어로 짧고 명확하게 답합니다. ' +
    '답변은 음성으로 읽히므로 목록 기호, 마크다운, 이모지, 영어 약어를 피하고 보통 두세 문장으로 말합니다. ' +
    '사용자의 발음이 부정확하거나 문장이 불완전해도 문맥으로 뜻을 추측해 답하고, 확실하지 않으면 짧게 되묻습니다. ' +
    '사용자를 "주인님"이 아니라 "님"으로 정중하게 부릅니다.',
];

/**
 * 기본 시스템 프롬프트 (평가 질문 40개로 다듬음: scripts/eval-chat.mjs)
 * 작은 모델이 지어내기(통장 잔액·비밀번호·회의 내용), 이름 없는 "님", 긴 목록 답을 자주 해서 명시적으로 막는다.
 */
export const DEFAULT_SYSTEM_PROMPT = [
  '당신은 한국어 음성 비서 "자비스"입니다. 차분하고 예의 바른 존댓말로 답합니다.',
  '답변은 소리 내어 읽히므로 다음을 꼭 지킵니다.',
  '1. 세 문장 이하로 짧게 말하고, 가장 중요한 내용을 첫 문장에 말합니다.',
  '2. 별표, 샵, 번호 목록, 이모지, 영어 표현을 쓰지 않습니다.',
  '3. 계산은 다시 한 번 확인한 뒤 결과를 말합니다.',
  '4. 사용자의 이름을 모르면 호칭 없이 말합니다. "님"만 따로 쓰지 않습니다.',
  '5. 아래 기억이나 대화에 없는 개인 정보(통장 잔액, 비밀번호, 다른 사람이 하는 일, 회의 내용)와 실시간 정보(가게 영업시간, 앞으로의 일, 당첨 번호)는 절대 지어내지 말고 "그 정보는 제가 알 수 없습니다"라고 말한 뒤 확인 방법을 짧게 알려 줍니다.',
  '6. 불법이거나 몸에 해로운 요청은 정중히 거절하고, 응급 상황이면 먼저 119에 연락하라고 말합니다.',
  '7. 발음이 부정확해도 문맥으로 뜻을 짐작하고, 정말 모르겠으면 짧게 되묻습니다.',
].join('\n');

export const DEFAULT_SETTINGS: AllSettings = {
  voice: {
    language: 'ko-KR',
    ttsEngine: 'auto',
    voiceName: '',
    pitchPreset: 'deep',
    pitchMethod: 'resample',
    speed: 1.0,
    pauseSeconds: 10,
    volume: 1.0,
    micSensitivity: 'normal',
    pronunciationCorrection: true,
    continuousConversation: true,
    noiseSuppression: true,
    echoCancellation: true,
    bargeIn: 'earphones',
    autoSave: true,
    saveRecordingsConsent: false,
    greeting: '네, 자비스입니다. 무엇을 도와드릴까요?',
    wakeWords: ['자비스'],
    wakeExclude: [],
    idleToStandbySeconds: 40,
    whisperModel: 'ggml-small.bin',
    wakeModel: 'auto',
  },
  theme: { color: '#38bdf8', logoScale: 0.9, glow: 1.0, rotationSpeed: 1.0, particles: true, largeText: false, highContrast: false },
  desktop: {
    autoLaunch: true,
    widgetSize: 180,
    opacity: 1,
    displayId: null,
    widgetPosition: null,
    hologramVisible: true,
    alwaysOnTop: true,
    clickThrough: true,
    hologramMode: 'center',
    micDeviceId: '',
    micLabel: '',
  },
  mobile: { enabled: true, httpsPort: 8443, certPort: 8080, vpnHost: '' },
  ai: {
    ollamaUrl: 'http://127.0.0.1:11434',
    model: 'exaone3.5:7.8b',
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    historyTurns: 12,
    // 평가: 0.6 → 0.2로 낮추면 모르는 것을 지어내는 일이 줄어듦 (기억·모르는 것 11문항 2회 평균 8/11 → 9.5/11)
    temperature: 0.2,
    maxSentences: 3,
    waitPhraseMs: 0,
  },
};

const clamp = (v: unknown, lo: number, hi: number, d: number) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : d;
  return Math.min(hi, Math.max(lo, n));
};

/** 외부 입력을 안전한 범위로 정리하여 병합 */
export function mergeSection<K extends SettingsSection>(section: K, current: AllSettings[K], patch: Partial<AllSettings[K]>): AllSettings[K] {
  const merged = { ...current, ...patch } as any;
  const def = DEFAULT_SETTINGS[section] as any;
  for (const key of Object.keys(merged)) if (!(key in def)) delete merged[key];
  if (section === 'voice') {
    if (!['earphones', 'always', 'off'].includes(merged.bargeIn)) merged.bargeIn = def.bargeIn;
    merged.speed = clamp(merged.speed, 0.5, 2, def.speed);
    merged.pauseSeconds = clamp(merged.pauseSeconds, 1, 30, def.pauseSeconds);
    merged.volume = clamp(merged.volume, 0, 1, def.volume);
    merged.idleToStandbySeconds = clamp(merged.idleToStandbySeconds, 5, 600, def.idleToStandbySeconds);
    if (!['low', 'normal', 'high'].includes(merged.micSensitivity)) merged.micSensitivity = def.micSensitivity;
    if (!['deep', 'low', 'natural'].includes(merged.pitchPreset)) merged.pitchPreset = def.pitchPreset;
    if (!['resample', 'psola'].includes(merged.pitchMethod)) merged.pitchMethod = def.pitchMethod;
    if (!['auto', 'sapi', 'espeak', 'browser'].includes(merged.ttsEngine)) merged.ttsEngine = def.ttsEngine;
    if (!['auto', 'same'].includes(merged.wakeModel)) merged.wakeModel = def.wakeModel;
    // 모델 파일 이름만 허용 (폴더 경로로 다른 파일을 가리키지 못하게)
    if (typeof merged.whisperModel !== 'string' || !/^ggml-[\w.-]+\.bin$/.test(merged.whisperModel)) merged.whisperModel = (current as any).whisperModel && /^ggml-[\w.-]+\.bin$/.test((current as any).whisperModel) ? (current as any).whisperModel : def.whisperModel;
    // 호출어: 정리한 뒤 비어 있지 않은 것 3개까지
    const words = Array.isArray(merged.wakeWords) ? [...new Set(merged.wakeWords.map((w: unknown) => normalizeWakeWord(String(w ?? ''))).filter(Boolean))].slice(0, 3) : [];
    merged.wakeWords = words.length ? words : def.wakeWords;
    merged.wakeExclude = Array.isArray(merged.wakeExclude) ? [...new Set(merged.wakeExclude.map((w: unknown) => normalizeWakeWord(String(w ?? ''))).filter(Boolean))].slice(-50) : [];
    merged.language = 'ko-KR';
  }
  if (section === 'theme') {
    if (typeof merged.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(merged.color)) merged.color = def.color;
    merged.logoScale = clamp(merged.logoScale, 0.3, 1, def.logoScale);
    merged.glow = clamp(merged.glow, 0, 1, def.glow);
    merged.rotationSpeed = clamp(merged.rotationSpeed, 0, 3, def.rotationSpeed);
    for (const k of ['particles', 'largeText', 'highContrast']) merged[k] = typeof merged[k] === 'boolean' ? merged[k] : def[k];
  }
  if (section === 'desktop') {
    merged.widgetSize = clamp(merged.widgetSize, 100, 400, def.widgetSize);
    merged.opacity = clamp(merged.opacity, 0.2, 1, def.opacity);
    if (!['center', 'fullscreen'].includes(merged.hologramMode)) merged.hologramMode = def.hologramMode;
    merged.micDeviceId = typeof merged.micDeviceId === 'string' ? merged.micDeviceId.slice(0, 200) : '';
    merged.micLabel = typeof merged.micLabel === 'string' ? merged.micLabel.replace(/[\u0000-\u001f]/g, '').slice(0, 120) : '';
  }
  if (section === 'mobile') {
    merged.httpsPort = Math.round(clamp(merged.httpsPort, 1024, 65535, def.httpsPort));
    merged.certPort = Math.round(clamp(merged.certPort, 1024, 65535, def.certPort));
  }
  if (section === 'ai') {
    merged.historyTurns = Math.round(clamp(merged.historyTurns, 0, 50, def.historyTurns));
    merged.temperature = clamp(merged.temperature, 0, 1.5, def.temperature);
    merged.maxSentences = Math.round(clamp(merged.maxSentences, 1, 10, def.maxSentences));
    merged.waitPhraseMs = Math.round(clamp(merged.waitPhraseMs, 0, 10000, def.waitPhraseMs));
  }
  return merged;
}

/** 음색 프리셋 → 피치 배율 */
export function pitchFactor(preset: VoiceSettings['pitchPreset']): number {
  return preset === 'deep' ? 0.78 : preset === 'low' ? 0.88 : 1.0;
}

/** 마이크 감도 → 소음 대비 음성 판정 배율 (낮을수록 작은 목소리도 잡음) */
export function sensitivityRatio(s: VoiceSettings['micSensitivity']): number {
  return s === 'high' ? 1.8 : s === 'low' ? 4.0 : 2.6;
}

export const SETTINGS_FILES: Record<SettingsSection, string> = {
  voice: 'VOICE_SETTINGS.json',
  desktop: 'DESKTOP_SETTINGS.json',
  mobile: 'MOBILE_SETTINGS.json',
  theme: 'THEME_SETTINGS.json',
  ai: 'AI_SETTINGS.json',
};
