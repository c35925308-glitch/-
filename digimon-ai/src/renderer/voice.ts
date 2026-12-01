// 음성 알림(TTS, Windows 내장 음성)과 음성 명령 녹음 (16kHz WAV → 로컬 whisper.cpp)
let enabled = true;
let rate = 1;
const queue: { text: string; priority: number }[] = [];
let speaking = false;

export function configureTts(on: boolean, r: number) { enabled = on; rate = r; if (!on) { speechSynthesis.cancel(); queue.length = 0; } }

function koVoice(): SpeechSynthesisVoice | undefined {
  const vs = speechSynthesis.getVoices();
  return vs.find((v) => v.lang?.toLowerCase().startsWith('ko')) ?? undefined;
}

export function speak(text: string, priority = 5) {
  if (!enabled || !('speechSynthesis' in window)) return;
  if (priority <= 1) { speechSynthesis.cancel(); queue.length = 0; speaking = false; }
  queue.push({ text, priority });
  queue.sort((a, b) => a.priority - b.priority);
  if (queue.length > 5) queue.length = 5;
  pump();
}

function pump() {
  if (speaking) return;
  const next = queue.shift();
  if (!next) return;
  const u = new SpeechSynthesisUtterance(next.text);
  u.lang = 'ko-KR'; u.rate = rate;
  const v = koVoice(); if (v) u.voice = v;
  speaking = true;
  u.onend = u.onerror = () => { speaking = false; pump(); };
  speechSynthesis.speak(u);
}

export function encodeWav16k(samples: Float32Array, rateIn: number): Uint8Array {
  const ratio = rateIn / 16000;
  const n = Math.floor(samples.length / ratio);
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const s = samples[Math.floor(i * ratio)];
    pcm[i] = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
  }
  const buf = new ArrayBuffer(44 + pcm.byteLength);
  const v = new DataView(buf);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + pcm.byteLength, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, pcm.byteLength, true);
  new Uint8Array(buf, 44).set(new Uint8Array(pcm.buffer));
  return new Uint8Array(buf);
}

/** 마이크로 ms 동안 녹음 */
export async function record(ms = 3500): Promise<Uint8Array> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  proc.onaudioprocess = (e) => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
  src.connect(proc); proc.connect(ctx.destination);
  await new Promise((r) => setTimeout(r, ms));
  proc.disconnect(); src.disconnect(); stream.getTracks().forEach((t) => t.stop());
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const all = new Float32Array(total);
  let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
  const rateIn = ctx.sampleRate;
  await ctx.close();
  return encodeWav16k(all, rateIn);
}
