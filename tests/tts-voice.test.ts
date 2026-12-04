// 자비스 목소리: 음성 자동 선택(한국어 남성 우선)과 피치 방식별 실제 합성 비교
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { TtsEngine, chooseVoice, type VoiceInfo } from '../src/server/tts';
import { DEFAULT_SETTINGS, mergeSection } from '../src/shared/settings';
import { decodeWav } from '../src/shared/wav';
import { estimatePeriod, spectralCentroid } from '../src/shared/pitch';

describe('음성 자동 선택', () => {
  // Windows 10/11 한국어 음성 팩: Heami(여성) 기본, 추가 설치 음성(예: 남성 음성)이 있을 수 있음
  const voices: VoiceInfo[] = [
    { name: 'Microsoft Zira Desktop', culture: 'en-US', gender: 'Female', engine: 'sapi' },
    { name: 'Microsoft Heami Desktop', culture: 'ko-KR', gender: 'Female', engine: 'sapi' },
    { name: 'Korean Male Voice', culture: 'ko-KR', gender: 'Male', engine: 'sapi' },
    { name: 'espeak-ng ko', culture: 'ko-KR', gender: 'Male', engine: 'espeak' },
  ];
  it('한국어 남성 음성이 있으면 자동으로 우선 선택', () => {
    expect(chooseVoice(voices, 'sapi')?.name).toBe('Korean Male Voice');
  });
  it('남성 음성이 없으면 한국어 음성(Heami), 영어 음성은 고르지 않음', () => {
    expect(chooseVoice(voices.filter((v) => v.gender !== 'Male'), 'sapi')?.name).toBe('Microsoft Heami Desktop');
    expect(chooseVoice(voices.filter((v) => v.culture === 'en-US'), 'sapi')).toBeUndefined();
  });
  it('직접 고른 음성이 우선, 없어진 음성이면 자동 선택', () => {
    expect(chooseVoice(voices, 'sapi', 'Microsoft Heami Desktop')?.name).toBe('Microsoft Heami Desktop');
    expect(chooseVoice(voices, 'sapi', '지워진 음성')?.name).toBe('Korean Male Voice');
  });
});

describe('피치 방식 설정', () => {
  it('기본은 기존 방식, psola 선택 가능, 잘못된 값은 기본값', () => {
    expect(DEFAULT_SETTINGS.voice.pitchMethod).toBe('resample');
    expect(mergeSection('voice', DEFAULT_SETTINGS.voice, { pitchMethod: 'psola' }).pitchMethod).toBe('psola');
    expect(mergeSection('voice', DEFAULT_SETTINGS.voice, { pitchMethod: 'magic' as any }).pitchMethod).toBe('resample');
  });
});

const hasEspeak = (() => { try { execFileSync('espeak-ng', ['--version']); return true; } catch { return false; } })();

describe.skipIf(!hasEspeak || process.platform === 'win32')('피치 방식 비교 (실제 espeak-ng 합성)', () => {
  const tts = new TtsEngine('linux');
  const text = '안녕하세요. 저는 자비스입니다. 오늘 일정을 알려 드릴까요?';
  const say = async (pitchPreset: 'deep' | 'natural', pitchMethod: 'resample' | 'psola') => {
    const r = await tts.synthesize(text, { ...DEFAULT_SETTINGS.voice, ttsEngine: 'espeak', pitchPreset, pitchMethod });
    return decodeWav(r!.wav);
  };
  /** 유성음 구간의 평균 기본 주파수 */
  const meanF0 = (a: { sampleRate: number; samples: Float32Array }) => {
    const fs: number[] = [];
    const win = Math.round(a.sampleRate * 0.04);
    for (let s = 0; s + win < a.samples.length; s += win) { const p = estimatePeriod(a.samples, s, win, a.sampleRate); if (p) fs.push(a.sampleRate / p); }
    fs.sort((x, y) => x - y);
    return fs[Math.floor(fs.length / 2)];
  };

  it('두 방식 모두 피치가 낮아지고 길이(속도)는 원래와 비슷, PSOLA는 음색(포먼트)을 덜 바꿈', async () => {
    const orig = await say('natural', 'resample');
    const rs = await say('deep', 'resample');
    const ps = await say('deep', 'psola');
    const dur = (a: typeof orig) => a.samples.length / a.sampleRate;
    const f0 = [meanF0(orig), meanF0(rs), meanF0(ps)];
    const cen = [orig, rs, ps].map((a) => spectralCentroid(a.samples.subarray(0, a.sampleRate * 2), a.sampleRate));
    console.log('원래/리샘플링/PSOLA 길이(초):', [orig, rs, ps].map((a) => dur(a).toFixed(2)).join(' / '), '| 기본 주파수(Hz):', f0.map((x) => Math.round(x)).join(' / '), '| 스펙트럼 중심(Hz):', cen.map((x) => Math.round(x)).join(' / '));
    // 피치: 0.78배 근처로 낮아짐
    for (const f of [f0[1], f0[2]]) { expect(f / f0[0]).toBeGreaterThan(0.7); expect(f / f0[0]).toBeLessThan(0.88); }
    // 길이: 원래 속도 유지 (리샘플링은 espeak 속도 정수 반올림 오차가 있음)
    for (const a of [rs, ps]) expect(Math.abs(dur(a) / dur(orig) - 1)).toBeLessThan(0.12);
    // 음색: PSOLA가 원래 스펙트럼 중심에 더 가까움
    expect(Math.abs(cen[2] / cen[0] - 1)).toBeLessThan(Math.abs(cen[1] / cen[0] - 1));
  }, 60000);
});

describe.skipIf(!hasEspeak || process.platform === 'win32')('음성 캐시 상한 (오래 켜 두어도 메모리가 늘지 않게)', () => {
  it('크기 상한을 넘으면 오래된 것부터 지움', async () => {
    const saved = TtsEngine.CACHE_MAX_BYTES;
    TtsEngine.CACHE_MAX_BYTES = 600 * 1024;
    try {
      const tts = new TtsEngine('linux');
      const v = { ...DEFAULT_SETTINGS.voice, ttsEngine: 'espeak' as const };
      for (let i = 0; i < 8; i++) await tts.synthesize(`${i}번째 안내 문장입니다. 오늘 일정은 세 가지가 있습니다.`, v);
      expect(tts.cacheSize.bytes).toBeLessThanOrEqual(600 * 1024);
      expect(tts.cacheSize.entries).toBeGreaterThan(0);
      expect(tts.cacheSize.entries).toBeLessThan(8);
    } finally { TtsEngine.CACHE_MAX_BYTES = saved; }
  }, 60000);
});
