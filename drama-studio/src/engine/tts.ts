// 한국어 음성 합성 (로컬). Windows: SAPI(System.Speech) / Linux: espeak-ng.
// 남성 중저음: 남성 한국어 음성이 설치되어 있으면 사용하고, 없으면
// "빠르게 합성 → 피치를 낮추며 원래 속도로 복원" 방식으로 중저음을 만든다.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { decodeWav, encodeWav, pitchShiftByResample, type PcmAudio } from './wav';
import { pitchShiftPsola } from './pitch';
export interface VoiceSettings { ttsEngine: 'auto' | 'sapi' | 'espeak' | 'browser'; voiceName: string; pitchPreset: 'deep' | 'low' | 'normal' | 'raw'; pitchMethod: 'psola' | 'resample'; speed: number; gender?: 'male' | 'female' }
export function pitchFactor(preset: VoiceSettings['pitchPreset']): number {
  return preset === 'deep' ? 0.78 : preset === 'low' ? 0.88 : 1.0;
}

export interface VoiceInfo { name: string; culture: string; gender: string; engine: 'sapi' | 'espeak' }

function run(cmd: string, args: string[], input?: string, timeoutMs = 30000): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    let p;
    try { p = spawn(cmd, args, { windowsHide: true }); } catch (e) { reject(e); return; }
    const out: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => p.kill(), timeoutMs);
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: err }); });
    if (input !== undefined) { p.stdin.write(input, 'utf8'); }
    p.stdin.end();
  });
}

const PS_LIST = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object {
  $v = $_.VoiceInfo; "$($v.Name)|$($v.Culture.Name)|$($v.Gender)"
}`;

// 텍스트는 stdin(UTF-8)으로 전달하여 명령줄 인젝션을 막는다
const PS_SPEAK = (voice: string, rate: number, out: string) => `
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$text = [Console]::In.ReadToEnd()
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice = '${voice.replace(/'/g, "''")}'
if ($voice -ne '') { try { $s.SelectVoice($voice) } catch {} }
else {
  $ko = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'ko-KR' }
  $male = $ko | Where-Object { $_.VoiceInfo.Gender -eq 'Male' } | Select-Object -First 1
  if ($male) { $s.SelectVoice($male.VoiceInfo.Name) } elseif ($ko) { $s.SelectVoice(($ko | Select-Object -First 1).VoiceInfo.Name) }
}
$s.Rate = ${Math.round(rate)}
$s.SetOutputToWaveFile('${out.replace(/'/g, "''")}')
$s.Speak($text)
"VOICE:" + $s.Voice.Name
$s.Dispose()
`;

/** 사용할 음성: 직접 고른 음성 → 해당 엔진의 한국어 남성 음성 → 해당 엔진의 한국어 음성 */
export function chooseVoice(voices: VoiceInfo[], engine: string, voiceName = '', gender: 'male' | 'female' = 'male'): VoiceInfo | undefined {
  if (voiceName) { const v = voices.find((x) => x.name === voiceName); if (v) return v; }
  const ko = voices.filter((v) => v.culture.toLowerCase().startsWith('ko') && v.engine === engine);
  return ko.find((v) => v.gender === (gender === 'female' ? 'Female' : 'Male')) ?? ko[0];
}

export class TtsEngine {
  private voicesCache: VoiceInfo[] | null = null;
  private cache = new Map<string, Uint8Array>();
  constructor(private platform = process.platform) {}

  async listVoices(): Promise<VoiceInfo[]> {
    if (this.voicesCache) return this.voicesCache;
    const voices: VoiceInfo[] = [];
    if (this.platform === 'win32') {
      try {
        const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_LIST]);
        for (const line of r.stdout.toString('utf8').split(/\r?\n/)) {
          const [name, culture, gender] = line.trim().split('|');
          if (name) voices.push({ name, culture, gender, engine: 'sapi' });
        }
      } catch { /* PowerShell 없음 */ }
    }
    try {
      const r = await run('espeak-ng', ['--voices=ko']);
      if (r.code === 0 && /ko/.test(r.stdout.toString())) voices.push({ name: 'espeak-ng ko', culture: 'ko-KR', gender: 'Male', engine: 'espeak' });
    } catch { /* espeak 없음 */ }
    this.voicesCache = voices;
    return voices;
  }

  async status() {
    const voices = await this.listVoices();
    const ko = voices.filter((v) => v.culture.toLowerCase().startsWith('ko'));
    return {
      ok: ko.length > 0,
      voices: voices.length,
      koreanVoices: ko.map((v) => `${v.name} (${v.gender === 'Male' ? '남성' : v.gender === 'Female' ? '여성' : v.gender})`),
      maleKorean: ko.some((v) => v.gender === 'Male'),
      detail: ko.length
        ? '한국어 음성 사용 가능'
        : '설치된 한국어 음성이 없습니다. Windows 설정 > 시간 및 언어 > 언어에서 한국어 음성 팩을 설치하세요. (그동안 브라우저 음성으로 대체)',
    };
  }

  /** 텍스트 → 24kHz WAV. 사용 가능한 엔진이 없으면 null (클라이언트가 브라우저 음성으로 대체) */
  async synthesize(text: string, voice: VoiceSettings): Promise<{ wav: Uint8Array; engine: string; voiceName: string } | null> {
    text = text.replace(/[*#`_>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1200);
    if (!text) return null;
    const voices = await this.listVoices();
    const ko = voices.filter((v) => v.culture.toLowerCase().startsWith('ko'));
    let engine = voice.ttsEngine;
    if (engine === 'browser') return null;
    if (engine === 'auto') engine = ko.some((v) => v.engine === 'sapi') ? 'sapi' : ko.some((v) => v.engine === 'espeak') ? 'espeak' : 'browser';
    if (engine === 'browser') return null;

    const chosen = chooseVoice(voices, engine, voice.voiceName, voice.gender ?? 'male');
    // 남성 음성이 이미 있으면 피치 변경을 약하게
    let factor = pitchFactor(voice.pitchPreset);
    if (chosen?.gender === 'Male' && engine === 'sapi' && voice.pitchPreset === 'deep') factor = 0.92;
    if (voice.gender === 'female') factor = voice.pitchPreset === 'normal' ? 1.0 : 0.94;
    const key = createHash('sha1').update(JSON.stringify([text, engine, chosen?.name, factor, voice.speed, voice.pitchMethod, voice.gender])).digest('hex');
    const hit = this.cache.get(key);
    if (hit) return { wav: hit, engine, voiceName: chosen?.name ?? '' };

    const psola = voice.pitchMethod === 'psola';
    // 리샘플링: 피치를 factor 배로 낮추면 속도도 factor 배 느려지므로, 미리 speed/factor 배 빠르게 합성한다
    // PSOLA: 길이가 그대로라 원래 속도로 합성한다
    const synthSpeed = psola ? voice.speed : voice.speed / factor;
    let pcm: PcmAudio;
    const dir = mkdtempSync(join(tmpdir(), 'studio-tts-'));
    try {
      const out = join(dir, 'out.wav');
      if (engine === 'sapi') {
        // SAPI Rate: -10..10, 10단계마다 약 3배
        const rate = Math.max(-10, Math.min(10, (10 * Math.log(synthSpeed)) / Math.log(3)));
        // (정수 Rate 반올림으로 최종 속도 오차는 최대 약 ±6%)
        const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SPEAK(chosen?.name ?? '', rate, out)], text, 60000);
        if (r.code !== 0) throw new Error('Windows 음성 합성 실패: ' + r.stderr.slice(0, 300));
        pcm = decodeWav(readFileSync(out));
      } else {
        const wpm = Math.round(165 * synthSpeed);
        writeFileSync(join(dir, 'in.txt'), text, 'utf8');
        const r = await run('espeak-ng', ['-v', voice.gender === 'female' ? 'ko+f3' : 'ko', '-s', String(wpm), '-p', voice.gender === 'female' ? '55' : '35', '-f', join(dir, 'in.txt'), '-w', out]);
        if (r.code !== 0) throw new Error('espeak-ng 음성 합성 실패: ' + r.stderr.slice(0, 300));
        pcm = decodeWav(readFileSync(out));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const shifted = psola ? pitchShiftPsola(pcm, factor, 24000) : pitchShiftByResample(pcm, factor, 24000);
    const wav = encodeWav(shifted);
    if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, wav);
    return { wav, engine, voiceName: chosen?.name ?? '' };
  }
}
