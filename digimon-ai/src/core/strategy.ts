// 레벨업 전략: 사냥터·몬스터 효율 비교, 레벨 차이 보정, 위험도, 퀘스트·던전·육성 우선순위
import type { Digimon, Dungeon, GroundRecommendation, HuntingGround, Monster, Quest } from '../shared/types';

/**
 * 레벨 차이에 따른 경험치 보정 계수.
 * 실제 게임의 공식이 확인되지 않았으므로 일반적인 MMORPG 형태(높은 몬스터 보너스, 낮은 몬스터 감소)를 쓰며,
 * 설정에서 사용자가 확인된 값으로 바꿀 수 있도록 계수를 노출한다.
 */
export interface LevelCurve { penaltyPerLevelBelow: number; bonusPerLevelAbove: number; maxAbove: number; zeroBelow: number }
export const DEFAULT_CURVE: LevelCurve = { penaltyPerLevelBelow: 0.1, bonusPerLevelAbove: 0.05, maxAbove: 5, zeroBelow: 10 };

export function levelExpFactor(playerLevel: number, monsterLevel: number, c = DEFAULT_CURVE): number {
  const d = monsterLevel - playerLevel;
  if (d >= 0) return 1 + Math.min(d, c.maxAbove) * c.bonusPerLevelAbove;
  if (-d >= c.zeroBelow) return 0.05;
  return Math.max(0.05, 1 + d * c.penaltyPerLevelBelow);
}

/** 처치 시간 추정 (분): 레벨이 높을수록 오래 걸림 */
export function killMinutes(playerLevel: number, monsterLevel: number): number {
  const d = monsterLevel - playerLevel;
  const base = 0.35; // 같은 레벨 몬스터 처치에 약 20초 (이동 포함)
  // 낮은 레벨 몬스터도 찾고 이동하는 시간이 있으므로 최소 약 12초
  return Math.max(0.2, base * Math.pow(1.18, d));
}

/** 위험도 0~1: 레벨 차이, 몬스터 위험도, 선공 여부 */
export function monsterRisk(playerLevel: number, m: Monster): number {
  const d = m.level - playerLevel;
  let r = 0.1 + Math.max(0, d) * 0.12 + m.danger * 0.1 + (m.aggressive ? 0.1 : 0);
  if (d <= -5) r *= 0.5;
  return Math.max(0, Math.min(1, r));
}

export function canHunt(playerLevel: number, m: Monster): { ok: boolean; reason: string } {
  const d = m.level - playerLevel;
  if (d > 5) return { ok: false, reason: `몬스터가 ${d}레벨 높아 위험합니다` };
  if (m.danger >= 5 && d > 0) return { ok: false, reason: '보스급 위험 몬스터입니다' };
  if (d < -12) return { ok: true, reason: `레벨 차이가 커서 경험치가 거의 없습니다` };
  return { ok: true, reason: '사냥 가능' };
}

export function monsterExpPerHour(playerLevel: number, m: Monster, curve = DEFAULT_CURVE): number {
  return (m.exp * levelExpFactor(playerLevel, m.level, curve) * 60) / killMinutes(playerLevel, m.level);
}

/** 사냥터 순위. riskTolerance 0~1 (HP·물약 상태가 나쁘면 낮춤) */
export function rankGrounds(
  playerLevel: number,
  grounds: HuntingGround[],
  monsters: Monster[],
  opts: { riskTolerance?: number; curve?: LevelCurve; expBoost?: number } = {},
): GroundRecommendation[] {
  const tol = opts.riskTolerance ?? 0.6;
  const boost = opts.expBoost ?? 1;
  const out: GroundRecommendation[] = [];
  for (const g of grounds) {
    const ms = monsters.filter((m) => m.groundId === g.id);
    const reasons: string[] = [];
    if (playerLevel < g.minLevel - 3) continue; // 입장 권장 레벨보다 크게 낮으면 제외
    if (playerLevel > g.maxLevel + 10) continue; // 레벨 차이가 너무 커서 경험치가 거의 없는 곳 제외
    let best: Monster | undefined;
    let bestExp = 0;
    let bestRisk = 1;
    let bestAdj = -1;
    for (const m of ms) {
      if (!canHunt(playerLevel, m).ok) continue;
      const risk = monsterRisk(playerLevel, m);
      if (risk > tol + 0.2) continue;
      const e = monsterExpPerHour(playerLevel, m, opts.curve) * boost;
      const adj = e * (1 - Math.max(0, risk - tol));
      if (adj > bestAdj) { best = m; bestExp = e; bestRisk = risk; bestAdj = adj; }
    }
    if (!best) continue;
    const inRange = playerLevel >= g.minLevel && playerLevel <= g.maxLevel;
    let score = bestExp * (inRange ? 1 : 0.85) * (1 - bestRisk * 0.5);
    if (inRange) reasons.push(`권장 레벨 ${g.minLevel}~${g.maxLevel} 범위`);
    else if (playerLevel > g.maxLevel) reasons.push(`권장 레벨보다 ${playerLevel - g.maxLevel} 높음`);
    else reasons.push(`권장 레벨보다 ${g.minLevel - playerLevel} 낮음 (주의)`);
    const d = best.level - playerLevel;
    reasons.push(`추천 몬스터 ${best.name} Lv.${best.level} (차이 ${d >= 0 ? '+' : ''}${d})`);
    reasons.push(`레벨 보정 x${levelExpFactor(playerLevel, best.level, opts.curve).toFixed(2)}`);
    if (best.aggressive) reasons.push('선공 몬스터 주의');
    if (g.source === 'SAMPLE') { reasons.push('예시 데이터 - 실제 게임 자료로 교체 필요'); score *= 0.999; }
    out.push({ ground: g, bestMonster: best, score: Math.round(score), expPerHourEst: Math.round(bestExp), risk: Math.round(bestRisk * 100) / 100, reasons });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** 현재 사냥터 효율이 크게 떨어졌는지 (실측 시간당 경험치 vs 추천 1위 추정치) */
export function shouldChangeGround(actualPerHourPct: number, previousPerHourPct: number | undefined, levelChanged: boolean): { change: boolean; reason: string } {
  if (levelChanged) return { change: true, reason: '레벨업으로 사냥터를 다시 평가합니다' };
  if (previousPerHourPct && previousPerHourPct > 0 && actualPerHourPct < previousPerHourPct * 0.6)
    return { change: true, reason: `경험치 효율이 ${Math.round((1 - actualPerHourPct / previousPerHourPct) * 100)}% 감소했습니다` };
  return { change: false, reason: '현재 사냥터 유지' };
}

/** 퀘스트 우선순위: 분당 경험치, 레벨 조건, 일일 여부 */
export function rankQuests(playerLevel: number, quests: Quest[]): (Quest & { score: number; expPerMin: number })[] {
  return quests
    .filter((q) => q.status !== 'done' && q.minLevel <= playerLevel)
    .map((q) => {
      const expPerMin = q.expReward / Math.max(1, q.estMinutes);
      const score = expPerMin * (q.daily ? 1.2 : 1) * (q.status === 'progress' ? 1.3 : 1);
      return { ...q, score: Math.round(score), expPerMin: Math.round(expPerMin) };
    })
    .sort((a, b) => b.score - a.score);
}

export function rankDungeons(playerLevel: number, power: number | undefined, dungeons: Dungeon[], doneToday: Map<number, number>) {
  return dungeons
    .map((d) => {
      const reasons: string[] = [];
      let ok = true;
      if (playerLevel < d.minLevel) { ok = false; reasons.push(`입장 레벨 ${d.minLevel} 필요`); }
      const used = doneToday.get(d.id) ?? 0;
      if (d.dailyLimit > 0 && used >= d.dailyLimit) { ok = false; reasons.push('오늘 입장 횟수 소진'); }
      const powerRatio = power && d.recommendedPower ? power / d.recommendedPower : undefined;
      if (powerRatio !== undefined && powerRatio < 0.9) reasons.push(`전투력 부족 (${Math.round(powerRatio * 100)}%)`);
      const risk = Math.min(1, d.bossDanger * 0.15 + (powerRatio !== undefined ? Math.max(0, 1 - powerRatio) : 0.2));
      if (risk > 0.7) reasons.push('보스 위험도 높음');
      const expPerMin = d.expReward / Math.max(1, d.estMinutes);
      return { dungeon: d, ok, risk: Math.round(risk * 100) / 100, expPerMin: Math.round(expPerMin), score: ok ? Math.round(expPerMin * (1 - risk * 0.6)) : 0, reasons };
    })
    .sort((a, b) => b.score - a.score);
}

/** 육성 우선순위: 목표까지 남은 레벨, 사용자 가중치, 레벨이 낮은 디지몬 우선 */
export function rankTraining(digimons: Digimon[]) {
  return digimons
    .filter((d) => d.level < d.targetLevel)
    .map((d) => ({ digimon: d, score: Math.round((d.targetLevel - d.level) * 2 + d.priority * 10 - d.level * 0.2), remain: d.targetLevel - d.level }))
    .sort((a, b) => b.score - a.score);
}

/** 스킬 추천: DS 효율 기준 */
export interface SkillInfo { slot: number; name: string; damage: number; dsCost: number; cooldownSec: number; aoe?: boolean }
export function recommendSkillOrder(skills: SkillInfo[], ready: boolean[], dsRatio: number, enemies = 1): SkillInfo[] {
  return skills
    .filter((s) => ready[s.slot] !== false)
    .filter((s) => dsRatio > 0.15 || s.dsCost === 0)
    .map((s) => ({ s, v: (s.damage * (s.aoe ? Math.max(1, enemies) : 1)) / Math.max(1, s.dsCost) / Math.max(1, s.cooldownSec / 10) }))
    .sort((a, b) => b.v - a.v)
    .map((x) => x.s);
}
