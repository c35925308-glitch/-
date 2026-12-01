import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { AppDb, seedSample } from '../src/main/db';
import { Engine } from '../src/main/engine';
import { DEFAULT_CONFIG } from '../src/main/config';
import type { AppConfig, GameSnapshot } from '../src/shared/types';
import type { Vision } from '../src/main/vision';

const require = createRequire(import.meta.url);
const wasm = require.resolve('sql.js/dist/sql-wasm.wasm');

async function setup(snaps: Partial<GameSnapshot>[], cfgPatch: Partial<AppConfig> = {}) {
  const db = await AppDb.open(null, wasm);
  seedSample(db);
  const cfg: AppConfig = { ...JSON.parse(JSON.stringify(DEFAULT_CONFIG)), ...cfgPatch };
  cfg.features.voiceAlerts = true;
  let i = 0;
  let t = 1_000_000;
  const spoken: string[] = [];
  const vision = {
    ocrReady: true, opencvReady: true,
    analyze: async (): Promise<GameSnapshot> => {
      const p = snaps[Math.min(i++, snaps.length - 1)];
      t += 60_000;
      return { at: t, gameRunning: true, windowFound: true, items: [], questLines: [], dead: false, disconnected: false, confidence: 0.9, fieldConfidence: {}, source: 'SAMPLE', notes: [], ...p };
    },
  } as unknown as Vision;
  const engine = new Engine({
    db, vision, getConfig: () => cfg,
    capture: async () => ({ frame: { width: 1, height: 1, data: new Uint8Array(4) }, title: 'test', source: 'SAMPLE' }),
    gameRunning: async () => true, emit: () => {}, speak: (m) => spoken.push(m),
  });
  return { engine, db, cfg, spoken };
}

describe('AI 판단 루프 (엔진)', () => {
  it('분석 → 경험치 기록 → 사냥터 추천 → 목표 레벨 달성 시 종료', async () => {
    const { engine, db, cfg } = await setup([
      { digimonLevel: 44, expPercent: 90 }, { digimonLevel: 44, expPercent: 95 }, { digimonLevel: 45, expPercent: 1 },
    ], { targetLevel: 45 });
    engine.start();
    await engine.tick();
    expect(engine.recs[0].ground.minLevel).toBeLessThanOrEqual(44);
    expect(engine.recs[0].ground.maxLevel).toBeGreaterThanOrEqual(40);
    await engine.tick();
    expect(engine.status().stats?.perMinutePct).toBeCloseTo(5, 1);
    await engine.tick();
    expect(engine.safety.state).toBe('idle');
    expect(engine.decisions.some((d) => d.action === 'stop' && d.message.includes(`목표 레벨 ${cfg.targetLevel}`))).toBe(true);
    expect(db.all('SELECT * FROM exp_log').length).toBeGreaterThanOrEqual(2);
    expect(db.all('SELECT * FROM decision_log').length).toBeGreaterThan(0);
    engine.stop();
  });

  it('인식이 계속 불확실하면 재분석 후 안전하게 일시정지', async () => {
    const { engine } = await setup([{ confidence: 0.1 }]);
    engine.start();
    for (let k = 0; k < 4 && engine.safety.state === 'running'; k++) await engine.tick();
    expect(engine.safety.state).toBe('paused');
    expect(engine.decisions.some((d) => d.action === 'reanalyze')).toBe(true);
    engine.stop();
  });

  it('사망 감지 → 일시정지 + 음성 알림, 긴급 정지 → 해제 전 시작 불가', async () => {
    const { engine, spoken } = await setup([{ digimonLevel: 30, expPercent: 10, dead: true }]);
    engine.start();
    await engine.tick();
    expect(engine.safety.state).toBe('paused');
    expect(spoken.some((s) => s.includes('사망'))).toBe(true);
    engine.emergencyStop('시험');
    expect(engine.start()).toContain('긴급 정지 상태');
    engine.resetEmergency();
    expect(engine.safety.state).toBe('idle');
  });

  it('음성/텍스트 명령 응답', async () => {
    const { engine } = await setup([{ digimonLevel: 30, tamerLevel: 40, expPercent: 10, potions: 5 }]);
    engine.start();
    await engine.tick();
    expect(engine.command('level')).toContain('디지몬 레벨 30');
    expect(engine.command('potion')).toContain('부족');
    expect(engine.command('ground')).toContain('예시 데이터');
    expect(engine.command('pause')).toContain('일시정지');
    expect(engine.safety.state).toBe('paused');
    engine.stop();
  });
});
