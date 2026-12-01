// 공용 타입 정의 (메인 프로세스, 화면, 테스트에서 함께 사용)

/** 데이터 출처 구분: 가상(예시) 데이터와 실제 게임에서 읽은 데이터를 반드시 구분한다 */
export type DataSource = 'SAMPLE' | 'USER_VERIFIED' | 'GAME_OCR';

export type RunMode =
  | 'levelup' // 레벨업 집중 (기본)
  | 'exp' // 경험치 집중
  | 'training' // 디지몬 육성
  | 'loot' // 아이템 획득 관리
  | 'quest' // 퀘스트 관리
  | 'dungeon' // 던전 관리
  | 'daily' // 일일 퀘스트 관리
  | 'all' // 전체 통합 관리
  | 'vision'; // 게임 화면 분석

export type EngineState = 'idle' | 'running' | 'paused' | 'emergency' | 'error';

export interface Rect { x: number; y: number; w: number; h: number } // 0~1 비율 좌표

export type RoiKey =
  | 'tamerLevel'
  | 'digimonLevel'
  | 'hpBar'
  | 'dsBar'
  | 'expBar'
  | 'hpText'
  | 'dsText'
  | 'expText'
  | 'target'
  | 'mapName'
  | 'minimap'
  | 'potion'
  | 'chatLog'
  | 'quest'
  | 'skillBar'
  | 'dialog';

export interface GaugeColor { r: number; g: number; b: number; tolerance: number }

export interface GameSnapshot {
  at: number; // ms
  gameRunning: boolean;
  windowFound: boolean;
  windowTitle?: string;
  width?: number;
  height?: number;
  tamerLevel?: number;
  digimonLevel?: number;
  hp?: { cur?: number; max?: number; ratio: number };
  ds?: { cur?: number; max?: number; ratio: number };
  expPercent?: number;
  target?: { name: string; level?: number };
  mapName?: string;
  potions?: number;
  minimapEnemyDots?: number;
  skillsReady?: boolean[];
  items: string[]; // 이번 분석에서 새로 읽은 획득 아이템 문구
  questLines: string[];
  dungeonText?: string;
  dead: boolean;
  disconnected: boolean;
  /** 0~1 화면 인식 신뢰도. 낮으면 재분석 후 안전 일시정지 */
  confidence: number;
  fieldConfidence: Partial<Record<RoiKey, number>>;
  source: DataSource;
  notes: string[];
}

export interface HuntingGround {
  id: number;
  name: string;
  area: string;
  minLevel: number;
  maxLevel: number;
  source: DataSource;
  note?: string;
}

export interface Monster {
  id: number;
  name: string;
  level: number;
  exp: number; // 1마리당 기본 경험치
  hp?: number;
  danger: number; // 0~5 (보스/선공 등 위험도)
  aggressive: boolean;
  groundId: number;
  source: DataSource;
}

export interface Quest {
  id: number;
  name: string;
  minLevel: number;
  expReward: number;
  estMinutes: number;
  daily: boolean;
  status: 'available' | 'progress' | 'done';
  progress?: string;
  source: DataSource;
  doneAt?: number;
}

export interface Dungeon {
  id: number;
  name: string;
  minLevel: number;
  recommendedPower: number;
  bossDanger: number; // 0~5
  expReward: number;
  estMinutes: number;
  dailyLimit: number;
  source: DataSource;
}

export interface Digimon {
  id: number;
  name: string;
  level: number;
  targetLevel: number;
  expPercent: number;
  evolutionNote?: string;
  power?: number;
  priority: number; // 사용자가 정한 가중치 1~5
  active: boolean;
  source: DataSource;
}

export interface Decision {
  at: number;
  priority: number; // 1 = 계정 안전 … 8 = 인벤토리
  category: 'safety' | 'survival' | 'levelup' | 'efficiency' | 'quest' | 'loot' | 'potion' | 'inventory' | 'info';
  action: 'pause' | 'emergency' | 'stop' | 'alert' | 'recommend' | 'continue' | 'reanalyze';
  message: string;
  detail?: string;
  by: 'rule' | 'ollama';
}

export interface ExpSample { at: number; level: number; expPercent: number }

export interface ExpStats {
  perMinutePct: number; // 분당 경험치 (% 단위)
  perHourPct: number;
  perHourAbs?: number; // 레벨별 필요 경험치 표가 있으면 절대값
  sessionGainPct: number;
  levelUps: number;
  huntMinutes: number;
  etaMinutes?: number; // 목표 레벨까지 예상 시간
  etaEstimated: boolean; // 필요 경험치 표가 없어 추정 공식 사용 여부
  efficiencyTrend: 'up' | 'flat' | 'down' | 'unknown';
}

export interface GroundRecommendation {
  ground: HuntingGround;
  bestMonster?: Monster;
  score: number;
  expPerHourEst: number;
  risk: number; // 0~1
  reasons: string[];
}

export interface FeatureToggles {
  vision: boolean;
  levelup: boolean;
  hunt: boolean;
  skill: boolean;
  loot: boolean;
  potion: boolean;
  training: boolean;
  quest: boolean;
  dungeon: boolean;
  inventory: boolean;
  daily: boolean;
  connection: boolean;
  voiceAlerts: boolean;
  voiceCommands: boolean;
  ollama: boolean;
}

export interface AppConfig {
  version: number;
  mode: RunMode;
  targetLevel: number;
  features: FeatureToggles;
  game: {
    processNames: string[];
    windowTitleKeywords: string[];
    launcherPath: string;
    closeGameOnScheduledStop: boolean;
  };
  capture: { intervalMs: number; maxWidth: number };
  roi: Record<RoiKey, Rect>;
  gauges: { hp: GaugeColor; ds: GaugeColor; exp: GaugeColor };
  safety: {
    hpAlertRatio: number;
    hpDangerRatio: number;
    potionLowCount: number;
    minConfidence: number;
    reanalyzeTries: number;
    maxConsecutiveErrors: number;
    emergencyHotkey: string;
    pauseOnUnknownScreen: boolean;
  };
  ollama: { url: string; model: string; timeoutMs: number };
  voice: { ttsEnabled: boolean; ttsRate: number; whisperUrl: string; whisperBin: string; whisperModel: string };
  daily: { resetHour: number };
  schedule: { stopAt: string | null };
  rareItemKeywords: string[];
  protectedItemKeywords: string[];
  /** 공식 허용이 확인된 자동화 기능 목록. 확인되지 않은 기능은 비어 있어야 한다 */
  officialAutomation: { verifiedFeatures: string[]; note: string };
}

export interface EngineStatus {
  state: EngineState;
  mode: RunMode;
  startedAt?: number;
  lastSnapshot?: GameSnapshot;
  stats?: ExpStats;
  recommendations: GroundRecommendation[];
  lastDecisions: Decision[];
  consecutiveErrors: number;
  ocrReady: boolean;
  opencvReady: boolean;
  ollamaReady: boolean;
  message: string;
}
