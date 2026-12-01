// 경험치·아이템 통계와 일일/주간 보고서 (CSV, JSON)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppDb } from './db';
import { dayKey, toCsv } from '../core/report';
import { progressUnits } from '../core/exp';

export interface StatsBundle {
  period: 'day' | 'week';
  from: number;
  to: number;
  expGainPct: number;
  levelUps: number;
  huntMinutes: number;
  perHourPct: number;
  items: number;
  rareItems: number;
  potionsUsed: number;
  byDay: { day: string; gainPct: number; levelUps: number; minutes: number }[];
  byGround: { ground: string; gainPct: number; minutes: number; perHourPct: number }[];
  byMonster: { monster: string; gainPct: number; samples: number }[];
  itemsByCategory: { category: string; count: number }[];
  series: { at: number; level: number; exp: number }[];
  sources: Record<string, number>;
}

export function computeStats(db: AppDb, period: 'day' | 'week', now = Date.now()): StatsBundle {
  const from = period === 'day' ? new Date(new Date(now).setHours(0, 0, 0, 0)).getTime() : now - 7 * 86_400_000;
  const rows = db.expLogSince(from).map((r) => ({ ...r, at: Number(r.at), level: Number(r.level), exp_percent: Number(r.exp_percent) }));
  let gain = 0, levelUps = 0, minutes = 0;
  const byDay = new Map<string, { gainPct: number; levelUps: number; minutes: number }>();
  const byGround = new Map<string, { gainPct: number; minutes: number }>();
  const byMonster = new Map<string, { gainPct: number; samples: number }>();
  const sources: Record<string, number> = {};
  for (let i = 0; i < rows.length; i++) {
    sources[rows[i].source] = (sources[rows[i].source] ?? 0) + 1;
    if (!i) continue;
    const a = rows[i - 1], b = rows[i];
    const gap = (b.at - a.at) / 60_000;
    if (gap > 5) continue; // 5분 넘게 끊기면 사냥하지 않은 시간
    const dg = progressUnits({ at: b.at, level: b.level, expPercent: b.exp_percent }) - progressUnits({ at: a.at, level: a.level, expPercent: a.exp_percent });
    if (dg < 0 || dg > 300) continue;
    gain += dg; minutes += gap; levelUps += Math.max(0, b.level - a.level);
    const dk = dayKey(b.at);
    const d = byDay.get(dk) ?? { gainPct: 0, levelUps: 0, minutes: 0 }; d.gainPct += dg; d.levelUps += Math.max(0, b.level - a.level); d.minutes += gap; byDay.set(dk, d);
    const gk = b.map || '(알 수 없음)';
    const g = byGround.get(gk) ?? { gainPct: 0, minutes: 0 }; g.gainPct += dg; g.minutes += gap; byGround.set(gk, g);
    if (b.monster) { const m = byMonster.get(b.monster) ?? { gainPct: 0, samples: 0 }; m.gainPct += dg; m.samples++; byMonster.set(b.monster, m); }
  }
  const items = db.all<{ category: string; rare: number }>('SELECT category, rare FROM item_log WHERE at>=?', [from]);
  const cat = new Map<string, number>();
  for (const it of items) cat.set(String(it.category), (cat.get(String(it.category)) ?? 0) + 1);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  // 그래프용: 최대 300점으로 줄이기
  const step = Math.max(1, Math.ceil(rows.length / 300));
  return {
    period, from, to: now, expGainPct: r2(gain), levelUps, huntMinutes: Math.round(minutes), perHourPct: minutes ? r2((gain / minutes) * 60) : 0,
    items: items.length, rareItems: items.filter((i) => Number(i.rare)).length, potionsUsed: db.potionsUsedSince(from),
    byDay: [...byDay].map(([day, v]) => ({ day, gainPct: r2(v.gainPct), levelUps: v.levelUps, minutes: Math.round(v.minutes) })),
    byGround: [...byGround].map(([ground, v]) => ({ ground, gainPct: r2(v.gainPct), minutes: Math.round(v.minutes), perHourPct: v.minutes ? r2((v.gainPct / v.minutes) * 60) : 0 })).sort((a, b) => b.perHourPct - a.perHourPct),
    byMonster: [...byMonster].map(([monster, v]) => ({ monster, gainPct: r2(v.gainPct), samples: v.samples })).sort((a, b) => b.gainPct - a.gainPct),
    itemsByCategory: [...cat].map(([category, count]) => ({ category, count })),
    series: rows.filter((_, i) => i % step === 0).map((r) => ({ at: r.at, level: r.level, exp: r.exp_percent })),
    sources,
  };
}

export function exportReports(db: AppDb, dir: string, period: 'day' | 'week', now = Date.now()): string[] {
  mkdirSync(dir, { recursive: true });
  const s = computeStats(db, period, now);
  const stamp = dayKey(now) + (period === 'week' ? '_주간' : '_일일');
  const files: string[] = [];
  const w = (name: string, content: string) => { const p = join(dir, name); writeFileSync(p, content, 'utf8'); files.push(p); };
  w(`보고서_${stamp}.json`, JSON.stringify({ ...s, note: '출처 구분: GAME_OCR=실제 게임 화면 인식, SAMPLE=예시/테스트, USER_VERIFIED=사용자 확인 자료' }, null, 2));
  w(`경험치기록_${stamp}.csv`, toCsv(db.all('SELECT datetime(at/1000,\'unixepoch\',\'localtime\') AS 시각, level AS 레벨, exp_percent AS 경험치퍼센트, map AS 맵, monster AS 몬스터, source AS 출처 FROM exp_log WHERE at>=? ORDER BY at', [s.from])));
  w(`아이템기록_${stamp}.csv`, toCsv(db.all('SELECT datetime(at/1000,\'unixepoch\',\'localtime\') AS 시각, name AS 아이템, category AS 분류, rare AS 희귀, map AS 맵, source AS 출처 FROM item_log WHERE at>=? ORDER BY at', [s.from])));
  w(`사냥터효율_${stamp}.csv`, toCsv(s.byGround.map((g) => ({ 사냥터: g.ground, 경험치퍼센트: g.gainPct, 사냥분: g.minutes, 시간당퍼센트: g.perHourPct }))));
  w(`AI판단기록_${stamp}.csv`, toCsv(db.all('SELECT datetime(at/1000,\'unixepoch\',\'localtime\') AS 시각, priority AS 우선순위, category AS 분류, action AS 조치, message AS 내용, by AS 판단 FROM decision_log WHERE at>=? ORDER BY at', [s.from])));
  return files;
}
