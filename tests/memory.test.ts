import { describe, it, expect } from 'vitest';
import { parseMemoryIntent, detectPersonalFact, toPromptFact, pickMemories, memoryPrompt, findMemory } from '../src/shared/memory';
import { parseCommand } from '../src/shared/commands';

describe('기억 명령', () => {
  it('저장', () => {
    expect(parseMemoryIntent('내 이름은 동준이야 기억해')).toEqual({ kind: 'mem_add', text: '내 이름은 동준이야' });
    expect(parseMemoryIntent('나는 매운 음식을 못 먹어 기억해줘')).toEqual({ kind: 'mem_add', text: '나는 매운 음식을 못 먹어' });
    expect(parseMemoryIntent('내 생일은 3월 5일이라고 기억해')).toEqual({ kind: 'mem_add', text: '내 생일은 3월 5일' });
  });
  it('목록/삭제/전체 삭제', () => {
    expect(parseMemoryIntent('내 기억 알려줘')).toEqual({ kind: 'mem_list' });
    expect(parseMemoryIntent('나에 대해 뭘 알아')).toEqual({ kind: 'mem_list' });
    expect(parseMemoryIntent('매운 음식 기억 지워')).toEqual({ kind: 'mem_delete', query: '매운 음식' });
    expect(parseMemoryIntent('기억 다 지워')).toEqual({ kind: 'mem_clear' });
  });
  it('관계없는 말', () => {
    expect(parseMemoryIntent('오늘 날씨 어때')).toBeNull();
    expect(parseMemoryIntent('기억해')).toBeNull();
    // 기억하는지 묻는 말은 저장 명령이 아님 (AI가 기억을 보고 대답)
    expect(parseMemoryIntent('내 이름 기억해?')).toBeNull();
    expect(parseMemoryIntent('내 이름 기억해')).toBeNull();
    expect(parseMemoryIntent('제 생일 기억해요?')).toBeNull();
  });
  it('발음 교정 명령과 구분', () => {
    expect(parseCommand('날시를 날씨로 기억해')?.intent).toBe('remember_pronunciation');
    expect(parseCommand('자빗스를 자비스라고 기억해')?.intent).toBe('remember_pronunciation');
    expect(parseCommand('내 이름은 동준이라고 기억해')).toBeNull();
    expect(parseMemoryIntent('내 이름은 동준이라고 기억해')).toEqual({ kind: 'mem_add', text: '내 이름은 동준' });
  });
});

describe('대화 속 개인 사실 감지 (자동 저장 안 함, 물어보기만)', () => {
  it('자기 이야기', () => {
    expect(detectPersonalFact('나 내일 병원 가')).toBe('나 내일 병원 가');
    expect(detectPersonalFact('저는 커피를 좋아해요')).toBe('저는 커피를 좋아해요');
    expect(detectPersonalFact('우리 강아지 이름은 초코야')).toBe('우리 강아지 이름은 초코야');
  });
  it('질문·요청·남 이야기는 제외', () => {
    expect(detectPersonalFact('내일 날씨 어때?')).toBeNull();
    expect(detectPersonalFact('나 뭐 먹을까')).toBeNull();
    expect(detectPersonalFact('나한테 노래 추천해줘')).toBeNull();
    expect(detectPersonalFact('서울은 큰 도시야')).toBeNull();
    expect(detectPersonalFact('응')).toBeNull();
  });
});

describe('AI에게 주는 기억', () => {
  const rows = [
    { id: 1, text: '내 이름은 동준이야', importance: 2, created: 1, lastUsed: 1 },
    { id: 2, text: '나는 매운 음식을 못 먹어', importance: 2, created: 2, lastUsed: 5 },
    { id: 3, text: '나 내일 병원 가', importance: 1, created: 3, lastUsed: 9 },
  ];
  it('1인칭을 사용자로', () => {
    expect(toPromptFact('내 이름은 동준이야')).toBe('사용자의 이름은 동준이야');
    expect(toPromptFact('나는 매운 음식을 못 먹어')).toBe('사용자는 매운 음식을 못 먹어');
    expect(toPromptFact('나 내일 병원 가')).toBe('사용자는 내일 병원 가');
  });
  it('중요도 → 최근 순, 최대 개수', () => {
    expect(pickMemories(rows).map((r) => r.id)).toEqual([2, 1, 3]);
    expect(pickMemories(rows, 2)).toHaveLength(2);
    const many = Array.from({ length: 30 }, (_, i) => ({ id: i, text: 't' + i, importance: 1, created: i, lastUsed: i }));
    expect(pickMemories(many)).toHaveLength(20);
  });
  it('시스템 프롬프트 문구', () => {
    const p = memoryPrompt(rows, '지난주에 이사 이야기를 했다');
    expect(p).toContain('- 사용자의 이름은 동준이야');
    expect(p).toContain('이전 대화 요약:\n지난주에 이사 이야기를 했다');
    expect(memoryPrompt([])).toBe('');
  });
  it('비슷한 기억 찾기', () => {
    expect(findMemory(rows, '매운 음식')?.id).toBe(2);
    expect(findMemory(rows, '이름')?.id).toBe(1);
    expect(findMemory(rows, '자동차 보험')).toBeNull();
  });
});
