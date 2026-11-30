// 음성 구간 검출(VAD) + 발화 종료 판단.
// - 주변 소음 수준을 계속 학습(적응형 노이즈 플로어)하여 작은 목소리도 잡는다.
// - 잠깐 멈추면(quickSilenceMs) "checkpoint"를 보내 문장이 끝났는지 확인하게 하고,
//   문장이 미완결이면 pauseSeconds(기본 10초)까지 기다린다.
// - 다시 말하기 시작하면 대기 시간을 초기화한다.

export type VadEvent =
  | { type: 'speech-start' }
  | { type: 'checkpoint'; audio: Float32Array; silenceMs: number }
  | { type: 'end'; audio: Float32Array; reason: 'pause' | 'max-length' | 'forced' }
  | { type: 'discard'; reason: 'too-short' };

export interface VadOptions {
  sampleRate: number;
  /** 소음 대비 음성 판정 배율 */
  ratio: number;
  /** 문장 중간 최대 대기 시간 (초) */
  pauseSeconds: number;
  /** 짧은 멈춤 후 문장 완결 확인 (ms) */
  quickSilenceMs: number;
  minSpeechMs: number;
  maxUtteranceSec: number;
  preRollMs: number;
  /** 절대 최소 임계값 (RMS) */
  minThreshold: number;
}

export const DEFAULT_VAD: VadOptions = {
  sampleRate: 16000,
  ratio: 2.6,
  pauseSeconds: 10,
  quickSilenceMs: 900,
  minSpeechMs: 220,
  maxUtteranceSec: 60,
  preRollMs: 400,
  minThreshold: 0.0035,
};

export class Endpointer {
  opts: VadOptions;
  noiseFloor = 0.003;
  /** 자비스가 말하는 중에는 임계값을 높여 자체 음성을 사용자 음성으로 오인하지 않게 한다 */
  thresholdBoost = 1;
  private speaking = false;
  private voicedMs = 0;
  private silenceMs = 0;
  private checkpointSent = false;
  private chunks: Float32Array[] = [];
  private chunkSamples = 0;
  private preRoll: Float32Array[] = [];
  private preRollSamples = 0;
  lastRms = 0;

  constructor(opts: Partial<VadOptions> = {}) {
    this.opts = { ...DEFAULT_VAD, ...opts };
  }

  get isSpeaking() { return this.speaking; }

  get threshold() {
    return Math.max(this.opts.minThreshold, this.noiseFloor * this.opts.ratio) * this.thresholdBoost;
  }

  setOptions(o: Partial<VadOptions>) { this.opts = { ...this.opts, ...o }; }

  reset() {
    this.speaking = false;
    this.voicedMs = 0;
    this.silenceMs = 0;
    this.checkpointSent = false;
    this.chunks = [];
    this.chunkSamples = 0;
  }

  /** 지금까지 녹음된 발화를 강제로 종료 (예: 버튼) */
  forceEnd(): VadEvent[] {
    if (!this.speaking) return [];
    const audio = this.collect();
    this.reset();
    return [{ type: 'end', audio, reason: 'forced' }];
  }

  private collect(): Float32Array {
    const out = new Float32Array(this.chunkSamples);
    let o = 0;
    for (const c of this.chunks) { out.set(c, o); o += c.length; }
    return out;
  }

  push(frame: Float32Array): VadEvent[] {
    const events: VadEvent[] = [];
    const ms = (frame.length / this.opts.sampleRate) * 1000;
    let s = 0;
    for (let i = 0; i < frame.length; i++) s += frame[i] * frame[i];
    const r = Math.sqrt(s / Math.max(1, frame.length));
    this.lastRms = r;
    const voiced = r > this.threshold;

    if (!this.speaking) {
      // 노이즈 플로어 학습: 내려갈 때는 빠르게, 올라갈 때는 천천히
      if (!voiced) {
        const a = r < this.noiseFloor ? 0.2 : 0.02;
        this.noiseFloor = Math.max(0.0005, this.noiseFloor * (1 - a) + r * a);
      } else {
        this.noiseFloor = this.noiseFloor * 0.999 + r * 0.001;
      }
      this.preRoll.push(frame);
      this.preRollSamples += frame.length;
      const maxPre = (this.opts.preRollMs / 1000) * this.opts.sampleRate;
      while (this.preRollSamples - this.preRoll[0].length > maxPre) this.preRollSamples -= this.preRoll.shift()!.length;

      if (voiced) {
        this.voicedMs += ms;
        if (this.voicedMs >= this.opts.minSpeechMs) {
          this.speaking = true;
          this.silenceMs = 0;
          this.checkpointSent = false;
          this.chunks = [...this.preRoll];
          this.chunkSamples = this.preRollSamples;
          this.preRoll = [];
          this.preRollSamples = 0;
          events.push({ type: 'speech-start' });
        }
      } else {
        this.voicedMs = Math.max(0, this.voicedMs - ms * 0.5);
      }
      return events;
    }

    // 발화 중
    this.chunks.push(frame);
    this.chunkSamples += frame.length;
    if (voiced) {
      this.silenceMs = 0;
      this.checkpointSent = false; // 다시 말하면 대기 시간 초기화
    } else {
      this.silenceMs += ms;
    }
    const durSec = this.chunkSamples / this.opts.sampleRate;
    if (durSec >= this.opts.maxUtteranceSec) {
      events.push({ type: 'end', audio: this.collect(), reason: 'max-length' });
      this.reset();
      return events;
    }
    if (!this.checkpointSent && this.silenceMs >= this.opts.quickSilenceMs && this.opts.quickSilenceMs < this.opts.pauseSeconds * 1000) {
      this.checkpointSent = true;
      events.push({ type: 'checkpoint', audio: this.collect(), silenceMs: this.silenceMs });
    }
    if (this.silenceMs >= this.opts.pauseSeconds * 1000) {
      const audio = this.collect();
      const speechSec = durSec - this.silenceMs / 1000;
      this.reset();
      if (speechSec * 1000 < this.opts.minSpeechMs) events.push({ type: 'discard', reason: 'too-short' });
      else events.push({ type: 'end', audio, reason: 'pause' });
    }
    return events;
  }
}

/** 녹음 끝의 긴 무음을 잘라 인식 속도를 높인다 */
export function trimTrailingSilence(audio: Float32Array, sampleRate: number, threshold: number, keepMs = 300): Float32Array {
  const win = Math.floor(sampleRate * 0.02);
  let end = audio.length;
  while (end - win > 0) {
    let s = 0;
    for (let i = end - win; i < end; i++) s += audio[i] * audio[i];
    if (Math.sqrt(s / win) > threshold) break;
    end -= win;
  }
  end = Math.min(audio.length, end + Math.floor((keepMs / 1000) * sampleRate));
  return audio.subarray(0, end);
}
