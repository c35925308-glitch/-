import { describe, it, expect } from 'vitest';
import { parseSettingCommand, a11yClasses } from '../src/shared/a11y';
import { parseCommand } from '../src/shared/commands';
import { parseAssistantIntent } from '../src/shared/assistant';
import { DEFAULT_SETTINGS, mergeSection } from '../src/shared/settings';

describe('음성으로 설정 바꾸기', () => {
  const p = (t: string) => parseSettingCommand(t) as any;
  it('글씨/고대비', () => {
    expect(p('글씨 크게').patch).toEqual({ largeText: true });
    expect(p('글씨 크게 해줘').patch).toEqual({ largeText: true });
    expect(p('큰 글씨 모드 켜').patch).toEqual({ largeText: true });
    expect(p('글씨 원래대로').patch).toEqual({ largeText: false });
    expect(p('고대비 켜줘').patch).toEqual({ highContrast: true });
    expect(p('고대비 꺼').patch).toEqual({ highContrast: false });
  });
  it('목소리/대기 시간/마이크 감도', () => {
    expect(p('목소리 낮게').patch).toEqual({ pitchPreset: 'deep' });
    expect(p('목소리 조금 낮게').patch).toEqual({ pitchPreset: 'low' });
    expect(p('목소리 원래대로').patch).toEqual({ pitchPreset: 'natural' });
    expect(p('대기 시간 15초로').patch).toEqual({ pauseSeconds: 15 });
    expect(p('대기 시간 열다섯 초로').patch).toEqual({ pauseSeconds: 15 });
    expect(p('대기 시간 99초로').patch).toEqual({ pauseSeconds: 30 });
    expect(p('마이크 감도 높게').patch).toEqual({ micSensitivity: 'high' });
    expect(p('마이크 감도 보통으로').patch).toEqual({ micSensitivity: 'normal' });
  });
  it('사용법', () => {
    expect(p('사용법 알려줘')).toEqual({ kind: 'guide' });
    expect(p('도움말')).toEqual({ kind: 'guide' });
    expect(p('뭐 할 수 있어')).toEqual({ kind: 'guide' });
  });
  it('다른 명령과 겹치지 않음', () => {
    expect(parseSettingCommand('대기 모드')).toBeNull();
    expect(parseCommand('대기 모드')?.intent).toBe('standby');
    expect(parseCommand('대기 시간 15초로')).toBeNull();
    expect(parseAssistantIntent('대기 시간 15초로')).toBeNull();
    expect(parseSettingCommand('10분 뒤에 알려줘')).toBeNull();
    expect(parseSettingCommand('큰 글씨로 된 책 추천해줄래 요즘 읽을 만한 걸로')).toBeNull();
  });
});

describe('설정 저장', () => {
  it('기본값과 검증', () => {
    expect(DEFAULT_SETTINGS.theme.largeText).toBe(false);
    expect(DEFAULT_SETTINGS.theme.highContrast).toBe(false);
    const t = mergeSection('theme', DEFAULT_SETTINGS.theme, { largeText: 'yes' as any, highContrast: true });
    expect(t.largeText).toBe(false);
    expect(t.highContrast).toBe(true);
    expect(a11yClasses(t)).toEqual(['high-contrast']);
  });
});
