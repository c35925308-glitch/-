// 도구 상태 점검 (설정 화면 · 첫 실행 안내)
import { networkInterfaces } from 'node:os';
import { ffmpegPath, ffprobePath, faceModel, koreanFont } from '../engine/config.ts';
import { run } from '../engine/exec.ts';
import { whisperStatus } from '../engine/transcribe.ts';
import { ollamaModels, onnxModelInstalled, ONNX_MT_MODEL } from '../engine/translate.ts';
import { ttsStatus } from '../engine/narration.ts';
import { availableEncoders } from '../engine/render.ts';
import { getSetting } from './db.ts';

export interface ToolCheck { key: string; label: string; ok: boolean; detail: string; required: boolean }

export async function toolStatus(): Promise<ToolCheck[]> {
  const out: ToolCheck[] = [];
  const ff = await run(ffmpegPath(), ['-hide_banner', '-version']).catch(() => null);
  out.push({ key: 'ffmpeg', label: 'FFmpeg', ok: !!ff && ff.code === 0, detail: ff && ff.code === 0 ? ff.stdout.split('\n')[0] : 'ffmpeg 을 찾을 수 없습니다 (INSTALL_WINDOWS.bat)', required: true });
  const fp = await run(ffprobePath(), ['-hide_banner', '-version']).catch(() => null);
  out.push({ key: 'ffprobe', label: 'FFprobe', ok: !!fp && fp.code === 0, detail: fp && fp.code === 0 ? fp.stdout.split('\n')[0] : 'ffprobe 를 찾을 수 없습니다', required: true });
  if (ff && ff.code === 0) {
    const f = await run(ffmpegPath(), ['-hide_banner', '-filters']);
    const libass = /\bass\b/.test(f.stdout);
    out.push({ key: 'libass', label: '말풍선 렌더러 (libass)', ok: libass, detail: libass ? 'FFmpeg 에 libass 포함' : 'libass 가 없는 FFmpeg 입니다 → full 빌드 필요', required: true });
    const enc = await availableEncoders();
    out.push({ key: 'gpu', label: 'GPU 인코딩', ok: enc.length > 1, detail: enc.length > 1 ? `사용 가능: ${enc.filter((e) => e !== 'libx264').join(', ')} (실패 시 CPU 자동 재시도)` : 'GPU 인코더 없음 → CPU(libx264) 사용', required: false });
  }
  const w = whisperStatus();
  out.push({ key: 'whisper', label: '대사 인식 (whisper.cpp)', ok: w.ok, detail: w.detail, required: true });
  const fm = faceModel();
  out.push({ key: 'face', label: '얼굴·입 추적 (YuNet ONNX)', ok: !!fm, detail: fm ? 'YuNet 모델 준비됨' : '모델 없음 → npm run models', required: true });
  const models = await ollamaModels();
  out.push({ key: 'ollama', label: '번역·제목 AI (Ollama)', ok: !!models && models.length > 0, detail: models ? (models.length ? `실행 중: ${models.join(', ')}` : 'Ollama 실행 중이지만 모델 없음 (ollama pull qwen2.5:7b)') : 'Ollama 가 실행 중이 아님 → ONNX 번역으로 대체', required: false });
  const onnx = onnxModelInstalled();
  out.push({ key: 'onnx-mt', label: '오프라인 번역 (ONNX m2m100)', ok: onnx, detail: onnx ? `${ONNX_MT_MODEL} 설치됨` : `없음 → npm run models (약 600MB)`, required: false });
  const tts = await ttsStatus();
  out.push({ key: 'tts', label: '한국어 내레이션 음성', ok: tts.ok, detail: tts.detail, required: false });
  const font = koreanFont();
  out.push({ key: 'font', label: '한국어 글꼴', ok: !!font.file, detail: font.file ? `${font.name} (${font.file})` : '한국어 글꼴을 찾지 못함 (fonts 폴더에 ttf 넣기)', required: true });
  const keys = getSetting<Record<string, string>>('apiKeys', {});
  out.push({ key: 'keys', label: '영상 발굴 API 키', ok: Object.values(keys).some(Boolean), detail: Object.entries(keys).filter(([, v]) => v).map(([k]) => k).join(', ') || '없음 (Wikimedia 는 키 없이 가능)', required: false });
  return out;
}

export function lanAddresses(port: number): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${port}`);
  return out;
}
