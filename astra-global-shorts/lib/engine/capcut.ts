// CapCut 편집 자료 묶음
// CapCut 프로젝트 파일(draft_content.json)은 공개 규격이 없고 최신 버전은 암호화되어 있어
// 설치된 CapCut 버전과 호환을 검증할 수 없다 → 직접 생성하지 않고 "CapCut 편집 자료 ZIP" 을 만든다.
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ffmpegPath } from './config.ts';
import { mustRun } from './exec.ts';
import { buildAss, type BubbleEvent } from './bubbles.ts';
import { renderAssPng } from './render.ts';
import { writeZip } from './zip.ts';
import type { BubbleStyle, Clip, OutputFormat } from './types.ts';
import { clipStarts } from './geom.ts';

export const CAPCUT_DIRECT_SUPPORTED = false;
export const CAPCUT_NOTE = 'CapCut 프로젝트 직접 생성은 지원하지 않습니다: CapCut 프로젝트 형식(draft_content.json)은 공개 규격이 없고 최신 버전은 암호화되어, 설치된 CapCut 버전과의 호환성을 검증할 수 없습니다. 대신 CapCut 에 바로 넣을 수 있는 편집 자료 ZIP 을 만듭니다.';

export interface CapcutInput {
  workDir: string; outZip: string; fmt: OutputFormat; clips: Clip[]; sources: Record<string, { path: string; name: string }>;
  events: BubbleEvent[]; style: BubbleStyle; fontName: string; files: Record<string, string | null>;
  narration: Array<{ t: number; file: string | null; text: string }>; sfx: Array<{ t: number; file: string | null; kind: string }>; bgm: string | null;
}

const ts = (t: number) => { const m = Math.floor(t / 60); return `${String(m).padStart(2, '0')}:${(t - m * 60).toFixed(2).padStart(5, '0')}`; };

export async function buildCapcutPack(inp: CapcutInput, onProgress?: (p: number, m: string) => void): Promise<{ zip: string; entries: number }> {
  const dir = join(inp.workDir, 'capcut'); mkdirSync(dir, { recursive: true });
  const entries: Array<[string, string]> = [];
  const starts = clipStarts(inp.clips);

  // 1) 원본 하이라이트 클립 (크롭 없이 원본 화면 그대로, 편집 순서대로 번호)
  for (let i = 0; i < inp.clips.length; i++) {
    const c = inp.clips[i]; const s = inp.sources[c.sourceId]; if (!s) continue;
    const out = join(dir, `clip_${String(i + 1).padStart(2, '0')}_${c.role}.mp4`);
    await mustRun('원본 하이라이트 클립', ffmpegPath(), ['-y', '-v', 'error', '-ss', c.in.toFixed(3), '-t', (c.out - c.in).toFixed(3), '-i', s.path, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', out]);
    entries.push([`01_원본_하이라이트_클립/${basename(out)}`, out]);
    onProgress?.(((i + 1) / inp.clips.length) * 50, `하이라이트 클립 ${i + 1}/${inp.clips.length}`);
  }

  // 2) 말풍선 PNG (투명 배경, 결과 화면 크기 그대로 - CapCut 에 겹쳐 놓기만 하면 위치가 맞음)
  const pngRows: string[] = ['번호,시작,끝,화자,파일,대사'];
  const bubbleOnly = inp.events.filter((e) => e.kind === 'bubble');
  for (let i = 0; i < bubbleOnly.length; i++) {
    const e = bubbleOnly[i];
    const assOne = join(dir, `bubble_${i + 1}.ass`);
    writeFileSync(assOne, buildAss([{ ...e, start: 0, end: 1, keyframes: [{ ...e.keyframes[0], t: 0 }] }], { fmt: inp.fmt, style: { ...inp.style, fadeMs: 0 }, title: null, fontName: inp.fontName, duration: 1 }));
    const png = join(dir, `bubble_${String(i + 1).padStart(3, '0')}.png`);
    await renderAssPng(assOne, inp.fmt, 0.5, png, dir);
    entries.push([`02_투명_말풍선_PNG/${basename(png)}`, png]);
    pngRows.push(`${i + 1},${ts(e.start)},${ts(e.end)},${e.speaker},${basename(png)},"${e.lines.join(' ').replace(/"/g, '""')}"`);
    onProgress?.(50 + ((i + 1) / Math.max(1, bubbleOnly.length)) * 40, `말풍선 PNG ${i + 1}/${bubbleOnly.length}`);
  }
  const csv = join(dir, 'bubble_timeline.csv'); writeFileSync(csv, '﻿' + pngRows.join('\n'));
  entries.push(['02_투명_말풍선_PNG/bubble_timeline.csv', csv]);

  // 3) 그 밖의 결과 파일
  const map: Array<[string, string]> = [
    ['shorts_9x16.mp4', '00_편집완료'], ['youtube_16x9.mp4', '00_편집완료'], ['square_1x1.mp4', '00_편집완료'],
    ['original_subtitles.srt', '03_자막'], ['korean_subtitles.srt', '03_자막'], ['subtitles.ass', '03_자막'],
    ['speech_bubbles.json', '04_데이터'], ['speaker_tracking.json', '04_데이터'], ['timeline.json', '04_데이터'], ['sources.json', '04_데이터'],
  ];
  for (const [name, folder] of map) { const f = inp.files[name]; if (f && existsSync(f)) entries.push([`${folder}/${name}`, f]); }
  inp.narration.forEach((n, i) => { if (n.file && existsSync(n.file)) entries.push([`05_소리/narration_${String(i + 1).padStart(2, '0')}_${ts(n.t).replace(':', 'm')}s.wav`, n.file]); });
  if (inp.bgm && existsSync(inp.bgm)) entries.push([`05_소리/bgm_${basename(inp.bgm)}`, inp.bgm]);
  inp.sfx.forEach((s, i) => { if (s.file && existsSync(s.file)) entries.push([`05_소리/sfx_${String(i + 1).padStart(2, '0')}_${s.kind}_${ts(s.t).replace(':', 'm')}s.wav`, s.file]); });

  // 4) 한국어 CapCut 편집 가이드
  const guide = join(dir, 'capcut_guide.txt');
  writeFileSync(guide, capcutGuide(inp, starts));
  entries.push(['capcut_guide.txt', guide]);
  writeZip(inp.outZip, entries);
  onProgress?.(100, 'CapCut 자료 ZIP 완료');
  return { zip: inp.outZip, entries: entries.length };
}

export function capcutGuide(inp: Pick<CapcutInput, 'fmt' | 'clips' | 'events' | 'narration' | 'sfx' | 'bgm'>, starts = clipStarts(inp.clips)): string {
  const ratio = inp.fmt === '9x16' ? '9:16' : inp.fmt === '16x9' ? '16:9' : '1:1';
  const L: string[] = [];
  L.push('ASTRA GLOBAL SHORTS AI 5.0 - CapCut 편집 가이드', '='.repeat(44), '');
  L.push('※ ' + CAPCUT_NOTE, '');
  L.push('[가장 빠른 방법] 00_편집완료 폴더의 MP4 를 그대로 CapCut 에 넣고 필요한 부분만 다듬으세요.', '');
  L.push('[처음부터 직접 편집하는 방법]');
  L.push(`1. CapCut 에서 새 프로젝트를 만들고 화면 비율을 ${ratio} 로 정합니다.`);
  L.push('2. 01_원본_하이라이트_클립 폴더의 영상을 번호 순서대로 타임라인에 놓습니다.');
  inp.clips.forEach((c, i) => L.push(`   ${String(i + 1).padStart(2, '0')}. ${c.role === 'hook' ? '[후킹] ' : c.role === 'slowmo' ? '[슬로모션] ' : ''}결과 ${ts(starts[i])}부터, 속도 ${c.speed}배${c.transition !== 'cut' ? `, 앞 클립과 ${c.transition === 'fade' ? '디졸브' : c.transition} 전환 0.3초` : ''} (${c.reason})`));
  L.push('3. 각 클립을 선택 → [변형/캔버스] 에서 인물이 화면 가운데 오도록 크기·위치를 맞춥니다.');
  L.push('4. 03_자막 폴더의 korean_subtitles.srt 를 [텍스트 → 자막 가져오기(로컬 자막)] 로 불러옵니다.');
  L.push('   말풍선 대신 일반 자막만 쓰려면 여기까지 하면 됩니다.');
  L.push('5. 말풍선: 02_투명_말풍선_PNG 폴더의 PNG 를 [오버레이] 로 추가합니다.');
  L.push('   PNG 는 결과 화면 크기와 같아서 화면에 꽉 차게 놓으면 위치가 자동으로 맞습니다.');
  L.push('   bubble_timeline.csv 에 적힌 시작/끝 시간대로 길이를 맞추세요.');
  L.push('   (인물이 움직일 때 말풍선이 따라가는 효과는 00_편집완료 MP4 에 이미 들어 있습니다. CapCut 에서는 [키프레임] 으로 같은 효과를 만들 수 있습니다.)');
  if (inp.narration.length) { L.push('6. 05_소리 폴더의 내레이션 파일을 아래 시간에 놓습니다:'); inp.narration.forEach((n) => L.push(`   ${ts(n.t)}  "${n.text}"`)); }
  if (inp.bgm) L.push('7. 배경음악(bgm_*)을 오디오 트랙에 깔고 음량을 20~30% 로 낮춥니다. 대사 부분은 더 낮추면 좋습니다.');
  if (inp.sfx.length) { L.push('8. 효과음:'); inp.sfx.forEach((s) => L.push(`   ${ts(s.t)}  ${s.kind}`)); }
  L.push('', '[주의] 원본 영상의 사용 권한을 반드시 확인하고, 설명란에 원본 출처를 적어 주세요 (sources.json 참고).');
  return L.join('\n');
}

export function copyIfExists(src: string | null, dst: string) { if (src && existsSync(src)) copyFileSync(src, dst); }
