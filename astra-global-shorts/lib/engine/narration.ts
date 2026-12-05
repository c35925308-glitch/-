// AI 내레이션 (선택 기능, 기본값은 내레이션 없음)
// 음성: Windows 한국어 음성(SAPI, 무료·오프라인) → 없으면 espeak-ng → Typecast 등에서 만든 음성 파일 가져오기
// 원본 대사와 겹치지 않게 "대사가 없는 빈 구간"에만 넣는다. 영상에 없는 사실은 말하지 않는다.
import { existsSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ffmpegPath, ffprobePath } from './config.ts';
import { mustRun, run } from './exec.ts';
import { clipStarts, timelineLength } from './geom.ts';
import type { Clip, Line, Mode, NarrationItem, NarrationVoice } from './types.ts';

export interface TtsStatus { ok: boolean; engine: 'sapi' | 'espeak' | 'none'; voices: string[]; detail: string }

const isWin = process.platform === 'win32';

export async function ttsStatus(): Promise<TtsStatus> {
  if (isWin) {
    const r = await run('powershell.exe', ['-NoProfile', '-Command', "Add-Type -AssemblyName System.Speech; $s=New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.GetInstalledVoices() | ? { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'ko-KR' } | % { $_.VoiceInfo.Name + '|' + $_.VoiceInfo.Gender }"], { timeoutMs: 20000 }).catch(() => null);
    const voices = r && r.code === 0 ? r.stdout.split(/\r?\n/).map((x) => x.trim()).filter(Boolean) : [];
    if (voices.length) return { ok: true, engine: 'sapi', voices, detail: `Windows 한국어 음성: ${voices.map((v) => v.split('|')[0]).join(', ')}` };
  }
  const e = await run('espeak-ng', ['--version'], { timeoutMs: 5000 }).catch(() => null);
  if (e && e.code === 0) return { ok: true, engine: 'espeak', voices: ['espeak-ng ko'], detail: 'espeak-ng 한국어 (기계음)' };
  return { ok: false, engine: 'none', voices: [], detail: isWin ? 'Windows 한국어 음성이 없습니다: 설정 > 시간 및 언어 > 언어 > 한국어 > 음성 설치. 또는 Typecast 등에서 만든 음성 파일을 가져오세요.' : 'TTS 엔진이 없습니다 (espeak-ng 설치 또는 음성 파일 가져오기)' };
}

/** 스타일별 음색 처리 (속도, 음높이, 공간감) */
const STYLE: Record<Exclude<NarrationVoice, 'none' | 'typecast'>, { rate: number; pitch: number; af: string; gender: 'Male' | 'Female' }> = {
  ko_male_deep: { rate: 0, pitch: 0.82, af: 'equalizer=f=140:t=q:w=1:g=3,acompressor=threshold=-20dB:ratio=3', gender: 'Male' },
  ko_female: { rate: 0, pitch: 1.0, af: 'equalizer=f=3000:t=q:w=1.4:g=1.5', gender: 'Female' },
  variety: { rate: 2, pitch: 1.06, af: 'equalizer=f=3500:t=q:w=1:g=3,acompressor=threshold=-18dB:ratio=4', gender: 'Female' },
  touching: { rate: -1, pitch: 0.96, af: 'aecho=0.8:0.6:45:0.18,lowpass=f=7000', gender: 'Female' },
  thriller: { rate: -2, pitch: 0.75, af: 'aecho=0.8:0.7:70:0.25,lowpass=f=5000,equalizer=f=100:t=q:w=1:g=4', gender: 'Male' },
};

async function synthRaw(text: string, voice: Exclude<NarrationVoice, 'none' | 'typecast'>, out: string, st: TtsStatus): Promise<void> {
  const s = STYLE[voice];
  if (st.engine === 'sapi') {
    const txt = out + '.txt'; writeFileSync(txt, text, 'utf8');
    const ps = `Add-Type -AssemblyName System.Speech; $s=New-Object System.Speech.Synthesis.SpeechSynthesizer;
$v=$s.GetInstalledVoices() | ? { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'ko-KR' };
$p=$v | ? { $_.VoiceInfo.Gender -eq '${s.gender}' } | Select-Object -First 1; if(-not $p){ $p=$v | Select-Object -First 1 };
$s.SelectVoice($p.VoiceInfo.Name); $s.Rate=${s.rate}; $s.SetOutputToWaveFile('${out.replace(/'/g, "''")}');
$s.Speak([IO.File]::ReadAllText('${txt.replace(/'/g, "''")}',[Text.Encoding]::UTF8)); $s.Dispose()`;
    await mustRun('한국어 음성 합성(SAPI)', 'powershell.exe', ['-NoProfile', '-Command', ps], { timeoutMs: 60000 });
    try { unlinkSync(txt); } catch { /* 무시 */ }
  } else if (st.engine === 'espeak') {
    await mustRun('한국어 음성 합성(espeak-ng)', 'espeak-ng', ['-v', 'ko', '-s', String(165 + s.rate * 10), '-w', out, text]);
  } else throw new Error(st.detail);
}

async function durationOf(file: string): Promise<number> {
  const r = await mustRun('음성 길이', ffprobePath(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Number(r.stdout.trim()) || 0;
}

/** 음높이 변경 (속도는 유지): asetrate + atempo */
function pitchChain(p: number): string {
  if (Math.abs(p - 1) < 0.01) return 'anull';
  return `asetrate=48000*${p},aresample=48000,atempo=${(1 / p).toFixed(4)}`;
}

export async function synthesize(text: string, voice: NarrationVoice, out: string, st?: TtsStatus): Promise<{ file: string; duration: number }> {
  if (voice === 'none' || voice === 'typecast') throw new Error('합성할 음성이 선택되지 않았습니다.');
  const status = st ?? await ttsStatus();
  const raw = out.replace(/\.wav$/, '_raw.wav');
  await synthRaw(text, voice, raw, status);
  const s = STYLE[voice];
  await mustRun('내레이션 음색 처리', ffmpegPath(), ['-y', '-v', 'error', '-i', raw, '-af', `aresample=48000,${pitchChain(s.pitch)},highpass=f=70,${s.af},silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,loudnorm=I=-16:TP=-2`, '-ar', '48000', '-ac', '2', out]);
  try { unlinkSync(raw); } catch { /* 무시 */ }
  return { file: out, duration: await durationOf(out) };
}

/** Typecast(또는 다른 프로그램)에서 만든 음성 파일 → 표준 WAV */
export async function importVoiceFile(input: string, out: string): Promise<{ file: string; duration: number }> {
  await mustRun('음성 파일 가져오기', ffmpegPath(), ['-y', '-v', 'error', '-i', input, '-vn', '-af', 'loudnorm=I=-16:TP=-2', '-ar', '48000', '-ac', '2', out]);
  return { file: out, duration: await durationOf(out) };
}

/** 모드별 짧은 연결 멘트 - 영상 내용을 지어내지 않는 중립 문장만 */
const LINES: Record<Mode, string[]> = {
  funny: ['이 장면, 잘 보세요.', '여기서 분위기가 바뀝니다.'],
  compilation: ['이어서 다음 장면입니다.', '마지막 장면까지 보시죠.'],
  animal: ['이 친구를 잘 보세요.', '다음 장면도 이어집니다.'],
  touching: ['이 순간을 함께 보시죠.', '마지막 장면입니다.'],
  twist: ['여기서부터 잘 보세요.', '그리고 다음 장면입니다.'],
  amazing: ['이 순간을 놓치지 마세요.', '다시 한번 보시죠.'],
  drama: ['이 장면부터 보시죠.', '대화가 이어집니다.'],
  movie: ['이 장면부터 보시죠.', '이어지는 장면입니다.'],
  lifehack: ['이 방법을 보세요.', '다음 단계입니다.'],
  sports: ['이 장면을 보세요.', '다시 보시죠.'],
  curious: ['이 장면을 잘 보세요.', '이어서 보시죠.'],
  fails: ['잘 보세요.', '다음 장면입니다.'],
};

export function narrationTexts(mode: Mode, custom?: string[]): string[] {
  return (custom && custom.filter((x) => x.trim()).length ? custom : LINES[mode]).slice(0, 3);
}

/** 결과 영상에서 대사가 없는 빈 구간 [시작, 끝] */
export function dialogueGaps(clips: Clip[], lines: Line[]): Array<[number, number]> {
  const starts = clipStarts(clips); const total = timelineLength(clips);
  const busy: Array<[number, number]> = [];
  clips.forEach((c, i) => {
    for (const l of lines) if (l.sourceId === c.sourceId && l.display !== 'hidden' && l.start < c.out && l.end > c.in)
      busy.push([starts[i] + (Math.max(l.start, c.in) - c.in) / c.speed - 0.2, starts[i] + (Math.min(l.end, c.out) - c.in) / c.speed + 0.2]);
  });
  busy.sort((a, b) => a[0] - b[0]);
  const gaps: Array<[number, number]> = []; let cur = 0;
  for (const [s, e] of busy) { if (s > cur) gaps.push([cur, s]); cur = Math.max(cur, e); }
  if (total > cur) gaps.push([cur, total]);
  return gaps.filter(([s, e]) => e - s > 0.3);
}

/** 내레이션을 대사 없는 구간에만 배치. 들어갈 자리가 없으면 넣지 않는다. */
export function placeNarration(items: Array<{ text: string; file: string | null; duration: number }>, clips: Clip[], lines: Line[]): { placed: NarrationItem[]; skipped: string[] } {
  const gaps = dialogueGaps(clips, lines);
  const placed: NarrationItem[] = []; const skipped: string[] = [];
  const total = timelineLength(clips);
  for (const it of items) {
    // 첫 멘트는 앞쪽, 나머지는 중간 이후 빈 구간
    const want = placed.length === 0 ? 0.3 : total * (0.35 + 0.3 * placed.length);
    // 이미 넣은 내레이션 자리(앞뒤 0.5초)를 빈 구간에서 빼고 남은 곳만 사용
    const free: Array<[number, number]> = [];
    for (const [gs, ge] of gaps) {
      let parts: Array<[number, number]> = [[gs, ge]];
      for (const p of placed) parts = parts.flatMap(([a0, b0]) => { const ps = p.t - 0.5; const pe = p.t + p.duration + 0.5; if (pe <= a0 || ps >= b0) return [[a0, b0] as [number, number]]; return ([[a0, ps], [pe, b0]] as Array<[number, number]>).filter(([x, y]) => y - x > 0.3); });
      free.push(...parts);
    }
    const fit = free.filter(([s, e]) => e - s >= it.duration + 0.3)
      .map(([s, e]) => ({ s, e, d: Math.abs(Math.max(s + 0.15, Math.min(want, e - it.duration - 0.15)) - want) }))
      .sort((a, b) => a.d - b.d)[0];
    if (!fit) { skipped.push(it.text); continue; }
    const t = Math.max(fit.s + 0.15, Math.min(want, fit.e - it.duration - 0.15));
    placed.push({ id: randomUUID().slice(0, 8), t: Number(t.toFixed(2)), text: it.text, file: it.file, duration: it.duration });
  }
  return { placed, skipped };
}

export function fileExists(p: string | null): p is string { return !!p && existsSync(p); }
