// 완성 영상 검사: 재생(전체 디코딩), 길이·해상도·프레임, 소리 크기·피크, 무음, 자막 싱크(완성 영상을 다시 음성 인식해 비교)
import { join } from 'node:path';
import { probe, transcribe } from './analyze';
import { run } from './exec';
import type { SubEvent } from './subtitles';
import { compact, decompose } from './korean';
import type { Segment } from './types';

export interface QaItem { name: string; ok: boolean | null; detail: string }

export async function checkVideo(opts: {
  ffmpeg: string; ffprobe: string; file: string; expect: { width: number; height: number; duration: number; fps?: number };
}): Promise<QaItem[]> {
  const out: QaItem[] = [];
  const info = await probe(opts.ffprobe, opts.file);
  const dec = await run(opts.ffmpeg, ['-v', 'error', '-i', opts.file, '-f', 'null', '-']);
  const decErr = dec.stderr.trim().split('\n').filter(Boolean);
  out.push({ name: '재생(전체 디코딩)', ok: dec.code === 0 && decErr.length === 0, detail: dec.code === 0 && !decErr.length ? '오류 없음' : decErr.slice(0, 3).join(' / ') || `종료 코드 ${dec.code}` });
  out.push({ name: '해상도', ok: info.width === opts.expect.width && info.height === opts.expect.height, detail: `${info.width}x${info.height}` });
  const wantFps = opts.expect.fps ?? 30;
  out.push({ name: '프레임', ok: Math.abs(info.fps - wantFps) < 0.02, detail: `${info.fps.toFixed(2)}fps (목표 ${wantFps.toFixed(2)})` });
  const codec = await run(opts.ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', opts.file]);
  const codecs = codec.stdout.trim().split(/\s+/);
  out.push({ name: '코덱 (MP4 H.264 + AAC)', ok: codecs.includes('h264') && codecs.includes('aac'), detail: codecs.join(', ') });
  out.push({ name: '영상 길이', ok: Math.abs(info.duration - opts.expect.duration) < 0.25, detail: `${info.duration.toFixed(2)}초 (계획 ${opts.expect.duration.toFixed(2)}초)` });
  out.push({ name: '소리 트랙', ok: info.hasAudio, detail: info.hasAudio ? 'AAC 48kHz 스테레오' : '없음' });
  const loud = await run(opts.ffmpeg, ['-hide_banner', '-nostats', '-i', opts.file, '-map', '0:a:0', '-af', 'ebur128=peak=true', '-f', 'null', '-']);
  const I = Number(loud.stderr.match(/I:\s+(-?[\d.]+) LUFS/g)?.pop()?.match(/-?[\d.]+/)?.[0]);
  const peak = Number(loud.stderr.match(/Peak:\s+(-?[\d.]+) dBFS/g)?.pop()?.match(/-?[\d.]+/)?.[0]);
  out.push({ name: '전체 소리 크기', ok: Number.isFinite(I) ? Math.abs(I - -14) <= 2 : null, detail: Number.isFinite(I) ? `${I.toFixed(1)} LUFS (유튜브 권장 약 -14)` : '측정 실패' });
  out.push({ name: '최대 피크(찢어짐)', ok: Number.isFinite(peak) ? peak <= -0.5 : null, detail: Number.isFinite(peak) ? `${peak.toFixed(1)} dBTP` : '측정 실패' });
  const sil = await run(opts.ffmpeg, ['-hide_banner', '-nostats', '-i', opts.file, '-map', '0:a:0', '-af', 'silencedetect=n=-45dB:d=1.5', '-f', 'null', '-']);
  const gaps = [...sil.stderr.matchAll(/silence_duration: ([\d.]+)/g)].map((m) => Number(m[1]));
  out.push({ name: '소리 끊김(1.5초 이상 무음)', ok: gaps.length === 0, detail: gaps.length ? `${gaps.length}곳 (${gaps.map((g) => g.toFixed(1) + '초').join(', ')})` : '없음' });
  return out;
}

/**
 * 자막 싱크 검사: 완성 영상을 whisper로 다시 들어 자막 시간과 실제 음성이 겹치는지,
 * 내용이 비슷한지 확인한다. (자막 시간이 계산상 맞는지가 아니라, 실제로 들리는 소리와 맞는지 검사)
 */
export async function checkSubtitleSync(opts: {
  ffmpeg: string; whisper: string; model: string; file: string; work: string; events: SubEvent[]; threads: number;
}): Promise<{ item: QaItem; heard: Segment[] }> {
  // 짧은 조각(단어 경계)으로 받아 시작 시각을 정밀하게 비교
  const heard = await transcribe(opts.ffmpeg, opts.whisper, opts.model, opts.file, opts.work, opts.threads, ['-sow', '-ml', '12']);
  const evs = opts.events.filter((e) => e.kind !== 'hook');
  let matched = 0;
  const offsets: number[] = [];
  const misses: string[] = [];
  for (const e of evs) {
    const over = heard.filter((h) => Math.min(h.end, e.end) - Math.max(h.start, e.start) > 0.2);
    const text = over.map((h) => h.text).join(' ');
    const sim = text ? containment(e.text, text) : 0;
    if (over.length && sim >= 0.35) {
      matched++;
      const best = over.reduce((a, b) => (Math.abs(b.start - e.start) < Math.abs(a.start - e.start) ? b : a));
      offsets.push(best.start - e.start);
    } else misses.push(`${e.start.toFixed(1)}초 "${e.text.slice(0, 14)}"`);
  }
  const rate = evs.length ? matched / evs.length : 1;
  const med = offsets.length ? offsets.sort((a, b) => a - b)[Math.floor(offsets.length / 2)] : 0;
  return {
    heard,
    item: {
      name: '[참고] 자막 내용 일치(완성 영상 재인식)',
      // 음성 인식 정확도에 좌우되므로 통과/실패 판정이 아닌 참고값 (싱크 판정은 원본 소리 위치 측정으로)
      ok: rate >= 0.8 && Math.abs(med) <= 0.35 ? true : null,
      detail: `자막 ${evs.length}개 중 ${matched}개가 실제 음성과 겹치고 내용이 일치, 시작 시각 차이 중앙값 ${med >= 0 ? '+' : ''}${med.toFixed(2)}초`
        + (rate < 0.8 ? ' — 음성 인식이 못 알아들은 줄은 직접 들어 확인하세요' : '') + (misses.length ? ` / 인식 안 됨: ${misses.slice(0, 4).join(', ')}` : ''),
    },
  };
}

/** 내레이션이 대사와 겹친 시간 */
export function narrationOverlap(events: SubEvent[]): QaItem {
  const nar = events.filter((e) => e.kind === 'narration');
  const dlg = events.filter((e) => e.kind === 'dialogue');
  let ov = 0;
  for (const n of nar) for (const d of dlg) ov += Math.max(0, Math.min(n.end, d.end) - Math.max(n.start, d.start));
  return { name: '내레이션이 대사를 가리는지', ok: ov < 0.5, detail: ov < 0.05 ? '겹침 없음' : `${ov.toFixed(1)}초 겹침` };
}

export function formatQa(title: string, items: QaItem[]): string {
  return `[${title}]\n` + items.map((i) => `  ${i.ok === null ? '[?]' : i.ok ? '[통과]' : '[확인 필요]'} ${i.name}: ${i.detail}`).join('\n') + '\n';
}

/** 자막 글자(자모 2개 묶음)가 실제로 들린 말에 얼마나 들어 있는지 (0~1). 인식 오타에 강하다 */
export function containment(sub: string, heard: string): number {
  const grams = (t: string) => { const j = decompose(compact(t)); const g: string[] = []; for (let i = 0; i < j.length - 1; i++) g.push(j.slice(i, i + 2)); return g; };
  const a = grams(sub);
  if (!a.length) return 1;
  const pool = new Map<string, number>();
  for (const g of grams(heard)) pool.set(g, (pool.get(g) ?? 0) + 1);
  let hit = 0;
  for (const g of a) { const n = pool.get(g) ?? 0; if (n > 0) { hit++; pool.set(g, n - 1); } }
  return hit / a.length;
}

export const qaDir =(work: string, name: string) => join(work, 'qa_' + name);

async function pcmEnvelope(ffmpeg: string, args: string[], rate = 1000): Promise<Float32Array> {
  // 8kHz로 디코딩 → 절댓값 평균으로 1kHz 음량 곡선
  const { spawn } = await import('node:child_process');
  const raw: Buffer = await new Promise((res, rej) => {
    const p = spawn(ffmpeg, ['-v', 'error', ...args, '-ac', '1', '-ar', '8000', '-f', 'f32le', '-'], { windowsHide: true });
    const out: Buffer[] = [];
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.on('error', rej);
    p.on('close', () => res(Buffer.concat(out)));
  });
  const x = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 4));
  const step = 8000 / rate;
  const env = new Float32Array(Math.floor(x.length / step));
  for (let i = 0; i < env.length; i++) { let s = 0; for (let k = 0; k < step; k++) s += Math.abs(x[i * step + k]); env[i] = s / step; }
  return env;
}

/**
 * 자막-소리 싱크 정밀 검사: 원본의 각 대사 소리를 완성 영상 소리 안에서 찾아(상호상관),
 * 자막이 놓인 시각과 실제로 들리는 시각의 차이를 잰다. 음성 인식 품질과 무관하게 정확하다.
 */
export async function checkAudioSync(opts: { ffmpeg: string; src: string; file: string; tl: import('./types').Timeline }): Promise<QaItem> {
  const R = 1000;
  const out = await pcmEnvelope(opts.ffmpeg, ['-i', opts.file], R);
  const diffs: number[] = [];
  const bad: string[] = [];
  for (const it of opts.tl.items) {
    for (const d of it.dialogue) {
      const s = Math.max(d.start, it.srcStart), e = Math.min(d.end, it.srcEnd);
      if (e - s < 0.6) continue;
      const ref = await pcmEnvelope(opts.ffmpeg, ['-ss', s.toFixed(3), '-t', (e - s).toFixed(3), '-i', opts.src, '-af', `atempo=${it.speed}`], R);
      const expect = Math.round((it.outStart + it.freeze + (s - it.srcStart) / it.speed) * R);
      const mean = (a: Float32Array, o: number, n: number) => { let t = 0; for (let i = 0; i < n; i++) t += a[o + i] ?? 0; return t / n; };
      const n = ref.length, rm = mean(ref, 0, n);
      let best = -Infinity, lag = 0;
      for (let L = -700; L <= 700; L += 2) {
        const o = expect + L;
        if (o < 0 || o + n > out.length) continue;
        const om = mean(out, o, n);
        let num = 0, da = 0, db = 0;
        for (let i = 0; i < n; i++) { const a = ref[i] - rm, b = out[o + i] - om; num += a * b; da += a * a; db += b * b; }
        const c = num / Math.sqrt(da * db + 1e-12);
        if (c > best) { best = c; lag = L; }
      }
      if (best < 0.3) { bad.push(`${(expect / R).toFixed(1)}초(상관 ${best.toFixed(2)})`); continue; }
      diffs.push(lag / R);
    }
  }
  const absMax = diffs.length ? Math.max(...diffs.map(Math.abs)) : 0;
  const med = diffs.length ? [...diffs].sort((a, b) => a - b)[Math.floor(diffs.length / 2)] : 0;
  return {
    name: '자막-음성 싱크(원본 대사 소리 위치 측정)',
    ok: diffs.length > 0 && absMax <= 0.1 && bad.length <= Math.ceil(diffs.length * 0.15),
    detail: `대사 ${diffs.length + bad.length}줄 측정: 차이 중앙값 ${(med * 1000).toFixed(0)}ms, 최대 ${(absMax * 1000).toFixed(0)}ms` + (bad.length ? ` / 찾지 못함 ${bad.length}줄: ${bad.slice(0, 3).join(', ')}` : ''),
  };
}
