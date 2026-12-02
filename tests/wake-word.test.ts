// 호출어 바꾸기: 원하는 호출어 감지, 두 단어 호출어, 인정하지 않을 발음, 경고, 설정 정리
import { describe, it, expect } from 'vitest';
import { detectWakeWord, wakeWordWarnings, normalizeWakeWord, bestWakeMatch } from '../src/shared/korean';
import { DEFAULT_SETTINGS, mergeSection } from '../src/shared/settings';

describe('원하는 호출어 감지', () => {
  it('"프라이데이"로 바꾸면 프라이데이로 깨고, 뒤 내용을 분리', () => {
    const r = detectWakeWord('프라이데이 오늘 날씨 알려줘', [], undefined, ['프라이데이']);
    expect(r.found).toBe(true);
    expect(r.rest).toBe('오늘 날씨 알려줘');
    expect(detectWakeWord('프라이데이야', [], undefined, ['프라이데이']).found).toBe(true);
  });
  it('인식 결과가 띄어 써져도 찾음 ("프라이 데이")', () => {
    const r = detectWakeWord('프라이 데이 음악 틀어줘', [], undefined, ['프라이데이']);
    expect(r.found).toBe(true);
    expect(r.rest).toBe('음악 틀어줘');
  });
  it('두 단어 호출어 ("헤이 자비스")', () => {
    expect(detectWakeWord('헤이 자비스 안녕', [], undefined, ['헤이 자비스']).found).toBe(true);
  });
  it('호출어를 바꾸면 "자비스"에는 깨지 않음 (함께 등록하면 둘 다)', () => {
    expect(detectWakeWord('자비스', [], undefined, ['프라이데이']).found).toBe(false);
    expect(detectWakeWord('자비스', [], undefined, ['프라이데이', '자비스']).found).toBe(true);
    expect(detectWakeWord('프라이데이', [], undefined, ['프라이데이', '자비스']).found).toBe(true);
  });
  it('"자비스"의 틀리기 쉬운 발음·헷갈리는 말 목록은 "자비스"일 때만', () => {
    expect(detectWakeWord('저비스', [], undefined, ['자비스']).found).toBe(true); // 자비스용 변형
    expect(detectWakeWord('서비스 센터', [], undefined, ['자비스']).found).toBe(false); // 자비스용 제외
    expect(detectWakeWord('저비스', [], undefined, ['프라이데이']).found).toBe(false);
  });
  it('발음 사전의 변형 발음도 인정 ("프라이대이")', () => {
    expect(detectWakeWord('브라이대 날씨', [], undefined, ['프라이데이']).found).toBe(false);
    expect(detectWakeWord('브라이대 날씨', ['브라이대'], undefined, ['프라이데이']).found).toBe(true);
  });
  it('"이 말에는 깨지 마"로 등록한 발음은 무시', () => {
    expect(detectWakeWord('자비심 많은 분', [], undefined, ['자비스']).found).toBe(false);
    expect(detectWakeWord('재비스', [], undefined, ['자비스']).found).toBe(true);
    expect(detectWakeWord('재비스', [], undefined, ['자비스'], ['재비스']).found).toBe(false);
  });
  it('다른 말에는 깨지 않음', () => {
    for (const t of ['오늘 금요일이야', '프린터가 고장 났어', '아이 데리러 가자']) expect(detectWakeWord(t, [], undefined, ['프라이데이']).found, t).toBe(false);
  });
});

describe('호출어 등록: 들린 말에서 호출어 부분 찾기', () => {
  it('부를 때 붙인 "야"는 떼고, 호출어가 "야"로 끝나면 그대로', () => {
    expect(bestWakeMatch('자비스야 안녕', '자비스')).toEqual({ heard: '자비스', score: 1 });
    expect(bestWakeMatch('비서야', '비서야')).toEqual({ heard: '비서야', score: 1 });
    expect(bestWakeMatch('피소야 오늘', '비서야').heard).toBe('피소야');
  });
  it('띄어 들린 여러 단어도 하나로', () => {
    expect(bestWakeMatch('브라이 데이 날씨', '프라이데이').heard).toBe('브라이 데이');
  });
});

describe('호출어 경고와 정리', () => {
  it('짧거나 자주 쓰는 말이면 경고', () => {
    expect(wakeWordWarnings('야')[0]).toMatch(/3음절/);
    expect(wakeWordWarnings('엄마').join()).toMatch(/자주 하는 말/);
    expect(wakeWordWarnings('여보세요').join()).toMatch(/자주 하는 말/);
    expect(wakeWordWarnings('사비스').join()).toMatch(/서비스/);
    expect(wakeWordWarnings('')[0]).toMatch(/입력/);
  });
  it('괜찮은 호출어는 경고 없음', () => {
    for (const w of ['자비스', '프라이데이', '헤이 자비스', '비서야']) expect(wakeWordWarnings(w), w).toEqual([]);
  });
  it('입력 정리: 공백·기호·길이', () => {
    expect(normalizeWakeWord('  프라이데이!! ')).toBe('프라이데이');
    expect(normalizeWakeWord('헤이   자비스')).toBe('헤이 자비스');
    expect(normalizeWakeWord('아주아주아주아주긴호출어입니다')).toHaveLength(12);
  });
  it('설정: 빈 호출어는 기본값, 중복 제거, 3개까지, 제외 목록 정리', () => {
    const m = (p: any) => mergeSection('voice', DEFAULT_SETTINGS.voice, p);
    expect(m({ wakeWords: [] }).wakeWords).toEqual(['자비스']);
    expect(m({ wakeWords: ['  ', '!!'] }).wakeWords).toEqual(['자비스']);
    expect(m({ wakeWords: ['프라이데이', '프라이데이 ', '자비스', '비서야', '네번째'] }).wakeWords).toEqual(['프라이데이', '자비스', '비서야']);
    expect(m({ wakeExclude: ['재비스', '재비스', 5, ''] }).wakeExclude).toEqual(['재비스', '5']);
    expect(m({ wakeExclude: 'x' }).wakeExclude).toEqual([]);
  });
});
