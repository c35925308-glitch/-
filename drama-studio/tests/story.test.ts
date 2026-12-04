import { describe, expect, it } from 'vitest';
import { assignSections, selectBeats } from '../src/engine/story';
import { clusterVoices } from '../src/engine/speakers';
import { titleLines } from '../src/engine/studioass';
import { templatePack } from '../src/engine/metadata';

const beat = (start: number, end: number, score: number) => ({ start, end, score, text: `${start}`, reasons: [] as string[], segments: [] });

describe('이야기 구성', () => {
  it('예산 안에서 점수 높은 장면을 원본 순서로 고른다', () => {
    const p = selectBeats([beat(0, 4, 1), beat(50, 56, 5), beat(80, 86, 4), beat(100, 104, 0.5)], 12, 120);
    expect(p.map((b) => b.start)).toEqual([0, 50]);
  });
  it('핵심 장면 앞은 시작·갈등, 뒤 마지막은 여운', () => {
    const s = assignSections([beat(0, 4, 1), beat(20, 24, 2), beat(40, 44, 2), beat(60, 64, 9), beat(80, 84, 1)]);
    expect(s[0]).toBe('setup');
    expect(s[3]).toBe('climax');
    expect(s[4]).toBe('ending');
  });
});

describe('목소리로 화자 구분', () => {
  it('뚜렷이 다른 두 목소리는 두 무리로 나뉜다', () => {
    const a = [120, 1500, 0.08, 10], b = [230, 2600, 0.15, 25];
    const jitter = (v: number[], k: number) => v.map((x) => x * (1 + 0.02 * Math.sin(k + x)));
    const labels = clusterVoices([jitter(a, 1), jitter(b, 2), jitter(a, 3), jitter(b, 4), jitter(a, 5), null]);
    expect(labels[0]).toBe(labels[2]);
    expect(labels[0]).not.toBe(labels[1]);
    expect(labels[1]).toBe(labels[3]);
    expect(labels[5]).toBe(labels[4]); // 특징을 못 구한 대사는 앞 대사 인물로
  });
});

describe('제목·업로드 문안', () => {
  it('긴 제목은 줄을 나누되 잘라 먹지 않는다', () => {
    const t = '"밤새 한숨도 못 주무셨잖아요" 그 말의 진짜 의미';
    const lines = titleLines(t, 1080, 78);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join(' ').replace(/\s+/g, '')).toBe(t.replace(/\s+/g, ''));
  });
  it('기본 문안: 후킹 5종, 해시태그 15, 태그 20, 고정댓글 3, 썸네일 문구 3, 작품명 모르면 확인 불가', () => {
    const p = templatePack({ genre: 'thriller', hookLine: '이 사건 전부 이상했어요', climaxLine: '너 지금 나를 의심하는 거야', lastLine: '그 돈 때문에', allText: '이 사건 전부 이상했어요 너 지금 나를 의심하는 거야', workTitle: '', episode: '', credit: '' });
    expect(p.hookTitles.map((h) => h.type)).toEqual(['thriller', 'curiosity', 'twist', 'cider', 'touching']);
    expect(p.shortsTitles.length).toBe(5);
    expect(p.longTitles.length).toBe(5);
    expect(p.hashtags.length).toBe(15);
    expect(p.searchTags.length).toBe(20);
    expect(p.pinnedComments.length).toBe(3);
    expect(p.thumbnailTexts.length).toBe(3);
    expect(p.workTitle).toBe('확인 불가');
  });
});
