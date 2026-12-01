// CSV/JSON 보고서
export function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return '';
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const esc = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    // 엑셀 수식 주입 방지
    const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s) ? "'" + s : s;
    return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
  };
  // 엑셀에서 한국어가 깨지지 않도록 BOM 포함
  return '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\r\n');
}

export interface PeriodSummary {
  from: string; to: string; expGainPct: number; levelUps: number; huntMinutes: number; items: number; rareItems: number;
  potionsUsed: number; byGround: { ground: string; gainPct: number; minutes: number }[]; byMonster: { monster: string; exp: number; kills: number }[];
}

export function dayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
