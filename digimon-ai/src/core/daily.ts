// 일일 퀘스트 초기화 시간 계산과 하루 육성 계획
import type { Quest, Dungeon, Digimon } from '../shared/types';
import { rankQuests, rankTraining } from './strategy';

/** 가장 최근 초기화 시각 (로컬 시간 기준 resetHour 시) */
export function lastResetAt(now: Date, resetHour: number): Date {
  const r = new Date(now);
  r.setHours(resetHour, 0, 0, 0);
  if (r.getTime() > now.getTime()) r.setDate(r.getDate() - 1);
  return r;
}
export function nextResetAt(now: Date, resetHour: number): Date {
  const r = lastResetAt(now, resetHour);
  r.setDate(r.getDate() + 1);
  return r;
}

/** 완료 시각이 마지막 초기화보다 이전이면 오늘은 미완료 */
export function isDoneToday(doneAt: number | undefined, now: Date, resetHour: number): boolean {
  return doneAt !== undefined && doneAt >= lastResetAt(now, resetHour).getTime();
}

export interface DayPlanItem { order: number; kind: 'daily' | 'quest' | 'dungeon' | 'hunt' | 'training'; title: string; minutes: number; exp?: number; note?: string }

/** 하루 육성 계획 자동 생성: 일일 퀘스트 → 효율 높은 퀘스트 → 던전 → 남는 시간 사냥 */
export function buildDayPlan(opts: {
  level: number; availableMinutes: number; quests: Quest[]; dungeons: { dungeon: Dungeon; ok: boolean; expPerMin: number }[];
  digimons: Digimon[]; huntExpPerMin: number; huntGround?: string; now: Date; resetHour: number;
}): DayPlanItem[] {
  const plan: DayPlanItem[] = [];
  let left = opts.availableMinutes;
  const push = (it: Omit<DayPlanItem, 'order'>) => { if (it.minutes <= left) { plan.push({ ...it, order: plan.length + 1 }); left -= it.minutes; } };
  const quests = rankQuests(opts.level, opts.quests.map((q) => (q.daily && !isDoneToday(q.doneAt, opts.now, opts.resetHour) && q.status === 'done' ? { ...q, status: 'available' as const } : q)));
  for (const q of quests.filter((q) => q.daily)) push({ kind: 'daily', title: q.name, minutes: q.estMinutes, exp: q.expReward });
  for (const q of quests.filter((q) => !q.daily && q.expPerMin >= opts.huntExpPerMin)) push({ kind: 'quest', title: q.name, minutes: q.estMinutes, exp: q.expReward, note: '사냥보다 효율 높음' });
  for (const d of opts.dungeons.filter((d) => d.ok && d.expPerMin >= opts.huntExpPerMin * 0.9)) push({ kind: 'dungeon', title: d.dungeon.name, minutes: d.dungeon.estMinutes, exp: d.dungeon.expReward });
  const train = rankTraining(opts.digimons)[0];
  if (left > 0) push({ kind: 'hunt', title: opts.huntGround ? `${opts.huntGround} 사냥` : '추천 사냥터 사냥', minutes: left, exp: Math.round(left * opts.huntExpPerMin), note: train ? `육성 대상: ${train.digimon.name}` : undefined });
  return plan;
}
