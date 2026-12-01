// 경험치 효율 계산: 분당/시간당 경험치, 레벨업 횟수, 목표 레벨 예상 시간
import type { ExpSample, ExpStats } from '../shared/types';

/** 레벨별 필요 경험치 표 (사용자가 확인된 자료로 입력한 값만 사용) */
export type ExpTable = Map<number, number>;

/**
 * 레벨 L을 기준으로 진행한 총 진행도를 "레벨 % 단위"로 환산 (레벨 1개 = 100)
 * 레벨이 바뀌는 순간에도 증가량이 끊기지 않도록 한다.
 */
export function progressUnits(s: ExpSample): number {
  return s.level * 100 + s.expPercent;
}

/** 표가 있으면 실제 누적 경험치, 없으면 undefined */
export function absoluteExp(s: ExpSample, table: ExpTable): number | undefined {
  let total = 0;
  for (let l = 1; l < s.level; l++) {
    const need = table.get(l);
    if (need === undefined) return undefined;
    total += need;
  }
  const cur = table.get(s.level);
  if (cur === undefined) return undefined;
  return total + (cur * s.expPercent) / 100;
}

/** 표가 없을 때 쓰는 추정 증가율: 다음 레벨은 이전보다 약 8% 더 오래 걸린다고 가정 (추정치 표시) */
export const ESTIMATED_LEVEL_GROWTH = 1.08;

export class ExpTracker {
  samples: ExpSample[] = [];
  levelUps = 0;
  private huntMs = 0;
  private lastActiveAt: number | null = null;

  constructor(private windowMs = 10 * 60_000, private table: ExpTable = new Map()) {}

  setTable(t: ExpTable) { this.table = t; }

  /** 이상치(OCR 오인식) 제거 후 추가. 반환: 받아들였는지 */
  add(s: ExpSample): boolean {
    const prev = this.samples[this.samples.length - 1];
    if (prev) {
      if (s.at <= prev.at) return false;
      const dLevel = s.level - prev.level;
      // 레벨이 내려가거나 한 번에 3레벨 이상 오르면 오인식으로 간주
      if (dLevel < 0 || dLevel > 2) return false;
      // 같은 레벨인데 경험치가 1% 넘게 줄어들면 오인식 (사망 패널티 같은 실제 감소는 별도 처리)
      if (dLevel === 0 && s.expPercent < prev.expPercent - 1) return false;
      if (dLevel > 0) this.levelUps += dLevel;
      // 사냥 시간: 샘플 간격이 2분 이하일 때만 활동 시간으로 계산
      const gap = s.at - prev.at;
      if (gap <= 120_000) this.huntMs += gap;
    }
    this.samples.push(s);
    this.lastActiveAt = s.at;
    // 오래된 샘플은 6시간까지만 보관
    const cutoff = s.at - 6 * 3_600_000;
    while (this.samples.length > 2 && this.samples[0].at < cutoff) this.samples.shift();
    return true;
  }

  /** 최근 구간 기울기 (% 단위/분) - 최소제곱 직선 */
  slope(fromAt: number, toAt = Infinity): number | undefined {
    const pts = this.samples.filter((s) => s.at >= fromAt && s.at <= toAt);
    if (pts.length < 2) return undefined;
    const t0 = pts[0].at;
    const xs = pts.map((p) => (p.at - t0) / 60_000);
    const ys = pts.map(progressUnits);
    const n = xs.length;
    const mx = xs.reduce((a, b) => a + b, 0) / n;
    const my = ys.reduce((a, b) => a + b, 0) / n;
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
    if (den === 0) return undefined;
    return Math.max(0, num / den);
  }

  stats(targetLevel: number, now = Date.now()): ExpStats {
    const last = this.samples[this.samples.length - 1];
    const first = this.samples[0];
    const perMin = this.slope(now - this.windowMs) ?? 0;
    const sessionGain = last && first ? progressUnits(last) - progressUnits(first) : 0;
    // 효율 추세: 최근 5분 vs 그 전 5분
    const recent = this.slope(now - 5 * 60_000);
    const before = this.slope(now - 10 * 60_000, now - 5 * 60_000);
    let trend: ExpStats['efficiencyTrend'] = 'unknown';
    if (recent !== undefined && before !== undefined && before > 0) {
      const r = recent / before;
      trend = r > 1.15 ? 'up' : r < 0.7 ? 'down' : 'flat';
    }
    let eta: number | undefined;
    let estimated = true;
    let perHourAbs: number | undefined;
    if (last && perMin > 0 && targetLevel > last.level) {
      const tableOk = [...Array(targetLevel - last.level + 1).keys()].every((i) => this.table.has(last.level + i));
      if (tableOk && this.table.has(last.level)) {
        estimated = false;
        const needCur = this.table.get(last.level)!;
        const absPerMin = (perMin / 100) * needCur; // 현재 레벨 기준 절대 경험치 속도
        perHourAbs = absPerMin * 60;
        let remain = needCur * (1 - last.expPercent / 100);
        for (let l = last.level + 1; l < targetLevel; l++) remain += this.table.get(l)!;
        eta = remain / absPerMin;
      } else {
        // 추정: 현재 레벨의 % 속도를 기준으로 다음 레벨마다 시간이 늘어난다고 가정
        let minutes = (100 - last.expPercent) / perMin;
        let factor = 1;
        for (let l = last.level + 1; l < targetLevel; l++) { factor *= ESTIMATED_LEVEL_GROWTH; minutes += (100 * factor) / perMin; }
        eta = minutes;
      }
    } else if (last && targetLevel <= last.level) {
      eta = 0; estimated = false;
    }
    return {
      perMinutePct: round(perMin, 3),
      perHourPct: round(perMin * 60, 2),
      perHourAbs: perHourAbs !== undefined ? Math.round(perHourAbs) : undefined,
      sessionGainPct: round(sessionGain, 2),
      levelUps: this.levelUps,
      huntMinutes: round(this.huntMs / 60_000, 1),
      etaMinutes: eta !== undefined ? Math.round(eta) : undefined,
      etaEstimated: estimated,
      efficiencyTrend: trend,
    };
  }
}

function round(n: number, d: number) { const f = 10 ** d; return Math.round(n * f) / f; }

export function formatMinutes(m?: number): string {
  if (m === undefined || !Number.isFinite(m)) return '계산 중';
  if (m <= 0) return '달성';
  const h = Math.floor(m / 60), mm = Math.round(m % 60);
  if (h >= 48) return `${Math.floor(h / 24)}일 ${h % 24}시간`;
  return h ? `${h}시간 ${mm}분` : `${mm}분`;
}
