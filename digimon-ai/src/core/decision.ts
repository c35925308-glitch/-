// AI 자율 판단 (규칙 기반). 우선순위: 1 계정 안전 → 2 생존 → 3 레벨업 → 4 경험치 효율 → 5 퀘스트 → 6 아이템 → 7 물약 절약 → 8 인벤토리
import type { AppConfig, Decision, ExpStats, GameSnapshot, GroundRecommendation, RunMode } from '../shared/types';

export interface DecisionContext {
  snapshot: GameSnapshot;
  config: AppConfig;
  stats?: ExpStats;
  recommendations: GroundRecommendation[];
  lowConfidenceStreak: number;
  previousLevel?: number;
  previousPerHourPct?: number;
  mode: RunMode;
  questPending?: number;
  inventoryFreeSlots?: number;
}

const P = { safety: 1, survival: 2, levelup: 3, efficiency: 4, quest: 5, loot: 6, potion: 7, inventory: 8 } as const;

function d(priority: number, category: Decision['category'], action: Decision['action'], message: string, detail?: string): Decision {
  return { at: Date.now(), priority, category, action, message, detail, by: 'rule' };
}

/** 한 번의 분석 결과에 대한 판단 목록 (우선순위 순으로 정렬). 첫 항목이 가장 중요 */
export function decide(ctx: DecisionContext): Decision[] {
  const { snapshot: s, config: c } = ctx;
  const out: Decision[] = [];
  const f = c.features;

  // 1. 계정 안전
  if (!s.gameRunning) {
    out.push(d(P.safety, 'safety', 'pause', '게임이 실행되고 있지 않습니다. 분석을 일시정지합니다.'));
    return out;
  }
  if (!s.windowFound) {
    out.push(d(P.safety, 'safety', 'pause', '게임 창을 찾지 못했습니다. 창이 최소화되어 있으면 복원하세요.'));
    return out;
  }
  if (s.disconnected) {
    out.push(d(P.safety, 'safety', 'pause', '서버 연결 끊김이 감지되었습니다. 안전을 위해 일시정지합니다.', '공식 런처로 다시 접속하세요. 자동 재접속은 공식 허용이 확인된 경우에만 사용합니다.'));
    return out;
  }
  if (s.confidence < c.safety.minConfidence) {
    if (ctx.lowConfidenceStreak >= c.safety.reanalyzeTries && c.safety.pauseOnUnknownScreen) {
      out.push(d(P.safety, 'safety', 'pause', `화면 인식이 ${ctx.lowConfidenceStreak}회 연속 불확실합니다. 안전하게 일시정지합니다.`, '설정 > 화면 영역 보정에서 인식 위치를 맞춰주세요.'));
    } else {
      out.push(d(P.safety, 'safety', 'reanalyze', `화면 인식 신뢰도 ${(s.confidence * 100).toFixed(0)}% - 다시 분석합니다.`));
    }
    return out;
  }

  // 2. 디지몬 생존
  if (s.dead) {
    out.push(d(P.survival, 'survival', 'pause', '사망이 감지되었습니다. 분석을 일시정지합니다.', '부활 후 다시 시작을 누르세요. 현재 사냥터가 위험할 수 있습니다.'));
    return out;
  }
  if (f.potion && s.hp) {
    if (s.hp.ratio <= c.safety.hpDangerRatio) out.push(d(P.survival, 'survival', 'alert', `HP 위험 ${(s.hp.ratio * 100).toFixed(0)}%! 즉시 회복하세요.`, '사망 위험이 높습니다. 게임의 공식 자동 회복 설정을 확인하세요.'));
    else if (s.hp.ratio <= c.safety.hpAlertRatio) out.push(d(P.survival, 'survival', 'alert', `HP ${(s.hp.ratio * 100).toFixed(0)}% - 회복이 필요합니다.`));
  }
  if (f.hunt && s.target?.level && s.digimonLevel && s.target.level - s.digimonLevel >= 6) {
    out.push(d(P.survival, 'survival', 'alert', `위험 몬스터: ${s.target.name} Lv.${s.target.level} (레벨 차이 +${s.target.level - s.digimonLevel})`, '다른 몬스터를 선택하세요.'));
  }

  // 3. 레벨업
  if (f.levelup && s.digimonLevel) {
    if (s.digimonLevel >= c.targetLevel) {
      out.push(d(P.levelup, 'levelup', 'stop', `목표 레벨 ${c.targetLevel} 달성! 작업을 종료합니다.`));
      return sort(out);
    }
    if (ctx.previousLevel && s.digimonLevel > ctx.previousLevel) {
      out.push(d(P.levelup, 'levelup', 'recommend', `레벨업! Lv.${ctx.previousLevel} → Lv.${s.digimonLevel}. 사냥터를 다시 평가했습니다.`));
    }
  }

  // 4. 경험치 효율
  if ((f.hunt || f.levelup) && ctx.stats) {
    const st = ctx.stats;
    if (st.efficiencyTrend === 'down') out.push(d(P.efficiency, 'efficiency', 'recommend', '최근 5분 경험치 효율이 크게 감소했습니다. 사냥터 변경을 검토하세요.'));
    if (ctx.previousPerHourPct && st.perHourPct > 0 && st.perHourPct < ctx.previousPerHourPct * 0.6) {
      out.push(d(P.efficiency, 'efficiency', 'recommend', `시간당 경험치가 ${ctx.previousPerHourPct.toFixed(1)}% → ${st.perHourPct.toFixed(1)}%로 감소했습니다.`));
    }
  }
  const top = ctx.recommendations[0];
  if ((f.hunt || f.levelup) && top && s.mapName && !top.ground.name.includes(s.mapName) && !s.mapName.includes(top.ground.name)) {
    const cur = ctx.recommendations.find((r) => r.ground.name.includes(s.mapName!) || s.mapName!.includes(r.ground.name));
    if (!cur || top.score > cur.score * 1.3) out.push(d(P.efficiency, 'efficiency', 'recommend', `추천 사냥터: ${top.ground.name} (${top.bestMonster?.name ?? ''})`, top.reasons.join(' / ')));
  }

  // 5. 퀘스트
  if (f.quest && (ctx.questPending ?? 0) > 0) out.push(d(P.quest, 'quest', 'recommend', `완료 가능한 퀘스트 ${ctx.questPending}개가 있습니다.`));

  // 6. 아이템
  if (f.loot) for (const item of s.items) {
    const rare = c.rareItemKeywords.some((k) => item.includes(k));
    if (rare) out.push(d(P.loot, 'loot', 'alert', `희귀 아이템 획득: ${item}`));
  }

  // 7. 물약
  if (f.potion && s.potions !== undefined && s.potions <= c.safety.potionLowCount) {
    out.push(d(s.potions <= 3 ? P.survival : P.potion, 'potion', 'alert', `물약이 ${s.potions}개 남았습니다. 보충하세요.`));
  }

  // 8. 인벤토리
  if (f.inventory && ctx.inventoryFreeSlots !== undefined && ctx.inventoryFreeSlots <= 3) {
    out.push(d(P.inventory, 'inventory', 'alert', `인벤토리 빈칸 ${ctx.inventoryFreeSlots}개. 정리가 필요합니다.`, '판매·삭제는 반드시 직접 확인 후 진행하세요.'));
  }

  if (!out.length) out.push(d(P.levelup, 'info', 'continue', '정상 진행 중'));
  return sort(out);
}

function sort(ds: Decision[]) { return ds.sort((a, b) => a.priority - b.priority); }

/** 같은 알림이 매 분석마다 반복되지 않도록 묶기 */
export class DecisionThrottle {
  private last = new Map<string, number>();
  constructor(private ms = 60_000) {}
  pass(dec: Decision, now = Date.now()): boolean {
    if (dec.action === 'continue') return false;
    const key = dec.category + ':' + dec.message.replace(/[0-9.]+/g, '#');
    const t = this.last.get(key);
    if (t !== undefined && now - t < (dec.priority <= 2 ? this.ms / 3 : this.ms)) return false;
    this.last.set(key, now);
    return true;
  }
}
