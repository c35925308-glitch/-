// ASTRA DRAMA STUDIO 전용 SQLite (sql.js). 자비스 등 다른 프로그램의 데이터베이스와 완전히 분리된 파일을 쓴다.
import initSqlJs, { type Database, type SqlValue } from 'sql.js';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MediaCheck, Rights, StudioSettings, VideoRow, JobRow, JobStatus } from './types';
import { DEFAULT_SETTINGS } from './types';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS videos (
  id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL,
  duration REAL, width INTEGER, height INTEGER, fps REAL, has_audio INTEGER, video_codec TEXT, audio_codec TEXT,
  check_status TEXT NOT NULL DEFAULT 'pending', check_detail TEXT NOT NULL DEFAULT '',
  rights TEXT NOT NULL DEFAULT 'unknown', credit TEXT NOT NULL DEFAULT '', added INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, video_id INTEGER NOT NULL, status TEXT NOT NULL, step INTEGER NOT NULL DEFAULT 0,
  step_label TEXT NOT NULL DEFAULT '', progress REAL NOT NULL DEFAULT 0, out_dir TEXT NOT NULL, options TEXT NOT NULL,
  error TEXT NOT NULL DEFAULT '', failed_checks INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, started INTEGER, finished INTEGER);
CREATE TABLE IF NOT EXISTS job_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER NOT NULL, ts INTEGER NOT NULL, line TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

export class StudioDB {
  private db!: Database;
  private timer: NodeJS.Timeout | null = null;
  private constructor(public file: string) {}

  static async open(file: string, wasm: string | null): Promise<StudioDB> {
    const SQL = await initSqlJs(wasm ? { wasmBinary: readFileSync(wasm) as unknown as ArrayBuffer } : {});
    const s = new StudioDB(file);
    mkdirSync(dirname(file), { recursive: true });
    s.db = existsSync(file) ? new SQL.Database(readFileSync(file)) : new SQL.Database();
    s.db.run(SCHEMA);
    // 프로그램이 꺼져 중간에 멈춘 작업은 '중단됨'으로 표시
    s.db.run("UPDATE jobs SET status='cancelled', error='프로그램 종료로 중단됨' WHERE status IN ('running','queued')");
    s.flush();
    return s;
  }

  private all<T>(sql: string, p: SqlValue[] = []): T[] {
    const st = this.db.prepare(sql);
    st.bind(p);
    const out: T[] = [];
    while (st.step()) out.push(st.getAsObject() as T);
    st.free();
    return out;
  }
  private exec(sql: string, p: SqlValue[] = []) { this.db.run(sql, p); this.schedule(); }
  private schedule() { if (!this.timer) this.timer = setTimeout(() => { this.timer = null; this.flush(); }, 300); }

  /** 원자적 저장 (임시 파일 → 이름 바꾸기) */
  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, this.db.export());
    renameSync(tmp, this.file);
  }

  // ── 원본 영상 ──
  upsertVideo(v: { path: string; name: string; size: number; mtime: number }): VideoRow {
    const cur = this.videoByPath(v.path);
    if (cur && cur.size === v.size && cur.mtime === v.mtime) return cur;
    if (cur) this.exec("UPDATE videos SET size=?, mtime=?, check_status='pending', check_detail='' WHERE id=?", [v.size, v.mtime, cur.id]);
    else this.exec('INSERT INTO videos(path,name,size,mtime,added) VALUES (?,?,?,?,?)', [v.path, v.name, v.size, v.mtime, Date.now()]);
    return this.videoByPath(v.path)!;
  }
  setMedia(id: number, c: MediaCheck) {
    const i = c.info;
    this.exec('UPDATE videos SET duration=?,width=?,height=?,fps=?,has_audio=?,video_codec=?,audio_codec=?,check_status=?,check_detail=? WHERE id=?',
      [i?.duration ?? null, i?.width ?? null, i?.height ?? null, i?.fps ?? null, i ? (i.hasAudio ? 1 : 0) : null, i?.videoCodec ?? null, i?.audioCodec ?? null, c.status, c.detail, id]);
  }
  setRights(id: number, rights: Rights, credit: string) { this.exec('UPDATE videos SET rights=?, credit=? WHERE id=?', [rights, credit, id]); }
  /** 목록에서만 지운다. 원본 파일은 절대 지우지 않는다. */
  removeVideo(id: number) { this.exec('DELETE FROM videos WHERE id=?', [id]); }
  videoByPath(p: string) { return this.all<VideoRow>('SELECT * FROM videos WHERE path=?', [p])[0]; }
  video(id: number) { return this.all<VideoRow>('SELECT * FROM videos WHERE id=?', [id])[0]; }
  videos() { return this.all<VideoRow>('SELECT * FROM videos ORDER BY added DESC, id DESC'); }

  // ── 제작 작업 ──
  addJob(videoId: number, outDir: string, options: object): JobRow {
    this.exec("INSERT INTO jobs(video_id,status,out_dir,options,created) VALUES (?,'queued',?,?,?)", [videoId, outDir, JSON.stringify(options), Date.now()]);
    const id = this.all<{ id: number }>('SELECT last_insert_rowid() AS id')[0].id;
    return this.job(id)!;
  }
  job(id: number) { return this.all<JobRow>('SELECT * FROM jobs WHERE id=?', [id])[0]; }
  jobs() { return this.all<JobRow>('SELECT * FROM jobs ORDER BY id DESC LIMIT 200'); }
  nextQueued() { return this.all<JobRow>("SELECT * FROM jobs WHERE status='queued' ORDER BY id LIMIT 1")[0]; }
  updateJob(id: number, f: Partial<{ status: JobStatus; step: number; step_label: string; progress: number; error: string; failed_checks: number; started: number; finished: number }>) {
    const keys = Object.keys(f);
    if (!keys.length) return;
    this.exec(`UPDATE jobs SET ${keys.map((k) => k + '=?').join(',')} WHERE id=?`, [...keys.map((k) => (f as Record<string, SqlValue>)[k]), id]);
  }
  log(jobId: number, line: string) { this.exec('INSERT INTO job_logs(job_id,ts,line) VALUES (?,?,?)', [jobId, Date.now(), line]); }
  logs(jobId: number) { return this.all<{ ts: number; line: string }>('SELECT ts,line FROM job_logs WHERE job_id=? ORDER BY id', [jobId]); }

  // ── 설정 ──
  settings(): StudioSettings {
    const row = this.all<{ value: string }>("SELECT value FROM settings WHERE key='studio'")[0];
    return { ...DEFAULT_SETTINGS, ...(row ? (JSON.parse(row.value) as Partial<StudioSettings>) : {}) };
  }
  saveSettings(s: Partial<StudioSettings>): StudioSettings {
    const next = { ...this.settings(), ...s };
    this.exec("INSERT OR REPLACE INTO settings(key,value) VALUES ('studio',?)", [JSON.stringify(next)]);
    return next;
  }
}
