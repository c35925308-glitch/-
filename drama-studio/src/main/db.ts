// SQLite (sql.js, 순수 WebAssembly — 설치 필요 없음): 프로젝트·작업 대기열·발굴 목록·조회수 기록·설정
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Database, SqlJsStatic, SqlValue } from 'sql.js';

export type JobKind = 'analyze' | 'titles' | 'produce';
export type JobStatus = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled' | 'interrupted';

export interface ProjectRow {
  id: number; name: string; source_path: string; source_url: string | null; status: string; options_json: string; dir: string;
  analysis_summary: string | null; outputs_json: string | null; pack_json: string | null; error: string | null;
  created_at: string; updated_at: string; deleted_at: string | null;
}
export interface JobRow {
  id: number; project_id: number; kind: JobKind; label: string; options_json: string; status: JobStatus; progress: number; step: string;
  error: string | null; log: string; created_at: string; updated_at: string; started_at: string | null; finished_at: string | null;
}
export interface DiscoveryRow {
  video_id: string; title: string; channel: string; channel_id: string; published_at: string; views: number | null; likes: number | null; comments: number | null;
  thumbnail: string; url: string; license: string; official: number; region: string; category: string; score: number; fit_score: number;
  growth: number | null; comment_summary: string; rights_status: string; found_date: string; json: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, source_path TEXT NOT NULL, source_url TEXT, status TEXT NOT NULL DEFAULT 'new',
  options_json TEXT NOT NULL DEFAULT '{}', dir TEXT NOT NULL, analysis_summary TEXT, outputs_json TEXT, pack_json TEXT, error TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, options_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued', progress REAL NOT NULL DEFAULT 0, step TEXT NOT NULL DEFAULT '', error TEXT, log TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, started_at TEXT, finished_at TEXT);
CREATE TABLE IF NOT EXISTS discoveries (
  video_id TEXT PRIMARY KEY, title TEXT, channel TEXT, channel_id TEXT, published_at TEXT, views INTEGER, likes INTEGER, comments INTEGER,
  thumbnail TEXT, url TEXT, license TEXT, official INTEGER DEFAULT 0, region TEXT, category TEXT, score REAL, fit_score REAL, growth REAL,
  comment_summary TEXT, rights_status TEXT, found_date TEXT, json TEXT);
CREATE TABLE IF NOT EXISTS view_snapshots (video_id TEXT NOT NULL, taken_at TEXT NOT NULL, views INTEGER NOT NULL, PRIMARY KEY (video_id, taken_at));
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status);
`;

const now = () => new Date().toISOString();

export class StudioDb {
  private db!: Database;
  private saveTimer: NodeJS.Timeout | null = null;
  constructor(private file: string) {}

  async open(SQL: SqlJsStatic): Promise<void> {
    mkdirSync(dirname(this.file), { recursive: true });
    this.db = existsSync(this.file) ? new SQL.Database(readFileSync(this.file)) : new SQL.Database();
    this.db.exec(SCHEMA);
    this.saveNow();
  }

  /** 변경 후 곧바로(0.3초 안에) 디스크에 저장 — 갑자기 꺼져도 작업 기록이 남는다 */
  private save() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.saveNow(); }, 300);
  }
  saveNow() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, Buffer.from(this.db.export()));
    renameSync(tmp, this.file);
  }

  private all<T>(sql: string, params: SqlValue[] = []): T[] {
    const st = this.db.prepare(sql);
    st.bind(params);
    const out: T[] = [];
    while (st.step()) out.push(st.getAsObject() as T);
    st.free();
    return out;
  }
  private run(sql: string, params: SqlValue[] = []): number {
    this.db.run(sql, params);
    const id = this.all<{ id: number }>('SELECT last_insert_rowid() AS id')[0]?.id ?? 0;
    this.save();
    return id;
  }

  // ── 프로젝트
  createProject(name: string, source: string, dir: string, options: unknown, url?: string): number {
    const t = now();
    return this.run('INSERT INTO projects (name, source_path, source_url, options_json, dir, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', [name, source, url ?? null, JSON.stringify(options), dir, t, t]);
  }
  listProjects(trash = false): ProjectRow[] {
    return this.all<ProjectRow>(`SELECT * FROM projects WHERE deleted_at IS ${trash ? 'NOT ' : ''}NULL ORDER BY updated_at DESC`);
  }
  getProject(id: number): ProjectRow | undefined { return this.all<ProjectRow>('SELECT * FROM projects WHERE id=?', [id])[0]; }
  updateProject(id: number, patch: Partial<Omit<ProjectRow, 'id'>>) {
    const keys = Object.keys(patch) as Array<keyof typeof patch>;
    if (!keys.length) return;
    this.run(`UPDATE projects SET ${keys.map((k) => `${k}=?`).join(', ')}, updated_at=? WHERE id=?`, [...keys.map((k) => (patch[k] ?? null) as SqlValue), now(), id]);
  }
  /** 휴지통으로 (여러 개 한 번에) */
  trashProjects(ids: number[]) { for (const id of ids) this.run('UPDATE projects SET deleted_at=? WHERE id=?', [now(), id]); }
  restoreProjects(ids: number[]) { for (const id of ids) this.run('UPDATE projects SET deleted_at=NULL WHERE id=?', [id]); }
  purgeProjects(ids: number[]) { for (const id of ids) { this.run('DELETE FROM jobs WHERE project_id=?', [id]); this.run('DELETE FROM projects WHERE id=?', [id]); } }

  // ── 작업 대기열
  addJob(projectId: number, kind: JobKind, label: string, options: unknown): number {
    const t = now();
    return this.run('INSERT INTO jobs (project_id, kind, label, options_json, created_at, updated_at) VALUES (?,?,?,?,?,?)', [projectId, kind, label, JSON.stringify(options), t, t]);
  }
  listJobs(limit = 100): JobRow[] { return this.all<JobRow>('SELECT * FROM jobs ORDER BY id DESC LIMIT ?', [limit]); }
  getJob(id: number): JobRow | undefined { return this.all<JobRow>('SELECT * FROM jobs WHERE id=?', [id])[0]; }
  nextQueued(): JobRow | undefined { return this.all<JobRow>("SELECT * FROM jobs WHERE status='queued' ORDER BY id LIMIT 1")[0]; }
  updateJob(id: number, patch: Partial<Omit<JobRow, 'id'>>) {
    const keys = Object.keys(patch) as Array<keyof typeof patch>;
    this.run(`UPDATE jobs SET ${keys.map((k) => `${k}=?`).join(', ')}, updated_at=? WHERE id=?`, [...keys.map((k) => (patch[k] ?? null) as SqlValue), now(), id]);
  }
  appendLog(id: number, line: string) {
    // 로그는 최근 400줄만
    const j = this.getJob(id);
    if (!j) return;
    const lines = (j.log ? j.log.split('\n') : []).concat(line).slice(-400);
    this.db.run('UPDATE jobs SET log=? WHERE id=?', [lines.join('\n'), id]);
    this.save();
  }
  /** 프로그램이 제작 중에 꺼졌던 작업 → "중단됨" (다시 시작 가능) */
  markInterrupted(): number {
    const n = this.all<{ n: number }>("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('running','paused')")[0]?.n ?? 0;
    this.run("UPDATE jobs SET status='interrupted', step='프로그램이 종료되어 중단됨' WHERE status IN ('running','paused')");
    return n;
  }

  // ── 인기 드라마 발굴
  upsertDiscovery(r: DiscoveryRow) {
    const cols = Object.keys(r) as Array<keyof DiscoveryRow>;
    this.run(`INSERT INTO discoveries (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) ON CONFLICT(video_id) DO UPDATE SET ${cols.filter((c) => c !== 'video_id' && c !== 'found_date').map((c) => `${c}=excluded.${c}`).join(',')}`,
      cols.map((c) => r[c] as SqlValue));
  }
  hasDiscovery(id: string): boolean { return this.all('SELECT 1 FROM discoveries WHERE video_id=?', [id]).length > 0; }
  listDiscoveries(limit = 200): DiscoveryRow[] { return this.all<DiscoveryRow>('SELECT * FROM discoveries ORDER BY found_date DESC, score DESC LIMIT ?', [limit]); }
  countFoundOn(date: string): number { return this.all<{ n: number }>('SELECT COUNT(*) AS n FROM discoveries WHERE found_date=?', [date])[0]?.n ?? 0; }
  addSnapshot(id: string, views: number) { this.run('INSERT OR REPLACE INTO view_snapshots (video_id, taken_at, views) VALUES (?,?,?)', [id, now(), views]); }
  snapshots(id: string): Array<{ taken_at: string; views: number }> { return this.all('SELECT taken_at, views FROM view_snapshots WHERE video_id=? ORDER BY taken_at', [id]); }
  setRights(id: string, status: string) { this.run('UPDATE discoveries SET rights_status=? WHERE video_id=?', [status, id]); }

  // ── 설정
  getSetting<T>(key: string, def: T): T {
    const r = this.all<{ value: string }>('SELECT value FROM settings WHERE key=?', [key])[0];
    try { return r ? (JSON.parse(r.value) as T) : def; } catch { return def; }
  }
  setSetting(key: string, value: unknown) { this.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?,?)', [key, JSON.stringify(value)]); }
  allSettings(): Record<string, unknown> {
    return Object.fromEntries(this.all<{ key: string; value: string }>('SELECT key, value FROM settings').map((r) => [r.key, JSON.parse(r.value)]));
  }

  /** 설정 백업 파일 만들기 (설정 + 프로젝트 목록) */
  backup(dir: string): string {
    mkdirSync(dir, { recursive: true });
    const f = join(dir, `ASTRA_DRAMA_STUDIO_backup_${now().replace(/[:.]/g, '-')}.json`);
    writeFileSync(f, JSON.stringify({ program: 'ASTRA DRAMA STUDIO 8.0', created: now(), settings: this.allSettings(), projects: this.listProjects().concat(this.listProjects(true)) }, null, 2), 'utf8');
    this.saveNow();
    writeFileSync(f.replace(/\.json$/, '.sqlite'), readFileSync(this.file));
    return f;
  }
  restoreSettings(file: string): number {
    const j = JSON.parse(readFileSync(file, 'utf8')) as { settings?: Record<string, unknown> };
    const entries = Object.entries(j.settings ?? {});
    for (const [k, v] of entries) this.setSetting(k, v);
    return entries.length;
  }
}
