// 원본 영상 분석: 기본 정보, 장면 전환, 소리 크기, 무음, 대사(whisper.cpp 또는 사용자 자막)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mustRun, run } from './exec';
import { cleanSegments, parseSrt, toSrt } from './text';
import type { Analysis, MediaInfo, Segment } from './types';

export async function probe(ffprobe: string, file: string): Promise<MediaInfo> {
  const r = await mustRun('FFprobe 영상 정보 읽기', ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const j = JSON.parse(r.stdout) as { format?: { duration?: string }; streams?: Array<Record<string, string | number>> };
  const v = j.streams?.find((s) => s.codec_type === 'video');
  if (!v) throw new Error('영상 트랙이 없는 파일입니다: ' + file);
  const [n, d] = String(v.avg_frame_rate ?? v.r_frame_rate ?? '30/1').split('/').map(Number);
  // 세로로 찍힌 휴대폰 영상은 회전 정보가 붙어 있다
  const rot = Math.abs(Number((v as Record<string, unknown>).rotation ?? 0)) % 180 === 90;
  const w = Number(v.width), h = Number(v.height);
  return {
    duration: Number(j.format?.duration ?? v.duration ?? 0),
    width: rot ? h : w,
    height: rot ? w : h,
    fps: d ? n / d : 30,
    hasAudio: !!j.streams?.some((s) => s.codec_type === 'audio'),
  };
}

/** 장면 전환 시각 (작게 줄인 화면으로 계산해 빠르게) */
export async function detectScenes(ffmpeg: string, file: string): Promise<number[]> {
  const r = await mustRun('장면 전환 감지', ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-map', '0:v:0', '-vf', "scale=320:-2,select='gt(scene,0.08)',metadata=print:file=-", '-an', '-f', 'null', '-']);
  const found: Array<{ t: number; score: number }> = [];
  let t = -1;
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/pts_time:([\d.]+)/);
    if (m) t = Number(m[1]);
    const sc = line.match(/lavfi\.scene_score=([\d.]+)/);
    if (sc && t >= 0) found.push({ t, score: Number(sc[1]) });
  }
  // 보통은 0.25 이상이 확실한 컷. 어두운 화면이 많아 거의 안 잡히면 기준을 낮춘다
  const info = await probe(ffmpeg.replace(/ffmpeg(\.exe)?$/i, (_m, e) => 'ffprobe' + (e ?? '')), file).catch(() => null);
  const strong = found.filter((x) => x.score >= 0.25);
  const enough = info ? strong.length >= info.duration / 30 : strong.length > 0;
  return (enough ? strong : found.filter((x) => x.score >= 0.1)).map((x) => x.t);
}

/** 0.5초 단위 소리 크기 */
export async function measureLoudness(ffmpeg: string, file: string): Promise<number[]> {
  const r = await mustRun('소리 크기 분석', ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-map', '0:a:0', '-af',
    'aresample=16000,asetnsamples=8000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-', '-f', 'null', '-']);
  const out: number[] = [];
  for (const m of r.stdout.matchAll(/lavfi\.astats\.Overall\.RMS_level=(-?[\d.]+|-inf)/g)) out.push(m[1] === '-inf' ? -90 : Math.max(-90, Number(m[1])));
  return out;
}

export async function detectSilences(ffmpeg: string, file: string): Promise<Array<[number, number]>> {
  const r = await mustRun('무음 구간 감지', ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-map', '0:a:0', '-af', 'silencedetect=n=-38dB:d=0.6', '-f', 'null', '-']);
  const out: Array<[number, number]> = [];
  let start: number | null = null;
  for (const line of r.stderr.split('\n')) {
    const s = line.match(/silence_start: (-?[\d.]+)/);
    const e = line.match(/silence_end: ([\d.]+)/);
    if (s) start = Math.max(0, Number(s[1]));
    if (e && start !== null) { out.push([start, Number(e[1])]); start = null; }
  }
  return out;
}

/** whisper.cpp로 한국어 대사 인식 (whisper-cli, 로컬 처리) */
export async function transcribe(ffmpeg: string, whisper: string, model: string, file: string, work: string, threads: number, extra: string[] = []): Promise<Segment[]> {
  return (await transcribeLang(ffmpeg, whisper, model, file, work, threads, extra, 'ko')).segments;
}

/** 언어 자동 감지 포함 음성 인식 (lang='auto'면 whisper가 언어를 판별) */
export async function transcribeLang(ffmpeg: string, whisper: string, model: string, file: string, work: string, threads: number, extra: string[] = [], lang = 'ko'): Promise<{ segments: Segment[]; language: string }> {
  const wav = join(work, 'audio_16k.wav');
  await mustRun('음성 추출', ffmpeg, ['-y', '-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
  const base = join(work, 'whisper');
  // 문장 단위 시간 정보가 필요하므로 JSON 출력. 긴 영상도 처리할 수 있게 시간 제한을 넉넉히
  const r = await run(whisper, ['-m', model, '-l', lang, '-t', String(threads), '-oj', '-of', base, '-f', wav, '-np', ...extra], { timeoutMs: 6 * 3600 * 1000 });
  if (r.code !== 0 || !existsSync(base + '.json')) throw new Error('whisper.cpp 음성 인식 실패\n' + r.stderr.split('\n').slice(-8).join('\n'));
  const j = JSON.parse(readFileSync(base + '.json', 'utf8')) as { result?: { language?: string }; transcription?: Array<{ offsets: { from: number; to: number }; text: string }> };
  return { language: j.result?.language ?? lang, segments: (j.transcription ?? []).map((t) => ({ start: t.offsets.from / 1000, end: t.offsets.to / 1000, text: t.text.trim() })) };
}

export interface AnalyzeOptions {
  ffmpeg: string;
  ffprobe: string;
  whisper: string | null;
  whisperModel: string | null;
  dialogueSrt?: string;
  threads: number;
  log: (s: string) => void;
  warn: (s: string) => void;
}

export async function analyze(file: string, work: string, o: AnalyzeOptions): Promise<Analysis> {
  const info = await probe(o.ffprobe, file);
  o.log(`원본: ${info.width}x${info.height}, ${info.fps.toFixed(2)}fps, ${info.duration.toFixed(1)}초, 소리 ${info.hasAudio ? '있음' : '없음'}`);
  if (info.duration < 20) o.warn('원본이 20초보다 짧아 60초 쇼츠를 채울 수 없습니다. 완성 영상은 원본 길이에 맞춰 짧아집니다.');
  const [scenes, loudness, silences] = await Promise.all([
    detectScenes(o.ffmpeg, file),
    info.hasAudio ? measureLoudness(o.ffmpeg, file) : Promise.resolve([] as number[]),
    info.hasAudio ? detectSilences(o.ffmpeg, file) : Promise.resolve([] as Array<[number, number]>),
  ]);
  o.log(`장면 전환 ${scenes.length}곳, 무음 구간 ${silences.length}곳`);

  let segments: Segment[] = [];
  let dialogueSource = '없음';
  if (o.dialogueSrt) {
    segments = parseSrt(readFileSync(o.dialogueSrt, 'utf8'));
    dialogueSource = '사용자 자막 (' + o.dialogueSrt + ')';
    o.log(`대사: 사용자가 준 자막 ${segments.length}줄 사용`);
  } else if (!info.hasAudio) {
    o.warn('원본에 소리가 없어 대사를 분석할 수 없습니다. 화면 변화만으로 장면을 고릅니다.');
  } else if (o.whisper && o.whisperModel) {
    o.log(`대사 인식: whisper.cpp (${o.whisperModel.split(/[\\/]/).pop()}) — 원본 길이에 따라 몇 분 걸릴 수 있습니다`);
    segments = await transcribe(o.ffmpeg, o.whisper, o.whisperModel, file, work, o.threads);
    dialogueSource = 'whisper.cpp ' + o.whisperModel.split(/[\\/]/).pop();
  } else {
    o.warn(`whisper.cpp ${o.whisper ? '모델(ggml-*.bin)' : '실행 파일(whisper-cli)'}을 찾지 못해 대사 인식을 건너뜁니다. `
      + '대사 자막과 대사 기반 장면 선택이 빠집니다. 설치: 설정·도구 화면의 [무료 자동 설치] 또는 --whisper / --whisper-model 지정, 또는 --dialogue-srt 로 자막 파일 제공.');
  }
  segments = cleanSegments(segments).filter((s) => s.start < info.duration);
  // 사용자가 고쳐서 다시 쓸 수 있도록 인식 결과를 저장
  writeFileSync(join(work, 'transcript.srt'), toSrt(segments), 'utf8');
  return { ...info, scenes, loudness, silences, segments, dialogueSource };
}
