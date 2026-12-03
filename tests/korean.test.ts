import { describe, it, expect } from 'vitest';
import {
  decompose, similarity, detectWakeWord, isSentenceComplete, collapseRepeats, stripHallucinations,
  applyPersonalCorrections, postProcessTranscript, isSelfEcho, splitSentences,
} from '../src/shared/korean';
import { parseCommand } from '../src/shared/commands';
import { Endpointer, trimTrailingSilence } from '../src/shared/vad';
import { encodeWav, decodeWav, pitchShiftByResample, normalizePeak } from '../src/shared/wav';
import { DEFAULT_SETTINGS, mergeSection } from '../src/shared/settings';

describe('자모 분해/유사도', () => {
  it('분해', () => expect(decompose('자비스')).toBe('ㅈㅏㅂㅣㅅㅡ'));
  it('비슷한 발음은 유사도가 높다', () => {
    expect(similarity('자비스', '자빗스')).toBeGreaterThan(0.8);
    expect(similarity('자비스', '쟈비스')).toBeGreaterThan(0.8);
    expect(similarity('자비스', '냉장고')).toBeLessThan(0.4);
  });
});

describe('호출어 감지', () => {
  it('정확한 발음', () => {
    const r = detectWakeWord('자비스');
    expect(r.found).toBe(true);
  });
  it('부정확한 발음과 조사', () => {
    expect(detectWakeWord('자빗스야').found).toBe(true);
    expect(detectWakeWord('재비스 있어?').found).toBe(true);
    expect(detectWakeWord('Jarvis').found).toBe(true);
  });
  it('뒤에 이어진 명령을 분리', () => {
    const r = detectWakeWord('자비스 오늘 날씨 알려줘');
    expect(r.found).toBe(true);
    expect(r.rest).toBe('오늘 날씨 알려줘');
  });
  it('관계없는 문장은 무시', () => {
    expect(detectWakeWord('오늘 저녁 뭐 먹지').found).toBe(false);
    expect(detectWakeWord('서비스 센터').found).toBe(false);
  });
  it('개인 변형 발음 등록', () => {
    expect(detectWakeWord('다비수', []).found).toBe(false);
    expect(detectWakeWord('다비수', ['다비수']).found).toBe(true);
  });
});

describe('문장 완결 판단 (10초 대기 기능)', () => {
  it('완결 문장', () => {
    expect(isSentenceComplete('오늘 날씨 알려줘')).toBe(true);
    expect(isSentenceComplete('지금 몇 시예요?')).toBe(true);
    expect(isSentenceComplete('그만')).toBe(true);
  });
  it('미완결 문장은 기다린다', () => {
    expect(isSentenceComplete('그러니까 내일')).toBe(false);
    expect(isSentenceComplete('오늘 날씨가 그리고')).toBe(false);
    expect(isSentenceComplete('음...')).toBe(false);
    expect(isSentenceComplete('')).toBe(false);
  });
});

describe('반복/환각 정리', () => {
  it('반복 단어', () => {
    expect(collapseRepeats('날씨 날씨 알려줘')).toBe('날씨 알려줘');
    expect(collapseRepeats('그 그 그거 줘')).toBe('그거 줘');
    expect(collapseRepeats('좋아요 감사 좋아요 감사 좋아요 감사')).toBe('좋아요 감사');
  });
  it('whisper 환각 제거', () => {
    expect(stripHallucinations('시청해주셔서 감사합니다.')).toBe('.');
    expect(stripHallucinations('[음악] 안녕')).toBe('안녕');
  });
});

describe('개인 발음 보정', () => {
  const dict = [{ heard: '날시', intended: '날씨', confirmed: true }, { heard: '자빗스', intended: '자비스', confirmed: true }];
  it('사전 치환', () => {
    const r = applyPersonalCorrections('오늘 날시 알려줘', dict);
    expect(r.text).toBe('오늘 날씨 알려줘');
    expect(r.corrections[0].kind).toBe('dictionary');
  });
  it('확인 안 된 항목은 쓰지 않는다', () => {
    const r = applyPersonalCorrections('오늘 날시 알려줘', [{ heard: '날시', intended: '날씨', confirmed: false }]);
    expect(r.text).toBe('오늘 날시 알려줘');
  });
  it('자주 쓰는 표현으로 보정', () => {
    const r = applyPersonalCorrections('음악 크게 틀어줘', [], ['음악 크게 틀어 줘']);
    expect(r.text).toBe('음악 크게 틀어줘');
    const r2 = applyPersonalCorrections('음악 크게 트러줘', [], ['음악 크게 틀어줘']);
    expect(r2.text).toBe('음악 크게 틀어줘');
  });
  it('전체 파이프라인', () => {
    const r = postProcessTranscript('날시 날시 알려줘 시청해주셔서 감사합니다', { dictionary: dict });
    expect(r.text).toBe('날씨 알려줘');
  });
});

describe('자체 음성 오인식 방지', () => {
  it('자비스가 한 말이 다시 들어오면 무시', () => {
    expect(isSelfEcho('무엇을 도와드릴까요', ['네, 자비스입니다. 무엇을 도와드릴까요?'])).toBe(true);
    expect(isSelfEcho('오늘 날씨 알려줘', ['네, 자비스입니다. 무엇을 도와드릴까요?'])).toBe(false);
  });
});

describe('음성 명령', () => {
  it('명령 인식', () => {
    expect(parseCommand('긴급 정지')?.intent).toBe('emergency_stop');
    expect(parseCommand('그만')?.intent).toBe('stop_speaking');
    expect(parseCommand('홀로그램 숨겨')?.intent).toBe('hologram_hide');
    expect(parseCommand('소리 좀 키워')?.intent).toBe('volume_up');
    expect(parseCommand('천천히 말해줘')?.intent).toBe('speed_down');
    expect(parseCommand('대기 모드')?.intent).toBe('standby');
  });
  it('일반 질문은 명령이 아니다', () => {
    expect(parseCommand('오늘 서울 날씨가 어떤지 자세히 알려줄래')).toBeNull();
    expect(parseCommand('안녕')).toBeNull();
  });
  it('발음 기억 명령', () => {
    const c = parseCommand('날시를 날씨로 기억해');
    expect(c).toEqual({ intent: 'remember_pronunciation', heard: '날시', intended: '날씨' });
  });
  it('문장 분할', () => {
    expect(splitSentences('안녕하세요. 자비스입니다! 무엇을 도와드릴까요?')).toHaveLength(3);
    // 소수점은 문장 끝이 아님 (문장마다 음성을 만들 때 "1." / "5리터"로 나뉘면 "일. 오리터"로 읽힘)
    expect(splitSentences('하루에 약 1.5리터입니다. 체중에 따라 다릅니다.')).toEqual(['하루에 약 1.5리터입니다.', '체중에 따라 다릅니다.']);
    expect(splitSentences('약 0.033 리터입니다.')).toHaveLength(1);
  });
});

describe('VAD / 10초 대기', () => {
  const sr = 16000;
  const frame = (amp: number) => { const f = new Float32Array(320); for (let i = 0; i < f.length; i++) f[i] = amp * Math.sin(i / 3); return f; };
  const run = (ep: Endpointer, amp: number, ms: number) => { const ev = []; for (let t = 0; t < ms; t += 20) ev.push(...ep.push(frame(amp))); return ev; };

  it('조용한 환경에서 작은 목소리도 감지', () => {
    const ep = new Endpointer({ sampleRate: sr, pauseSeconds: 10 });
    run(ep, 0.001, 1000);
    const ev = run(ep, 0.02, 500);
    expect(ev.some((e) => e.type === 'speech-start')).toBe(true);
  });
  it('짧게 멈추면 checkpoint, 10초 멈추면 종료', () => {
    const ep = new Endpointer({ sampleRate: sr, pauseSeconds: 10, quickSilenceMs: 900 });
    run(ep, 0.001, 1000);
    run(ep, 0.05, 1000);
    const ev1 = run(ep, 0.001, 1200);
    expect(ev1.map((e) => e.type)).toContain('checkpoint');
    const ev2 = run(ep, 0.001, 7000);
    expect(ev2.find((e) => e.type === 'end')).toBeUndefined();
    const ev3 = run(ep, 0.001, 2000);
    const end = ev3.find((e) => e.type === 'end');
    expect(end).toBeDefined();
  });
  it('다시 말하면 대기 시간이 초기화된다', () => {
    const ep = new Endpointer({ sampleRate: sr, pauseSeconds: 10 });
    run(ep, 0.001, 1000);
    run(ep, 0.05, 600);
    run(ep, 0.001, 8000);
    run(ep, 0.05, 600); // 다시 말함
    const ev = run(ep, 0.001, 9000);
    expect(ev.find((e) => e.type === 'end')).toBeUndefined();
    const ev2 = run(ep, 0.001, 1500);
    expect(ev2.find((e) => e.type === 'end')).toBeDefined();
  });
  it('자비스 발화 중 임계값 상승', () => {
    const ep = new Endpointer({ sampleRate: sr });
    run(ep, 0.001, 1000);
    ep.thresholdBoost = 8;
    expect(run(ep, 0.012, 600).some((e) => e.type === 'speech-start')).toBe(false);
  });
  it('끝 무음 제거', () => {
    const a = new Float32Array(sr * 2);
    for (let i = 0; i < sr; i++) a[i] = 0.3 * Math.sin(i);
    expect(trimTrailingSilence(a, sr, 0.01).length).toBeLessThan(sr * 1.4);
  });
});

describe('WAV / 음성 처리', () => {
  it('인코딩-디코딩 왕복', () => {
    const s = new Float32Array(1000).map((_, i) => Math.sin(i / 10) * 0.5);
    const d = decodeWav(encodeWav({ sampleRate: 16000, samples: s }));
    expect(d.sampleRate).toBe(16000);
    expect(Math.abs(d.samples[50] - s[50])).toBeLessThan(0.001);
  });
  it('중저음 피치 변환은 길이를 1/factor 배로 만든다', () => {
    const s = new Float32Array(24000);
    const out = pitchShiftByResample({ sampleRate: 24000, samples: s }, 0.78, 24000);
    expect(out.samples.length).toBe(Math.floor(24000 / 0.78));
  });
  it('작은 목소리 정규화', () => {
    const s = new Float32Array(100).fill(0.05);
    expect(normalizePeak(s)[0]).toBeCloseTo(0.6, 1);
  });
});

describe('설정 검증', () => {
  it('범위를 벗어난 값 보정', () => {
    const v = mergeSection('voice', DEFAULT_SETTINGS.voice, { speed: 9, pauseSeconds: -1, micSensitivity: 'x' as any, foo: 1 } as any);
    expect(v.speed).toBe(2);
    expect(v.pauseSeconds).toBe(1);
    expect(v.micSensitivity).toBe('normal');
    expect((v as any).foo).toBeUndefined();
  });
  it('기본값', () => {
    expect(DEFAULT_SETTINGS.voice.pauseSeconds).toBe(10);
    expect(DEFAULT_SETTINGS.theme.color).toBe('#38bdf8');
    expect(DEFAULT_SETTINGS.theme.logoScale).toBe(0.9);
    expect(DEFAULT_SETTINGS.voice.greeting).toBe('네, 자비스입니다. 무엇을 도와드릴까요?');
  });
});

import { proposeCorrections } from '../src/shared/korean';
describe('목소리 등록: 발음 사전 후보 제안', () => {
  it('다르게 인식된 단어만 제안', () => {
    const p = proposeCorrections('자비스, 오늘 날씨 알려줘.', '차비수 오늘 날시 알려줘');
    expect(p).toEqual([
      { heard: '차비수', intended: '자비스', score: expect.any(Number) },
      { heard: '날시', intended: '날씨', score: expect.any(Number) },
    ]);
  });
  it('완전히 같으면 제안 없음', () => {
    expect(proposeCorrections('음악 소리 줄여줘', '음악 소리 줄여줘.')).toEqual([]);
  });
});

describe('명령어가 들어 있는 새 질문', () => {
  it('짧으면 명령, 내용이 붙으면 질문', () => {
    expect(parseCommand('쉽게 설명해줘')?.intent).toBe('explain_easier');
    expect(parseCommand('다시 쉽게 설명해줘')?.intent).toBe('explain_easier');
    expect(parseCommand('양자역학을 쉽게 설명해줘')).toBeNull();
    expect(parseCommand('지금 볼륨 올려')?.intent).toBe('volume_up');
  });
});

describe('whisper 괄호 주석 제거', () => {
  it('사용자가 한 말이 아닌 주석', () => {
    expect(stripHallucinations('(시청해 주시기 바랍니다)')).toBe('');
    expect(stripHallucinations('(박수) 안녕하세요')).toBe('안녕하세요');
    expect(stripHallucinations('날씨 알려줘 (끝)')).toBe('날씨 알려줘');
  });
});
