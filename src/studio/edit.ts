// 편집 화면: 완성된 결과의 구성(장면·후킹·내레이션·대사 자막)을 읽고, 고친 내용을 새 버전 제작 입력으로 쓴다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSrt, toSrt, fixKorean } from '../shorts/text';
import type { Segment, SectionId } from '../shorts/types';
import type { EditPlan } from '../shorts/story';

export const EDIT_SECTIONS: SectionId[] = ['setup', 'conflict', 'rising', 'climax', 'ending'];

export interface EditData {
  plan: EditPlan & { texts?: string[] };
  hookText: string;
  hookCandidates: string[];
  narration: Partial<Record<SectionId, string>>;
  segments: Segment[];
  duration: number;
}

export interface EditInput {
  plan: EditPlan;
  hookText: string;
  narration: Partial<Record<SectionId, string>>;
  segments: Segment[];
  duration: number;
}

const readJson = <T>(f: string): T | null => { try { return JSON.parse(readFileSync(f, 'utf8')) as T; } catch { return null; } };

export function loadEdit(outDir: string, duration: number): EditData {
  const plan = readJson<EditPlan & { texts?: string[] }>(join(outDir, 'edit_plan.json'));
  if (!plan) throw new Error('이 결과에는 편집 정보(edit_plan.json)가 없습니다. 이 버전에서 새로 제작한 결과만 편집할 수 있습니다.');
  const script = readJson<{ hookText?: string; narration?: Partial<Record<SectionId, string>> }>(join(outDir, 'narration_script.json')) ?? {};
  const hookFile = join(outDir, 'hook_texts.txt');
  const hookCandidates = existsSync(hookFile) ? readFileSync(hookFile, 'utf8').split('\n').map((l) => l.replace(/^\d+\.\s*/, '').trim()).filter(Boolean) : [];
  const srt = join(outDir, 'transcript.srt');
  return {
    plan, hookText: script.hookText ?? '', hookCandidates, narration: script.narration ?? {},
    segments: existsSync(srt) ? parseSrt(readFileSync(srt, 'utf8')) : [], duration,
  };
}

/** 화면에서 온 값 검사 후 제작 입력 파일 작성. 반환: 파이프라인 인자 */
export function writeEditInputs(dir: string, e: EditInput, sourceDuration: number): Record<string, string> {
  if (!e || !e.plan || !Array.isArray(e.plan.scenes)) throw new Error('편집 내용이 올바르지 않습니다');
  const num = (x: unknown, what: string) => { const n = Number(x); if (!Number.isFinite(n)) throw new Error(what + ': 숫자가 아닙니다'); return Math.max(0, Math.min(sourceDuration, n)); };
  const plan: EditPlan = {
    hook: { start: num(e.plan.hook.start, '후킹 시작'), end: num(e.plan.hook.end, '후킹 끝') },
    scenes: e.plan.scenes.map((s, i) => ({ start: num(s.start, `장면 ${i + 1} 시작`), end: num(s.end, `장면 ${i + 1} 끝`), section: EDIT_SECTIONS.includes(s.section as SectionId) ? s.section : undefined })),
  };
  const narration: Partial<Record<SectionId, string>> = {};
  for (const s of EDIT_SECTIONS) narration[s] = String(e.narration?.[s] ?? '').slice(0, 200);
  const segments = (e.segments ?? [])
    .map((s) => ({ start: num(s.start, '자막 시작'), end: num(s.end, '자막 끝'), text: fixKorean(String(s.text ?? '')).text.slice(0, 200) }))
    .filter((s) => s.text && s.end > s.start)
    .sort((a, b) => a.start - b.start);
  const duration = Math.round(Number(e.duration));
  if (!(duration >= 15 && duration <= 180)) throw new Error('완성 길이는 15~180초로 정해 주세요');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'edit_plan.json'), JSON.stringify(plan, null, 2), 'utf8');
  writeFileSync(join(dir, 'narration_script.json'), JSON.stringify({ hookText: String(e.hookText ?? '').slice(0, 60), narration }, null, 2), 'utf8');
  writeFileSync(join(dir, 'transcript.srt'), toSrt(segments), 'utf8');
  return { plan: join(dir, 'edit_plan.json'), script: join(dir, 'narration_script.json'), 'dialogue-srt': join(dir, 'transcript.srt'), duration: String(duration) };
}
