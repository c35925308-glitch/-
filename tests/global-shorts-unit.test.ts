// ASTRA GLOBAL SHORTS AI — 순수 로직 단위 테스트 (외부 도구 없이)
import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { groupUtterances, isHallucination, parseWhisperWords, wordOverlap } from '../src/global-shorts/transcribe';
import { checkKorean, tidyKo } from '../src/global-shorts/translate';
import { placeBubble, placeSubtitle, safeArea, textWidth, wrapText } from '../src/global-shorts/bubbles';
import { bubblePath, buildAss, buildSrt, assTime } from '../src/global-shorts/ass';
import { adaptiveZoom, cropFor, decideStyle, autoTargetDuration } from '../src/global-shorts/planner';
import { piecewiseExpr, filterEscapePath } from '../src/global-shorts/render';
import { fitList, factCheck } from '../src/global-shorts/metadata';
import { parseYoutubeFeed, rankVideos } from '../src/global-shorts/discover';
import { ProjectStore } from '../src/global-shorts/project';
import { sanitizeSettings } from '../src/global-shorts/server';
import { assignSpeakers } from '../src/global-shorts/speaker';
import { decodeYunet, faceRoi, iou, overlapArea } from '../src/global-shorts/vision';
import { audioStatFromWav } from '../src/global-shorts/media';
import type { BubbleCue, Track, Utterance, Word } from '../src/global-shorts/types';

const w = (text: string, start: number, end: number, p = 0.9): Word => ({ text, start, end, p });

describe('실제 대사 인식 후처리', () => {
  it('whisper가 조용한 구간에서 만든 반복·기호·상투 문장을 걸러낸다', () => {
    expect(isHallucination('ლლლლლლლლლლლლ')).toBe(true);
    expect(isHallucination('ᴀ ᴀ ᴀ ᴀ ᴀ ᴀ ᴀ')).toBe(true);
    expect(isHallucination('Thank you for watching!')).toBe(true);
    expect(isHallucination('시청해주셔서 감사합니다')).toBe(true);
    expect(isHallucination('Give me some examples, because I don\'t know.')).toBe(false);
  });

  it('단어를 문장 단위로 묶고, 주석은 자막에서 빼되 단서로 남긴다', () => {
    const words = [w('So', 1, 1.2), w('I', 1.25, 1.3), w('went', 1.35, 1.6), w('there.', 1.6, 2.0), w('[laughs]', 2.1, 2.5), w('And', 3.5, 3.7), w('she', 3.75, 3.9), w('said', 3.95, 4.2), w('no!', 4.2, 4.6)];
    const { utterances } = groupUtterances(words, 'en', 0, null);
    expect(utterances.map((u) => u.text)).toEqual(['So I went there.', 'And she said no!']);
    expect(utterances[0].cues).toEqual(['laughs']);
    expect(utterances[1].start).toBe(3.5);
    // 짧은 별도 문장은 앞 문장에 붙이지 않는다
    const r2 = groupUtterances([w('I', 1, 1.2), w('told', 1.2, 1.5), w('her.', 1.5, 1.9), w('No', 2.0, 2.2), w('way!', 2.2, 2.5)], 'en', 0, null);
    expect(r2.utterances.map((u) => u.text)).toEqual(['I told her.', 'No way!']);
  });

  it('소리가 없는 곳의 대사, 확신이 낮은 대사는 만들어 낸 것으로 보고 버린다', () => {
    const db = new Array(200).fill(-60);
    for (let i = 20; i < 60; i++) db[i] = -20; // 1~3초에만 실제 소리
    const audio = { hop: 0.05, db };
    const words = [w('Hello', 1.0, 1.4), w('there.', 1.4, 2.0), w('Unsure', 2.2, 2.6, 0.1), w('thing.', 2.6, 2.9, 0.1), w('Phantom', 6, 6.5), w('words.', 6.5, 7)];
    const { utterances, dropped } = groupUtterances(words, 'en', 0, audio);
    expect(utterances.map((u) => u.text)).toEqual(['Hello there.']);
    expect(dropped.map((d) => d.reason.split(' ')[0]).sort()).toEqual(['low-confidence', 'no-audio-energy']);
  });

  it('whisper-cli -ojf 결과(-ml 1 -sow)를 단어로 읽는다', () => {
    const r = parseWhisperWords({ result: { language: 'en' }, transcription: [
      { offsets: { from: 54950, to: 55050 }, text: '', tokens: [{ text: '[_BEG_]', p: 0.99 }] },
      { offsets: { from: 54950, to: 55280 }, text: ' examples', tokens: [{ text: ' examples', p: 0.6 }] },
    ] }, true);
    expect(r.lang).toBe('en');
    expect(r.words).toEqual([{ text: 'examples', start: 54.95, end: 55.28, p: 0.6, segStart: true }]);
  });

  it('다시 인식한 대사와 원래 대사의 단어 겹침', () => {
    expect(wordOverlap('I don\'t really know what you\'re talking about', 'I don\'t really know what you\'re talking about.')).toBe(1);
    expect(wordOverlap('completely different words', 'nothing alike here')).toBe(0);
  });
});

describe('번역 검사', () => {
  it('한자 섞임, 한글 없음, 지나친 덧붙임을 잡아낸다', () => {
    expect(checkKorean('Oh my god, that is hilarious!', '아 오mg, 이건 참 재逗逗逗哄呢')).toMatch(/다른 나라/);
    expect(checkKorean('Hello', 'Hello')).toMatch(/한글/);
    expect(checkKorean('Yes, I agree.', '네, 그렇습니다. 그리고 저는 어제 시장에 가서 사과를 샀고 아주 맛있었어요.')).toMatch(/김/);
    expect(checkKorean('Oh my god, that is hilarious!', '와, 정말 웃기네요!')).toBeNull();
    expect(checkKorean('I mean that is all you though, dude', '아, 그게 다냐, dude')).toMatch(/dude/);
    expect(checkKorean('Ask Adam about it', '아담한테 물어봐, Adam 말이야')).toBeNull();
    expect(tidyKo('"와, 정말 웃기네요."')).toBe('와, 정말 웃기네요');
  });
});

describe('말풍선 배치', () => {
  const W = 1080; const H = 1920;
  it('한국어 줄바꿈: 두 줄 이내, 최대 폭 이하', () => {
    const lines = wrapText('제가 무슨 말씀하시는지 잘 모르겠어요', 60, W * 0.62)!;
    expect(lines.length).toBe(2);
    for (const l of lines) expect(textWidth(l, 60)).toBeLessThanOrEqual(W * 0.62);
  });

  it('말풍선은 화자와 다른 인물의 얼굴을 가리지 않고, 화면 안전 영역 안에 놓인다', () => {
    const speaker = { x: 380, y: 500, w: 260, h: 320 };
    const other = { x: 700, y: 420, w: 240, h: 300 };
    const mouth = { x: 510, y: 760 };
    const { box } = placeBubble({ w: 520, h: 180 }, speaker, mouth, [speaker, other], { W, H, prev: null });
    expect(overlapArea(box, speaker)).toBe(0);
    expect(overlapArea(box, other)).toBe(0);
    const sa = safeArea(W, H).rect;
    expect(box.x).toBeGreaterThanOrEqual(sa.x); expect(box.y).toBeGreaterThanOrEqual(sa.y);
    expect(box.x + box.w).toBeLessThanOrEqual(sa.x + sa.w); expect(box.y + box.h).toBeLessThanOrEqual(sa.y + sa.h);
  });

  it('얼굴이 화면 위쪽 끝에 있으면 옆이나 아래로 피한다', () => {
    const speaker = { x: 400, y: 120, w: 300, h: 360 };
    const { box } = placeBubble({ w: 500, h: 170 }, speaker, { x: 550, y: 420 }, [speaker], { W, H, prev: null });
    expect(overlapArea(box, speaker)).toBe(0);
  });

  it('일반 자막은 얼굴과 겹치지 않는 아래쪽 자리', () => {
    const face = { x: 300, y: 1250, w: 400, h: 400 };
    const r = placeSubtitle({ w: 800, h: 160 }, [face], W, H);
    expect(overlapArea(r, face)).toBe(0);
  });

  it('말풍선 도형: 둥근 모서리 + 화자 방향 꼬리(꼬리 끝이 윤곽선에 포함)', () => {
    const path = bubblePath({ start: 0, end: 1, box: { x: 100, y: 100, w: 400, h: 150 }, tail: { side: 'bottom', at: 300, tip: { x: 320, y: 300 } }, mouth: { x: 330, y: 340 }, faces: [] }, 30);
    expect(path.startsWith('m 130 100')).toBe(true);
    expect(path).toContain('l 320 300');
    expect((path.match(/ b /g) ?? []).length + (path.startsWith('b') ? 1 : 0)).toBe(4);
  });

  it('ASS: 투명 배경(기본), 흰 테두리, 흰 글씨 + 검은 외곽선, 후킹 제목', () => {
    const cue: BubbleCue = { utteranceId: 'a', start: 1, end: 2.5, text: '안녕', lines: ['안녕'], kind: 'bubble', speakerTrack: 1, fontSize: 60, frames: [{ start: 1, end: 2.5, box: { x: 10, y: 10, w: 200, h: 100 }, tail: null, mouth: null, faces: [] }] };
    const ass = buildAss([cue], { width: 1080, height: 1920, fontName: 'NanumGothic', bubbleOpacity: 0, hookTitle: '이 말 듣고 멈췄다', hookDuration: 2.5 });
    expect(ass).toContain('\\1a&HFF&'); // 배경 완전 투명
    expect(ass).toContain('\\3c&HFFFFFF&'); // 흰 테두리
    expect(ass).toMatch(/Style: Text,NanumGothic,60,&H00FFFFFF,&H00FFFFFF,&H00000000/); // 흰 글씨, 검은 외곽선
    expect(ass).toContain('Dialogue: 2,0:00:01.00,0:00:02.50,Text');
    expect(ass).toContain('이 말 듣고 멈췄다');
    expect(buildAss([cue], { width: 1080, height: 1920, fontName: 'N', bubbleOpacity: 0.5 })).toContain('\\1a&H80&');
    expect(assTime(3725.456)).toBe('1:02:05.46');
    expect(buildSrt([cue])).toBe('1\n00:00:01,000 --> 00:00:02,500\n안녕\n');
  });
});

describe('편집 스타일과 화면', () => {
  it('분위기별로 다른 편집: 감동은 원래 속도, 대화는 말이 느리면 최대 1.2배', () => {
    expect(decideStyle('touching', 1.5, 'auto').speed).toBe(1);
    expect(decideStyle('touching', 1.5, 'auto').fadeInOut).toBe(true);
    expect(decideStyle('informative', 1.5, 'auto').speed).toBe(1.2);
    expect(decideStyle('funny', 3.2, 'auto').speed).toBe(1);
    expect(decideStyle('funny', 2.0, 'auto').accent).toBe('punch-zoom');
    expect(decideStyle('calm', 1, 1.5).speed).toBe(1.2); // 사용자 값도 1.0~1.2로 제한
    for (const m of ['funny', 'touching', 'twist', 'informative', 'calm'] as const) { const s = decideStyle(m, 2, 'auto'); expect(s.speed).toBeGreaterThanOrEqual(1); expect(s.speed).toBeLessThanOrEqual(1.2); }
  });

  it('자동 길이는 15~90초', () => {
    expect(autoTargetDuration('funny', 200)).toBe(30);
    expect(autoTargetDuration('touching', 10)).toBe(15);
    expect(autoTargetDuration('informative', 500)).toBeLessThanOrEqual(90);
  });

  it('가로 영상을 인물 중심 9:16으로 자른다 (원본 밖으로 나가지 않음)', () => {
    const c = cropFor(1920, 1080, 9 / 16, 1, { x: 1700, y: 200, w: 150, h: 150 });
    expect(c.h).toBe(1080); expect(Math.round(c.w)).toBe(608);
    expect(c.x + c.w).toBeLessThanOrEqual(1920);
    expect(c.x).toBeGreaterThan(1200);
    expect(adaptiveZoom(1080, 1920, 9 / 16, 1920 * 0.04)).toBe(1.6);
    expect(adaptiveZoom(1080, 1920, 9 / 16, 1920 * 0.09)).toBeCloseTo(1.44, 2);
    expect(adaptiveZoom(1080, 1920, 9 / 16, 1920 * 0.2)).toBe(1);
  });

  it('FFmpeg 자르기 위치 식과 경로 이스케이프', () => {
    expect(piecewiseExpr([{ t: 0, v: 10 }])).toBe('10');
    const e = piecewiseExpr([{ t: 0, v: 0 }, { t: 1, v: 100 }]);
    expect(e).toContain('if(lt(t\\,1)\\,0+(100)*(t-0)/1\\,100)');
    expect(filterEscapePath("C:\\a b\\it's.ass")).toBe("C\\:/a b/it\\'s.ass");
  });
});

describe('화자 판단', () => {
  const track = (id: number, lipFn: (t: number) => number, from = 0, to = 20): Track => ({ id, points: Array.from({ length: (to - from) * 10 }, (_, i) => ({ t: from + i / 10, box: { x: id * 300, y: 300, w: 200, h: 240, score: 0.9, kps: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, lip: lipFn(from + i / 10), eye: 0.05 })) });
  const utt = (id: string, start: number, end: number): Utterance => ({ id, source: 0, start, end, text: 'x y z', words: [], lang: 'en', cues: [] });

  it('입이 평소보다 많이 움직이는 사람을 화자로 고르고, 애매하면 고르지 않는다', () => {
    const a = track(1, (t) => (t >= 2 && t <= 5 ? 0.12 : 0.04));
    const b = track(2, (t) => (t >= 8 && t <= 11 ? 0.12 : 0.04));
    const us = [utt('u1', 2, 5), utt('u2', 8, 11), utt('u3', 14, 16)];
    assignSpeakers(us, [a, b]);
    expect(us[0].speaker?.trackId).toBe(1);
    expect(us[1].speaker?.trackId).toBe(2);
    expect(us[2].speaker?.trackId).toBeNull(); // 아무도 입을 움직이지 않음 → 화면 밖 화자
  });

  it('말하는 동안 얼굴이 안 보이면 일반 자막', () => {
    const a = track(1, () => 0.05, 0, 3);
    const us = [utt('u1', 10, 12)];
    assignSpeakers(us, [a]);
    expect(us[0].speaker?.method).toBe('none');
  });
});

describe('얼굴 검출 해석', () => {
  it('YuNet 출력에서 점수 높은 얼굴만 남기고 겹치는 것은 하나로', () => {
    const S = 32; // 8간격 4×4 칸
    const mk = (n: number, d: number) => ({ data: new Float32Array(n * d) });
    const out: Record<string, { data: Float32Array }> = {};
    for (const s of [8, 16, 32]) { const n = (S / s) ** 2; out['cls_' + s] = mk(n, 1); out['obj_' + s] = mk(n, 1); out['bbox_' + s] = mk(n, 4); out['kps_' + s] = mk(n, 10); }
    out.cls_8.data[5] = 0.9; out.obj_8.data[5] = 0.9; // r=1,c=1
    out.cls_8.data[6] = 0.8; out.obj_8.data[6] = 0.8; // 바로 옆 (겹침)
    out.bbox_8.data.set([0.5, 0.5, Math.log(2), Math.log(2)], 5 * 4);
    out.bbox_8.data.set([0.5, 0.5, Math.log(2), Math.log(2)], 6 * 4);
    const faces = decodeYunet(out, S, 0.6, 0.3);
    expect(faces.length).toBe(1);
    expect(faces[0].score).toBeCloseTo(0.9);
    expect(faces[0].x).toBeCloseTo(12 - 8); expect(faces[0].w).toBeCloseTo(16);
    expect(iou(faces[0], faces[0])).toBeCloseTo(1);
  });

  it('전신 촬영에서 얼굴 영역만 크게 보기', () => {
    const boxes = Array.from({ length: 10 }, (_, i) => ({ x: 450 + i, y: 300, w: 100, h: 130 }));
    const r = faceRoi(boxes, 1080, 1920)!;
    expect(r.w * r.h).toBeLessThan(1080 * 1920 * 0.6);
    expect(r.x).toBeLessThanOrEqual(450); expect(r.x + r.w).toBeGreaterThanOrEqual(560);
    expect(faceRoi([{ x: 0, y: 0, w: 1000, h: 1800 }, { x: 0, y: 0, w: 1000, h: 1800 }, { x: 0, y: 0, w: 1000, h: 1800 }], 1080, 1920)).toBeNull();
  });
});

describe('음량 분석', () => {
  it('WAV에서 50ms 단위 음량', () => {
    const dir = mkdtempSync(join(tmpdir(), 'shorts-wav-'));
    const n = 16000; const data = Buffer.alloc(n * 2);
    for (let i = 8000; i < n; i++) data.writeInt16LE(Math.round(Math.sin(i / 5) * 16000), i * 2);
    const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
    writeFileSync(join(dir, 'a.wav'), Buffer.concat([h, data]));
    const a = audioStatFromWav(join(dir, 'a.wav'));
    expect(a.db.length).toBe(20);
    expect(a.db[2]).toBeLessThan(-90); expect(a.db[15]).toBeGreaterThan(-10);
  });
});

describe('업로드 자료', () => {
  it('개수를 정확히 맞추고, 영상에 없는 숫자가 든 제목은 버린다', () => {
    expect(fitList(['a', 'a', 'b'], 5, ['c', 'd', 'e', 'f'])).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(factCheck('10억 받은 사연', '그는 상을 받았다')).toBe(false);
    expect(factCheck('3년 만의 재회', 'after 3 years 3년 만에')).toBe(true);
  });
});

describe('해외 영상 발굴', () => {
  it('유튜브 채널 RSS를 읽어 하루 평균 조회수 순으로', () => {
    const xml = `<feed><title>Chan</title><entry><yt:videoId>aaaaaaaaaaa</yt:videoId><title>Old &amp; big</title><author><name>Chan</name></author><published>2026-11-01T00:00:00+00:00</published><media:group><media:description>d</media:description><media:community><media:statistics views="3000"/></media:community></media:group></entry>
    <entry><yt:videoId>bbbbbbbbbbb</yt:videoId><title>New</title><published>2026-11-30T00:00:00+00:00</published><media:statistics views="1000"/></entry></feed>`;
    const v = rankVideos(parseYoutubeFeed(xml), Date.parse('2026-12-01T00:00:00Z'));
    expect(v.map((x) => x.id)).toEqual(['bbbbbbbbbbb', 'aaaaaaaaaaa']);
    expect(v[1].title).toBe('Old & big');
    expect(v[0].url).toBe('https://www.youtube.com/watch?v=bbbbbbbbbbb');
  });
});

describe('프로젝트 관리', () => {
  it('프로젝트 만들기, 영상 추가·순서·삭제, 경로 조작 막기', () => {
    const root = mkdtempSync(join(tmpdir(), 'shorts-proj-'));
    const st = new ProjectStore(root);
    const p = st.create('테스트');
    expect(st.list().map((x) => x.id)).toEqual([p.id]);
    expect(() => st.inputPath(p.id, 'evil.exe')).toThrow();
    for (const name of ['a.mp4', 'b.mov']) { const { file, path } = st.inputPath(p.id, name); writeFileSync(path, 'x'); st.addInput(p.id, file, name); }
    expect(st.get(p.id)!.inputs.map((i) => i.originalName)).toEqual(['a.mp4', 'b.mov']);
    st.reorder(p.id, ['input_02.mov', 'input_01.mp4']);
    expect(st.get(p.id)!.inputs.map((i) => i.originalName)).toEqual(['b.mov', 'a.mp4']);
    expect(() => st.dir('../etc')).toThrow();
    expect(st.outputFile(p.id, '../project.json')).toBeNull();
    st.remove(p.id);
    expect(st.list()).toEqual([]);
  });

  it('설정 값 검사: 길이 15~90, 속도 1.0~1.2, 9:16 1080×1920 30fps 고정, 내레이션 없음', () => {
    const s = sanitizeSettings({ length: 300, speed: 2, width: 640, fps: 60, narration: true, bubbleOpacity: 5 });
    expect(s.length).toBe(90); expect(s.speed).toBe(1.2); expect(s.width).toBe(1080); expect(s.height).toBe(1920); expect(s.fps).toBe(30); expect(s.narration).toBe(false); expect(s.bubbleOpacity).toBe(0.8);
    expect(sanitizeSettings({ length: 'auto' }).length).toBe('auto');
    expect(sanitizeSettings({ length: 5 }).length).toBe(15);
  });
});

import { alignCue } from '../src/global-shorts/verify';
describe('검수: 다시 들은 대사와 자막 맞추기', () => {
  const words = [w('Cinnamon', 10, 10.5), w('honey,', 10.5, 10.9), w('right?', 11, 11.3)];
  it('앞 문장에 같은 단어가 있어도 단어 순서 전체로 맞춘다', () => {
    // 자막은 2.0초에 시작, 실제로는 0.2초 늦게 들림. 바로 앞 문장(1.2초)에도 "honey"가 있음
    const heard = [w('that', 1.0, 1.2), w('honey', 1.2, 1.5), w('cinnamon', 2.2, 2.7), w('honey', 2.7, 3.1), w('right', 3.2, 3.5)];
    const r = alignCue(words, 10, 2.0, 1, heard);
    expect(r.recall).toBe(1);
    expect(r.offset).toBeCloseTo(0.2, 5);
  });
  it('속도를 바꾼 영상에서도 단어별 기대 시각을 계산', () => {
    const heard = [w('cinnamon', 5.0, 5.4), w('honey', 5.42, 5.8), w('right', 5.91, 6.2)];
    const r = alignCue(words, 10, 5.0, 1.1, heard);
    expect(Math.abs(r.offset!)).toBeLessThan(0.02);
  });
  it('들리지 않으면 일치 0', () => {
    expect(alignCue(words, 10, 2, 1, [w('something', 2, 2.5), w('else', 2.5, 3)]).recall).toBe(0);
  });
});

import { clean } from '../src/global-shorts/metadata';
describe('업로드 자료 다듬기', () => {
  it('모델이 붙인 머리말·번호·따옴표 제거', () => {
    expect(clean("추천 제목: '설탕과 크림 치즈로 만든 마법 주문' - 카페의 순간!")).toBe('설탕과 크림 치즈로 만든 마법 주문 - 카페의 순간!');
    expect(clean('1. 섬세한 커피 주문')).toBe('섬세한 커피 주문');
    expect(clean('"그 말 한마디"')).toBe('그 말 한마디');
  });
});

import { splitBySpeaker } from '../src/global-shorts/speaker';
describe('빠른 대화: 문장 안에서 화자가 바뀌면 나누기', () => {
  const mkTrack = (id: number, talk: (t: number) => boolean): Track => ({ id, points: Array.from({ length: 200 }, (_, i) => ({ t: i / 10, box: { x: id * 400, y: 300, w: 200, h: 240, score: 0.9, kps: new Array(10).fill(0) }, lip: talk(i / 10) ? 0.15 : 0.04, eye: 0.05 })) });
  it('입 움직임이 왼쪽→오른쪽 사람으로 넘어가는 지점에서 나눈다', () => {
    const words = ['that', 'is', 'all', 'you', 'dude', 'give', 'me', 'some', 'examples', 'please'].map((x, i) => w(x, 2 + i * 0.4, 2 + i * 0.4 + 0.3));
    const u: Utterance = { id: 's0u0', source: 0, start: 2, end: 5.9, text: words.map((x) => x.text).join(' '), words, lang: 'en', cues: [] };
    const tracks = [mkTrack(1, (t) => t >= 2 && t < 4), mkTrack(2, (t) => t >= 4 && t < 6)];
    const r = splitBySpeaker([u], tracks);
    expect(r.map((x) => x.text)).toEqual(['that is all you dude', 'give me some examples please']);
    expect(r[1].start).toBe(4);
  });
  it('짧은 쉼 뒤 대문자 새 문장 (문장부호 없음)', () => {
    const ws = [w('all', 0, 0.3), w('you', 0.35, 0.6), w('though', 0.65, 0.9), w('dude', 0.95, 1.2), w('Give', 1.5, 1.7), w('me', 1.75, 1.9), w('some', 1.95, 2.2)];
    expect(groupUtterances(ws, 'en', 0, null).utterances.map((x) => x.text)).toEqual(['all you though dude', 'Give me some']);
  });
});

import { markSentenceStarts } from '../src/global-shorts/transcribe';
describe('두 번 인식: 단어 시각 + 문장 경계', () => {
  it('문장 단위 결과의 문장 시작을 단어 단위 결과에 옮긴다 (시각은 단어 단위 그대로)', () => {
    const words = ['all', 'you', 'dude', 'Give', 'me', 'some'].map((x, i) => w(x, i * 0.3, i * 0.3 + 0.25));
    const sent = [{ ...w('all', 0, 0.1), segStart: true }, w('you', 0.1, 0.2), w('dude,', 0.2, 0.3), { ...w('Give', 1.5, 1.6), segStart: true }, w('me', 1.6, 1.7), w('some', 1.7, 1.8)];
    markSentenceStarts(words, sent);
    expect(words.map((x) => !!x.segStart)).toEqual([true, false, false, true, false, false]);
    expect(groupUtterances(words, 'en', 0, null).utterances.map((x) => x.text)).toEqual(['all you dude', 'Give me some']);
    expect(words[3].start).toBeCloseTo(0.9);
  });
});

import { speechOnset } from '../src/global-shorts/verify';
describe('검수: 완성 영상 소리로 자막 시각 확인', () => {
  it('조용하다가 말이 시작되는 시각과 자막 시작의 차이', () => {
    const db = new Array(100).fill(-60);
    for (let i = 30; i < 70; i++) db[i] = -20; // 1.5~3.5초 말소리
    const a = { hop: 0.05, db };
    const r = speechOnset(a, 1.0, 3.5);
    expect(r.silentBefore).toBe(true);
    expect(r.offset).toBeCloseTo(0.5, 5);
    expect(speechOnset(a, 1.5, 3.5).offset).toBeCloseTo(0, 5);
    expect(speechOnset(a, 4.0, 4.8).voiced).toBe(0);
  });
  it('소문자로 이어지는 짧은 조각은 앞 문장에 붙인다 (따로 번역하면 뜻이 바뀜)', () => {
    const ws = [w('Dude,', 0, 0.2), w('I', 0.25, 0.3), w('see', 0.35, 0.5), w('it', 0.55, 0.6), w('all', 0.65, 0.8), { ...w('the', 0.82, 0.9), segStart: true }, w('time', 0.95, 1.2)];
    expect(groupUtterances(ws, 'en', 0, null).utterances.map((x) => x.text)).toEqual(['Dude, I see it all the time']);
  });
});

import { faceGroups } from '../src/global-shorts/vision';
describe('넓은 화면의 여러 인물', () => {
  it('멀리 떨어진 얼굴들을 사람별로 묶는다', () => {
    const left = Array.from({ length: 20 }, (_, i) => ({ x: 300 + (i % 3), y: 200, w: 36, h: 44 }));
    const right = Array.from({ length: 20 }, (_, i) => ({ x: 1400 + (i % 3), y: 210, w: 36, h: 44 }));
    const g = faceGroups([...left, ...right], 1920);
    expect(g.length).toBe(2);
    expect(g[0].every((b) => b.x < 1000)).toBe(true);
    expect(faceGroups(left, 1920).length).toBe(1);
  });
});

import { buildYoutubePackage } from '../src/global-shorts/metadata';
describe('설명글 출처', () => {
  it('AI가 지어낸 출처 문장과 내부 인물 표시를 지우고 사용자가 적은 출처를 넣는다', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ message: { content: JSON.stringify({ description: 'P1이 자신의 경험을 이야기합니다. 출처: 직접 제작된 콘텐츠입니다.', titles: [], hook_titles: [], hashtags: [], tags: [], pinned_comments: [], thumbnail_texts: [] }) } }))) as typeof fetch;
    try {
      const content = { summary: '요약', mood: 'calm', moodScores: {}, people: [], moments: [], atmosphere: '', keywords: ['대화'], method: 'ollama' } as never;
      const plan = { clips: [], duration: 30, hookTitle: '', style: {} } as never;
      const y = await buildYoutubePackage({ model: 'x', url: 'http://x' }, content, plan, [], { sourceNote: '채널 A (CC BY 4.0)' });
      expect(y.description).not.toMatch(/직접 제작|P1/);
      expect(y.description).toContain('출처: 채널 A (CC BY 4.0)');
      expect(y.titles.length).toBe(5); expect(y.hashtags.length).toBe(15); expect(y.tags.length).toBe(20); expect(y.pinnedComments.length).toBe(3);
    } finally { globalThis.fetch = realFetch; }
  });
});
