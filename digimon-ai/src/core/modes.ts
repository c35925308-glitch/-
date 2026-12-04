// 실행 모드별로 켜지는 기능
import type { FeatureToggles, RunMode } from '../shared/types';

export const MODE_LABELS: Record<RunMode, string> = {
  levelup: '레벨업 집중 모드',
  exp: '경험치 집중 모드',
  training: '디지몬 육성 모드',
  loot: '아이템 획득 관리 모드',
  quest: '퀘스트 관리 모드',
  dungeon: '던전 관리 모드',
  daily: '일일 퀘스트 관리 모드',
  all: '전체 통합 관리 모드',
  vision: '게임 화면 분석 모드',
};

type ModuleKey = Exclude<keyof FeatureToggles, 'voiceAlerts' | 'voiceCommands' | 'ollama'>;
const MODE_MODULES: Record<RunMode, ModuleKey[]> = {
  levelup: ['vision', 'levelup', 'hunt', 'skill', 'potion', 'connection', 'loot'],
  exp: ['vision', 'levelup', 'hunt', 'skill', 'potion', 'connection'],
  training: ['vision', 'levelup', 'training', 'hunt', 'potion', 'connection'],
  loot: ['vision', 'loot', 'inventory', 'potion', 'connection'],
  quest: ['vision', 'quest', 'daily', 'potion', 'connection'],
  dungeon: ['vision', 'dungeon', 'potion', 'skill', 'connection'],
  daily: ['vision', 'daily', 'quest', 'connection'],
  all: ['vision', 'levelup', 'hunt', 'skill', 'loot', 'potion', 'training', 'quest', 'dungeon', 'inventory', 'daily', 'connection'],
  vision: ['vision', 'connection'],
};

/** 모드가 사용하는 모듈 중 사용자가 끄지 않은 것만 활성 */
export function effectiveFeatures(mode: RunMode, user: FeatureToggles): FeatureToggles {
  const on = new Set(MODE_MODULES[mode]);
  const out = { ...user };
  for (const k of Object.keys(user) as (keyof FeatureToggles)[]) {
    if (k === 'voiceAlerts' || k === 'voiceCommands' || k === 'ollama') continue;
    out[k] = user[k] && on.has(k as ModuleKey);
  }
  return out;
}
