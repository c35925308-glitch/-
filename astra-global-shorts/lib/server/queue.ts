// 작업 대기열: 한 번에 하나씩 실행 (영상 작업은 CPU/GPU 를 많이 씀). DB 에 저장되어 프로그램을 다시 켜도 이어서 진행.
import { addLog, enqueueJob, getJob, nextQueuedJob, recoverInterruptedJobs, updateJob, updateProject, type JobKind, type JobRow } from './db.ts';
import { runAuto, renderProject, prepareProject } from './pipeline.ts';
import { runDiscoverJob, runDownloadJob } from './discovery.ts';
import { runBackupJob } from './backup.ts';

interface QState { running: boolean; current: string | null; controllers: Map<string, AbortController>; started: boolean; listeners: Set<() => void> }
const g = globalThis as unknown as { __astraQ?: QState };
const Q: QState = g.__astraQ ?? (g.__astraQ = { running: false, current: null, controllers: new Map(), started: false, listeners: new Set() });

export function ensureWorker() {
  if (Q.started) return;
  Q.started = true;
  const n = recoverInterruptedJobs();
  if (n) addLog('info', `프로그램 재시작: 중단된 작업 ${n}개를 다시 대기열에 넣었습니다.`);
  setTimeout(tick, 50);
  setInterval(tick, 2000).unref?.();
}

export function submit(kind: JobKind, projectId: string | null, payload: Record<string, unknown> = {}): JobRow {
  ensureWorker();
  const j = enqueueJob(kind, projectId, payload);
  if (projectId && (kind === 'auto' || kind === 'render')) updateProject(projectId, { status: 'queued', error: null });
  setTimeout(tick, 10);
  return j;
}

export function cancel(jobId: string) {
  const j = getJob(jobId);
  if (!j) return;
  if (j.status === 'queued') updateJob(jobId, { status: 'canceled', finishedAt: new Date().toISOString(), message: '사용자가 취소' });
  Q.controllers.get(jobId)?.abort();
}

export function retry(jobId: string): JobRow | null {
  const j = getJob(jobId);
  if (!j || (j.status !== 'failed' && j.status !== 'canceled')) return null;
  updateJob(jobId, { status: 'queued', error: null, message: '다시 시도 대기', percent: 0 });
  setTimeout(tick, 10);
  return getJob(jobId);
}

export function queueState() { return { running: Q.running, current: Q.current }; }

async function tick() {
  if (Q.running) return;
  const job = nextQueuedJob();
  if (!job) return;
  Q.running = true; Q.current = job.id;
  const ctrl = new AbortController();
  Q.controllers.set(job.id, ctrl);
  updateJob(job.id, { status: 'running', startedAt: new Date().toISOString(), attempts: job.attempts + 1, error: null });
  if (job.projectId && (job.kind === 'auto' || job.kind === 'render')) updateProject(job.projectId, { status: 'working', error: null });
  let lastWrite = 0;
  const ctx = {
    jobId: job.id, signal: ctrl.signal,
    progress: (stage: string, percent: number, message: string) => {
      const now = Date.now();
      if (now - lastWrite < 400 && percent < 100) return;
      lastWrite = now;
      updateJob(job.id, { stage, percent: Math.round(Math.min(100, Math.max(0, percent)) * 10) / 10, message });
    },
  };
  try {
    if (job.kind === 'auto') await runAuto(job.projectId!, ctx);
    else if (job.kind === 'analyze') await prepareProject(job.projectId!, ctx);
    else if (job.kind === 'render') await renderProject(job.projectId!, ctx, { startPercent: 0 });
    else if (job.kind === 'discover') await runDiscoverJob(job, ctx);
    else if (job.kind === 'download') await runDownloadJob(job, ctx);
    else if (job.kind === 'backup') await runBackupJob(job, ctx);
    updateJob(job.id, { status: 'done', percent: 100, finishedAt: new Date().toISOString() });
  } catch (e) {
    const msg = ctrl.signal.aborted ? '사용자가 취소했습니다.' : (e as Error).message || String(e);
    updateJob(job.id, { status: ctrl.signal.aborted ? 'canceled' : 'failed', error: msg, finishedAt: new Date().toISOString() });
    if (job.projectId && (job.kind === 'auto' || job.kind === 'render' || job.kind === 'analyze')) updateProject(job.projectId, { status: 'failed', error: msg });
    addLog('error', `${job.kind} 작업 실패: ${msg}\n${(e as Error).stack?.split('\n').slice(1, 4).join('\n') ?? ''}`, job.projectId, job.id);
  } finally {
    Q.controllers.delete(job.id);
    Q.running = false; Q.current = null;
    setTimeout(tick, 10);
  }
}
