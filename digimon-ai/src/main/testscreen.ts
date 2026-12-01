// 가상 테스트 화면 (SAMPLE): 실제 게임 없이 캡처·OCR·게이지 분석 경로 전체를 시험하기 위한 화면
// 실제 게임 화면이 아니며, 이 화면으로 얻은 기록은 출처가 SAMPLE로 저장된다.
import type { AppConfig, Rect } from '../shared/types';

export interface TestValues { tamerLevel: number; digimonLevel: number; hp: [number, number]; ds: [number, number]; expPercent: number; target: string; targetLevel: number; map: string; potions: number; chat: string[]; quests: string[]; dialog?: string }

export const DEFAULT_TEST_VALUES: TestValues = {
  tamerLevel: 52, digimonLevel: 45, hp: [3120, 5200], ds: [1800, 2400], expPercent: 45.32, target: '테스트몬', targetLevel: 46, map: '테스트 사냥터',
  potions: 87, chat: ['[희귀 테스트 칩셋] 을 획득했습니다', '경험치 1,234 획득'], quests: ['테스트몬 처치 (7/10)', '자료 수집 (5/5)'],
};

export function testScreenHtml(cfg: AppConfig, v: TestValues, W = 1280, H = 720): string {
  const box = (r: Rect, inner: string, style = '') =>
    `<div style="position:absolute;left:${r.x * W}px;top:${r.y * H}px;width:${r.w * W}px;height:${r.h * H}px;overflow:hidden;${style}">${inner}</div>`;
  const text = (r: Rect, s: string, size?: number) => box(r, s, `color:#fff;font:bold ${size ?? Math.max(10, Math.floor(r.h * H * 0.8))}px 'Malgun Gothic','Noto Sans CJK KR',Arial,sans-serif;line-height:1.05;white-space:pre;display:flex;align-items:center;padding-left:2px;`);
  const bar = (r: Rect, ratio: number, c: { r: number; g: number; b: number }) => box(r, `<div style="width:${ratio * 100}%;height:100%;background:rgb(${c.r},${c.g},${c.b})"></div>`, 'background:#1a1a1a;');
  const R = cfg.roi;
  const body = [
    text(R.tamerLevel, `Lv.${v.tamerLevel}`),
    text(R.digimonLevel, `Lv.${v.digimonLevel}`),
    bar(R.hpBar, v.hp[0] / v.hp[1], cfg.gauges.hp),
    bar(R.dsBar, v.ds[0] / v.ds[1], cfg.gauges.ds),
    bar(R.expBar, v.expPercent / 100, cfg.gauges.exp),
    text(R.expText, `${v.expPercent.toFixed(2)}%`),
    text(R.target, `Lv.${v.targetLevel} ${v.target}`),
    text(R.mapName, v.map),
    text(R.potion, `x${v.potions}`),
    text(R.chatLog, v.chat.join('\n'), 16),
    text(R.quest, v.quests.join('\n'), 16),
    v.dialog ? text(R.dialog, v.dialog, 22) : '',
  ];
  // HP/DS 숫자는 막대와 겹치지 않게 별도 줄에 (텍스트 영역이 막대 영역 위에 있음)
  body.push(text(R.hpText, `${v.hp[0]} / ${v.hp[1]}`, Math.floor(R.hpText.h * H * 0.75)).replace('color:#fff', 'color:#fff;background:#000'));
  body.push(text(R.dsText, `${v.ds[0]} / ${v.ds[1]}`, Math.floor(R.dsText.h * H * 0.75)).replace('color:#fff', 'color:#fff;background:#000'));
  return `<!doctype html><html><head><meta charset="utf-8"><title>ASTRA TEST SCREEN</title></head><body style="margin:0;width:${W}px;height:${H}px;background:linear-gradient(#2b4a2b,#1d3320);position:relative;overflow:hidden">${body.join('')}</body></html>`;
}

/** 테스트 화면은 숫자 텍스트와 막대가 겹치지 않도록 전용 ROI 배치를 쓴다 */
export function testScreenConfig(cfg: AppConfig): AppConfig {
  const c: AppConfig = JSON.parse(JSON.stringify(cfg));
  c.roi.hpText = { x: 0.2, y: 0.095, w: 0.13, h: 0.028 };
  c.roi.dsText = { x: 0.2, y: 0.125, w: 0.13, h: 0.028 };
  c.roi.tamerLevel = { x: 0.005, y: 0.012, w: 0.07, h: 0.04 };
  c.roi.digimonLevel = { x: 0.005, y: 0.06, w: 0.07, h: 0.04 };
  c.roi.hpBar = { x: 0.055, y: 0.105, w: 0.13, h: 0.012 };
  c.roi.dsBar = { x: 0.055, y: 0.135, w: 0.13, h: 0.012 };
  c.roi.expText = { x: 0.42, y: 0.94, w: 0.12, h: 0.04 };
  c.roi.potion = { x: 0.3, y: 0.89, w: 0.08, h: 0.04 };
  c.roi.target = { x: 0.38, y: 0.01, w: 0.24, h: 0.045 };
  c.roi.mapName = { x: 0.82, y: 0.0, w: 0.18, h: 0.04 };
  c.roi.chatLog = { x: 0.0, y: 0.7, w: 0.35, h: 0.15 };
  c.roi.quest = { x: 0.78, y: 0.3, w: 0.22, h: 0.15 };
  return c;
}
