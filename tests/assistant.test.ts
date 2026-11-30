import { describe, it, expect } from 'vitest';
import { koNumber, normalizeNumbers, parseAssistantIntent, answerTimeIntent, formatDurationKo } from '../src/shared/assistant';

// 기준 시각: 2026-11-30(월) 15:20
const NOW = new Date(2026, 10, 30, 15, 20, 0);
const at = (i: any) => new Date(i.at);
const hm = (i: any) => `${at(i).getDate()}일 ${at(i).getHours()}:${String(at(i).getMinutes()).padStart(2, '0')}`;

describe('한국어 숫자', () => {
  it('단어 → 수', () => {
    expect(koNumber('일곱')).toBe(7);
    expect(koNumber('열두')).toBe(12);
    expect(koNumber('스물다섯')).toBe(25);
    expect(koNumber('삼십')).toBe(30);
    expect(koNumber('십오')).toBe(15);
    expect(koNumber('삼십오')).toBe(35);
    expect(koNumber('10')).toBe(10);
    expect(koNumber('사과')).toBeNull();
  });
  it('단위 앞 숫자만 바꾼다', () => {
    expect(normalizeNumbers('일곱 시 삼십 분에 깨워줘')).toBe('7시 30분에 깨워줘');
    expect(normalizeNumbers('한시간 반 뒤에')).toBe('1시간 반 뒤에');
    expect(normalizeNumbers('이 노래 좋아')).toBe('이 노래 좋아');
  });
});

describe('타이머', () => {
  it('여러 표현', () => {
    expect(parseAssistantIntent('10분 뒤에 알려줘', NOW)).toEqual({ kind: 'timer', ms: 600000, label: '타이머' });
    expect(parseAssistantIntent('5분 타이머', NOW)).toMatchObject({ kind: 'timer', ms: 300000 });
    expect(parseAssistantIntent('삼십 초 후에 알려줘', NOW)).toMatchObject({ kind: 'timer', ms: 30000 });
    expect(parseAssistantIntent('한 시간 반 뒤에 빨래 알려줘', NOW)).toEqual({ kind: 'timer', ms: 5400000, label: '빨래' });
    expect(parseAssistantIntent('20분 후에 라면 다 됐다고 알려줘', NOW)).toMatchObject({ kind: 'timer', ms: 1200000 });
  });
});

describe('알람', () => {
  it('내일 아침', () => {
    const i = parseAssistantIntent('내일 아침 일곱 시에 깨워줘', NOW)!;
    expect(i.kind).toBe('alarm');
    expect(hm(i)).toBe('1일 7:00');
    expect((i as any).label).toBe('기상');
  });
  it('오후 + 반 + 이름', () => {
    const i = parseAssistantIntent('오후 3시 반에 회의 알려줘', NOW)!;
    expect(hm(i)).toBe('30일 15:30');
    expect((i as any).label).toBe('회의');
  });
  it('오전/오후 없이 이미 지난 시각이면 오후로', () => {
    expect(hm(parseAssistantIntent('7시에 알려줘', NOW)!)).toBe('30일 19:00');
  });
  it('저녁', () => {
    expect(hm(parseAssistantIntent('저녁 여섯 시 삼십 분에 약 먹으라고 알려줘', NOW)!)).toBe('30일 18:30');
  });
  it('지난 시각은 다음 날', () => {
    expect(hm(parseAssistantIntent('오후 2시에 알려줘', NOW)!)).toBe('1일 14:00');
  });
  it('알려 달라는 말이 없으면 알람이 아님', () => {
    expect(parseAssistantIntent('3시에 회의가 있었어', NOW)).toBeNull();
  });
});

describe('메모', () => {
  it('추가', () => {
    expect(parseAssistantIntent('우유 사기 메모해줘', NOW)).toEqual({ kind: 'memo_add', text: '우유 사기' });
    expect(parseAssistantIntent('메모해줘 내일 병원 예약', NOW)).toEqual({ kind: 'memo_add', text: '내일 병원 예약' });
    expect(parseAssistantIntent('엄마한테 전화하기라고 메모해', NOW)).toEqual({ kind: 'memo_add', text: '엄마한테 전화하기' });
  });
  it('읽기/지우기', () => {
    expect(parseAssistantIntent('메모 읽어줘', NOW)).toEqual({ kind: 'memo_read' });
    expect(parseAssistantIntent('메모 뭐 있어', NOW)).toEqual({ kind: 'memo_read' });
    expect(parseAssistantIntent('메모 다 지워줘', NOW)).toEqual({ kind: 'memo_clear' });
  });
});

describe('알람 목록/취소', () => {
  it('목록', () => expect(parseAssistantIntent('알람 뭐 있어', NOW)).toEqual({ kind: 'reminder_list' }));
  it('취소', () => expect(parseAssistantIntent('알람 다 취소해줘', NOW)).toEqual({ kind: 'reminder_clear' }));
});

describe('프로그램 열기 (허용 목록만)', () => {
  it('허용된 프로그램', () => {
    expect(parseAssistantIntent('메모장 열어줘', NOW)).toEqual({ kind: 'open_app', app: 'notepad' });
    expect(parseAssistantIntent('계산기 켜줘', NOW)).toEqual({ kind: 'open_app', app: 'calc' });
    expect(parseAssistantIntent('파일 탐색기 좀 열어줘', NOW)).toEqual({ kind: 'open_app', app: 'explorer' });
  });
  it('목록에 없는 것은 거부 (AI 대화로 넘김)', () => {
    expect(parseAssistantIntent('cmd 열어줘', NOW)).toBeNull();
    expect(parseAssistantIntent('format c: 실행해줘', NOW)).toBeNull();
    expect(parseAssistantIntent('레지스트리 편집기 열어줘', NOW)).toBeNull();
  });
});

describe('날짜/시간 즉시 답변', () => {
  it('시간', () => expect(answerTimeIntent(parseAssistantIntent('지금 몇 시야', NOW)!, NOW)).toBe('지금은 오후 3시 20분입니다.'));
  it('날짜', () => expect(answerTimeIntent(parseAssistantIntent('오늘 며칠이야', NOW)!, NOW)).toBe('오늘은 11월 30일 월요일입니다.'));
  it('내일 요일', () => expect(answerTimeIntent(parseAssistantIntent('내일 무슨 요일이야', NOW)!, NOW)).toBe('내일은 화요일입니다.'));
  it('긴 질문은 AI로', () => expect(parseAssistantIntent('지금 몇 시에 회의가 있었는지 기억나', NOW)).toBeNull());
  it('남은 시간', () => { expect(formatDurationKo(5400000)).toBe('1시간 30분'); expect(formatDurationKo(30000)).toBe('30초'); });
});

import { josa } from '../src/shared/assistant';
describe('조사', () => {
  it('받침', () => {
    expect(josa('메모장', '을', '를')).toBe('메모장을');
    expect(josa('계산기', '을', '를')).toBe('계산기를');
    expect(josa('파일 탐색기', '을', '를')).toBe('파일 탐색기를');
    expect(josa('Windows 설정', '을', '를')).toBe('Windows 설정을');
  });
});
