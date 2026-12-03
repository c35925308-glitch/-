// 메인 프로세스 호출 도우미
import type { StudioOptions } from '../engine/options';
import type { UploadPack } from '../engine/metadata';

declare global {
  interface Window {
    studio: {
      call: (ch: string, ...args: unknown[]) => Promise<{ ok: boolean; data?: unknown; error?: string }>;
      on: (cb: (ev: string, data: unknown) => void) => () => void;
      mediaUrl: (p: string) => string;
      platform: string;
    };
    __studioSelect?: (id: number) => void;
    __studioSetDuration?: (d: number) => void;
  }
}

export async function call<T = unknown>(ch: string, ...args: unknown[]): Promise<T> {
  const r = await window.studio.call(ch, ...args);
  if (!r.ok) throw new Error(r.error ?? '알 수 없는 오류');
  return r.data as T;
}

export interface QaItem { name: string; ok: boolean | null; detail: string }
export interface Moment { start: number; end: number; text: string; score: number; reasons: string[]; kind: string }
export interface AnalysisSummary {
  duration: number; width: number; height: number; fps: number; scenes: number; lines: number; language: string; speakers: number; speakerDetail: string;
  faces: string; expressionDetail: string; dialogueSource: string; genres: Array<{ genre: string; score: number; hits: string[] }>; recommendedGenre: string;
  highlights: Moment[]; hookCandidates: Moment[]; boring: Array<[number, number]>; curve: number[][]; notes: string[];
  segments: Array<{ start: number; end: number; text: string; speaker: number | null }>;
}
export interface Outputs {
  outDir: string; files: Record<string, string>; videos: Array<{ ratio: string; file: string; qa: QaItem[] }>; failed: QaItem[]; title: string; genre: string; duration: number; seconds: number; finished: string;
}
export interface ProjectView {
  id: number; name: string; source_path: string; source_url: string | null; status: string; dir: string; error: string | null; created_at: string; updated_at: string;
  options: StudioOptions; analysis: AnalysisSummary | null; outputs: Outputs | null; pack: UploadPack | null;
}
export interface ProjectItem { id: number; name: string; status: string; source: string; updated: string; deleted: string | null; hasOutput: boolean; error: string | null }
export interface Job { id: number; project_id: number; project: string; kind: string; label: string; status: string; progress: number; step: string; error: string | null; log: string; created_at: string; started_at: string | null; finished_at: string | null }
export interface ToolStatus {
  tools: null | { ffmpeg: string; ffprobe: string; whisper: string | null; whisperModel: string | null; font: string; tts: { ok: boolean; detail: string }; lines: string[] };
  error: string; ollama: { ok: boolean; model: string | null; vision: string | null; detail: string }; capcut: string | null; platform: string; dataDir: string; projectsDir: string; version: string;
}
export interface Discovery {
  video_id: string; title: string; channel: string; published_at: string; views: number | null; likes: number | null; comments: number | null; thumbnail: string; url: string;
  license: string; official: number; region: string; category: string; score: number; fit_score: number; growth: number | null; comment_summary: string; rights_status: string; found_date: string; json: string;
}

export const clock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const num = (n: number | null) => (n === null || n === undefined ? '비공개' : n >= 1e8 ? (n / 1e8).toFixed(1) + '억' : n >= 1e4 ? (n / 1e4).toFixed(1) + '만' : n.toLocaleString('ko-KR'));
