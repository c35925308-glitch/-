// 결과 화면: 업로드 문구·썸네일 후보·검사 결과 표, 썸네일 고르기, CapCut용 폴더 내보내기, 캐시 정리
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface QaRow { group: string; name: string; status: 'pass' | 'fail' | 'unknown'; detail: string }

const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : '');

/** qa_report.txt → 표 (각 실패 항목에 해결 방법 안내) */
export function parseQa(text: string): QaRow[] {
  const rows: QaRow[] = [];
  let group = '';
  for (const line of text.split('\n')) {
    const g = line.match(/^\[([^\]]+)\]\s*$/);
    if (g) { group = g[1]; continue; }
    const m = line.match(/^\s+\[(통과|확인 필요|\?)\]\s*([^:]+):\s*(.*)$/);
    if (m) rows.push({ group, name: m[2].trim(), status: m[1] === '통과' ? 'pass' : m[1] === '확인 필요' ? 'fail' : 'unknown', detail: m[3].trim() });
  }
  return rows;
}

/** 검사 항목별 해결 방법 */
export function qaHelp(name: string): string {
  if (/자막 싱크|자막-음성/.test(name)) return 'whisper.cpp(대사 인식)를 설치하면 대사 위치를 정확히 맞추고 검사할 수 있습니다. 상단 "AI 도구 설치"에서 받을 수 있습니다.';
  if (/목표 길이/.test(name)) return '편집 화면에서 장면을 더하거나 빼고, 또는 완성 길이를 바꿔 다시 만드세요. 원본이 짧으면 목표보다 짧아집니다.';
  if (/내레이션.*대사|겹침/.test(name)) return '편집 화면에서 내레이션 문장을 짧게 줄이세요.';
  if (/재생|디코딩|해상도|길이/.test(name)) return '다시 만들어도 같으면 원본의 "전체 손상 검사"를 해 보세요.';
  if (/소리|음량|무음/.test(name)) return '원본의 소리 상태를 확인하고, 배경음악 파일을 바꿔 보세요.';
  return '';
}

export function jobDetails(outDir: string) {
  const titles = read(join(outDir, 'youtube_titles.txt'));
  const best = titles.match(/\[최종 추천 제목\]\n(.+)/)?.[1]?.trim() ?? '';
  const list = (titles.match(/\[쇼츠 제목 후보 5개\]\n([\s\S]*?)\n\n/)?.[1] ?? '').split('\n').map((l) => l.replace(/^\d+\.\s*/, '').trim()).filter(Boolean);
  const thumbs = [1, 2, 3].map((k) => join(outDir, 'thumbnail_candidates', `thumb_${k}.jpg`)).map((f) => (existsSync(f) ? f : null));
  const qa = parseQa(read(join(outDir, 'qa_report.txt'))).map((r) => ({ ...r, help: r.status === 'pass' ? '' : qaHelp(r.name) }));
  return {
    bestTitle: best, titles: list, description: read(join(outDir, 'description.txt')).trim(), hashtags: read(join(outDir, 'hashtags.txt')).trim(),
    searchTags: read(join(outDir, 'search_tags.txt')).trim(), pinned: read(join(outDir, 'pinned_comments.txt')).trim(), thumbs, qa,
  };
}

/** 고른 썸네일 후보를 대표 썸네일(thumbnail.jpg)로 (결과 폴더 안에서만 복사) */
export function setThumbnail(outDir: string, k: number): string {
  if (![1, 2, 3].includes(k)) throw new Error('썸네일 번호는 1~3입니다');
  const from = join(outDir, 'thumbnail_candidates', `thumb_${k}.jpg`);
  if (!existsSync(from)) throw new Error('썸네일 후보 파일이 없습니다');
  const to = join(outDir, 'thumbnail.jpg');
  copyFileSync(from, to);
  return to;
}

/** CapCut PC에서 불러오기 쉽게 클립·자막·내레이션·안내서를 한 폴더에 */
export function exportCapcut(outDir: string): string {
  const dir = join(outDir, 'CapCut_편집자료');
  mkdirSync(join(dir, '1_클립'), { recursive: true });
  const clips = join(outDir, 'highlight_clips');
  if (existsSync(clips)) for (const f of readdirSync(clips)) copyFileSync(join(clips, f), join(dir, '1_클립', f));
  const files: Array<[string, string]> = [['subtitles.srt', '2_자막.srt'], ['narration.wav', '3_내레이션.wav'], ['capcut_guide.txt', '0_CapCut_편집_안내.txt'], ['thumbnail.jpg', '4_썸네일.jpg']];
  for (const [a, b] of files) if (existsSync(join(outDir, a))) copyFileSync(join(outDir, a), join(dir, b));
  return dir;
}

function dirSize(p: string): number {
  let n = 0;
  try {
    for (const f of readdirSync(p)) { const q = join(p, f); const st = statSync(q); n += st.isDirectory() ? dirSize(q) : st.size; }
  } catch { /* 없음 */ }
  return n;
}

/**
 * 정리: 프로그램 캐시(썸네일·미리보기 사본·미리 듣기 음성)와 끝난 작업의 남은 작업 폴더(_work)만 지운다.
 * 원본 영상과 완성 결과물은 지우지 않는다.
 */
export function cleanCache(cacheDir: string, outputRoot: string, activeOutDirs: string[]): { freedMB: number; removed: number } {
  let freed = 0, removed = 0;
  if (existsSync(cacheDir)) for (const f of readdirSync(cacheDir)) { const p = join(cacheDir, f); freed += statSync(p).isDirectory() ? dirSize(p) : statSync(p).size; rmSync(p, { recursive: true, force: true }); removed++; }
  const active = new Set(activeOutDirs.map((d) => resolve(d)));
  if (existsSync(outputRoot)) for (const f of readdirSync(outputRoot)) {
    const job = join(outputRoot, f);
    if (active.has(resolve(job))) continue;
    const w = join(job, '_work');
    if (existsSync(w)) { freed += dirSize(w); rmSync(w, { recursive: true, force: true }); removed++; }
  }
  return { freedMB: Math.round(freed / 1048576), removed };
}
