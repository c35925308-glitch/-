// 말하는 중 끼어들기: 이어폰 판단, 설정, 들린 말 → 무시(메아리) / 끊기(호출어) / 계속, 기록
import { describe, it, expect } from 'vitest';
import { isHeadphoneLabel, bargeActive, decideBarge } from '../src/shared/barge';
import { DEFAULT_SETTINGS, mergeSection } from '../src/shared/settings';

describe('이어폰·헤드셋 판단 (출력 장치 이름)', () => {
  it('이어폰·헤드셋·블루투스면 이어폰', () => {
    for (const l of ['Default - Headphones (Realtek(R) Audio)', '헤드폰(Galaxy Buds2 Pro)', 'AirPods Pro', '헤드셋 이어폰 (USB Audio)', 'Bluetooth Hands-Free', 'Jabra Evolve2 Headset']) expect(isHeadphoneLabel(l), l).toBe(true);
  });
  it('스피커·모니터·알 수 없음은 스피커로 봄', () => {
    for (const l of ['Default - Speakers (Realtek(R) Audio)', '스피커(Realtek High Definition Audio)', 'LG HDR 4K (NVIDIA High Definition Audio)', 'Default', '', null]) expect(isHeadphoneLabel(l as any), String(l)).toBe(false);
  });
  it('설정: 기본은 이어폰일 때만, 잘못된 값은 기본', () => {
    expect(DEFAULT_SETTINGS.voice.bargeIn).toBe('earphones');
    expect(mergeSection('voice', DEFAULT_SETTINGS.voice, { bargeIn: 'always' }).bargeIn).toBe('always');
    expect(mergeSection('voice', DEFAULT_SETTINGS.voice, { bargeIn: 'loud' as any }).bargeIn).toBe('earphones');
    expect(bargeActive('earphones', true)).toBe(true);
    expect(bargeActive('earphones', false)).toBe(false);
    expect(bargeActive('always', false)).toBe(true);
    expect(bargeActive('off', true)).toBe(false);
  });
});

describe('들린 말 판단', () => {
  const spoken = ['네, 저는 자비스입니다. 오늘 회의는 세 시에 시작합니다.'];
  const w = (found: boolean, rest = '') => ({ found, rest });
  it('자비스가 지금 하는 말이 다시 들리면 무시 ("자비스"가 들어 있어도)', () => {
    expect(decideBarge({ text: '네 저는 자비스입니다', wake: w(true, '입니다') }, spoken).action).toBe('echo');
    expect(decideBarge({ text: '오늘 회의는 세 시에 시작합니다', wake: w(false) }, spoken).action).toBe('echo');
  });
  it('"자비스, 그만" → 끊고 새 질문 없음 / "자비스, 내일 일정 알려줘" → 끊고 새 질문', () => {
    expect(decideBarge({ text: '자비스 그만', wake: w(true, '그만') }, spoken)).toEqual({ action: 'interrupt', rest: '' });
    expect(decideBarge({ text: '자비스 잠깐만', wake: w(true, '잠깐만') }, spoken)).toEqual({ action: 'interrupt', rest: '' });
    expect(decideBarge({ text: '자비스', wake: w(true, '') }, spoken)).toEqual({ action: 'interrupt', rest: '' });
    expect(decideBarge({ text: '자비스 내일 일정 알려줘', wake: w(true, '내일 일정 알려줘') }, spoken)).toEqual({ action: 'interrupt', rest: '내일 일정 알려줘' });
  });
  it('스피커 메아리는 인식이 뭉개져도 무시 (실제 whisper 결과), 짧은 명령은 메아리로 보지 않음', () => {
    const said = ['네 자비스가 오늘 일정을 알려 드리겠습니다.'];
    expect(decideBarge({ text: '내 자비스까지 일어누어 아요, 두리께 습니다.', wake: w(true, '일어누어 아요 두리께 습니다') }, said).action).toBe('echo');
    expect(decideBarge({ text: '자비스가 오늘 일정을 알려', wake: w(true, '오늘 일정을 알려') }, said).action).toBe('echo');
    for (const t of ['자비스 그만', '자비스 굿만', '자비스 잠깐만', '자비스 내일 일정 알려줘', '자비스 오늘 날씨 어때']) expect(decideBarge({ text: t, wake: w(true, t.split(' ').slice(1).join(' ')) }, said).action, t).toBe('interrupt');
  });
  it('호출어 없는 말(옆 사람·TV)은 끊지 않음', () => {
    expect(decideBarge({ text: '그만', wake: w(false) }, spoken).action).toBe('ignore');
    expect(decideBarge({ text: '저녁 뭐 먹지', wake: w(false) }, spoken).action).toBe('ignore');
    expect(decideBarge({ text: '', wake: w(false) }, spoken).action).toBe('ignore');
  });
});
