import { describe, expect, it } from 'vitest';
import { assColor, DEFAULT_OPTIONS, GENRES, normalizeOptions } from '../src/engine/options';
import { GENRE_PROFILES, recommendGenres } from '../src/engine/genres';

describe('제작 설정', () => {
  it('범위를 벗어난 값은 안전하게 정리한다', () => {
    const o = normalizeOptions({ duration: 5, maxSpeed: 3, ratios: ['9x16', '9x16', 'bad' as never], narration: { enabled: true, style: 'nope' as never, speed: 9, volume: -1 } });
    expect(o.duration).toBe(10);
    expect(o.maxSpeed).toBe(1.2);
    expect(o.ratios).toEqual(['9x16']);
    expect(o.narration.style).toBe('male_deep');
    expect(o.narration.speed).toBe(1.3);
    expect(o.narration.volume).toBe(0);
  });
  it('기본값: 남성 중저음, 말풍선, 9:16+16:9, 장르 자동', () => {
    expect(DEFAULT_OPTIONS.narration.style).toBe('male_deep');
    expect(DEFAULT_OPTIONS.subtitles.bubble).toBe(true);
    expect(DEFAULT_OPTIONS.ratios).toEqual(['9x16', '16x9']);
    expect(DEFAULT_OPTIONS.genre).toBe('auto');
  });
  it('사용자 지정 길이 허용', () => expect(normalizeOptions({ duration: 75 }).duration).toBe(75));
  it('ASS 색 변환 (불투명도 포함)', () => {
    expect(assColor('#FF8800')).toBe('&H000088FF');
    expect(assColor('#000000', 0)).toBe('&HFF000000');
  });
});

describe('장르 15종', () => {
  it('15개 장르 모두 프로필이 있다', () => {
    expect(GENRES.length).toBe(15);
    for (const g of GENRES) expect(GENRE_PROFILES[g].lines.climax.length).toBeGreaterThan(0);
  });
  const stats = { cutRate: 0.1, loudVar: 5, quietRatio: 0.2 };
  it('범죄 대사는 범죄/스릴러로 추천 (흔한 단어로 공포 오판 안 함)', () => {
    const r = recommendGenres('형사님 이 사건 증거가 사라졌어요. 피해자 휴대폰. 무슨 소리야 범인은 누구야 의심하는 거야', stats);
    expect(['crime', 'thriller']).toContain(r[0].genre);
  });
  it('감동 대사는 감동/가족', () => {
    const r = recommendGenres('엄마 미안해 고마워 사랑해 보고 싶었어 울지마 괜찮아', stats);
    expect(['touching', 'family']).toContain(r[0].genre);
  });
  it('사극 대사', () => expect(recommendGenres('전하 어명이옵니다 마마 소인 역모 세자 저하', stats)[0].genre).toBe('historical'));
});
