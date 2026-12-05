// 말풍선 크기를 정확히 맞추기 위해 설치된 한국어 폰트의 글자 폭을 libass 로 직접 측정 (1회, 저장)
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { dataDir, ffmpegPath, koreanFont } from './config.ts';
import { run } from './exec.ts';
import { DEFAULT_METRICS, setFontMetrics, type FontMetrics } from './geom.ts';

async function inkWidth(dir: string, font: string, text: string): Promise<number> { return (await inkBox(dir, font, text))[0]; }
async function inkBox(dir: string, font: string, text: string): Promise<[number, number]> {
  const ass = `[Script Info]\nPlayResX: 3000\nPlayResY: 600\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: T,${font},100,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,1,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:00:01.00,T,,0,0,0,,{\\pos(20,50)}${text}\n`;
  writeFileSync(join(dir, 'm.ass'), ass);
  const r = await run(ffmpegPath(), ['-hide_banner', '-f', 'lavfi', '-i', 'color=black:s=3000x600:d=0.2', '-vf', 'ass=m.ass:fontsdir=fonts,cropdetect=limit=20:round=2:reset=1', '-frames:v', '3', '-f', 'null', '-'], { cwd: dir, timeoutMs: 20000 });
  const all = [...r.stderr.matchAll(/crop=(\d+):(\d+):\d+:\d+/g)];
  return all.length ? [Number(all[all.length - 1][1]), Number(all[all.length - 1][2])] : [NaN, NaN];
}

export async function calibrateFont(force = false): Promise<FontMetrics> {
  const font = koreanFont();
  const cache = join(dataDir(), 'font-metrics.json');
  if (!force && existsSync(cache)) {
    try { const m = JSON.parse(readFileSync(cache, 'utf8')) as FontMetrics; if (m.font === font.name && m.lineH) { setFontMetrics(m); return m; } } catch { /* 다시 측정 */ }
  }
  const dir = join(dataDir(), 'tmp-font');
  mkdirSync(join(dir, 'fonts'), { recursive: true });
  try {
    if (font.file) copyFileSync(font.file, join(dir, 'fonts', basename(font.file)));
    const n = 10;
    const hangul = await inkWidth(dir, font.name, '가나다라마바사아자차');
    const hangul2 = await inkWidth(dir, font.name, '가나다라마 바사아자차');
    const lower = await inkWidth(dir, font.name, 'eoatnisrhd');
    const upper = await inkWidth(dir, font.name, 'ABCDEFGHIJ');
    const digit = await inkWidth(dir, font.name, '0123456789');
    const punct = await inkWidth(dir, font.name, 'a.b,c!d\'e:');
    // 줄 간격: 3줄과 2줄의 잉크 높이 차이 = 한 줄 높이
    const row = '가나다라마바사아자차가나다라마바사아자차'; const h2 = (await inkBox(dir, font.name, `${row}\\N${row}`))[1]; const h3 = (await inkBox(dir, font.name, `${row}\\N${row}\\N${row}`))[1];
    const lineH = Number.isFinite(h3 - h2) && h3 - h2 > 60 && h3 - h2 < 200 ? (h3 - h2) / 100 : 1.22;
    if (![hangul, hangul2, lower, upper, digit, punct].every(Number.isFinite)) throw new Error('측정 실패');
    // 잉크 폭은 글자 간격(좌우 여백)을 빼고 재므로 글자당 약 4% 보정
    const m: FontMetrics = {
      font: font.name, hangul: (hangul / n / 100) * 1.04, lower: (lower / n / 100) * 1.06, upper: (upper / n / 100) * 1.05, digit: (digit / n / 100) * 1.04,
      punct: Math.max(0.2, ((punct - lower / 2) / 5 / 100) * 1.1), space: Math.max(0.18, (hangul2 - hangul) / 100), lineH,
    };
    writeFileSync(cache, JSON.stringify(m));
    setFontMetrics(m);
    return m;
  } catch {
    setFontMetrics(DEFAULT_METRICS);
    return DEFAULT_METRICS;
  } finally { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 무시 */ } }
}
