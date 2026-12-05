// 배경음악 · 효과음
// 사용 권한이 확인된 음원만 사용한다:
//  1) 내장: 이 프로그램이 FFmpeg 로 직접 합성 (외부 저작물 없음 → 자유 사용)
//  2) 사용자 음원 폴더: 같은 이름의 .license.txt (라이선스 설명) 가 있는 파일만 목록에 표시
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ffmpegPath, sub } from './config.ts';
import { mustRun } from './exec.ts';
import type { Analysis, BgmKind, Clip, Line, Mode, SfxItem, SfxKind } from './types.ts';
import { clipStarts } from './geom.ts';

export const BUILTIN_LICENSE = 'ASTRA 내장 음원 (FFmpeg 로 직접 합성, 외부 저작물 없음 - 상업적 사용 가능)';

const SFX_RECIPES: Record<SfxKind, { d: number; expr: string; af: string; label: string }> = {
  comic: { d: 0.55, label: '코믹 (뾰잉)', expr: '0.55*sin(2*PI*(260+520*t*t*3)*t)*exp(-4*t)*(1+0.3*sin(2*PI*18*t))', af: 'afade=t=out:st=0.4:d=0.15' },
  twist: { d: 1.4, label: '반전 (두둥)', expr: '0.7*(sin(2*PI*98*t)+0.5*sin(2*PI*196*t))*exp(-3*t)*lt(t,0.6)+0.8*(sin(2*PI*73.4*(t-0.55))+0.5*sin(2*PI*146.8*(t-0.55)))*exp(-2.2*(t-0.55))*gte(t,0.55)', af: 'lowpass=f=1800,afade=t=out:st=1.2:d=0.2' },
  surprise: { d: 0.7, label: '놀람 (휘익↑)', expr: '0.5*sin(2*PI*(400*t+1800*t*t))*exp(-1.5*t)', af: 'afade=t=in:d=0.02,afade=t=out:st=0.5:d=0.2' },
  whoosh: { d: 0.6, label: '전환 (슉)', expr: '0.6*(random(0)*2-1)*sin(PI*t/0.6)', af: 'bandpass=f=1200:width_type=o:w=2,afade=t=in:d=0.2,afade=t=out:st=0.3:d=0.3' },
};

const BGM_RECIPES: Record<Exclude<BgmKind, 'none' | 'library'>, { expr: string; af: string; label: string }> = {
  // 다장조 화음이 천천히 바뀌는 잔잔한 패드
  touching: { label: '감동 (잔잔한 패드)', expr: '0.12*(sin(2*PI*261.6*t)+sin(2*PI*329.6*t)+sin(2*PI*392*t))*(0.6+0.4*sin(2*PI*0.25*t))*lt(mod(t,8),4)+0.12*(sin(2*PI*220*t)+sin(2*PI*261.6*t)+sin(2*PI*329.6*t))*(0.6+0.4*sin(2*PI*0.25*t))*gte(mod(t,8),4)', af: 'lowpass=f=2200,aecho=0.8:0.7:60:0.3' },
  // 낮은 지속음 + 심장 박동 같은 저음
  tension: { label: '긴장감 (낮은 울림)', expr: '0.18*sin(2*PI*55*t)*(0.7+0.3*sin(2*PI*0.5*t))+0.35*sin(2*PI*48*t)*exp(-14*mod(t,0.9))+0.2*sin(2*PI*48*t)*exp(-14*mod(t-0.22,0.9))*gte(mod(t,0.9),0.22)', af: 'lowpass=f=900' },
  // 통통 튀는 피치카토 리듬
  comic: { label: '코믹 (통통 리듬)', expr: '0.3*sin(2*PI*(if(lt(mod(t,2),0.5),392,if(lt(mod(t,2),1),330,if(lt(mod(t,2),1.5),262,294))))*t)*exp(-10*mod(t,0.25))', af: 'highpass=f=120,lowpass=f=5000' },
};

export function sfxLabel(k: SfxKind) { return SFX_RECIPES[k].label; }
export function bgmLabel(k: BgmKind) { return k === 'none' ? '배경음악 없음 (원본 소리만)' : k === 'library' ? '내 음원 폴더' : BGM_RECIPES[k].label; }

export async function builtinSfx(kind: SfxKind): Promise<string> {
  const dir = sub('library', 'builtin');
  const out = join(dir, `sfx_${kind}.wav`);
  if (!existsSync(out)) {
    const r = SFX_RECIPES[kind];
    await mustRun('효과음 생성', ffmpegPath(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', `aevalsrc='${r.expr}':s=48000:d=${r.d}`, '-af', r.af, '-ac', '2', out]);
  }
  return out;
}

export async function builtinBgm(kind: Exclude<BgmKind, 'none' | 'library'>): Promise<string> {
  const dir = sub('library', 'builtin');
  const out = join(dir, `bgm_${kind}.wav`);
  if (!existsSync(out)) {
    const r = BGM_RECIPES[kind];
    await mustRun('배경음악 생성', ffmpegPath(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', `aevalsrc='${r.expr}':s=48000:d=32`, '-af', `${r.af},afade=t=in:d=0.5,afade=t=out:st=31.5:d=0.5`, '-ac', '2', out]);
  }
  return out;
}

export interface LibraryTrack { file: string; name: string; license: string; kind: 'bgm' | 'sfx' }
/** 사용자 음원: data/library/bgm, data/library/sfx 에 넣고 같은 이름의 .license.txt 를 함께 둔다 */
export function libraryTracks(): LibraryTrack[] {
  const out: LibraryTrack[] = [];
  for (const kind of ['bgm', 'sfx'] as const) {
    const dir = sub('library', kind);
    for (const f of readdirSync(dir)) {
      if (!/\.(mp3|wav|m4a|ogg|flac)$/i.test(f)) continue;
      const lic = join(dir, `${parse(f).name}.license.txt`);
      if (!existsSync(lic)) continue; // 권한 확인 안 된 음원은 쓰지 않음
      out.push({ file: join(dir, f), name: parse(f).name, license: readFileSync(lic, 'utf8').trim().slice(0, 500), kind });
    }
  }
  return out;
}

/**
 * 효과음 자동 배치: 분석으로 찾은 순간과 제작 모드가 맞을 때만, 대사와 겹치지 않게.
 * 감동·드라마·영화 모드에는 코믹/놀람 효과음을 넣지 않는다.
 */
export function planSfx(mode: Mode, clips: Clip[], analyses: Record<string, Analysis>, lines: Line[]): Array<Omit<SfxItem, 'file'>> {
  const starts = clipStarts(clips);
  const items: Array<Omit<SfxItem, 'file'>> = [];
  const calm = mode === 'touching' || mode === 'drama' || mode === 'movie';
  const busy: Array<[number, number]> = [];
  clips.forEach((c, i) => { for (const l of lines) if (l.sourceId === c.sourceId && l.start < c.out && l.end > c.in) busy.push([starts[i] + (Math.max(l.start, c.in) - c.in) / c.speed, starts[i] + (Math.min(l.end, c.out) - c.in) / c.speed]); });
  const free = (t: number, d: number) => !busy.some(([s, e]) => t < e && t + d > s) && !items.some((x) => Math.abs(x.t - t) < 2.5);
  clips.forEach((c, i) => {
    if (i > 0 && c.transition !== 'cut' && clips[i - 1].sourceId !== c.sourceId) items.push({ id: randomUUID().slice(0, 8), t: Math.max(0, starts[i] - 0.25), kind: 'whoosh' });
    if (calm) return;
    const a = analyses[c.sourceId]; if (!a) return;
    for (const m of a.moments) {
      if (m.t < c.in || m.t > c.out) continue;
      const t = starts[i] + (m.t - c.in) / c.speed;
      if (m.kind === 'laugh' && (mode === 'funny' || mode === 'fails' || mode === 'compilation' || mode === 'animal') && free(t, 0.55)) items.push({ id: randomUUID().slice(0, 8), t, kind: 'comic' });
      else if ((m.kind === 'scream' || (m.kind === 'motion' && m.score > 0.8)) && (mode === 'amazing' || mode === 'fails' || mode === 'sports' || mode === 'curious') && free(t, 0.7)) items.push({ id: randomUUID().slice(0, 8), t: Math.max(0, t - 0.3), kind: 'surprise' });
    }
  });
  if (mode === 'twist' && clips.length >= 3) {
    const i = clips.length - 1; const t = Math.max(0, starts[i] - 0.4);
    if (free(t, 1.4)) items.push({ id: randomUUID().slice(0, 8), t, kind: 'twist' });
  }
  return items.slice(0, 8).sort((x, y) => x.t - y.t);
}

export function defaultBgmFor(mode: Mode): BgmKind {
  if (mode === 'touching') return 'touching';
  if (mode === 'twist' || mode === 'movie') return 'tension';
  if (mode === 'funny' || mode === 'fails' || mode === 'animal') return 'comic';
  return 'none';
}

export function ensureDir(p: string) { mkdirSync(p, { recursive: true }); return p; }
