// PCM16 WAV 인코딩/디코딩 및 리샘플링 (브라우저와 Node 양쪽에서 사용)

export interface PcmAudio {
  sampleRate: number;
  samples: Float32Array; // mono, -1..1
}

export function encodeWav(audio: PcmAudio): Uint8Array {
  const { sampleRate, samples } = audio;
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); w(8, 'WAVE');
  w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

/** PCM 8/16/32bit, 모노/스테레오 WAV를 모노 Float32로 디코드 */
export function decodeWav(bytes: Uint8Array): PcmAudio {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('WAV 형식이 아닙니다');
  let off = 12;
  let fmt = { format: 1, channels: 1, sampleRate: 16000, bits: 16 };
  let dataOff = -1;
  let dataLen = 0;
  while (off + 8 <= bytes.byteLength) {
    const id = tag(off);
    const len = v.getUint32(off + 4, true);
    if (id === 'fmt ') {
      fmt = { format: v.getUint16(off + 8, true), channels: v.getUint16(off + 10, true), sampleRate: v.getUint32(off + 12, true), bits: v.getUint16(off + 22, true) };
    } else if (id === 'data') {
      dataOff = off + 8;
      dataLen = Math.min(len === 0xffffffff || len === 0 ? bytes.byteLength - dataOff : len, bytes.byteLength - dataOff);
      break;
    }
    off += 8 + len + (len % 2);
  }
  if (dataOff < 0) throw new Error('WAV data 청크가 없습니다');
  const bps = fmt.bits / 8;
  const frames = Math.floor(dataLen / (bps * fmt.channels));
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < fmt.channels; c++) {
      const p = dataOff + (i * fmt.channels + c) * bps;
      let s = 0;
      if (fmt.format === 3 && fmt.bits === 32) s = v.getFloat32(p, true);
      else if (fmt.bits === 16) s = v.getInt16(p, true) / 32768;
      else if (fmt.bits === 8) s = (v.getUint8(p) - 128) / 128;
      else if (fmt.bits === 32) s = v.getInt32(p, true) / 2147483648;
      else if (fmt.bits === 24) { const x = (v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getInt8(p + 2) << 16)); s = x / 8388608; }
      sum += s;
    }
    out[i] = sum / fmt.channels;
  }
  return { sampleRate: fmt.sampleRate, samples: out };
}

export function resample(audio: PcmAudio, targetRate: number): PcmAudio {
  if (audio.sampleRate === targetRate) return audio;
  const ratio = audio.sampleRate / targetRate;
  const len = Math.floor(audio.samples.length / ratio);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const i1 = Math.min(i0 + 1, audio.samples.length - 1);
    const f = x - i0;
    out[i] = audio.samples[i0] * (1 - f) + audio.samples[i1] * f;
  }
  return { sampleRate: targetRate, samples: out };
}

/**
 * 피치를 factor 배로 바꾼다 (재생 속도도 같은 비율로 변함).
 * TTS를 미리 1/factor 배 빠르게 합성한 뒤 이 함수를 쓰면 속도는 그대로, 목소리만 낮아진다(중저음).
 */
export function pitchShiftByResample(audio: PcmAudio, factor: number, outRate = 24000): PcmAudio {
  return resample({ sampleRate: audio.sampleRate * factor, samples: audio.samples }, outRate);
}

/** 작은 목소리도 인식되도록 최대 음량을 정규화 (최대 증폭 제한) */
export function normalizePeak(samples: Float32Array, target = 0.7, maxGain = 12): Float32Array {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (peak < 1e-5) return samples;
  const g = Math.min(maxGain, target / peak);
  if (g <= 1.01 && g >= 0.99) return samples;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * g;
  return out;
}

export function rms(samples: Float32Array): number {
  let s = 0;
  for (let i = 0; i < samples.length; i++) s += samples[i] * samples[i];
  return Math.sqrt(s / Math.max(1, samples.length));
}
