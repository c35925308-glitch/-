import { describe, expect, it } from 'vitest';
import { detectDeath, detectDisconnect, parseExpGainLines, parseExpPercent, parseFraction, parseItemLines, parseLevel, parsePotionCount, parseQuestLines, parseTarget } from '../src/core/ocrParse';
import { countDots, measureGauge, skillSlotsReady } from '../src/core/gauge';
import { ExpTracker, formatMinutes } from '../src/core/exp';
import { canHunt, levelExpFactor, rankDungeons, rankGrounds, rankQuests, rankTraining, recommendSkillOrder, shouldChangeGround } from '../src/core/strategy';
import { decide, DecisionThrottle } from '../src/core/decision';
import { parseCommand } from '../src/core/commands';
import { SafetyController } from '../src/core/safety';
import { buildDayPlan, isDoneToday, lastResetAt, nextResetAt } from '../src/core/daily';
import { adviseInventory, classifyItem } from '../src/core/inventory';
import { effectiveFeatures } from '../src/core/modes';
import { parseOllamaAdvice } from '../src/core/ollama';
import { toCsv } from '../src/core/report';
import { crop, encodePng, otsu, preprocessForOcr, roiToPixels } from '../src/core/image';
import { DEFAULT_CONFIG, mergeConfig, stripSecrets, validateConfig } from '../src/main/config';
import type { AppConfig, GameSnapshot, HuntingGround, Monster } from '../src/shared/types';
import { inflateSync } from 'node:zlib';

const cfg = (): AppConfig => JSON.parse(JSON.stringify(DEFAULT_CONFIG));
const snap = (p: Partial<GameSnapshot> = {}): GameSnapshot => ({ at: Date.now(), gameRunning: true, windowFound: true, items: [], questLines: [], dead: false, disconnected: false, confidence: 0.9, fieldConfidence: {}, source: 'SAMPLE', notes: [], ...p });

describe('OCR 문자열 해석', () => {
  it('레벨', () => {
    expect(parseLevel('Lv. 45')).toBe(45);
    expect(parseLevel('LV45')).toBe(45);
    expect(parseLevel('레벨 12')).toBe(12);
    expect(parseLevel('Lv 1O5')).toBe(105);
    expect(parseLevel('Lv 999')).toBeUndefined();
    expect(parseLevel('abc')).toBeUndefined();
  });
  it('HP 분수와 경험치 %', () => {
    expect(parseFraction('1,234 / 5,678')).toEqual({ cur: 1234, max: 5678, ratio: 1234 / 5678 });
    expect(parseFraction('3120/52OO')?.max).toBe(5200);
    expect(parseFraction('9999/10')).toBeUndefined();
    expect(parseExpPercent('EXP 45.32%')).toBe(45.32);
    expect(parseExpPercent('45,3 %')).toBe(45.3);
    expect(parseExpPercent('145%')).toBeUndefined();
  });
  it('대상·물약·아이템·경험치·퀘스트', () => {
    expect(parseTarget('Lv.46 테스트몬')).toEqual({ name: '테스트몬', level: 46 });
    expect(parsePotionCount('x87')).toBe(87);
    expect(parseItemLines('[희귀 칩셋] 을 획득했습니다\n경험치 1,234 획득\n획득: 회복 물약 x3')).toEqual(['희귀 칩셋', '회복 물약']);
    // OCR 오인식: "획득" → "획톡"/"획둑"
    expect(parseItemLines('[희귀 테스트 칩셋] 을 획톡했습니다\n[강화석] 을 획둑했습니다')).toEqual(['희귀 테스트 칩셋', '강화석']);
    expect(parseItemLines('희귀 테스트 칩셋] 을 회득했습')).toEqual(['희귀 테스트 칩셋']); // CI에서 실제로 나온 오인식
    expect(parseItemLines('HP 회복 물약 사용')).toEqual([]); // "회복"은 획득이 아님
    expect(parseItemLines('경험치 1,234 획톡')).toEqual([]);
    expect(parseExpGainLines('경험치 1,234 획득\nEXP +500')).toEqual([1234, 500]);
    const q = parseQuestLines('고츠몬 처치 (7/10)\n자료 수집 (5/5)');
    expect(q[0]).toMatchObject({ name: '고츠몬 처치', cur: 7, max: 10, done: false });
    expect(q[1].done).toBe(true);
  });
  it('사망·접속 끊김', () => {
    expect(detectDeath('디지몬이 쓰러졌습니다. 부활하시겠습니까?')).toBe(true);
    expect(detectDisconnect('서버와의 연결이 끊어졌습니다')).toBe(true);
    expect(detectDisconnect('경험치 획득')).toBe(false);
  });
});

function bar(width: number, height: number, ratio: number, fg: number[], bg = [20, 20, 20]) {
  const d = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const c = x < Math.round(width * ratio) ? fg : bg; const i = (y * width + x) * 4;
    d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
  }
  return { width, height, data: d };
}

describe('게이지·화면 분석', () => {
  it('막대 채움 비율', () => {
    for (const r of [0, 0.25, 0.6, 1]) {
      const g = measureGauge(bar(200, 8, r, [220, 40, 40]), { r: 220, g: 40, b: 40, tolerance: 60 });
      expect(Math.abs(g.ratio - r)).toBeLessThan(0.02);
      expect(g.confidence).toBeGreaterThan(0.8);
    }
  });
  it('BGR 순서 지원', () => {
    const img = bar(100, 4, 0.5, [40, 40, 220]); // BGR로 보면 빨강
    expect(measureGauge({ ...img, bgr: true }, { r: 220, g: 40, b: 40, tolerance: 60 }).ratio).toBeCloseTo(0.5, 1);
  });
  it('미니맵 점 세기와 스킬 칸', () => {
    const img = bar(40, 40, 0, [0, 0, 0]);
    for (const [cx, cy] of [[5, 5], [20, 20], [33, 10]]) for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) { const i = ((cy + dy) * 40 + cx + dx) * 4; img.data[i] = 230; img.data[i + 1] = 30; img.data[i + 2] = 30; }
    expect(countDots(img, { r: 230, g: 30, b: 30, tolerance: 40 })).toBe(3);
    expect(skillSlotsReady(bar(80, 10, 0.5, [200, 200, 200], [10, 10, 10]), 2)).toEqual([true, false]);
  });
  it('영역 좌표, 자르기, 전처리, PNG', () => {
    expect(roiToPixels({ x: 0.5, y: 0.5, w: 0.25, h: 0.1 }, 1920, 1080)).toEqual({ x: 960, y: 540, w: 480, h: 108 });
    expect(roiToPixels({ x: 0.5, y: 0.5, w: 0.25, h: 0.1 }, 1280, 720)).toEqual({ x: 640, y: 360, w: 320, h: 72 });
    const img = bar(10, 4, 0.5, [255, 255, 255], [0, 0, 0]);
    const c = crop(img, { x: 4, y: 1, w: 3, h: 2 });
    expect(c.width).toBe(3); expect(c.data[0]).toBe(255); expect(c.data[4 * 2]).toBe(0);
    const p = preprocessForOcr(img, 2);
    expect(p.width).toBe(20);
    expect(p.gray[0]).toBe(0); // 어두운 배경 + 밝은 글자 → 반전되어 글자가 검정
    expect(otsu(new Uint8Array([0, 0, 0, 255, 255, 255]))).toBeLessThan(255);
    const png = encodePng(2, 2, new Uint8Array([0, 255, 255, 0]), 1);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    const idatLen = png.readUInt32BE(33);
    expect([...inflateSync(png.subarray(41, 41 + idatLen))]).toEqual([0, 0, 255, 0, 255, 0]);
  });
});

describe('경험치 계산', () => {
  it('분당·시간당·레벨업·예상 시간(추정)', () => {
    const t = new ExpTracker();
    const t0 = 1_000_000;
    for (let i = 0; i <= 10; i++) t.add({ at: t0 + i * 60_000, level: 30, expPercent: 10 + i * 2 });
    const s = t.stats(31, t0 + 10 * 60_000);
    expect(s.perMinutePct).toBeCloseTo(2, 3);
    expect(s.perHourPct).toBeCloseTo(120, 1);
    expect(s.etaMinutes).toBe(35); // (100-30)/2
    expect(s.etaEstimated).toBe(true);
    expect(s.huntMinutes).toBe(10);
  });
  it('레벨업을 넘는 연속 진행, 오인식 제거', () => {
    const t = new ExpTracker();
    expect(t.add({ at: 1, level: 30, expPercent: 98 })).toBe(true);
    expect(t.add({ at: 60_001, level: 31, expPercent: 1 })).toBe(true);
    expect(t.levelUps).toBe(1);
    expect(t.add({ at: 120_001, level: 3, expPercent: 1 })).toBe(false); // 레벨 하락 = 오인식
    expect(t.add({ at: 120_002, level: 31, expPercent: 0.2 })).toBe(true); // 1% 이내 흔들림 허용
    expect(t.add({ at: 180_001, level: 36, expPercent: 1 })).toBe(false); // 급상승 = 오인식
    expect(t.stats(40, 180_001).sessionGainPct).toBeCloseTo(2.2, 1);
  });
  it('필요 경험치 표가 있으면 정확한 예상 시간', () => {
    const t = new ExpTracker(10 * 60_000, new Map([[30, 1000], [31, 2000], [32, 3000]]));
    t.add({ at: 0, level: 30, expPercent: 50 });
    t.add({ at: 60_000, level: 30, expPercent: 60 }); // 분당 10% = 100 EXP
    const s = t.stats(32, 60_000);
    expect(s.etaEstimated).toBe(false);
    expect(s.perHourAbs).toBe(6000);
    expect(s.etaMinutes).toBe(24); // (400 + 2000) / 100
  });
  it('효율 감소 추세', () => {
    const t = new ExpTracker();
    let e = 0;
    for (let i = 0; i <= 10; i++) { e += i <= 5 ? 3 : 0.5; t.add({ at: i * 60_000, level: 50, expPercent: e }); }
    expect(t.stats(60, 10 * 60_000).efficiencyTrend).toBe('down');
  });
  it('시간 표시', () => { expect(formatMinutes(125)).toBe('2시간 5분'); expect(formatMinutes(0)).toBe('달성'); expect(formatMinutes(3000)).toBe('2일 2시간'); });
});

const grounds: HuntingGround[] = [
  { id: 1, name: '초원', area: '', minLevel: 1, maxLevel: 10, source: 'USER_VERIFIED' },
  { id: 2, name: '숲', area: '', minLevel: 20, maxLevel: 30, source: 'USER_VERIFIED' },
  { id: 3, name: '화산', area: '', minLevel: 40, maxLevel: 50, source: 'USER_VERIFIED' },
];
const monsters: Monster[] = [
  { id: 1, name: '약한몬', level: 5, exp: 100, danger: 0, aggressive: false, groundId: 1, source: 'USER_VERIFIED' },
  { id: 2, name: '숲몬', level: 25, exp: 3000, danger: 1, aggressive: false, groundId: 2, source: 'USER_VERIFIED' },
  { id: 3, name: '숲보스', level: 33, exp: 30000, danger: 5, aggressive: true, groundId: 2, source: 'USER_VERIFIED' },
  { id: 4, name: '화산몬', level: 45, exp: 12000, danger: 1, aggressive: true, groundId: 3, source: 'USER_VERIFIED' },
];

describe('레벨업 전략', () => {
  it('레벨 차이 보정', () => {
    expect(levelExpFactor(30, 30)).toBe(1);
    expect(levelExpFactor(30, 32)).toBeGreaterThan(1);
    expect(levelExpFactor(30, 25)).toBeCloseTo(0.5);
    expect(levelExpFactor(30, 10)).toBe(0.05);
  });
  it('사냥 가능 여부', () => {
    expect(canHunt(30, monsters[2]).ok).toBe(false); // 보스 + 높은 레벨
    expect(canHunt(26, monsters[1]).ok).toBe(true);
  });
  it('현재 레벨에 맞는 사냥터가 1위, 레벨업 후 재평가', () => {
    const r26 = rankGrounds(26, grounds, monsters);
    expect(r26[0].ground.name).toBe('숲');
    expect(r26[0].bestMonster?.name).toBe('숲몬'); // 보스 제외
    const r45 = rankGrounds(45, grounds, monsters);
    expect(r45[0].ground.name).toBe('화산');
    expect(r45.find((r) => r.ground.name === '초원')).toBeUndefined(); // 레벨 차이 커서 제외
  });
  it('HP·물약 부족 시 위험 회피', () => {
    const hi = rankGrounds(42, grounds, monsters, { riskTolerance: 0.9 });
    const lo = rankGrounds(42, grounds, monsters, { riskTolerance: 0.1 });
    expect(hi[0].risk).toBeGreaterThanOrEqual(lo[0]?.risk ?? 0);
  });
  it('사냥터 변경 판단', () => {
    expect(shouldChangeGround(50, 100, false).change).toBe(true);
    expect(shouldChangeGround(90, 100, false).change).toBe(false);
    expect(shouldChangeGround(90, 100, true).change).toBe(true);
  });
  it('퀘스트·던전·육성·스킬 우선순위', () => {
    const q = rankQuests(30, [
      { id: 1, name: 'A', minLevel: 10, expReward: 1000, estMinutes: 10, daily: false, status: 'available', source: 'SAMPLE' },
      { id: 2, name: 'B', minLevel: 10, expReward: 3000, estMinutes: 10, daily: true, status: 'available', source: 'SAMPLE' },
      { id: 3, name: 'C', minLevel: 50, expReward: 9000, estMinutes: 1, daily: false, status: 'available', source: 'SAMPLE' },
    ]);
    expect(q.map((x) => x.name)).toEqual(['B', 'A']);
    const d = rankDungeons(30, 5000, [{ id: 1, name: 'D1', minLevel: 25, recommendedPower: 4000, bossDanger: 2, expReward: 100000, estMinutes: 10, dailyLimit: 1, source: 'SAMPLE' }], new Map([[1, 1]]));
    expect(d[0].ok).toBe(false);
    expect(d[0].reasons).toContain('오늘 입장 횟수 소진');
    const t = rankTraining([{ id: 1, name: 'X', level: 90, targetLevel: 99, expPercent: 0, priority: 3, active: false, source: 'USER_VERIFIED' }, { id: 2, name: 'Y', level: 20, targetLevel: 99, expPercent: 0, priority: 3, active: false, source: 'USER_VERIFIED' }]);
    expect(t[0].digimon.name).toBe('Y');
    const s = recommendSkillOrder([{ slot: 0, name: '약', damage: 100, dsCost: 10, cooldownSec: 5 }, { slot: 1, name: '강', damage: 1000, dsCost: 20, cooldownSec: 10 }, { slot: 2, name: '대기', damage: 9999, dsCost: 1, cooldownSec: 1 }], [true, true, false], 0.8);
    expect(s.map((x) => x.name)).toEqual(['강', '약']);
  });
});

describe('AI 판단 우선순위', () => {
  it('게임 미실행·접속 끊김·사망은 일시정지', () => {
    expect(decide({ snapshot: snap({ gameRunning: false }), config: cfg(), recommendations: [], lowConfidenceStreak: 0, mode: 'levelup' })[0].action).toBe('pause');
    expect(decide({ snapshot: snap({ disconnected: true }), config: cfg(), recommendations: [], lowConfidenceStreak: 0, mode: 'levelup' })[0].action).toBe('pause');
    expect(decide({ snapshot: snap({ dead: true }), config: cfg(), recommendations: [], lowConfidenceStreak: 0, mode: 'levelup' })[0]).toMatchObject({ action: 'pause', priority: 2 });
  });
  it('인식 불확실: 재분석 후 안전 일시정지', () => {
    const c = cfg();
    expect(decide({ snapshot: snap({ confidence: 0.1 }), config: c, recommendations: [], lowConfidenceStreak: 1, mode: 'levelup' })[0].action).toBe('reanalyze');
    expect(decide({ snapshot: snap({ confidence: 0.1 }), config: c, recommendations: [], lowConfidenceStreak: c.safety.reanalyzeTries, mode: 'levelup' })[0].action).toBe('pause');
  });
  it('생존이 레벨업·아이템보다 우선', () => {
    const ds = decide({ snapshot: snap({ hp: { ratio: 0.1 }, digimonLevel: 30, items: ['희귀 칩셋'], potions: 2 }), config: cfg(), recommendations: [], lowConfidenceStreak: 0, mode: 'all' });
    expect(ds[0].category).toBe('survival');
    expect(ds.map((d) => d.priority)).toEqual([...ds.map((d) => d.priority)].sort((a, b) => a - b));
    expect(ds.some((d) => d.category === 'loot')).toBe(true);
  });
  it('목표 레벨 달성 시 종료', () => {
    const c = cfg(); c.targetLevel = 30;
    expect(decide({ snapshot: snap({ digimonLevel: 30 }), config: c, recommendations: [], lowConfidenceStreak: 0, mode: 'levelup' }).some((d) => d.action === 'stop')).toBe(true);
  });
  it('같은 알림 반복 방지', () => {
    const th = new DecisionThrottle(60_000);
    const d = { at: 0, priority: 4, category: 'efficiency' as const, action: 'recommend' as const, message: '효율 50% 감소', by: 'rule' as const };
    expect(th.pass(d, 0)).toBe(true);
    expect(th.pass({ ...d, message: '효율 52% 감소' }, 10_000)).toBe(false);
    expect(th.pass(d, 70_000)).toBe(true);
  });
});

describe('명령·안전·일일·인벤토리·모드·설정', () => {
  it('음성 명령 해석', () => {
    expect(parseCommand('현재 레벨 알려줘')).toBe('level');
    expect(parseCommand('경험치 확인해줘.')).toBe('exp');
    expect(parseCommand('사냥터 추천해줘')).toBe('ground');
    expect(parseCommand('물약 확인해 줘')).toBe('potion');
    expect(parseCommand('퀘스트 확인해줘')).toBe('quest');
    expect(parseCommand('레벨업 분석 시작')).toBe('start');
    expect(parseCommand('일시 정지')).toBe('pause');
    expect(parseCommand('전체 종료')).toBe('exit');
    expect(parseCommand('긴급정지!')).toBe('emergency');
    expect(parseCommand('오늘 날씨 어때')).toBeNull();
  });
  it('긴급 정지 후에는 해제 전까지 시작 불가, 연속 오류 시 안전 정지', () => {
    const s = new SafetyController(3);
    expect(s.fire('start')).toBe(true);
    expect(s.fire('emergency')).toBe(true);
    expect(s.fire('start')).toBe(false);
    expect(s.fire('resume')).toBe(false);
    expect(s.fire('reset')).toBe(true);
    s.fire('start');
    expect(s.reportError('x')).toBe('retry');
    expect(s.reportError('x')).toBe('retry');
    expect(s.reportError('x')).toBe('stopped');
    expect(s.state).toBe('error');
  });
  it('일일 초기화 시간', () => {
    const now = new Date(2026, 11, 1, 3, 0);
    expect(lastResetAt(now, 6).getDate()).toBe(30);
    expect(nextResetAt(now, 6).getHours()).toBe(6);
    expect(isDoneToday(new Date(2026, 11, 1, 1).getTime(), now, 0)).toBe(true);
    expect(isDoneToday(new Date(2026, 10, 30, 23).getTime(), now, 0)).toBe(false);
    const plan = buildDayPlan({ level: 30, availableMinutes: 60, quests: [{ id: 1, name: '일퀘', minLevel: 1, expReward: 5000, estMinutes: 10, daily: true, status: 'available', source: 'SAMPLE' }], dungeons: [], digimons: [], huntExpPerMin: 100, now, resetHour: 0 });
    expect(plan[0]).toMatchObject({ kind: 'daily', title: '일퀘' });
    expect(plan[plan.length - 1].kind).toBe('hunt');
    expect(plan.reduce((a, p) => a + p.minutes, 0)).toBe(60);
  });
  it('아이템 분류와 중요 아이템 보호 (판매는 항상 확인 필요)', () => {
    expect(classifyItem('고급 HP 회복 물약')).toBe('potion');
    expect(classifyItem('X-항체')).toBe('evolution');
    const a = adviseInventory([{ name: '디지코어', count: 1 }, { name: '낡은 장갑', count: 3 }], ['디지코어'], []);
    expect(a[0].advice).toBe('protect');
    expect(a[1]).toMatchObject({ advice: 'sell-candidate', needsConfirm: true });
  });
  it('실행 모드별 기능', () => {
    const f = effectiveFeatures('vision', cfg().features);
    expect(f.vision).toBe(true); expect(f.quest).toBe(false); expect(f.hunt).toBe(false);
    expect(effectiveFeatures('all', cfg().features).quest).toBe(true);
    expect(cfg().mode).toBe('levelup');
  });
  it('설정 병합·검증·비밀번호 제거', () => {
    const m = mergeConfig(cfg(), { targetLevel: 120, safety: { hpAlertRatio: 0.4 }, unknownKey: 1, capture: { intervalMs: 'x' } }) as AppConfig;
    expect(m.targetLevel).toBe(120);
    expect(m.safety.hpDangerRatio).toBe(cfg().safety.hpDangerRatio);
    expect(m.capture.intervalMs).toBe(cfg().capture.intervalMs);
    const v = validateConfig({ ...cfg(), targetLevel: 999 });
    expect(v.targetLevel).toBe(150);
    const s = stripSecrets({ ...cfg(), game: { ...cfg().game, password: 'x', accountPassword: 'y' } } as unknown as AppConfig);
    expect(JSON.stringify(s)).not.toMatch(/password/i);
    expect(cfg().officialAutomation.verifiedFeatures).toEqual([]);
  });
  it('Ollama 응답은 추천으로만', () => {
    const d = parseOllamaAdvice('설명 {"advice":"사냥터를 옮기세요","priority":1,"category":"safety"}');
    expect(d).toMatchObject({ action: 'recommend', by: 'ollama', priority: 3 });
    expect(parseOllamaAdvice('없음')).toBeNull();
  });
  it('CSV: BOM, 따옴표, 수식 주입 방지', () => {
    const c = toCsv([{ a: '=1+1', b: 'x,y', c: 5 }]);
    expect(c.startsWith('﻿')).toBe(true);
    expect(c).toContain("'=1+1");
    expect(c).toContain('"x,y"');
  });
});
