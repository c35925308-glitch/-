// iPhone 연결: 끊긴 이유 추정, 다시 시도 간격, 주소로 받은 질문 정리, 단축어 주소
import { describe, it, expect } from 'vitest';
import { diagnoseDown, retryDelayMs, agoText, cleanAskParam, shortcutUrls, DOWN_TEXT, REFUSED_FAST_MS, ASK_MAX } from '../src/shared/connection';

const base = { ok: false, elapsedMs: 100, timedOut: false, online: true };

describe('끊긴 이유 추정', () => {
  it('연결되면 이유 없음', () => {
    expect(diagnoseDown({ ...base, ok: true, status: 200 })).toBeNull();
  });
  it('iPhone 자체가 오프라인이면 Wi-Fi 안내 (다른 것보다 먼저)', () => {
    expect(diagnoseDown({ ...base, online: false, timedOut: true })).toBe('offline');
  });
  it('바로 거절되면 PC는 있지만 자비스가 꺼짐', () => {
    expect(diagnoseDown({ ...base, elapsedMs: 30 })).toBe('not-running');
    expect(diagnoseDown({ ...base, elapsedMs: REFUSED_FAST_MS - 1 })).toBe('not-running');
  });
  it('오래 걸리거나 시간 초과면 PC 꺼짐·절전·다른 Wi-Fi', () => {
    expect(diagnoseDown({ ...base, elapsedMs: REFUSED_FAST_MS })).toBe('unreachable');
    expect(diagnoseDown({ ...base, elapsedMs: 500, timedOut: true })).toBe('unreachable');
  });
  it('401은 등록 해제, 그 밖의 HTTP 오류는 서버 오류', () => {
    expect(diagnoseDown({ ...base, status: 401 })).toBe('revoked');
    expect(diagnoseDown({ ...base, status: 500 })).toBe('server-error');
    expect(diagnoseDown({ ...base, status: 404 })).toBe('server-error');
  });
  it('모든 이유에 큰 글씨 제목과 해결 방법이 있음', () => {
    for (const [k, v] of Object.entries(DOWN_TEXT)) { expect(v.title, k).toBeTruthy(); expect(v.tips.length, k).toBeGreaterThan(0); }
    expect(DOWN_TEXT.unreachable.tips.join()).toMatch(/같은 Wi-Fi/);
    expect(DOWN_TEXT.unreachable.tips.join()).toMatch(/절전/);
  });
});

describe('자동 다시 시도', () => {
  it('2초에서 시작해 늘어나고 15초를 넘지 않음', () => {
    expect(retryDelayMs(0)).toBe(2000);
    expect(retryDelayMs(1)).toBe(3200);
    const all = Array.from({ length: 20 }, (_, i) => retryDelayMs(i));
    for (let i = 1; i < all.length; i++) expect(all[i]).toBeGreaterThanOrEqual(all[i - 1]);
    expect(Math.max(...all)).toBe(15000);
  });
  it('마지막 연결 시각 표시', () => {
    expect(agoText(5000)).toBe('방금');
    expect(agoText(3 * 60000)).toBe('3분 전');
    expect(agoText(2 * 3600000)).toBe('2시간 전');
    expect(agoText(3 * 86400000)).toBe('3일 전');
  });
});

describe('주소로 받은 질문 (?ask=)', () => {
  it('공백 정리, 빈 값', () => {
    expect(cleanAskParam('  오늘   날씨  어때 ')).toBe('오늘 날씨 어때');
    expect(cleanAskParam(null)).toBe('');
    expect(cleanAskParam('   ')).toBe('');
  });
  it('제어 문자·줄바꿈·방향 바꾸기 문자는 지움', () => {
    expect(cleanAskParam('알람\n맞춰\u0000줘')).toBe('알람 맞춰 줘');
    expect(cleanAskParam('메모‮해줘​')).toBe('메모 해줘');
  });
  it('너무 길면 자름', () => {
    expect(cleanAskParam('가'.repeat(1000))).toHaveLength(ASK_MAX);
  });
});

describe('단축어 주소', () => {
  it('대화 주소와 질문 주소', () => {
    expect(shortcutUrls('https://192.168.0.10:8443')).toEqual({ talk: 'https://192.168.0.10:8443/?listen=1', ask: 'https://192.168.0.10:8443/?ask=' });
    expect(shortcutUrls('https://pc.tail1234.ts.net:8443/').talk).toBe('https://pc.tail1234.ts.net:8443/?listen=1');
  });
});
