// 한국어 남성 내레이션 (무료 로컬 TTS: Windows 한국어 음성 / espeak-ng)
// 자비스와 같은 음성 엔진을 쓰고, 중저음(PSOLA 피치 변환) + 영화 해설 느낌의 음색 보정을 더한다.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TtsEngine } from '../server/tts';
import type { VoiceSettings } from '../shared/settings';
import { mustRun } from './exec';
import type { Narration, SectionId } from './types';

/** 구간 분위기에 맞춘 말 속도 (0.95 ~ 1.0) */
export const SECTION_TEMPO: Record<SectionId, number> = { hook: 1.0, setup: 1.0, conflict: 0.98, rising: 0.98, climax: 0.95, ending: 0.95 };

export async function ttsStatus(): Promise<{ ok: boolean; detail: string }> {
  const engine = new TtsEngine();
  const s = await engine.status();
  return { ok: s.ok, detail: s.ok ? `한국어 음성: ${s.koreanVoices.join(', ')}${s.maleKorean ? '' : ' (남성 음성이 없어 피치를 낮춰 중저음으로 만듭니다)'}` : s.detail };
}

async function duration(ffprobe: string, file: string): Promise<number> {
  const r = await mustRun('음성 길이 확인', ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return Number(r.stdout.trim());
}

export interface VoiceChoice { gender?: 'male' | 'female'; pitch?: 'deep' | 'low' | 'natural'; speed?: number }

/** 원하는 성별의 한국어 음성 이름 (없으면 빈 문자열 = 기본 선택) */
async function pickVoiceName(engine: TtsEngine, gender: 'male' | 'female'): Promise<string> {
  const ko = (await engine.listVoices()).filter((x) => x.culture.toLowerCase().startsWith('ko'));
  const want = gender === 'female' ? 'Female' : 'Male';
  return ko.find((x) => x.gender === want && x.engine === 'sapi')?.name ?? ko.find((x) => x.gender === want)?.name ?? '';
}

export async function synthesizeNarration(opts: {
  ffmpeg: string; ffprobe: string; work: string; lines: Partial<Record<SectionId, string>>;
  /** 사용자가 직접 녹음하거나 CapCut 등에서 만든 음성 (setup.wav, climax.mp3 …) */
  userDir?: string;
  /** 목소리: 성별(설치된 음성 중 선택), 높낮이, 말 속도(0.85~1.15) */
  voice?: VoiceChoice;
  log: (s: string) => void;
}): Promise<{ narration: Partial<Record<SectionId, Narration>>; engine: string }> {
  const engine = new TtsEngine();
  const vc = opts.voice ?? {};
  const voice = { ttsEngine: 'auto', voiceName: await pickVoiceName(engine, vc.gender ?? 'male'), pitchPreset: vc.pitch ?? (vc.gender === 'female' ? 'natural' : 'deep'), pitchMethod: 'psola', speed: Math.min(1.15, Math.max(0.85, vc.speed ?? 0.97)) } as unknown as VoiceSettings;
  const out: Partial<Record<SectionId, Narration>> = {};
  let used = '';
  for (const [sec, text] of Object.entries(opts.lines) as Array<[SectionId, string]>) {
    if (!text) continue;
    const final = join(opts.work, `narration_${sec}.wav`);
    const user = opts.userDir ? ['wav', 'mp3', 'm4a'].map((e) => join(opts.userDir!, `${sec}.${e}`)).find(existsSync) : undefined;
    let raw: string;
    if (user) {
      raw = user; used = used || '사용자 음성';
    } else {
      const r = await engine.synthesize(text, voice);
      if (!r) throw new Error('사용할 수 있는 한국어 TTS가 없습니다. Windows: 설정 > 시간 및 언어 > 음성에서 한국어 음성 설치 / Linux: espeak-ng 설치. 또는 --narration-dir 로 녹음 파일을 주세요.');
      raw = join(opts.work, `narration_${sec}_raw.wav`);
      writeFileSync(raw, r.wav);
      used = `${r.engine}${r.voiceName ? ' ' + r.voiceName : ''} (중저음 PSOLA)`;
    }
    // 영화 해설 음색: 저음 보강, 또렷함, 압축, 아주 약한 공간감. 감정에 맞춰 속도 조절
    const af = [
      'highpass=f=70', 'equalizer=f=140:t=q:w=1:g=3', 'equalizer=f=3200:t=q:w=1.4:g=2',
      'acompressor=threshold=-20dB:ratio=3:attack=5:release=150', 'aecho=0.8:0.55:38:0.10',
      user ? 'anull' : `atempo=${SECTION_TEMPO[sec]}`, 'aresample=48000', 'silenceremove=start_periods=1:start_threshold=-50dB',
      'areverse', 'silenceremove=start_periods=1:start_threshold=-50dB', 'areverse', 'loudnorm=I=-16:TP=-2:LRA=7', 'aresample=48000',
    ].join(',');
    await mustRun('내레이션 음색 보정', opts.ffmpeg, ['-y', '-v', 'error', '-i', raw, '-af', af, '-ac', '2', '-c:a', 'pcm_s16le', final]);
    out[sec] = { text, file: final, duration: await duration(opts.ffprobe, final) };
    opts.log(`  내레이션 [${sec}] ${out[sec]!.duration.toFixed(1)}초: ${text}`);
  }
  return { narration: out, engine: used };
}
