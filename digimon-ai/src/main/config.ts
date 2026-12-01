// 설정 불러오기·자동 저장 (사용자 설정은 userData/config.json, 기본값은 프로그램과 함께 배포된 config.json)
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import defaults from '../../config.json';
import type { AppConfig } from '../shared/types';

export const DEFAULT_CONFIG = defaults as unknown as AppConfig;

/** 기본값 위에 사용자 값을 깊게 합침 (새 버전에서 추가된 항목도 기본값으로 채워짐) */
export function mergeConfig(base: unknown, over: unknown): unknown {
  if (Array.isArray(base)) return Array.isArray(over) ? over : base;
  if (base && typeof base === 'object') {
    const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    if (over && typeof over === 'object' && !Array.isArray(over))
      for (const [k, v] of Object.entries(over as Record<string, unknown>)) out[k] = k in out ? mergeConfig(out[k], v) : v;
    return out;
  }
  if (over === undefined) return base;
  if (base === null) return over;
  if (typeof over !== typeof base) return base; // 타입이 다르면 잘못된 값으로 보고 무시
  return over;
}

/** 보안: 설정 파일에 비밀번호 같은 값이 들어가지 않도록 제거 */
export function stripSecrets<T>(cfg: T): T {
  const walk = (o: unknown): unknown => {
    if (Array.isArray(o)) return o.map(walk);
    if (o && typeof o === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(o)) if (!/pass(word)?|pwd|secret|token|otp/i.test(k)) out[k] = walk(v);
      return out;
    }
    return o;
  };
  return walk(cfg) as T;
}

export function validateConfig(c: AppConfig): AppConfig {
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));
  c.targetLevel = Math.round(clamp(c.targetLevel, 1, 150));
  c.capture.intervalMs = Math.round(clamp(c.capture.intervalMs, 500, 60_000));
  c.capture.maxWidth = Math.round(clamp(c.capture.maxWidth, 640, 3840));
  c.safety.hpAlertRatio = clamp(c.safety.hpAlertRatio, 0.05, 0.95);
  c.safety.hpDangerRatio = clamp(c.safety.hpDangerRatio, 0.01, c.safety.hpAlertRatio);
  c.safety.minConfidence = clamp(c.safety.minConfidence, 0, 1);
  c.safety.reanalyzeTries = Math.round(clamp(c.safety.reanalyzeTries, 1, 20));
  c.daily.resetHour = Math.round(clamp(c.daily.resetHour, 0, 23));
  for (const r of Object.values(c.roi)) { r.x = clamp(r.x, 0, 1); r.y = clamp(r.y, 0, 1); r.w = clamp(r.w, 0.001, 1 - r.x); r.h = clamp(r.h, 0.001, 1 - r.y); }
  if (c.schedule.stopAt !== null && !/^\d{2}:\d{2}$/.test(String(c.schedule.stopAt))) c.schedule.stopAt = null;
  return c;
}

export class ConfigStore {
  config: AppConfig;
  private timer: ReturnType<typeof setTimeout> | null = null;
  constructor(private file: string, shippedFile?: string) {
    let base: unknown = DEFAULT_CONFIG;
    if (shippedFile && existsSync(shippedFile)) { try { base = mergeConfig(DEFAULT_CONFIG, JSON.parse(readFileSync(shippedFile, 'utf8'))); } catch { /* 기본값 */ } }
    let user: unknown = {};
    if (existsSync(file)) {
      try { user = JSON.parse(readFileSync(file, 'utf8')); }
      catch { renameSync(file, file + '.broken-' + Date.now()); } // 손상된 설정은 보관 후 기본값으로 복구
    }
    this.config = validateConfig(stripSecrets(mergeConfig(base, user) as AppConfig));
  }
  update(patch: unknown): AppConfig {
    this.config = validateConfig(stripSecrets(mergeConfig(this.config, patch) as AppConfig));
    this.scheduleSave();
    return this.config;
  }
  private scheduleSave() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save(), 400);
  }
  save() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file + '.tmp', JSON.stringify(this.config, null, 2), 'utf8');
    renameSync(this.file + '.tmp', this.file);
  }
}
