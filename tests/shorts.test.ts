import { describe, it, expect } from 'vitest';
import { fixKorean, wrapLines, parseSrt, toSrt, cleanSegments, shortQuote } from '../src/shorts/text';
import { buildBeats, scoreBeats, chooseHook, selectBeats, assignSections, buildTimeline, MAX_SPEED } from '../src/shorts/story';
import { collectEvents, buildAss } from '../src/shorts/subtitles';
import { groundedQuote, templateScript, templateMetadata } from '../src/shorts/script';
import { crc32 } from '../src/shorts/zip';
import type { Analysis, Segment, SectionId } from '../src/shorts/types';

/** 3분짜리 가짜 드라마: 4초마다 대사, 갈수록 소리가 커짐 */
function fakeAnalysis(): Analysis {
  const segments: Segment[] = [];
  const lines = ['이 사건, 처음부터 이상했어요.', '그만 덮자.', '휴대폰이 사라졌습니다.', '누가 가져갔죠?', '마지막 통화 상대가 반장님이에요.', '그만해! 누구를 의심하는 거야!', '진실은 밝혀야죠.', '왜 그러셨어요?', '돈이 필요했어.', '이제 시작입니다.'];
  for (let i = 0; i < 40; i++) segments.push({ start: i * 4.5 + 1, end: i * 4.5 + 3.2, text: lines[i % lines.length] });
  const loudness = Array.from({ length: 360 }, (_v, i) => -30 + (i / 360) * 10 + (i % 9 === 0 ? 6 : 0));
  return { duration: 180, width: 1920, height: 1080, fps: 30, hasAudio: true, scenes: [20, 50, 90, 120, 150], loudness, silences: [], segments, dialogueSource: 'test' };
}

describe('한국어 자막 다듬기', () => {
  it('띄어쓰기·문장부호·확실한 맞춤법', () => {
    expect(fixKorean('왜  그래 ?그건 안되요').text).toBe('왜 그래? 그건 안돼요');
    expect(fixKorean('내일 할께요').text).toBe('내일 할게요');
  });
  it('자막은 한 조각에 최대 2줄', () => {
    const chunks = wrapLines('십 년을 같이 일했는데 어떻게 나한테 이럴 수가 있어 정말 믿을 수가 없다', 10);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(2);
    expect(chunks.flat().join(' ')).toContain('믿을 수가 없다');
  });
  it('SRT 읽기/쓰기', () => {
    const segs = [{ start: 1.5, end: 3.25, text: '안녕하세요' }, { start: 61, end: 62.5, text: '끝' }];
    expect(parseSrt(toSrt(segs))).toEqual(segs);
  });
  it('음성 인식 환각 문구와 반복 제거', () => {
    const out = cleanSegments([{ start: 0, end: 2, text: '시청해 주셔서 감사합니다' }, { start: 2, end: 3, text: '가자' }, { start: 3, end: 4, text: '가자' }]);
    expect(out).toEqual([{ start: 2, end: 4, text: '가자' }]);
  });
  it('짧은 인용', () => expect(shortQuote('마지막 통화 상대가 반장님이에요. 그런데요', 12)).toBe('마지막 통화 상대가…'));
});

describe('이야기 구성', () => {
  const a = fakeAnalysis();
  const beats = scoreBeats(a, buildBeats(a));
  it('장면 단위는 대사를 자르지 않는다', () => {
    for (const b of beats) for (const s of a.segments) {
      const overlap = Math.min(b.end, s.end) - Math.max(b.start, s.start);
      if (overlap > 0) { expect(b.start).toBeLessThanOrEqual(s.start + 1e-6); expect(b.end).toBeGreaterThanOrEqual(s.end - 1e-6); }
    }
  });
  it('후킹은 4초 이내의 실제 대사', () => {
    const h = chooseHook(a, beats);
    expect(h.end - h.start).toBeLessThanOrEqual(4.6);
    expect(a.segments.some((s) => s.text === h.text)).toBe(true);
  });
  it('구간은 앞으로만 진행하고 핵심 하이라이트가 있다', () => {
    const picked = selectBeats(beats, 40, a.duration);
    const secs = assignSections(picked);
    const order: SectionId[] = ['setup', 'conflict', 'rising', 'climax', 'ending'];
    for (let i = 1; i < secs.length; i++) expect(order.indexOf(secs[i])).toBeGreaterThanOrEqual(order.indexOf(secs[i - 1]));
    expect(secs).toContain('climax');
    expect(secs[0]).toBe('setup');
    for (let i = 1; i < picked.length; i++) expect(picked[i].start).toBeGreaterThan(picked[i - 1].start);
  });
  it('타임라인은 60초, 속도 1.0~1.2, 내레이션은 대사와 겹치지 않음', () => {
    const picked = selectBeats(beats, 44, a.duration);
    const sections = assignSections(picked);
    const nar = (text: string) => ({ text, duration: 3 });
    const { timeline, overflow } = buildTimeline({
      analysis: a, hook: chooseHook(a, beats), picked, sections, hookText: '후킹', target: 60,
      narration: { setup: nar('시작'), conflict: nar('갈등'), rising: nar('상승'), climax: nar('핵심'), ending: nar('마무리') },
    });
    expect(overflow).toBe(0);
    expect(Math.abs(timeline.duration - 60)).toBeLessThan(0.4);
    expect(timeline.speed).toBeGreaterThanOrEqual(1);
    expect(timeline.speed).toBeLessThanOrEqual(MAX_SPEED);
    expect(timeline.items[0].section).toBe('hook');
    const ev = collectEvents(timeline);
    const narr = ev.filter((e) => e.kind === 'narration'), dlg = ev.filter((e) => e.kind === 'dialogue');
    let ov = 0;
    for (const n of narr) for (const d of dlg) ov += Math.max(0, Math.min(n.end, d.end) - Math.max(n.start, d.start));
    expect(ov).toBeLessThan(0.05);
    for (const e of ev) { expect(e.start).toBeGreaterThanOrEqual(0); expect(e.end).toBeLessThanOrEqual(timeline.duration + 1e-6); }
    const ass = buildAss(timeline, { width: 1080, height: 1920, videoTop: 560, videoBottom: 1240 }, 'Malgun Gothic');
    expect(ass).toContain('Style: Dialogue');
    expect(ass).toContain('Style: Narration');
    expect(ass).toMatch(/\\c&H00D7FF&/);
  });
});

describe('사실 확인', () => {
  it('원본에 없는 인용은 거부', () => {
    const src = '마지막 통화 상대가 반장님이에요. 돈이 필요했어.';
    expect(groundedQuote('"돈이 필요했어" 그 한마디', src)).toBe(true);
    expect(groundedQuote('"내가 죽였어" 충격 고백', src)).toBe(false);
  });
  it('기본 대본과 업로드 자료 개수', () => {
    const a = fakeAnalysis();
    const beats = scoreBeats(a, buildBeats(a));
    const picked = selectBeats(beats, 40, a.duration);
    const ctx = { hook: chooseHook(a, beats), picked, sections: assignSections(picked), allText: a.segments.map((s) => s.text).join(' ') };
    const sc = templateScript(ctx);
    const m = templateMetadata(ctx, sc);
    expect(m.titles).toHaveLength(5);
    expect(m.hashtags).toHaveLength(15);
    expect(m.searchTags).toHaveLength(20);
    expect(m.pinnedComments).toHaveLength(3);
    expect(m.thumbnailTexts).toHaveLength(3);
    expect(m.hookTexts).toHaveLength(5);
    for (const t of [...m.titles, m.description, ...m.pinnedComments]) expect(groundedQuote(t, ctx.allText)).toBe(true);
  });
});

it('ZIP CRC32', () => expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926));
