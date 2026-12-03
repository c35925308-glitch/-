// 작업 대기열: 한 번에 하나씩 제작, 진행률·로그 저장, 일시정지·취소·실패 작업 다시 시작, 재시작 후 복구
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CancelledError, killAll, resetCancel } from '../engine/exec';
import type { StudioAnalysis } from '../engine/insights';
import type { UploadPack } from '../engine/metadata';
import { normalizeOptions, type StudioOptions } from '../engine/options';
import { analysisPath, makeTitles, produce, runAnalysis, type Controller, type Tools } from '../engine/pipeline';
import type { JobKind, JobRow, StudioDb } from './db';

export interface JobPayload { options: Partial<StudioOptions>; hookIndex?: number; usePack?: boolean }

export class JobRunner {
  private active: { id: number; paused: boolean; cancel: boolean; resume?: () => void } | null = null;
  private busy = false;

  constructor(private db: StudioDb, private tools: () => Promise<Tools>, private emit: (ev: string, data?: unknown) => void) {}

  get activeId(): number | null { return this.active?.id ?? null; }

  enqueue(projectId: number, kind: JobKind, label: string, payload: JobPayload): number {
    const id = this.db.addJob(projectId, kind, label, payload);
    this.db.updateProject(projectId, { status: 'queued' });
    this.emit('jobs');
    void this.tick();
    return id;
  }

  /** 프로그램 시작 시: 제작 중에 꺼진 작업을 "중단됨"으로 표시하고 자동으로 다시 대기열에 넣는다 */
  recover(autoRestart: boolean): number {
    const n = this.db.markInterrupted();
    if (n && autoRestart) for (const j of this.db.listJobs(200).filter((x) => x.status === 'interrupted')) this.retry(j.id);
    return n;
  }

  pause(id: number) {
    if (this.active?.id === id && !this.active.paused) {
      this.active.paused = true;
      this.db.updateJob(id, { status: 'paused' });
      this.db.appendLog(id, '[일시정지] 진행 중인 단계가 끝나면 멈춥니다');
      this.emit('jobs');
    } else if (this.db.getJob(id)?.status === 'queued') { this.db.updateJob(id, { status: 'paused' }); this.emit('jobs'); }
  }

  resume(id: number) {
    if (this.active?.id === id && this.active.paused) {
      this.active.paused = false;
      this.db.updateJob(id, { status: 'running' });
      this.active.resume?.();
      this.emit('jobs');
    } else if (this.db.getJob(id)?.status === 'paused') { this.db.updateJob(id, { status: 'queued' }); this.emit('jobs'); void this.tick(); }
  }

  cancel(id: number) {
    if (this.active?.id === id) {
      this.active.cancel = true;
      this.active.resume?.();
      killAll(); // 실행 중인 FFmpeg·whisper 즉시 종료
    } else {
      const j = this.db.getJob(id);
      if (j && ['queued', 'paused', 'interrupted'].includes(j.status)) this.db.updateJob(id, { status: 'cancelled', step: '취소됨' });
    }
    this.emit('jobs');
  }

  /** 실패·취소·중단된 작업 다시 시작 (분석 결과는 저장되어 있으면 재사용) */
  retry(id: number): number | null {
    const j = this.db.getJob(id);
    if (!j || !['failed', 'cancelled', 'interrupted'].includes(j.status)) return null;
    this.db.updateJob(id, { status: 'queued', progress: 0, step: '다시 시작 대기', error: null });
    this.db.appendLog(id, '[다시 시작]');
    this.emit('jobs');
    void this.tick();
    return id;
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (;;) {
        const job = this.db.nextQueued();
        if (!job) break;
        await this.runJob(job);
      }
    } finally { this.busy = false; }
  }

  private async runJob(job: JobRow) {
    const project = this.db.getProject(job.project_id);
    if (!project || project.deleted_at) { this.db.updateJob(job.id, { status: 'cancelled', step: '프로젝트가 삭제됨' }); return; }
    this.active = { id: job.id, paused: false, cancel: false };
    resetCancel();
    const t0 = new Date().toISOString();
    this.db.updateJob(job.id, { status: 'running', started_at: t0, progress: 0, step: '시작', error: null });
    this.db.updateProject(project.id, { status: 'running', error: null });
    this.emit('jobs');
    let lastEmit = 0;
    const ctl: Controller = {
      log: (s) => { this.db.appendLog(job.id, s); this.emit('log', { id: job.id, line: s }); },
      progress: (p, step) => {
        this.db.updateJob(job.id, { progress: Math.max(0, Math.min(1, p)), step });
        if (Date.now() - lastEmit > 250 || p >= 1) { lastEmit = Date.now(); this.emit('progress', { id: job.id, progress: p, step }); }
      },
      checkpoint: async () => {
        const a = this.active;
        if (!a) return;
        if (a.cancel) throw new CancelledError();
        if (a.paused) {
          this.db.updateJob(job.id, { status: 'paused', step: '일시정지됨' });
          this.emit('jobs');
          await new Promise<void>((r) => { a.resume = r; });
          a.resume = undefined;
          if (a.cancel) throw new CancelledError();
          this.db.updateJob(job.id, { status: 'running' });
          this.emit('jobs');
        }
      },
    };
    try {
      const payload = JSON.parse(job.options_json) as JobPayload;
      const opts = normalizeOptions({ ...JSON.parse(project.options_json), ...payload.options });
      const tools = await this.tools();
      tools.lines.forEach((l) => ctl.log('  ' + l));
      const src = project.source_path;
      if (!existsSync(src)) throw new Error('원본 영상 파일이 없습니다 (옮겨지거나 삭제됨): ' + src);
      if (job.kind === 'analyze' || job.kind === 'titles') {
        const an = await runAnalysis(src, project.dir, opts, tools, ctl);
        this.db.updateProject(project.id, { analysis_summary: JSON.stringify(summary(an)) });
        const pack = await makeTitles(an, opts, ctl, payload.hookIndex ?? 0);
        writeFileSync(join(project.dir, 'pack.json'), JSON.stringify(pack), 'utf8');
        this.db.updateProject(project.id, { pack_json: JSON.stringify(pack), status: 'analyzed' });
      } else {
        const an = existsSync(analysisPath(project.dir)) ? (JSON.parse(readFileSync(analysisPath(project.dir), 'utf8')) as StudioAnalysis) : undefined;
        const pack = payload.usePack && project.pack_json ? (JSON.parse(project.pack_json) as UploadPack) : undefined;
        const r = await produce(src, project.dir, opts, tools, ctl, { analysis: an, hookIndex: payload.hookIndex, pack });
        const fresh = JSON.parse(readFileSync(analysisPath(project.dir), 'utf8')) as StudioAnalysis;
        this.db.updateProject(project.id, {
          status: r.failed.length ? 'done_warn' : 'done', analysis_summary: JSON.stringify(summary(fresh)), pack_json: JSON.stringify(r.pack),
          outputs_json: JSON.stringify({ outDir: r.outDir, files: r.files, videos: r.videos.map((v) => ({ ratio: v.ratio, file: v.file, qa: v.qa })), failed: r.failed, title: r.title, genre: r.genre, duration: r.timeline.duration, seconds: r.seconds, finished: new Date().toISOString() }),
        });
      }
      this.db.updateJob(job.id, { status: 'done', progress: 1, step: '완료', finished_at: new Date().toISOString() });
    } catch (e) {
      const cancelled = e instanceof CancelledError || this.active?.cancel;
      const msg = cancelled ? '사용자가 제작을 취소했습니다' : explain(e as Error);
      this.db.updateJob(job.id, { status: cancelled ? 'cancelled' : 'failed', step: cancelled ? '취소됨' : '실패', error: msg, finished_at: new Date().toISOString() });
      this.db.appendLog(job.id, (cancelled ? '[취소] ' : '[오류] ') + msg);
      this.db.updateProject(project.id, { status: cancelled ? 'cancelled' : 'failed', error: msg });
    } finally {
      this.active = null;
      resetCancel();
      this.db.saveNow();
      this.emit('jobs');
    }
  }
}

/** 오류 원인을 쉬운 말로 */
export function explain(e: Error): string {
  const m = e.message ?? String(e);
  if (/ENOSPC|No space left/i.test(m)) return '저장 공간이 부족합니다. 디스크 공간을 확보한 뒤 [다시 시작]을 누르세요.\n' + m;
  if (/ENOENT.*ffmpeg|FFmpeg.*설치/i.test(m)) return 'FFmpeg가 없습니다. [도구 설치]에서 FFmpeg를 설치하세요.\n' + m;
  if (/Invalid data found|moov atom not found/i.test(m)) return '원본 영상 파일이 손상되었거나 지원하지 않는 형식입니다.\n' + m;
  if (/Permission denied|EACCES|EPERM/i.test(m)) return '파일에 쓸 권한이 없습니다. 저장 폴더를 바꾸거나 다른 프로그램에서 파일을 닫으세요.\n' + m;
  return m;
}

export function summary(an: StudioAnalysis) {
  return {
    duration: an.duration, width: an.width, height: an.height, fps: an.fps, scenes: an.scenes.length, lines: an.segments.length, language: an.language,
    speakers: an.speakerCount, speakerDetail: an.speakerDetail, faces: an.faces.detail, expressionDetail: an.expressionDetail, dialogueSource: an.dialogueSource,
    genres: an.genres, recommendedGenre: an.recommendedGenre, highlights: an.highlights, hookCandidates: an.hookCandidates, boring: an.boring,
    curve: an.curve.map((c) => [c.t, c.tension, c.action, c.touching, c.cider, c.twist]), notes: an.notes,
    segments: an.segments.slice(0, 400).map((s, i) => ({ start: s.start, end: s.end, text: s.text, speaker: an.speakers[i] ?? null })),
  };
}
