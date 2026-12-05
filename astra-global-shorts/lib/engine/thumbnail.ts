// 썸네일 후보 3개: 표정이 잘 보이는 얼굴 + 가장 강한 순간 + 후킹 장면, 1280x720 JPG, 후킹 제목 글자
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ffmpegPath, koreanFont } from './config.ts';
import { mustRun } from './exec.ts';
import type { Analysis, Clip } from './types.ts';
import { textWidth, wrapText } from './geom.ts';

export interface ThumbPick { sourceId: string; t: number; reason: string; cx: number | null }

export function pickThumbnailTimes(clips: Clip[], analyses: Record<string, Analysis>): ThumbPick[] {
  const picks: ThumbPick[] = [];
  const near = (p: ThumbPick) => picks.some((q) => q.sourceId === p.sourceId && Math.abs(q.t - p.t) < 2);
  const hook = clips.find((c) => c.role === 'hook');
  if (hook) picks.push({ sourceId: hook.sourceId, t: (hook.in + hook.out) / 2, reason: '후킹 장면', cx: hook.cropCx });
  // 가장 큰 얼굴 (표정이 잘 보임) - 웃음/큰소리 순간 우선
  const faceCands: Array<ThumbPick & { score: number }> = [];
  for (const c of clips) {
    const a = analyses[c.sourceId]; if (!a) continue;
    for (const tr of a.tracks) for (const s of tr.samples) {
      if (s.t < c.in || s.t > c.out) continue;
      const big = s.box.w / a.media.width;
      const moment = a.moments.some((m) => m.kind !== 'cut' && Math.abs(m.t - s.t) < 0.7) ? 0.15 : 0;
      faceCands.push({ sourceId: c.sourceId, t: s.t, reason: '표정이 잘 보이는 얼굴', cx: (s.box.x + s.box.w / 2) / a.media.width, score: big + moment + s.mouth * 0.1 });
    }
  }
  faceCands.sort((x, y) => y.score - x.score);
  for (const f of faceCands) { if (picks.length >= 3) break; if (!near(f)) picks.push(f); }
  // 강한 순간
  for (const c of clips) {
    const a = analyses[c.sourceId]; if (!a) continue;
    for (const m of [...a.moments].filter((x) => x.kind !== 'cut' && x.t >= c.in && x.t <= c.out).sort((x, y) => y.score - x.score)) {
      if (picks.length >= 3) break;
      const p = { sourceId: c.sourceId, t: m.t, reason: `강한 순간(${m.kind})`, cx: c.cropCx };
      if (!near(p)) picks.push(p);
    }
  }
  for (const c of clips) { if (picks.length >= 3) break; const p = { sourceId: c.sourceId, t: (c.in + c.out) / 2, reason: '핵심 장면', cx: c.cropCx }; if (!near(p)) picks.push(p); }
  return picks.slice(0, 3);
}

export async function makeThumbnails(picks: ThumbPick[], sources: Record<string, { path: string; width: number; height: number }>, title: string, outDir: string): Promise<string[]> {
  mkdirSync(outDir, { recursive: true });
  const font = koreanFont();
  const fdir = join(outDir, 'fonts'); mkdirSync(fdir, { recursive: true });
  if (font.file && !existsSync(join(fdir, basename(font.file)))) copyFileSync(font.file, join(fdir, basename(font.file)));
  const files: string[] = [];
  for (let i = 0; i < picks.length; i++) {
    const p = picks[i]; const s = sources[p.sourceId]; if (!s) continue;
    const W = 1280; const H = 720;
    let vf: string;
    if (s.width / s.height >= W / H) {
      const cw = Math.floor((s.height * W) / H / 2) * 2;
      const x0 = Math.max(0, Math.min(s.width - cw, Math.round((p.cx ?? 0.5) * s.width - cw / 2)));
      vf = `crop=${cw}:${s.height}:${x0}:0,scale=${W}:${H}`;
    } else {
      vf = `split[a][b];[a]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=20:2[bg];[b]scale=-2:${H}[fg];[bg][fg]overlay=(W-w)/2:0`;
    }
    const fs = 92;
    const lines = title.trim() ? wrapText(title.trim(), fs, W * 0.86, 2) : [];
    const size = lines.length && Math.max(...lines.map((l) => textWidth(l, fs))) > W * 0.9 ? 72 : fs;
    const ass = join(outDir, `thumb_${i + 1}.ass`);
    writeFileSync(ass, `[Script Info]\nPlayResX: ${W}\nPlayResY: ${H}\nScaledBorderAndShadow: yes\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: T,${font.name},${size},&H0000E6FF,&H000000FF,&H00000000,&H64000000,1,0,0,0,100,100,0,0,1,8,3,1,50,50,40,1\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n` +
      (lines.length ? `Dialogue: 0,0:00:00.00,0:00:05.00,T,,0,0,0,,${lines.join('\\N')}\n` : ''));
    const out = join(outDir, `thumbnail_${i + 1}.jpg`);
    const filter = vf.includes('[a]') ? `[0:v]${vf},eq=contrast=1.08:saturation=1.15,ass=${basename(ass)}:fontsdir=fonts` : `${vf},eq=contrast=1.08:saturation=1.15,ass=${basename(ass)}:fontsdir=fonts`;
    await mustRun('썸네일 만들기', ffmpegPath(), ['-y', '-v', 'error', '-ss', Math.max(0, p.t).toFixed(2), '-i', s.path, '-frames:v', '1', vf.includes('[a]') ? '-filter_complex' : '-vf', filter, '-q:v', '2', out], { cwd: outDir });
    files.push(out);
  }
  return files;
}
