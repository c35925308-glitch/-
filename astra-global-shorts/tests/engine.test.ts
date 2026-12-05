// 엔진 순수 함수 시험 (영상·모델 없이 실행)
import { describe, expect, it } from 'vitest';
import { decideSpeaker, mouthBaselines, pearson, DEFAULT_SPEAKER_PARAMS } from '../lib/engine/speakers.ts';
import { bubblePath, buildAss, buildSrt, layoutBubbles } from '../lib/engine/bubbles.ts';
import { clipStarts, clipTransform, rectOverlap, timelineLength, xformBox, XFADE } from '../lib/engine/geom.ts';
import { classifySound } from '../lib/engine/transcribe.ts';
import { placeNarration } from '../lib/engine/narration.ts';
import { templateMetadata } from '../lib/engine/metadata.ts';
import { isoDuration } from '../lib/engine/discover.ts';
import { DEFAULT_BUBBLE, type Clip, type FaceTrack, type Line, type TitleStyle } from '../lib/engine/types.ts';

const clip = (p: Partial<Clip> = {}): Clip => ({ id: 'c1', sourceId: 's1', in: 0, out: 10, speed: 1, role: 'main', transition: 'cut', cropCx: 0.5, cropCy: 0.45, zoom: 1, faceW: 0.15, reason: '', muted: false, ...p });
const line = (p: Partial<Line> = {}): Line => ({ id: 'l1', sourceId: 's1', segId: 'g', start: 1, end: 3, text: 'Hello there.', ko: '안녕하세요.', translation: 'onnx', speakerTrack: 1, speakerLabel: '인물 1', speakerConfidence: 0.8, display: 'bubble', dx: 0, dy: 0, opacity: null, tail: 'auto', position: 'auto', edited: false, ...p });
const box = (x: number, y = 300, w = 260) => ({ x, y, w, h: w * 1.2, score: 0.9, lm: [x + 80, y + 110, x + 180, y + 110, x + 130, y + 170, x + 95, y + 230, x + 165, y + 230] });
/** 0~10초, 6fps 로 얼굴이 고정된 트랙 */
const track = (id: number, x: number, mouth: (t: number) => number): FaceTrack => {
  const samples = Array.from({ length: 61 }, (_, i) => { const t = i / 6; return { t, box: box(x), mouth: mouth(t) }; });
  return { id, start: 0, end: 10, samples };
};
const noTitle: TitleStyle = { enabled: false, text: '', color: '#FFFF00', fontSize: 0, position: 'top', start: 0, duration: 0 };

describe('화자 판단 (입 움직임 ↔ 목소리 동기)', () => {
  // 1~3초에만 목소리 (0.1초 간격 dB)
  const loud = Array.from({ length: 100 }, (_, i) => (i >= 10 && i < 30 ? -18 + 6 * Math.sin(i) : -60));
  const talking = (t: number) => (t >= 1 && t < 3 ? 0.5 + 0.2 * Math.sin(t * 10) : 0.05);
  const still = () => 0.05 + Math.random() * 0.01;

  it('pearson 상관계수', () => {
    expect(pearson([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1, 5);
    expect(pearson([1, 2, 3, 4], [8, 6, 4, 2])).toBeCloseTo(-1, 5);
  });
  it('목소리와 입이 같이 움직이는 얼굴을 화자로 고름', () => {
    const tracks = [track(1, 100, still), track(2, 360, talking)];
    const segs = [{ id: 'g', start: 1, end: 3, text: 'x', words: [], lang: 'en', confidence: 0.9 }] as never;
    const d = decideSpeaker([[1, 3]], tracks, mouthBaselines(tracks, segs), loud, DEFAULT_SPEAKER_PARAMS, 640);
    expect(d.track).toBe(2);
    expect(d.confidence).toBeGreaterThan(0.45);
  });
  it('아무 얼굴도 입이 움직이지 않으면 화자 불확실 → 자막 (말풍선을 지어내지 않음)', () => {
    const tracks = [track(1, 100, still), track(2, 360, still)];
    const d = decideSpeaker([[1, 3]], tracks, mouthBaselines(tracks, []), loud, DEFAULT_SPEAKER_PARAMS, 640);
    expect(d.track).toBeNull();
  });
  it('얼굴이 너무 작으면 판단하지 않음', () => {
    const t = track(1, 100, talking); t.samples.forEach((s) => { s.box.w = 20; });
    const d = decideSpeaker([[1, 3]], [t], mouthBaselines([t], []), loud, DEFAULT_SPEAKER_PARAMS, 1920);
    expect(d.track).toBeNull();
  });
});

describe('타임라인 시간 계산', () => {
  it('전환 효과 겹침을 반영', () => {
    const cs = [clip({ out: 4 }), clip({ id: 'c2', in: 10, out: 14, transition: 'fade' }), clip({ id: 'c3', in: 20, out: 22, speed: 2 })];
    expect(timelineLength(cs)).toBeCloseTo(4 + 4 - XFADE + 1, 5);
    expect(clipStarts(cs)).toEqual([0, 4 - XFADE, 8 - XFADE]);
  });
  it('9:16 크롭 변환은 얼굴을 화면 안에 둠', () => {
    const xf = clipTransform(clip({ cropCx: 0.6, faceW: 0.1 }), 1920, 1080, '9x16');
    const f = xformBox(xf, box(1100, 300, 200));
    expect(f.x).toBeGreaterThan(0); expect(f.x + f.w).toBeLessThan(1080);
  });
});

describe('투명 말풍선 배치', () => {
  const geo = { s1: { width: 1280, height: 720, tracks: [track(1, 500, () => 0.3)] } };
  it('기본 말풍선: 배경 완전 투명, 흰 테두리, 꼬리, 얼굴을 가리지 않음', () => {
    const ev = layoutBubbles({ clips: [clip()], lines: [line()], geo, style: DEFAULT_BUBBLE, fmt: '9x16', title: null });
    expect(ev).toHaveLength(1);
    const e = ev[0];
    expect(e.kind).toBe('bubble'); expect(e.opacity).toBe(0);
    const k = e.keyframes[0];
    expect(k.tail).not.toBeNull();
    const xf = clipTransform(clip(), 1280, 720, '9x16');
    const face = xformBox(xf, box(500));
    expect(rectOverlap({ x: k.x, y: k.y, w: e.w, h: e.h }, face)).toBeLessThan(face.w * face.h * 0.05);
    const ass = buildAss(ev, { fmt: '9x16', style: DEFAULT_BUBBLE, title: null, fontName: 'Test', duration: 10 });
    expect(ass).toContain('\\1a&HFF&'); // 배경 투명
    expect(ass).toContain('\\3c&HFFFFFF&'); // 흰 테두리
    expect(ass).toContain('\\p1');
  });
  it('화자를 모르는 대사는 일반 자막, 숨긴 대사는 표시 안 함', () => {
    const ev = layoutBubbles({ clips: [clip()], lines: [line({ speakerTrack: null, display: 'subtitle' }), line({ id: 'l2', start: 5, end: 7, display: 'hidden' })], geo, style: DEFAULT_BUBBLE, fmt: '9x16', title: null });
    expect(ev.map((e) => e.kind)).toEqual(['subtitle']);
  });
  it('클립에 조금만 걸친 잘린 대사는 표시하지 않음', () => {
    const ev = layoutBubbles({ clips: [clip({ in: 2.6, out: 8 })], lines: [line({ start: 0.5, end: 3 })], geo, style: DEFAULT_BUBBLE, fmt: '9x16', title: null });
    expect(ev).toHaveLength(0);
  });
  it('동시에 나오는 말풍선끼리 겹치지 않음', () => {
    const g2 = { s1: { width: 1280, height: 720, tracks: [track(1, 300, () => 0.3), track(2, 760, () => 0.3)] } };
    const ev = layoutBubbles({ clips: [clip({ cropCx: null })], lines: [line({ text: 'A long sentence here.', ko: '첫 번째 사람이 말하는 꽤 긴 문장입니다.' }), line({ id: 'l2', speakerTrack: 2, start: 1.5, end: 3.5, ko: '두 번째 사람의 대답입니다.' })], geo: g2, style: DEFAULT_BUBBLE, fmt: '9x16', title: noTitle });
    expect(ev).toHaveLength(2);
    const r = ev.map((e) => ({ x: e.keyframes[0].x, y: e.keyframes[0].y, w: e.w, h: e.h }));
    expect(rectOverlap(r[0], r[1])).toBe(0);
  });
  it('말풍선 외곽선은 꼬리 끝을 지남', () => {
    const p = bubblePath(400, 160, 36, { dir: 'down', tx: 200, ty: 220 });
    expect(p.startsWith('m ')).toBe(true);
    expect(p).toContain('200 220');
  });
  it('SRT 는 결과 영상 시각으로 변환', () => {
    const srt = buildSrt([clip({ in: 0.5, out: 4 })], [line()], 'korean');
    expect(srt).toContain('00:00:00,500 --> 00:00:02,500');
    expect(srt).toContain('안녕하세요.');
  });
});

describe('소리', () => {
  it('[Laughter] 같은 표시는 대사가 아니라 소리로 분류', () => {
    expect(classifySound('[Laughter]')).toBe('laugh');
    expect(classifySound('(applause)')).toBe('applause');
  });
  it('내레이션은 대사와 겹치지 않게 빈 구간에만', () => {
    const r = placeNarration([{ text: 'a', file: null, duration: 1.5 }, { text: 'b', file: null, duration: 1.5 }], [clip()], [line({ start: 0, end: 4 }), line({ id: 'l2', start: 6.5, end: 10 })]);
    expect(r.placed).toHaveLength(1);
    const p = r.placed[0];
    expect(p.t).toBeGreaterThanOrEqual(4); expect(p.t + p.duration).toBeLessThanOrEqual(6.5);
    expect(r.skipped).toEqual(['b']);
  });
});

describe('유튜브 자료', () => {
  it('실제 대사만 사용하고 과장·잘린 후킹 제목 없음', () => {
    const lines = [line({ ko: '이건 정말 몰랐어요!', text: "I really didn't know!" }), line({ id: 'l2', ko: '65 평균 사회적', text: '65 average social' })];
    const m = templateMetadata({ mode: 'funny', language: 'en', lines, usedLineIds: new Set(['l1', 'l2']), sources: [{ name: 'a.mp4', rights: { origin: 'upload', url: 'https://example.org/v', author: 'Someone', license: 'CC BY 4.0', status: 'verified', note: '' } }], duration: 30, speakers: 1 });
    expect(m.shortsTitles).toHaveLength(5); expect(m.hookTitles).toHaveLength(5);
    expect(m.hashtags.length).toBe(15); expect(m.searchTags.length).toBe(20); expect(m.pinnedComments).toHaveLength(3);
    expect(m.hookTitles[0]).toBe('이건 정말 몰랐어요!');
    expect(m.hookTitles.every((h) => !h.includes('…'))).toBe(true);
    expect(JSON.stringify(m)).not.toMatch(/조회수 보장|100만/);
    expect(m.description).toContain('https://example.org/v');
  });
  it('ISO 8601 길이', () => { expect(isoDuration('PT1M5S')).toBe(65); expect(isoDuration('PT45S')).toBe(45); });
});

describe('whisper 환각 제거', () => {
  it('같은 패턴이 반복되는 인식 결과는 버림 (압축률 기준)', async () => {
    const { parseWhisperJson } = await import('../lib/engine/transcribe.ts');
    const r = parseWhisperJson({ result: { language: 'en' }, transcription: [
      { offsets: { from: 0, to: 3000 }, text: ' I really did not expect that to happen today.', tokens: [{ text: ' I', offsets: { from: 0, to: 200 }, p: 0.9 }] },
      { offsets: { from: 3000, to: 30000 }, text: ' 1/2" x 5" x 5" x 5" x 5" x 5" x 5" x 5" x 5" x 5" x 5"', tokens: [{ text: ' 1', offsets: { from: 3000, to: 3200 }, p: 0.9 }] },
    ] }, null);
    expect(r.segments.map((s) => s.text)).toEqual(['I really did not expect that to happen today.']);
    expect(r.dropped[0].reason).toContain('반복');
  });
});

describe('문장 단위 번역 나누기', () => {
  it('원문 길이 비율대로, 단어를 자르지 않고, 빈 조각 없이', async () => {
    const { distribute } = await import('../lib/engine/translate.ts');
    const p = distribute('그들은 충돌이 어느 정도 규모인지 지구가 어떤 영향을 받는지 지금도 조사하고 있습니다.', [20, 25, 7]);
    expect(p).toHaveLength(3);
    expect(p.every((x) => x.length > 0)).toBe(true);
    expect(p.join(' ')).toBe('그들은 충돌이 어느 정도 규모인지 지구가 어떤 영향을 받는지 지금도 조사하고 있습니다.');
  });
});

describe('내레이션 여러 개', () => {
  it('대사 없는 영상에서는 겹치지 않게 여러 개 배치', () => {
    const r = placeNarration([{ text: 'a', file: null, duration: 2 }, { text: 'b', file: null, duration: 2 }], [clip({ out: 30 })], []);
    expect(r.placed).toHaveLength(2);
    const [x, y] = r.placed.sort((p, q) => p.t - q.t);
    expect(x.t + x.duration).toBeLessThanOrEqual(y.t);
  });
});
