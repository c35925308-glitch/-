// 한국어 AI 내레이션 (무료 로컬 TTS: Windows 한국어 음성 / espeak-ng) + 음성 스타일(남성 중저음·여성·스릴러·감동·예고편·재미)
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mustRun } from './exec';
import type { NarrationStyle } from './options';
import { TtsEngine, type VoiceSettings } from './tts';
import type { Narration, SectionId } from './types';

interface StyleDef { gender: 'male' | 'female'; pitch: VoiceSettings['pitchPreset']; tempo: number; eq: string[]; echo: string }

export const VOICE_STYLES: Record<NarrationStyle, StyleDef> = {
  male_deep: { gender: 'male', pitch: 'deep', tempo: 0.97, eq: ['equalizer=f=140:t=q:w=1:g=3', 'equalizer=f=3200:t=q:w=1.4:g=2'], echo: 'aecho=0.8:0.55:38:0.10' },
  female: { gender: 'female', pitch: 'normal', tempo: 1.0, eq: ['equalizer=f=250:t=q:w=1:g=-1', 'equalizer=f=4000:t=q:w=1.4:g=2'], echo: 'aecho=0.8:0.5:30:0.06' },
  thriller: { gender: 'male', pitch: 'deep', tempo: 0.92, eq: ['equalizer=f=120:t=q:w=1:g=4', 'lowpass=f=7000'], echo: 'aecho=0.8:0.6:60:0.18' },
  touching: { gender: 'female', pitch: 'low', tempo: 0.92, eq: ['equalizer=f=200:t=q:w=1:g=1.5', 'equalizer=f=5000:t=q:w=1:g=-1'], echo: 'aecho=0.8:0.6:80:0.15' },
  trailer: { gender: 'male', pitch: 'deep', tempo: 0.9, eq: ['equalizer=f=90:t=q:w=1:g=5', 'equalizer=f=2800:t=q:w=1.2:g=3'], echo: 'aecho=0.8:0.7:110:0.25' },
  funny: { gender: 'male', pitch: 'low', tempo: 1.08, eq: ['equalizer=f=3500:t=q:w=1.4:g=3'], echo: 'anull' },
};

/** 구간 분위기에 맞춘 말 속도 배율 */
export const SECTION_TEMPO: Record<SectionId, number> = { hook: 1.0, setup: 1.0, conflict: 0.99, rising: 0.99, climax: 0.97, ending: 0.97 };

export async function ttsStatus(): Promise<{ ok: boolean; detail: string; voices: string[] }> {
  const s = await new TtsEngine().status();
  return { ok: s.ok, voices: s.koreanVoices, detail: s.ok ? `한국어 음성: ${s.koreanVoices.join(', ')}${s.maleKorean ? '' : ' (남성 음성이 없어 피치를 낮춰 중저음을 만듭니다)'}` : s.detail };
}

async function duration(ffprobe: string, file: string): Promise<number> {
  const r = await mustRun('음성 길이 확인', ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Number(r.stdout.trim());
}

const engine = new TtsEngine();

/** 한 문장 합성 + 스타일 음색 처리 → 48kHz 스테레오 WAV */
export async function speak(o: { ffmpeg: string; text: string; style: NarrationStyle; speed: number; out: string; work: string; sectionTempo?: number; userFile?: string }): Promise<string> {
  const st = VOICE_STYLES[o.style];
  let raw = o.userFile;
  let used = '사용자 음성';
  if (!raw) {
    const r = await engine.synthesize(o.text, { ttsEngine: 'auto', voiceName: '', pitchPreset: st.pitch, pitchMethod: 'psola', speed: 1.0, gender: st.gender });
    if (!r) throw new Error('사용할 수 있는 한국어 TTS가 없습니다. Windows: 설정 > 시간 및 언어 > 음성에서 한국어 음성 설치 / Linux: espeak-ng 설치.');
    raw = o.out.replace(/\.wav$/i, '_raw.wav');
    writeFileSync(raw, r.wav);
    used = `${r.engine}${r.voiceName ? ' ' + r.voiceName : ''}`;
  }
  const tempo = Math.max(0.5, Math.min(2, (o.userFile ? 1 : st.tempo * (o.sectionTempo ?? 1)) * o.speed));
  const af = ['highpass=f=70', ...st.eq, 'acompressor=threshold=-20dB:ratio=3:attack=5:release=150', st.echo,
    `atempo=${tempo.toFixed(3)}`, 'aresample=48000', 'silenceremove=start_periods=1:start_threshold=-50dB',
    'areverse', 'silenceremove=start_periods=1:start_threshold=-50dB', 'areverse', 'loudnorm=I=-16:TP=-2:LRA=7', 'aresample=48000'].join(',');
  await mustRun('내레이션 음색 처리', o.ffmpeg, ['-y', '-v', 'error', '-i', raw, '-af', af, '-ac', '2', '-c:a', 'pcm_s16le', o.out]);
  return used;
}

export async function synthesizeNarration(opts: {
  ffmpeg: string; ffprobe: string; work: string; lines: Partial<Record<SectionId, string>>; style: NarrationStyle; speed: number;
  /** 사용자가 직접 녹음한 음성 폴더 (setup.wav, climax.mp3 …) */
  userDir?: string;
  log: (s: string) => void;
}): Promise<{ narration: Partial<Record<SectionId, Narration>>; engine: string }> {
  const out: Partial<Record<SectionId, Narration>> = {};
  let used = '';
  for (const [sec, text] of Object.entries(opts.lines) as Array<[SectionId, string]>) {
    if (!text) continue;
    const final = join(opts.work, `narration_${sec}.wav`);
    const user = opts.userDir ? ['wav', 'mp3', 'm4a'].map((e) => join(opts.userDir!, `${sec}.${e}`)).find(existsSync) : undefined;
    used = await speak({ ffmpeg: opts.ffmpeg, text, style: opts.style, speed: opts.speed, out: final, work: opts.work, sectionTempo: SECTION_TEMPO[sec], userFile: user });
    out[sec] = { text, file: final, duration: await duration(opts.ffprobe, final) };
    opts.log(`  내레이션 [${sec}] ${out[sec]!.duration.toFixed(1)}초: ${text}`);
  }
  return { narration: out, engine: used ? `${used} / 스타일 ${opts.style}` : '없음' };
}
