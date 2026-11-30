import { describe, it, expect } from 'vitest';
import { detectRepeatMisrecognition, parseYesNo, suggestCorrections } from '../src/shared/korean';
import { recommendModel } from '../src/shared/models';

describe('반복 발화로 잘못 들은 단어 찾기', () => {
  it('발음이 비슷한 단어 차이를 찾는다', () => {
    expect(detectRepeatMisrecognition('오늘 날시 알려줘', '오늘 날씨 알려줘')).toEqual([{ heard: '날시', intended: '날씨', score: expect.any(Number) }]);
    expect(detectRepeatMisrecognition('음악 트러줘', '음악 틀어줘')?.[0]).toMatchObject({ heard: '트러줘', intended: '틀어줘' });
  });
  it('다른 질문(발음이 다른 단어)은 무시', () => {
    expect(detectRepeatMisrecognition('오늘 날씨 어때', '내일 날씨 어때')).toBeNull();
    expect(detectRepeatMisrecognition('지금 몇 시야', '음악 틀어줘')).toBeNull();
  });
  it('같은 말 반복은 오인식이 아님', () => {
    expect(detectRepeatMisrecognition('오늘 날씨 알려줘', '오늘 날씨 알려줘.')).toBeNull();
  });
});

describe('예/아니요 대답', () => {
  it('예', () => { for (const t of ['응', '네', '맞아', '그래요', '네 맞아요']) expect(parseYesNo(t)).toBe(true); });
  it('아니요', () => { for (const t of ['아니', '아니야', '아뇨', '틀렸어']) expect(parseYesNo(t)).toBe(false); });
  it('새로운 말', () => { expect(parseYesNo('오늘 날씨 알려줘')).toBeNull(); expect(parseYesNo('어제 이야기한 거 다시 말해줘')).toBeNull(); });
});

describe('추천 교정 목록', () => {
  const t0 = 1_000_000;
  const rows = [
    { raw: '오늘 날시 알려줘', corrected: '오늘 날시 알려줘', ts: t0 },
    { raw: '오늘 날씨 알려줘', corrected: '오늘 날씨 알려줘', ts: t0 + 5000 },
    { raw: '내일 날시는?', corrected: '내일 날시는?', ts: t0 + 100000 },
    { raw: '내일 날씨는?', corrected: '내일 날씨는?', ts: t0 + 104000 },
    { raw: '음악 트러줘', corrected: '음악 트러줘', ts: t0 + 200000 },
    { raw: '음악 틀어줘', corrected: '음악 틀어줘', ts: t0 + 203000 },
    { raw: '지금 몇 시야', corrected: '지금 몇 시야', ts: t0 + 300000 },
    { raw: '지금 몇 시야', corrected: '지금 몇 시야', ts: t0 + 400000 }, // 30초 넘음
  ];
  it('자주 틀린 순서로 정렬', () => {
    const s = suggestCorrections(rows);
    expect(s[0]).toMatchObject({ heard: '날시', intended: '날씨', count: 1 });
    expect(s.map((x) => x.heard)).toContain('트러줘');
    expect(s.map((x) => x.heard)).toContain('날시는');
  });
  it('이미 사전에 있는 항목은 제외', () => {
    expect(suggestCorrections(rows, ['날시', '날시는']).map((x) => x.heard)).toEqual(['트러줘']);
  });
  it('30초가 지난 발화는 비교하지 않음', () => {
    expect(suggestCorrections([rows[0], { ...rows[1], ts: t0 + 60000 }])).toEqual([]);
  });
});

describe('음성 인식 모델 추천', () => {
  it('측정값 없을 때 하드웨어 기준', () => {
    expect(recommendModel({ cpus: 16, ramGB: 32, current: 'ggml-small.bin' }).model).toBe('ggml-large-v3-turbo-q5_0.bin');
    expect(recommendModel({ cpus: 4, ramGB: 8, current: 'ggml-small.bin' }).model).toBe('ggml-small.bin');
    expect(recommendModel({ cpus: 2, ramGB: 4, current: 'ggml-small.bin' }).model).toBe('ggml-base.bin');
  });
  it('실측이 빠르면 한 단계 위, 느리면 한 단계 아래', () => {
    expect(recommendModel({ cpus: 4, ramGB: 16, current: 'ggml-small.bin', stats: [{ model: 'ggml-small.bin', count: 5, avgRtf: 0.1 }] }).model).toBe('ggml-large-v3-turbo-q5_0.bin');
    expect(recommendModel({ cpus: 16, ramGB: 32, current: 'ggml-large-v3-turbo-q5_0.bin', stats: [{ model: 'ggml-large-v3-turbo-q5_0.bin', count: 5, avgRtf: 1.2 }] }).model).toBe('ggml-small.bin');
    expect(recommendModel({ cpus: 4, ramGB: 16, current: 'ggml-small.bin', stats: [{ model: 'ggml-small.bin', count: 5, avgRtf: 0.5 }] }).model).toBe('ggml-small.bin');
  });
});
