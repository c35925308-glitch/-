// 편집 기능: 사용자 구성 적용(검사·정리), 편집 입력 파일 작성, 결과 폴더에서 다시 읽기
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyEditPlan, toEditPlan, buildTimeline } from '../src/shorts/story';
import { loadEdit, writeEditInputs } from '../src/studio/edit';
import { parseSrt, toSrt } from '../src/shorts/text';
import type { Analysis } from '../src/shorts/types';

function an(): Analysis {
  const segments = Array.from({ length: 20 }, (_v, i) => ({ start: i * 6 + 1, end: i * 6 + 3, text: `대사 ${i + 1}번입니다.` }));
  return { duration: 120, width: 1920, height: 1080, fps: 30, hasAudio: true, scenes: [30, 60, 90], loudness: Array(240).fill(-25), silences: [], segments, dialogueSource: 't' };
}

describe('편집 구성 적용', () => {
  it('사용자 순서·구성을 그대로 쓰고, 구성이 없으면 자동 배정', () => {
    const r = applyEditPlan(an(), { hook: { start: 61, end: 63.5 }, scenes: [{ start: 90, end: 100, section: 'climax' }, { start: 10, end: 20 }, { start: 40, end: 50, section: 'ending' }] });
    expect(r.picked.map((b) => b.start)).toEqual([90, 10, 40]); // 순서 바꾸기 유지
    expect(r.sections[0]).toBe('climax');
    expect(r.sections[2]).toBe('ending');
    expect(r.sections[1]).toBeTruthy();
    expect(r.hook.text).toBe('대사 11번입니다.');
    expect(r.picked[1].text).toContain('대사 3번입니다.');
  });
  it('원본 밖은 잘라내고 알림, 너무 짧거나 빈 구성은 거부', () => {
    const r = applyEditPlan(an(), { hook: { start: 1, end: 3 }, scenes: [{ start: 115, end: 130 }] });
    expect(r.picked[0].end).toBe(120);
    expect(r.notes.join()).toMatch(/잘라냈/);
    expect(() => applyEditPlan(an(), { hook: { start: 1, end: 3 }, scenes: [] })).toThrow(/하나 이상/);
    expect(() => applyEditPlan(an(), { hook: { start: 1, end: 1.1 }, scenes: [{ start: 5, end: 9 }] })).toThrow(/후킹/);
    expect(() => applyEditPlan(an(), { hook: { start: 1, end: 3 }, scenes: [{ start: 9, end: 5 }] })).toThrow(/장면 1/);
  });
  it('편집 구성으로 만든 타임라인: 후킹 다음에 사용자 순서대로', () => {
    const a = an();
    const r = applyEditPlan(a, { hook: { start: 61, end: 63.5 }, scenes: [{ start: 90, end: 100 }, { start: 10, end: 20 }] });
    const tl = buildTimeline({ analysis: a, hook: r.hook, picked: r.picked, sections: r.sections, narration: {}, hookText: '후킹', target: 60 }).timeline;
    expect(tl.items.map((x) => Math.round(x.srcStart))).toEqual([61, 90, 10]);
    const back = toEditPlan(r.hook, r.picked, r.sections);
    expect(back.scenes.map((s) => s.start)).toEqual([90, 10]);
  });
});

describe('편집 입력 파일', () => {
  it('화면 값 검사 → 엔진 입력 파일, 다시 읽기', () => {
    const out = mkdtempSync(join(tmpdir(), 'edit-'));
    const args = writeEditInputs(join(out, 'in'), {
      plan: { hook: { start: 1, end: 3 }, scenes: [{ start: 10, end: 20, section: 'climax' }, { start: 30, end: 40, section: 'bogus' as never }] },
      hookText: '  새 후킹 문구 ', narration: { setup: '시작합니다', climax: '' }, duration: 45,
      segments: [{ start: 12, end: 11, text: '거꾸로' }, { start: 13, end: 14, text: '안되요' }, { start: 5, end: 6, text: '먼저' }],
    }, 120);
    expect(args.duration).toBe('45');
    const plan = JSON.parse(readFileSync(args.plan, 'utf8'));
    expect(plan.scenes[1].section).toBeUndefined(); // 잘못된 구성 이름은 자동으로
    const segs = parseSrt(readFileSync(args['dialogue-srt'], 'utf8'));
    expect(segs.map((s) => s.text)).toEqual(['먼저', '안돼요']); // 정렬, 잘못된 시간 제외, 맞춤법
    const script = JSON.parse(readFileSync(args.script, 'utf8'));
    expect(script.narration.climax).toBe('');
    expect(() => writeEditInputs(join(out, 'x'), { plan: { hook: { start: 1, end: 3 }, scenes: [] }, hookText: '', narration: {}, segments: [], duration: 5 }, 120)).toThrow(/15~180/);
    // 결과 폴더 형식으로 다시 읽기
    writeFileSync(join(out, 'edit_plan.json'), readFileSync(args.plan));
    writeFileSync(join(out, 'narration_script.json'), JSON.stringify({ hookText: 'A', narration: { setup: 'B' } }));
    writeFileSync(join(out, 'hook_texts.txt'), '1. 첫째\n2. 둘째\n');
    writeFileSync(join(out, 'transcript.srt'), toSrt([{ start: 1, end: 2, text: '가' }]));
    const d = loadEdit(out, 60);
    expect(d.hookCandidates).toEqual(['첫째', '둘째']);
    expect(d.plan.scenes.length).toBe(2);
    expect(d.segments[0].text).toBe('가');
    expect(() => loadEdit(join(out, 'in', 'nope'), 60)).toThrow(/편집 정보/);
  });
});
