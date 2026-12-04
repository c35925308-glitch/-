// 내 음원 폴더에서 이야기 분위기에 맞는 배경음악 고르기
// 분위기 태그는 폴더 이름이나 파일 이름으로 붙인다 (예: 음원\긴장\track1.mp3, sad_piano.mp3).
// 라이선스: 같은 이름의 .txt 또는 폴더의 라이선스.txt/LICENSE.txt 내용을 저작권 확인서에 기록한다.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative } from 'node:path';

export type Mood = 'tense' | 'sad' | 'bright';
export const MOOD_LABEL: Record<Mood, string> = { tense: '긴장', sad: '슬픔', bright: '밝음' };
const MOOD_WORDS: Record<Mood, string[]> = {
  tense: ['긴장', '스릴', '어두', '서스펜스', 'tense', 'suspense', 'thrill', 'dark', 'tension'],
  sad: ['슬픔', '슬픈', '감성', '눈물', '이별', 'sad', 'emotional', 'melancholy', 'piano'],
  bright: ['밝음', '밝은', '행복', '즐거', '경쾌', 'bright', 'happy', 'upbeat', 'fun'],
};
const AUDIO = ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac'];

/** 대사로 이야기 분위기 판단 (단어 점수, 동점이면 긴장 — 드라마 하이라이트의 기본) */
export function storyMood(text: string): Mood {
  const count = (ws: string[]) => ws.reduce((n, w) => n + (text.match(new RegExp(w, 'g'))?.length ?? 0), 0);
  const sad = count(['미안', '울', '눈물', '죽', '떠나', '보고 싶', '이별', '아프', '그리워', '잘 가']);
  const bright = count(['웃', '좋아', '축하', '행복', '고마워', '사랑해', '재밌', '최고', '신나']);
  const tense = count(['왜', '누가', '거짓말', '그만', '죽여', '범인', '증거', '비밀', '배신', '어떻게', '!']);
  if (sad > tense && sad >= bright && sad >= 2) return 'sad';
  if (bright > tense && bright > sad && bright >= 2) return 'bright';
  return 'tense';
}

export function moodOf(path: string): Mood | null {
  const p = path.toLowerCase();
  for (const m of ['tense', 'sad', 'bright'] as Mood[]) if (MOOD_WORDS[m].some((w) => p.includes(w))) return m;
  return null;
}

export function listMusic(dir: string, depth = 3): string[] {
  const out: string[] = [];
  const walk = (d: string, k: number) => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names.sort()) {
      const p = join(d, n);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (k < depth) walk(p, k + 1); } else if (AUDIO.includes(extname(n).toLowerCase())) out.push(p);
    }
  };
  walk(dir, 0);
  return out;
}

function licenseFor(file: string, root: string): string | null {
  const cands = [file.replace(/\.[^.]+$/, '.txt')];
  for (let d = dirname(file); ; d = dirname(d)) {
    for (const n of ['라이선스.txt', 'LICENSE.txt', 'license.txt', 'LICENSE']) cands.push(join(d, n));
    if (d === root || dirname(d) === d || !relative(root, d) || relative(root, d).startsWith('..')) break;
  }
  const hit = cands.find(existsSync);
  return hit ? readFileSync(hit, 'utf8').trim().slice(0, 500) : null;
}

/** 분위기에 맞는 곡 (여러 편이면 seed로 곡을 바꿔 가며). 맞는 곡이 없으면 태그 없는 곡, 그것도 없으면 아무 곡 */
export function pickMusic(dir: string, mood: Mood, seed = 0): { file: string; mood: Mood | null; license: string | null } | null {
  const all = listMusic(dir);
  if (!all.length) return null;
  const tagged = all.filter((f) => moodOf(relative(dir, f)) === mood);
  const untagged = all.filter((f) => moodOf(relative(dir, f)) === null);
  const pool = tagged.length ? tagged : untagged.length ? untagged : all;
  const file = pool[Math.abs(seed) % pool.length];
  return { file, mood: moodOf(relative(dir, file)), license: licenseFor(file, dir) ?? null };
}

export const musicName = (f: string) => basename(f);
