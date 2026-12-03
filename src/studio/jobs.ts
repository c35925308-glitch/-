// 제작 대기열: 한 번에 한 영상씩 실제 제작 파이프라인(produce)을 실행하고 진행 상황을 DB와 화면에 알린다.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { killAll } from '../shorts/exec';
import { Cancelled, produce } from '../shorts/pipeline';
import type { StudioDB } from './db';
import { jobArgs, safeName, type JobRow } from './types';
import { writeEditInputs, type EditInput } from './edit';

export class JobQueue {
  private current: number | null = null;
  private cancelFlag = false;

  constructor(private db: StudioDB, private o: { toolsDir: string; defaultOutputRoot: string; notify: (job: JobRow, log?: string) => void }) {}

  outputRoot(): string { return this.db.settings().outputRoot || this.o.defaultOutputRoot; }

  /** 편집한 내용으로 새 버전 만들기 (이전 결과는 그대로 둔다) */
  enqueueEdit(fromJobId: number, input: EditInput): JobRow {
    const from = this.db.job(fromJobId);
    if (!from) throw new Error('원래 작업을 찾을 수 없습니다.');
    const v = this.db.video(from.video_id);
    if (!v?.duration) throw new Error('원본 영상 정보가 없습니다.');
    return this.enqueue(from.video_id, (outDir) => ({ from: fromJobId, args: writeEditInputs(join(outDir, '편집_입력'), input, v.duration!) }), '_편집');
  }

  enqueue(videoId: number, edit?: (outDir: string) => { from: number; args: Record<string, string> }, suffix = ''): JobRow {
    const v = this.db.video(videoId);
    if (!v) throw new Error('등록되지 않은 영상입니다.');
    if (v.rights === 'unknown') throw new Error(`"${v.name}" 의 사용 권한을 먼저 확인해 주세요 (직접 제작 또는 사용 허가).`);
    if (v.check_status === 'broken') throw new Error(`"${v.name}" 은(는) 손상된 파일로 판정되어 제작할 수 없습니다.`);
    if (v.check_status === 'pending') throw new Error(`"${v.name}" 의 손상 검사가 아직 끝나지 않았습니다.`);
    if (!existsSync(v.path)) throw new Error('원본 파일이 사라졌습니다: ' + v.path);
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const outDir = join(this.outputRoot(), `${safeName(v.name)}_${stamp}${suffix}`);
    const s = this.db.settings();
    const ed = edit?.(outDir);
    const job = this.db.addJob(videoId, outDir, { settings: s, ...(ed ? { edit: ed } : {}) });
    this.o.notify(job);
    void this.pump();
    return job;
  }

  cancel(jobId: number) {
    const j = this.db.job(jobId);
    if (!j) return;
    if (j.status === 'queued') { this.db.updateJob(jobId, { status: 'cancelled', finished: Date.now() }); this.o.notify(this.db.job(jobId)!); }
    if (j.status === 'running' && this.current === jobId) { this.cancelFlag = true; killAll(); }
  }

  running() { return this.current; }

  private async pump() {
    if (this.current !== null) return;
    const job = this.db.nextQueued();
    if (!job) return;
    this.current = job.id;
    this.cancelFlag = false;
    const v = this.db.video(job.video_id);
    const upd = (f: Parameters<StudioDB['updateJob']>[1], log?: string) => { this.db.updateJob(job.id, f); if (log) this.db.log(job.id, log); this.o.notify(this.db.job(job.id)!, log); };
    try {
      if (!v) throw new Error('원본 영상 기록이 없습니다.');
      mkdirSync(job.out_dir, { recursive: true });
      upd({ status: 'running', started: Date.now(), progress: 0 }, `제작 시작: ${v.path}`);
      let stepNo = 0;
      const opts = JSON.parse(job.options) as { edit?: { from: number; args: Record<string, string> } };
      if (opts.edit) upd({}, `편집본 제작 (작업 #${opts.edit.from}에서 고친 구성·내레이션·자막 사용)`);
      const res = await produce(v.path, { ...jobArgs(this.db.settings(), v, job.out_dir, this.o.toolsDir), ...(opts.edit?.args ?? {}) }, {
        log: (s) => { for (const line of s.split('\n')) if (line.trim()) { this.db.log(job.id, line); this.o.notify(this.db.job(job.id)!, line); } },
        step: (n, total, label) => { stepNo = n; upd({ step: n, step_label: label, progress: (n - 1) / total }); },
        progress: (f) => upd({ progress: (stepNo - 1 + Math.min(1, f)) / 12 }),
        cancelled: () => this.cancelFlag,
      });
      upd({ status: 'done', progress: 1, finished: Date.now(), failed_checks: res.failed }, `완료: ${res.outDir} (확인 필요 ${res.failed}개)`);
    } catch (e) {
      const cancelled = this.cancelFlag || e instanceof Cancelled;
      const msg = cancelled ? '사용자가 제작을 중단했습니다.' : String((e as Error)?.message ?? e);
      upd({ status: cancelled ? 'cancelled' : 'failed', error: msg, finished: Date.now() }, (cancelled ? '[중단] ' : '[오류] ') + msg);
    } finally {
      this.current = null;
      this.db.flush();
      setTimeout(() => void this.pump(), 50);
    }
  }
}
