// ASTRA DRAMA STUDIO 공통 형식 (메인 프로세스와 화면이 함께 사용)

export const VIDEO_EXTS = ['.mp4', '.mov', '.mkv', '.avi'] as const;

export type Rights = 'unknown' | 'own' | 'licensed';
export const RIGHTS_LABEL: Record<Rights, string> = { unknown: '확인 안 됨', own: '직접 제작', licensed: '사용 허가 받음' };

/** ok: 정상 / warn: 재생은 되지만 오류 발견 / broken: 손상 / pending: 검사 전 */
export type CheckStatus = 'pending' | 'ok' | 'warn' | 'broken';

export interface MediaInfoEx {
  duration: number; width: number; height: number; fps: number; hasAudio: boolean;
  videoCodec: string; audioCodec: string | null; container: string;
}

export interface MediaCheck { status: CheckStatus; detail: string; info: MediaInfoEx | null }

export interface VideoRow {
  id: number; path: string; name: string; size: number; mtime: number;
  duration: number | null; width: number | null; height: number | null; fps: number | null; has_audio: number | null;
  video_codec: string | null; audio_codec: string | null;
  check_status: CheckStatus; check_detail: string; rights: Rights; credit: string; added: number;
}

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
export const JOB_STATUS_LABEL: Record<JobStatus, string> = { queued: '대기', running: '제작 중', done: '완료', failed: '실패', cancelled: '중단됨' };

export interface JobRow {
  id: number; video_id: number; status: JobStatus; step: number; step_label: string; progress: number; out_dir: string; options: string;
  error: string; failed_checks: number; created: number; started: number | null; finished: number | null;
}

export interface StudioSettings {
  outputRoot: string;
  duration: number;
  useAi: boolean;
  ollamaUrl: string;
  ollamaModel: string;
  bgm: string;
  bgmLicense: string;
  font: string;
  whisperBin: string;
  whisperModel: string;
  syncCheck: boolean;
  /** 세로 화면: auto(얼굴이 충분하면 얼굴 중심) / face / blur */
  framing: 'auto' | 'face' | 'blur';
}

export const DEFAULT_SETTINGS: StudioSettings = {
  outputRoot: '', duration: 60, useAi: true, ollamaUrl: 'http://127.0.0.1:11434', ollamaModel: 'exaone3.5:7.8b',
  bgm: '', bgmLicense: '', font: '', whisperBin: '', whisperModel: '', syncCheck: true, framing: 'auto',
};

export interface ToolStatus { name: string; ok: boolean; detail: string; required: boolean }

export interface ImportResult { added: VideoRow[]; skipped: Array<{ path: string; reason: string }> }

export interface JobEvent { job: JobRow; log?: string }

/** 작업 옵션 → 제작 파이프라인 인자 */
export function jobArgs(s: StudioSettings, v: Pick<VideoRow, 'rights' | 'credit'>, outDir: string, extraToolsDir: string): Record<string, string | boolean> {
  const a: Record<string, string | boolean> = { out: outDir, rights: v.rights, duration: String(s.duration), 'ollama-url': s.ollamaUrl, 'ollama-model': s.ollamaModel, 'tools-dir': extraToolsDir, framing: s.framing };
  if (v.credit) a.credit = v.credit;
  if (!s.useAi) a['no-ai'] = true;
  if (!s.syncCheck) a['skip-sync-check'] = true;
  if (s.bgm) { a.bgm = s.bgm; if (s.bgmLicense) a['bgm-license'] = s.bgmLicense; }
  if (s.font) a.font = s.font;
  if (s.whisperBin) a.whisper = s.whisperBin;
  if (s.whisperModel) a['whisper-model'] = s.whisperModel;
  return a;
}

export function safeName(s: string): string {
  return s.replace(/\.[^.]+$/, '').replace(/[^\w가-힣.-]+/g, '_').slice(0, 60) || 'video';
}
