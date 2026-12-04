// CapCut 연동: CapCut에서 바로 이어 편집할 수 있도록 조각 영상 + 한국어 자막(SRT) + 완성본 + 안내서를 한 폴더로 내보낸다.
// (CapCut 프로젝트 파일 형식은 공개되어 있지 않아 직접 만들지 않는다. 대신 CapCut이 공식으로 불러오는 미디어·SRT를 사용)
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface CapcutExport { dir: string; files: string[] }

export function exportForCapcut(outDir: string, dest: string, title: string): CapcutExport {
  mkdirSync(join(dest, '01_클립'), { recursive: true });
  const files: string[] = [];
  const cp = (from: string, to: string) => { if (existsSync(from)) { copyFileSync(from, to); files.push(to); } };
  const clipDir = join(outDir, 'clips');
  const clips = existsSync(clipDir) ? readdirSync(clipDir).filter((f) => f.endsWith('.mp4')).sort() : [];
  for (const c of clips) cp(join(clipDir, c), join(dest, '01_클립', c));
  cp(join(outDir, 'subtitles_ko.srt'), join(dest, '02_한국어자막.srt'));
  cp(join(outDir, 'subtitles_ko.ass'), join(dest, '02_말풍선자막.ass'));
  cp(join(outDir, 'shorts_final.mp4'), join(dest, '03_완성본_말풍선포함.mp4'));
  cp(join(outDir, 'youtube.txt'), join(dest, '04_유튜브_업로드자료.txt'));
  for (const f of readdirSync(outDir).filter((x) => /^thumbnail_\d\.jpg$/.test(x))) cp(join(outDir, f), join(dest, f));
  const guide = `# CapCut에서 이어 편집하기 — ${title}

1. CapCut(PC)에서 새 프로젝트를 만들고 화면 비율을 9:16으로 둡니다.
2. "가져오기"로 01_클립 폴더의 영상 ${clips.length}개를 모두 불러온 뒤, 파일 이름 순서(clip_01 → clip_${String(clips.length).padStart(2, '0')})대로 타임라인에 놓습니다.
   각 클립은 이미 1080×1920, 30fps, 인물 중심 화면, 속도 조절, 원본 음성이 적용되어 있습니다 (자막 없음).
3. 자막: "텍스트 → 로컬 자막(자막 가져오기)"에서 02_한국어자막.srt를 불러옵니다. 시간은 이어 붙인 클립 기준입니다.
4. 말풍선까지 그대로 쓰려면 03_완성본_말풍선포함.mp4를 그대로 사용하세요.
5. 업로드 제목·설명·태그는 04_유튜브_업로드자료.txt에 있습니다.
`;
  writeFileSync(join(dest, '00_CapCut_사용법.md'), guide);
  files.push(join(dest, '00_CapCut_사용법.md'));
  return { dir: dest, files };
}
