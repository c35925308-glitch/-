// whisper.cpp 실제 대사 인식
// 영상에 실제로 들리는 말만 남긴다: 무음 구간 환각, 반복 문장, "시청해 주셔서 감사합니다" 류 상투 환각은 제거.
import { existsSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { deflateRawSync } from 'node:zlib';
import { whisperModel, whisperPath } from './config.ts';
import { run } from './exec.ts';
import { rangeLoudness } from './audio.ts';
import type { SoundEvent, SpeechSegment, Word } from './types.ts';

interface WToken { text: string; offsets: { from: number; to: number }; p: number }
interface WSeg { offsets: { from: number; to: number }; text: string; tokens?: WToken[] }
interface WJson { result?: { language?: string }; transcription: WSeg[] }

/** whisper 표준 환각 판별: 같은 패턴이 반복되는 문장은 압축률이 비정상적으로 높다 (기준 2.4) */
export function compressionRatio(text: string): number {
  const b = Buffer.from(text, 'utf8');
  return b.length / Math.max(1, deflateRawSync(b).length);
}

export interface TranscribeResult { language: string | null; segments: SpeechSegment[]; sounds: SoundEvent[]; dropped: Array<{ text: string; reason: string }> }

const HALLUCINATIONS = [
  /thank(s| you) for watching/i, /please subscribe/i, /subtitles? (by|provided)/i, /amara\.org/i, /^\s*you\s*$/i,
  /ご視聴ありがとうございました/, /チャンネル登録/, /字幕/, /請不吝點贊/, /订阅/, /시청해\s*주셔서/, /구독과\s*좋아요/,
  /untertitel/i, /sous-titres/i,
];

const SOUND_TAG = /^[\s]*[[(（【♪*](.*?)[\])）】♪*]?[\s.]*$/;

export function classifySound(raw: string): SoundEvent['kind'] | null {
  const t = raw.toLowerCase();
  if (/laugh|chuckl|giggl|웃음|笑/.test(t)) return 'laugh';
  if (/applause|clapping|cheer|박수|拍手/.test(t)) return 'applause';
  if (/music|♪|음악|音楽|音乐|singing/.test(t)) return 'music';
  if (/scream|shout|yell|gasp|비명|悲鳴/.test(t)) return 'scream';
  if (/^\s*[[(（【♪*]/.test(raw)) return 'other';
  return null;
}

const CJK_LANGS = new Set(['ja', 'zh', 'th', 'lo', 'my', 'km', 'yue']);

export function parseWhisperJson(j: WJson, loudness: number[] | null, opts: { minConfidence?: number; silenceDb?: number } = {}): TranscribeResult {
  const lang = j.result?.language ?? null;
  const minConf = opts.minConfidence ?? 0.3;
  const silence = opts.silenceDb ?? -48;
  const segments: SpeechSegment[] = [];
  const sounds: SoundEvent[] = [];
  const dropped: TranscribeResult['dropped'] = [];
  let prevText = ''; let repeat = 0;
  j.transcription.forEach((s, i) => {
    const start = s.offsets.from / 1000; const end = s.offsets.to / 1000;
    const rawText = s.text.trim();
    if (!rawText) return;
    // 소리 표시 ([Laughter] 등): 대사가 아니므로 말풍선에 쓰지 않는다
    const whole = SOUND_TAG.exec(rawText);
    const kind = classifySound(rawText);
    if (whole && kind && /^[\s]*[[(（【♪*]/.test(rawText)) { sounds.push({ t: start, end, kind, raw: rawText }); return; }
    const toks = (s.tokens ?? []).filter((t) => !/^\[_/.test(t.text) && !/^<\|/.test(t.text));
    // 문장 안에 섞인 소리 표시 제거
    let text = rawText.replace(/[[(（【][^\])）】]{1,40}[\])）】]/g, (m) => { const k = classifySound(m); if (k) sounds.push({ t: start, end, kind: k, raw: m }); return ' '; })
      .replace(/♪+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text || !/[\p{L}\p{N}]/u.test(text)) return;
    const conf = toks.length ? toks.reduce((a, t) => a + (t.p ?? 0), 0) / toks.length : 0.5;
    const loud = loudness ? rangeLoudness(loudness, start, end) : 0;
    if (conf < minConf) { dropped.push({ text, reason: `인식 신뢰도 낮음 (${conf.toFixed(2)})` }); return; }
    if (loudness && loud < silence) { dropped.push({ text, reason: `무음 구간 (${loud.toFixed(0)}dB) - 영상에 없는 대사로 판단` }); return; }
    if (HALLUCINATIONS.some((r) => r.test(text)) && (conf < 0.75 || loud < silence + 10)) { dropped.push({ text, reason: '자막 환각 문구' }); return; }
    if (text.length >= 24 && compressionRatio(text) > 2.4) { dropped.push({ text: text.slice(0, 80), reason: `같은 패턴 반복 (압축률 ${compressionRatio(text).toFixed(1)}) - 환각` }); return; }
    if (text === prevText) { repeat++; if (repeat >= 2) { dropped.push({ text, reason: '같은 문장 반복(환각)' }); return; } } else { repeat = 0; prevText = text; }
    const words = buildWords(toks, lang);
    segments.push({ id: `s${i}`, start, end: Math.max(end, start + 0.2), text, lang: lang ?? 'auto', words, confidence: Number(conf.toFixed(3)) });
  });
  return { language: lang, segments, sounds, dropped };
}

export function buildWords(toks: WToken[], lang: string | null): Word[] {
  const words: Word[] = [];
  const cjk = lang ? CJK_LANGS.has(lang) : false;
  for (const t of toks) {
    const txt = t.text;
    if (!txt) continue;
    const startsNew = cjk || /^\s/.test(txt) || !words.length;
    const st = t.offsets.from / 1000; const en = t.offsets.to / 1000;
    if (startsNew || !words.length) words.push({ text: cjk ? txt : txt.trim(), start: st, end: en, p: t.p });
    else { const w = words[words.length - 1]; w.text += txt; w.end = en; w.p = Math.min(w.p, t.p); }
  }
  return words.filter((w) => w.text.trim().length > 0);
}

export interface WhisperStatus { ok: boolean; bin: string | null; model: string | null; detail: string }
export function whisperStatus(): WhisperStatus {
  const bin = whisperPath(); const model = whisperModel();
  if (!bin) return { ok: false, bin, model, detail: 'whisper-cli 실행 파일이 없습니다 (INSTALL_WINDOWS.bat 실행 또는 tools\\whisper 폴더에 넣기)' };
  if (!model) return { ok: false, bin, model, detail: 'whisper 모델(ggml-*.bin)이 없습니다 (npm run models)' };
  return { ok: true, bin, model, detail: `whisper.cpp 준비됨 (${model.split(/[\\/]/).pop()})` };
}

export async function transcribe(wav16k: string, outBase: string, opts: { language?: string; loudness?: number[] | null; onProgress?: (p: number) => void; signal?: AbortSignal } = {}): Promise<TranscribeResult> {
  const st = whisperStatus();
  if (!st.ok) throw new Error(st.detail);
  const threads = String(Math.max(2, Math.min(8, cpus().length - 1)));
  const args = ['-m', st.model!, '-f', wav16k, '-l', opts.language && opts.language !== 'auto' ? opts.language : 'auto', '-ojf', '-of', outBase, '-t', threads, '-pp', '-sow', '-ml', '0'];
  // 무음 구간을 건너뛰는 VAD 모델이 있으면 사용 (환각 감소)
  const r = await run(st.bin!, args, {
    signal: opts.signal,
    onStderrLine: (l) => { const m = /progress\s*=\s*(\d+)%/.exec(l); if (m) opts.onProgress?.(Number(m[1])); },
  });
  const jf = `${outBase}.json`;
  if (r.code !== 0 || !existsSync(jf)) throw new Error(`whisper.cpp 음성 인식 실패 (코드 ${r.code})\n${r.stderr.split('\n').slice(-5).join('\n')}`);
  const j = JSON.parse(readFileSync(jf, 'utf8')) as WJson;
  return parseWhisperJson(j, opts.loudness ?? null);
}
