// 완성 영상 검수: 실제로 렌더링된 MP4를 다시 듣고(whisper) 다시 보고(얼굴 검출) 말풍선 위치·대사·번역·타이밍을 확인한다
import { join } from 'node:path';
import type { BubbleCue, Box, EditPlan, QaIssue, ShortsSettings, SourceAnalysis, Word } from './types';
import { probe, extractSpeechWav, frameGeom, audioStatFromWav, percentileDb } from './media';
import { transcribe } from './transcribe';
import { checkKorean } from './translate';
import { FaceDetector, overlapArea } from './vision';
import { placeBubble, placeSubtitle, safeArea, textWidth, utteranceById } from './bubbles';
import { run, type ShortsTools } from './tools';

export interface OutputObservation { audio?: import('./types').AudioStat; words: Word[]; faces: Map<number, Box[]>; probe: Awaited<ReturnType<typeof probe>>; maxDb: number; meanDb: number }

/** 출력 영상에서 대사(다시 인식)와 얼굴(다시 검출)을 관찰 */
export async function observeOutput(t: ShortsTools, video: string, faceVideo: string, times: number[], workDir: string, lang: string, detector: FaceDetector | null, signal?: AbortSignal): Promise<OutputObservation> {
  const pr = await probe(t, video);
  const wav = join(workDir, 'qa_audio.wav');
  await extractSpeechWav(t, video, wav, signal);
  const vd = await run(t.ffmpeg, ['-hide_banner', '-i', video, '-vn', '-af', 'volumedetect', '-f', 'null', '-']);
  const maxDb = Number(/max_volume:\s*(-?[\d.]+)/.exec(vd.stderr)?.[1] ?? -100);
  const meanDbv = Number(/mean_volume:\s*(-?[\d.]+)/.exec(vd.stderr)?.[1] ?? -100);
  const audio = audioStatFromWav(wav);
  const words = (await transcribe(t, wav, join(workDir, 'qa_whisper'), { signal, language: lang && lang !== 'auto' ? lang : 'auto', sentences: false })).words;
  const faces = new Map<number, Box[]>();
  if (detector) {
    const g = frameGeom(pr.width, pr.height, detector.size);
    for (const tm of times) {
      const raw = await frameBytes(t, faceVideo, tm, g, signal);
      if (!raw) continue;
      const k = 1 / g.scale;
      faces.set(Math.round(tm * 1000), (await detector.detect(raw, 0.7)).map((f) => ({ x: f.x * k, y: f.y * k, w: f.w * k, h: f.h * k })));
    }
  }
  return { audio, words, faces, probe: pr, maxDb, meanDb: meanDbv };
}

async function frameBytes(t: ShortsTools, video: string, tm: number, g: ReturnType<typeof frameGeom>, signal?: AbortSignal): Promise<Uint8Array | null> {
  const { spawn } = await import('node:child_process');
  return new Promise((resolve) => {
    const p = spawn(t.ffmpeg, ['-hide_banner', '-v', 'error', '-ss', tm.toFixed(3), '-i', video, '-frames:v', '1', '-vf', `scale=${g.scaledW}:${g.scaledH}:flags=area,pad=${g.size}:${g.size}:0:0:black`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true });
    const parts: Buffer[] = [];
    p.stdout.on('data', (d: Buffer) => parts.push(d));
    signal?.addEventListener('abort', () => p.kill('SIGKILL'), { once: true });
    p.on('close', () => { const b = Buffer.concat(parts); resolve(b.length >= g.size * g.size * 3 ? new Uint8Array(b.buffer, b.byteOffset, g.size * g.size * 3) : null); });
    p.on('error', () => resolve(null));
  });
}

export function cueCheckTimes(cues: BubbleCue[]): number[] {
  const ts: number[] = [];
  for (const c of cues) for (const f of c.frames) ts.push((f.start + f.end) / 2);
  return ts;
}

export interface CueVerdict { utteranceId: string; textMatch: number; offset: number | null; faceOverlap: number; speakerOk: boolean | null }

/**
 * 검사 + 자동 수정. cues를 직접 고치고, 고친 것이 있으면 changed=true (최종 렌더링을 다시 해야 함)
 */
export function verifyAndFix(cues: BubbleCue[], plan: EditPlan, sources: SourceAnalysis[], s: ShortsSettings, obs: OutputObservation | null): { issues: QaIssue[]; changed: boolean; verdicts: CueVerdict[]; checks: Record<string, number | string | boolean> } {
  const issues: QaIssue[] = [];
  const verdicts: CueVerdict[] = [];
  let changed = false;
  const W = s.width; const H = s.height;
  const checks: Record<string, number | string | boolean> = {};

  // 1) 출력 형식
  if (obs) {
    const p = obs.probe;
    checks.resolution = `${p.width}x${p.height}`; checks.fps = Math.round(p.fps * 100) / 100; checks.duration = Math.round(p.duration * 100) / 100;
    checks.videoCodec = p.videoCodec; checks.audioCodec = p.audioCodec ?? 'none'; checks.maxVolumeDb = obs.maxDb; checks.meanVolumeDb = obs.meanDb;
    if (p.width !== W || p.height !== H) issues.push({ level: 'error', code: 'resolution', message: `해상도 ${p.width}x${p.height} (기대 ${W}x${H})` });
    if (Math.abs(p.fps - s.fps) > 0.05) issues.push({ level: 'error', code: 'fps', message: `프레임 ${p.fps} (기대 ${s.fps})` });
    if (p.videoCodec !== 'h264' || p.audioCodec !== 'aac') issues.push({ level: 'error', code: 'codec', message: `코덱 ${p.videoCodec}/${p.audioCodec}` });
    if (Math.abs(p.duration - plan.duration) > 0.6) issues.push({ level: 'warn', code: 'duration', message: `길이 ${p.duration.toFixed(2)}초 (계획 ${plan.duration.toFixed(2)}초)` });
    if (obs.maxDb < -40) issues.push({ level: 'error', code: 'silent', message: `원본 소리가 거의 들리지 않음 (최대 ${obs.maxDb}dB)` });
  }

  // 2) 대사별 검사
  const sa = safeArea(W, H);
  let matched = 0; let checked = 0;
  for (let i = cues.length - 1; i >= 0; i--) {
    const c = cues[i];
    const u = utteranceById(sources, c.utteranceId);
    const v: CueVerdict = { utteranceId: c.utteranceId, textMatch: NaN, offset: null, faceOverlap: 0, speakerOk: null };
    if (!u) { issues.push({ level: 'error', code: 'no-source', message: `원본 대사가 없는 자막 제거: "${c.text}"`, fixed: true }); cues.splice(i, 1); changed = true; continue; }
    // 번역
    if (u.lang && !/^ko/i.test(u.lang)) {
      const bad = u.translationOk ? checkKorean(u.text, c.text) : '번역 실패';
      if (bad) issues.push({ level: 'warn', code: 'translation', message: `번역 확인 필요 (${bad}): "${u.text}" → "${c.text}"`, utteranceId: u.id });
    }
    // 표시 시간과 읽기 속도
    const dur = c.end - c.start;
    if (dur < 0.5) issues.push({ level: 'warn', code: 'short-cue', message: `자막이 ${dur.toFixed(2)}초만 보임: "${c.text}"`, utteranceId: u.id });
    const cps = c.text.replace(/\s/g, '').length / Math.max(0.1, dur);
    if (cps > 17) issues.push({ level: 'warn', code: 'reading-speed', message: `읽기 빠름 (초당 ${cps.toFixed(1)}자): "${c.text}"`, utteranceId: u.id });
    // 화면 밖으로 나간 말풍선
    for (const f of c.frames) {
      const b = f.box;
      if (b.x < 0 || b.y < 0 || b.x + b.w > W || b.y + b.h > H) { f.box = { ...b, x: Math.max(0, Math.min(W - b.w, b.x)), y: Math.max(0, Math.min(H - b.h, b.y)) }; issues.push({ level: 'warn', code: 'out-of-frame', message: `화면 밖 말풍선 위치 수정: "${c.text}"`, fixed: true }); changed = true; }
      if (b.y + b.h > sa.rect.y + sa.rect.h + 4) issues.push({ level: 'info', code: 'ui-zone', message: `쇼츠 하단 UI 영역에 가까움: "${c.text}"` });
    }
    // 실제 소리와 맞는지 (출력 영상을 다시 인식)
    if (obs) {
      checked++;
      const speed = plan.clips.find((cl) => c.start >= cl.outStart - 0.05 && c.start < cl.outEnd)?.speed ?? 1;
      const al = alignCue(u.words, u.start, c.start, speed, obs.words);
      v.textMatch = al.recall;
      const said = al.heard;
      if (al.recall >= 0.5) {
        matched++;
        // 시각 확인은 다시 인식한 단어 시각이 아니라 완성 영상 소리의 크기로 한다 (whisper 단어 시각은 ±0.5초 흔들림, 실측)
        if (obs.audio) {
          const on = speechOnset(obs.audio, c.start, c.end);
          v.offset = on.silentBefore ? on.offset : null;
          if (on.voiced < 0.25) issues.push({ level: 'warn', code: 'timing', message: `자막 시간에 말소리가 거의 없음 (${(on.voiced * 100).toFixed(0)}%): "${c.text}"`, utteranceId: u.id });
          else if (on.offset != null && on.offset > 0.35 && on.silentBefore) {
            // 소리가 나기 전에 자막이 먼저 뜨면 말 시작에 맞춘다 (끝은 그대로)
            const d = Math.min(on.offset - 0.05, c.end - c.start - 0.5);
            if (d > 0.05) {
              c.start += d; for (const f of c.frames) f.start = Math.max(f.start, c.start); c.frames = c.frames.filter((f) => f.end > f.start);
              issues.push({ level: 'warn', code: 'timing', message: `말 시작보다 ${d.toFixed(2)}초 먼저 뜨던 자막을 맞춤: "${c.text}"`, utteranceId: u.id, fixed: true });
              changed = true; v.offset = 0.05;
            }
          }
        }
      } else {
        // 다시 들었는데 대사가 들리지 않음 → 원래 인식 확신이 낮으면 지어낸 대사일 수 있어 제거
        const p = u.words.reduce((a, w) => a + w.p, 0) / Math.max(1, u.words.length);
        if (p < 0.55 && al.recall === 0) {
          issues.push({ level: 'error', code: 'unheard', message: `완성 영상에서 들리지 않는 대사 제거 (인식 확신 ${p.toFixed(2)}): "${u.text}"`, utteranceId: u.id, fixed: true });
          cues.splice(i, 1); changed = true; verdicts.push(v); continue;
        }
        issues.push({ level: 'warn', code: 'text-mismatch', message: `다시 인식한 대사와 차이 (단어 ${(al.recall * 100).toFixed(0)}% 일치): 원본 "${u.text}" / 다시 들은 "${said.slice(0, 80)}"`, utteranceId: u.id });
      }
      // 말풍선이 얼굴을 가리는지, 꼬리가 실제 화자 입을 향하는지 (렌더링된 화면에서 다시 검출한 얼굴 기준)
      for (const f of c.frames) {
        const det = obs.faces.get(Math.round(((f.start + f.end) / 2) * 1000));
        if (!det) continue;
        const ov = Math.max(0, ...det.map((d) => overlapArea(f.box, d) / Math.max(1, d.w * d.h)));
        v.faceOverlap = Math.max(v.faceOverlap, ov);
        if (c.kind === 'bubble' && f.mouth) {
          const sp = det.find((d) => f.mouth!.x >= d.x - d.w * 0.25 && f.mouth!.x <= d.x + d.w * 1.25 && f.mouth!.y >= d.y && f.mouth!.y <= d.y + d.h * 1.3);
          v.speakerOk = v.speakerOk === false ? false : !!sp;
        }
        if (ov > 0.08) {
          // 다시 배치: 검출된 얼굴을 피해서. 그래도 겹치면 일반 자막으로
          const size = { w: f.box.w, h: f.box.h };
          if (c.kind === 'bubble' && f.mouth) {
            const spk = det.find((d) => f.mouth!.x >= d.x && f.mouth!.x <= d.x + d.w) ?? det[0];
            const placed = placeBubble(size, spk, f.mouth, det, { W, H, prev: null });
            const ov2 = Math.max(0, ...det.map((d) => overlapArea(placed.box, d) / Math.max(1, d.w * d.h)));
            if (ov2 < 0.05) { f.box = placed.box; f.faces = det; f.tail = retail(placed.box, f.mouth, spk); }
            else toSubtitle(c, det, W, H);
          } else f.box = placeSubtitle(size, det, W, H);
          issues.push({ level: 'warn', code: 'face-overlap', message: `얼굴을 ${(ov * 100).toFixed(0)}% 가리던 자막 위치 수정: "${c.text}"`, utteranceId: u.id, fixed: true });
          changed = true;
          break;
        }
      }
      if (c.kind === 'bubble' && v.speakerOk === false) {
        toSubtitle(c, c.frames.flatMap((f) => obs.faces.get(Math.round(((f.start + f.end) / 2) * 1000)) ?? f.faces), W, H);
        issues.push({ level: 'warn', code: 'speaker-position', message: `화자 위치가 화면과 맞지 않아 일반 자막으로 변경: "${c.text}"`, utteranceId: u.id, fixed: true });
        changed = true;
      }
    }
    verdicts.push(v);
  }
  // 3) 겹치는 자막
  cues.sort((a, b) => a.start - b.start);
  for (let i = 0; i < cues.length - 1; i++) if (cues[i].end > cues[i + 1].start + 0.01) {
    cues[i].end = Math.max(cues[i].start + 0.3, cues[i + 1].start - 0.02);
    for (const f of cues[i].frames) f.end = Math.min(f.end, cues[i].end);
    cues[i].frames = cues[i].frames.filter((f) => f.end > f.start);
    changed = true;
  }
  // 4) 계획과 실제 대사 비교: 계획에 들어간 대사가 빠지지 않았는지
  const planned = new Set<string>();
  for (const clip of plan.clips) for (const u of sources[clip.source].utterances) if (u.start >= clip.start - 0.05 && u.end <= clip.end + 0.05) planned.add(u.id);
  const shown = new Set(cues.map((c) => c.utteranceId));
  for (const id of planned) if (!shown.has(id) && !issues.some((x) => x.utteranceId === id && x.code === 'unheard')) issues.push({ level: 'warn', code: 'missing-cue', message: `들리는 대사에 자막이 없음: ${utteranceById(sources, id)?.text ?? id}`, utteranceId: id });

  checks.cues = cues.length; checks.bubbles = cues.filter((c) => c.kind === 'bubble').length; checks.subtitles = cues.filter((c) => c.kind === 'subtitle').length;
  if (obs) { checks.audioTextMatchRate = checked ? Math.round((matched / checked) * 100) / 100 : 1; }
  const offsets = verdicts.map((v) => v.offset).filter((x): x is number => x != null);
  if (offsets.length) checks.meanAbsTimingOffset = Math.round((offsets.reduce((a, b) => a + Math.abs(b), 0) / offsets.length) * 1000) / 1000;
  checks.maxFaceOverlap = Math.round(Math.max(0, ...verdicts.map((v) => v.faceOverlap)) * 1000) / 1000;
  const sp = verdicts.filter((v) => v.speakerOk != null);
  if (sp.length) checks.speakerPositionOkRate = Math.round((sp.filter((v) => v.speakerOk).length / sp.length) * 100) / 100;
  return { issues, changed, verdicts, checks };
}

function retail(box: Box, mouth: { x: number; y: number }, face: Box) {
  // bubbles.ts의 꼬리 계산과 같게: 모듈 순환을 피하려고 간단히 다시 계산
  const cx = box.x + box.w / 2; const cy = box.y + box.h / 2;
  const dx = mouth.x - cx; const dy = mouth.y - cy;
  const side: 'top' | 'bottom' | 'left' | 'right' = Math.abs(dy) / box.h >= Math.abs(dx) / box.w ? (dy > 0 ? 'bottom' : 'top') : dx > 0 ? 'right' : 'left';
  const r = Math.min(28, box.h / 3); const half = 18;
  const at = side === 'top' || side === 'bottom' ? Math.max(box.x + r + half, Math.min(box.x + box.w - r - half, mouth.x)) : Math.max(box.y + r + half, Math.min(box.y + box.h - r - half, mouth.y));
  const base = side === 'top' || side === 'bottom' ? { x: at, y: side === 'bottom' ? box.y + box.h : box.y } : { x: side === 'right' ? box.x + box.w : box.x, y: at };
  const vx = mouth.x - base.x; const vy = mouth.y - base.y; const d = Math.hypot(vx, vy) || 1;
  let len = Math.min(70, d * 0.6);
  const inside = (p: { x: number; y: number }) => p.x > face.x && p.x < face.x + face.w && p.y > face.y && p.y < face.y + face.h;
  let tip = { x: base.x + (vx / d) * len, y: base.y + (vy / d) * len };
  while (inside(tip) && len > 14) { len -= 6; tip = { x: base.x + (vx / d) * len, y: base.y + (vy / d) * len }; }
  return { side, at, tip };
}

function toSubtitle(c: BubbleCue, faces: Box[], W: number, H: number) {
  const fs = Math.round(W * 0.06);
  const w = Math.max(...c.lines.map((l) => textWidth(l, fs))) + fs * 1.2; const h = c.lines.length * fs * 1.22 + fs * 0.8;
  c.kind = 'subtitle'; c.fontSize = fs;
  c.frames = [{ start: c.start, end: c.end, box: placeSubtitle({ w, h }, faces, W, H), tail: null, mouth: null, faces }];
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

/**
 * 원래 대사의 단어 순서를 완성 영상에서 다시 들은 단어들과 맞춰 본다 (순서를 지키는 최장 공통 부분열).
 * recall: 원래 단어 중 다시 들린 비율, offset: 맞은 단어들의 (실제 들린 시각 - 자막이 기대한 시각) 중앙값
 */
export function alignCue(words: Word[], uStart: number, cueStart: number, speed: number, heard: Word[]): { recall: number; offset: number | null; matched: number; heard: string } {
  const A = words.map((w) => ({ t: norm(w.text), exp: cueStart + (w.start - uStart) / speed })).filter((x) => x.t);
  if (!A.length) return { recall: 1, offset: null, matched: 0, heard: '' };
  const lo = A[0].exp - 1.5; const hi = A[A.length - 1].exp + 1.5;
  const B = heard.filter((w) => w.end > lo && w.start < hi).map((w) => ({ t: norm(w.text), s: w.start })).filter((x) => x.t);
  const n = A.length; const m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) dp[i][j] = A[i - 1].t === B[j - 1].t ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  const pairs: Array<[number, number]> = [];
  for (let i = n, j = m; i > 0 && j > 0;) {
    if (A[i - 1].t === B[j - 1].t && dp[i][j] === dp[i - 1][j - 1] + 1) { pairs.push([i - 1, j - 1]); i--; j--; }
    else if (dp[i - 1][j] >= dp[i][j - 1]) i--; else j--;
  }
  const offs = pairs.map(([i, j]) => B[j].s - A[i].exp).sort((x, y) => x - y);
  const need = n <= 2 ? 1 : 2;
  return { recall: pairs.length / n, offset: offs.length >= need ? offs[Math.floor(offs.length / 2)] : null, matched: pairs.length, heard: B.map((x) => x.t).join(' ') };
}

/** 자막 구간의 말소리 비율과, 자막 시작 뒤 실제 말소리가 시작되는 시각 차이 */
export function speechOnset(a: import('./types').AudioStat, start: number, end: number): { voiced: number; offset: number | null; silentBefore: boolean } {
  const noise = percentileDb(a, 0.1);
  const th = Math.max(noise + 12, percentileDb(a, 0.5) - 6);
  const idx = (t: number) => Math.max(0, Math.min(a.db.length - 1, Math.floor(t / a.hop)));
  const i0 = idx(start); const i1 = idx(end);
  let v = 0; for (let i = i0; i <= i1; i++) if (a.db[i] >= th) v++;
  const voiced = v / Math.max(1, i1 - i0 + 1);
  // 자막 시작 0.3초 전부터 조용했는지
  let silentBefore = true; for (let i = idx(start - 0.3); i < i0; i++) if (a.db[i] >= th) silentBefore = false;
  let first = -1; for (let i = idx(start - 0.3); i <= i1; i++) if (a.db[i] >= th && a.db[Math.min(a.db.length - 1, i + 1)] >= th) { first = i; break; }
  return { voiced, offset: first >= 0 ? first * a.hop - start : null, silentBefore };
}
