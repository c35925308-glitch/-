// 필요한 무료 도구 상태 확인 (설치 안 된 기능은 숨기지 않고 알린다)
import { existsSync, readdirSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { findOllama, findOnPath, findWhisper } from '../shorts/exec';
import { ttsStatus } from '../shorts/voice';
import { findFaceModel, loadFaceDetector } from '../shorts/face';
import type { StudioSettings, ToolStatus } from './types';

/** 프로그램 전용 도구 폴더의 FFmpeg(bin)를 PATH 앞에 둔다 (예: tools\ffmpeg\bin\ffmpeg.exe) */
export function addToolsToPath(toolsDir: string) {
  const cands = [join(toolsDir, 'ffmpeg', 'bin'), join(toolsDir, 'ffmpeg'), toolsDir];
  try {
    for (const d of readdirSync(toolsDir)) if (/^ffmpeg/i.test(d)) cands.push(join(toolsDir, d, 'bin'));
  } catch { /* 폴더 없음 */ }
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const hit = cands.find((d) => existsSync(join(d, exe)));
  if (hit) process.env.PATH = hit + delimiter + (process.env.PATH ?? '');
}

export async function toolStatus(s: StudioSettings, toolsDir: string): Promise<ToolStatus[]> {
  const ffmpeg = findOnPath('ffmpeg'), ffprobe = findOnPath('ffprobe');
  const wh = findWhisper([...(s.whisperBin ? [join(s.whisperBin, '..')] : []), toolsDir]);
  const wbin = s.whisperBin || wh.bin, wmodel = s.whisperModel || wh.model;
  const ol = s.useAi ? await findOllama(s.ollamaUrl, s.ollamaModel) : { model: null, detail: '설정에서 끔' };
  const tts = await ttsStatus().catch((e) => ({ ok: false, detail: String(e) }));
  const face = s.framing === 'blur' ? { error: '설정에서 끔 (흐린 배경 방식)' } : await loadFaceDetector(findFaceModel());
  const winget = process.platform === 'win32' ? ' — 설치: winget install -e --id Gyan.FFmpeg' : ' — 설치: sudo apt install ffmpeg';
  return [
    { name: 'FFmpeg', ok: !!ffmpeg, required: true, detail: ffmpeg ?? '없음' + winget },
    { name: 'FFprobe', ok: !!ffprobe, required: true, detail: ffprobe ?? '없음 (FFmpeg와 함께 설치됨)' },
    { name: 'whisper.cpp (대사 인식)', ok: !!(wbin && wmodel), required: false, detail: wbin && wmodel ? `${wbin} / ${wmodel.split(/[\\/]/).pop()}` : `${wbin ? '모델(ggml-*.bin) 없음' : '실행 파일(whisper-cli) 없음'} — ${toolsDir} 에 넣거나 설정에서 경로 지정` },
    { name: 'Ollama (내레이션·제목 AI)', ok: !!ol.model, required: false, detail: ol.detail },
    { name: '얼굴 인식 (세로 화면)', ok: !('error' in face), required: false, detail: 'error' in face ? face.error : face.detail },
    { name: '한국어 TTS (내레이션 음성)', ok: tts.ok, required: false, detail: tts.detail },
  ];
}
