// 제작 대기열: 한 번에 한 영상씩 실제 제작 파이프라인(produce)을 실행하고 진행 상황을 DB와 화면에 알린다.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { killAll } from '../shorts/exec';
import { Cancelled, produce } from '../shorts/pipeline';
import type { StudioDB } from './db';
import { jobArgs, safeName, type JobRow } from './types';
import { writeEditInputs, type EditInput } from './edit';

interface Series { key: string; index: number; total: number }
type JobOptions = { edit?: { from: number; args: Record<string, string> }; duration?: number; series?: Series };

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
    return this.enqueue(from.video_id, { edit: (outDir) => ({ from: fromJobId, args: writeEditInputs(join(outDir, '편집_입력'), input, v.duration!) }), suffix: '_편집' });
  }

  /** 한 영상으로 여러 편 (편마다 다른 장면) + 완성 길이 지정 */
  enqueueSeries(videoId: number, count: number, duration: number): JobRow[] {
    if (!(Number.isInteger(count) && count >= 1 && count <= 5)) throw new Error('편수는 1~5편으로 정해 주세요.');
    if (!(duration >= 15 && duration <= 180)) throw new Error('완성 길이는 15~180초로 정해 주세요.');
    const v = this.db.video(videoId);
    if (v?.duration && count > 1 && v.duration < count * duration * 0.9) {
      throw new Error(`"${v.name}" (${Math.round(v.duration)}초)은 ${count}편 × ${duration}초를 겹치지 않게 만들기에 짧습니다. 편수나 길이를 줄여 주세요.`);
    }
    const key = `${videoId}-${Date.now()}`;
    const out: JobRow[] = [];
    for (let i = 1; i <= count; i++) out.push(this.enqueue(videoId, { duration, series: count > 1 ? { key, index: i, total: count } : undefined, suffix: count > 1 ? `_${i}편` : '' }));
    return out;
  }

  enqueue(videoId: number, o: { edit?: (outDir: string) => { from: number; args: Record<string, string> }; suffix?: string; duration?: number; series?: Series } = {}): JobRow {
    const suffix = o.suffix ?? '';
    const v = this.db.video(videoId);
    if (!v) throw new Error('등록되지 않은 영상입니다.');
    if (v.rights === 'unknown') throw new Error(`"${v.name}" 의 사용 권한을 먼저 확인해 주세요 (직접 제작 또는 사용 허가).`);
    if (v.check_status === 'broken') throw new Error(`"${v.name}" 은(는) 손상된 파일로 판정되어 제작할 수 없습니다.`);
    if (v.check_status === 'pending') throw new Error(`"${v.name}" 의 손상 검사가 아직 끝나지 않았습니다.`);
    if (!existsSync(v.path)) throw new Error('원본 파일이 사라졌습니다: ' + v.path);
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const outDir = join(this.outputRoot(), `${safeName(v.name)}_${stamp}${suffix}`);
    const s = this.db.settings();
    const ed = o.edit?.(outDir);
    const job = this.db.addJob(videoId, outDir, { settings: s, ...(ed ? { edit: ed } : {}), ...(o.duration ? { duration: o.duration } : {}), ...(o.series ? { series: o.series } : {}) });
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

  /** 2편부터: 앞 편들의 실제 구성(edit_plan.json)을 모아 겹치지 않게 */
  private seriesArgs(job: JobRow, opts: JobOptions): Record<string, string> {
    const se = opts.series;
    if (!se) return {};
    const args: Record<string, string> = { episode: `${se.index}/${se.total}` };
    const prev = this.db.jobs().filter((j) => {
      try { const o = JSON.parse(j.options) as JobOptions; return o.series?.key === se.key && o.series.index < se.index && j.status === 'done'; } catch { return false; }
    }).map((j) => join(j.out_dir, 'edit_plan.json')).filter(existsSync);
    if (prev.length) {
      const f = join(job.out_dir, '앞편_구성_목록.json');
      writeFileSync(f, JSON.stringify(prev, null, 2), 'utf8');
      args.exclude = f;
    }
    return args;
  }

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
      const opts = JSON.parse(job.options) as JobOptions;
      if (opts.edit) upd({}, `편집본 제작 (작업 #${opts.edit.from}에서 고친 구성·내레이션·자막 사용)`);
      const args = { ...jobArgs(this.db.settings(), v, job.out_dir, this.o.toolsDir), ...(opts.duration ? { duration: String(opts.duration) } : {}), ...this.seriesArgs(job, opts), ...(opts.edit?.args ?? {}) };
      const res = await produce(v.path, args, {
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
