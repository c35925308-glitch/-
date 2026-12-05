// SQLite 저장소 (Node 내장 node:sqlite 사용 → Windows 에서 별도 컴파일 불필요)
import { createRequire } from 'node:module';
import { existsSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataDir, sub } from '../engine/config.ts';
import type { MediaInfo, Metadata, ProjectOptions, SourceRights, Timeline } from '../engine/types.ts';

const req = createRequire(import.meta.url);

// node:sqlite 실험 기능 경고 숨김 (동작에는 영향 없음)
const origEmit = process.emitWarning;
process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
  const msg = typeof w === 'string' ? w : w?.message;
  if (msg && msg.includes('SQLite')) return;
  return (origEmit as (...a: unknown[]) => void).call(process, w, ...rest);
}) as typeof process.emitWarning;

type Row = Record<string, unknown>;
interface Stmt { run(...a: unknown[]): { changes: number | bigint }; get(...a: unknown[]): Row | undefined; all(...a: unknown[]): Row[] }
interface Db { exec(sql: string): void; prepare(sql: string): Stmt; close(): void }

export const SCHEMA_VERSION = 1;

const g = globalThis as unknown as { __astraDb?: Db; __astraDbPath?: string };

export function dbPath(): string { return join(dataDir(), 'astra.db'); }

export function db(): Db {
  const p = dbPath();
  if (g.__astraDb && g.__astraDbPath === p) return g.__astraDb;
  const { DatabaseSync } = req('node:sqlite') as { DatabaseSync: new (p: string) => Db };
  const fresh = !existsSync(p);
  const d = new DatabaseSync(p);
  d.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
  migrate(d);
  g.__astraDb = d; g.__astraDbPath = p;
  if (!fresh) backupDb(d);
  return d;
}

export function closeDb() { g.__astraDb?.close(); g.__astraDb = undefined; g.__astraDbPath = undefined; }

function migrate(d: Db) {
  d.exec(`
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sources (
    id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, path TEXT NOT NULL, name TEXT NOT NULL,
    info TEXT NOT NULL, rights TEXT NOT NULL, analysis TEXT, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new',
    options TEXT NOT NULL, source_ids TEXT NOT NULL, timeline TEXT, metadata TEXT, outputs TEXT,
    error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
  CREATE TABLE IF NOT EXISTS project_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, timeline TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, project_id TEXT, kind TEXT NOT NULL, status TEXT NOT NULL, payload TEXT,
    stage TEXT, percent REAL DEFAULT 0, message TEXT, error TEXT, attempts INTEGER DEFAULT 0,
    created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT);
  CREATE TABLE IF NOT EXISTS logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT, job_id TEXT, level TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS candidates (
    id TEXT PRIMARY KEY, platform TEXT NOT NULL, external_id TEXT NOT NULL, url TEXT NOT NULL, title TEXT,
    author TEXT, country TEXT, views INTEGER, comments INTEGER, likes INTEGER, published_at TEXT, duration REAL,
    license TEXT, permission TEXT NOT NULL, download_url TEXT, thumbnail TEXT, discovered_on TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new', raw TEXT, UNIQUE(platform, external_id));
  CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
  CREATE INDEX IF NOT EXISTS idx_logs_project ON logs(project_id);
  `);
  d.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('schema', String(SCHEMA_VERSION));
}

/** 하루 1회 DB 백업 (최근 10개 유지) */
function backupDb(d: Db) {
  try {
    const dir = sub('backups', 'db');
    const day = new Date().toISOString().slice(0, 10);
    const target = join(dir, `astra-${day}.db`);
    if (!existsSync(target)) {
      d.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
      const files = readdirSync(dir).filter((f) => f.endsWith('.db')).sort();
      for (const f of files.slice(0, Math.max(0, files.length - 10))) unlinkSync(join(dir, f));
    }
  } catch { /* 백업 실패는 실행을 막지 않음 */ }
}

const now = () => new Date().toISOString();
const J = <T>(s: unknown, fallback: T): T => { if (typeof s !== 'string' || !s) return fallback; try { return JSON.parse(s) as T; } catch { return fallback; } };

// ---------- 설정 ----------
export function getSetting<T>(key: string, fallback: T): T {
  const r = db().prepare('SELECT value FROM settings WHERE key=?').get(key);
  return r ? J<T>(r.value, fallback) : fallback;
}
export function setSetting(key: string, value: unknown) {
  db().prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
}

// ---------- 원본 영상 ----------
export interface SourceRow { id: string; hash: string; path: string; name: string; info: MediaInfo; rights: SourceRights; analysis: string | null; createdAt: string }
const toSource = (r: Row): SourceRow => ({
  id: String(r.id), hash: String(r.hash), path: String(r.path), name: String(r.name), info: J<MediaInfo>(r.info, {} as MediaInfo),
  rights: J<SourceRights>(r.rights, { origin: 'upload', url: null, author: null, license: null, status: 'unknown', note: '' }),
  analysis: (r.analysis as string) ?? null, createdAt: String(r.created_at),
});
export function findSourceByHash(hash: string): SourceRow | null { const r = db().prepare('SELECT * FROM sources WHERE hash=?').get(hash); return r ? toSource(r) : null; }
export function getSource(id: string): SourceRow | null { const r = db().prepare('SELECT * FROM sources WHERE id=?').get(id); return r ? toSource(r) : null; }
export function listSources(): SourceRow[] { return db().prepare('SELECT * FROM sources ORDER BY created_at DESC').all().map(toSource); }
export function insertSource(s: Omit<SourceRow, 'id' | 'createdAt' | 'analysis'>): SourceRow {
  const id = randomUUID();
  db().prepare('INSERT INTO sources(id,hash,path,name,info,rights,created_at) VALUES(?,?,?,?,?,?,?)').run(id, s.hash, s.path, s.name, JSON.stringify(s.info), JSON.stringify(s.rights), now());
  return getSource(id)!;
}
export function updateSource(id: string, patch: Partial<Pick<SourceRow, 'rights' | 'analysis' | 'path'>>) {
  if (patch.rights) db().prepare('UPDATE sources SET rights=? WHERE id=?').run(JSON.stringify(patch.rights), id);
  if (patch.analysis !== undefined) db().prepare('UPDATE sources SET analysis=? WHERE id=?').run(patch.analysis, id);
  if (patch.path) db().prepare('UPDATE sources SET path=? WHERE id=?').run(patch.path, id);
}

// ---------- 프로젝트 ----------
export type ProjectStatus = 'new' | 'queued' | 'working' | 'done' | 'failed';
export interface ProjectRow {
  id: string; name: string; status: ProjectStatus; options: ProjectOptions; sourceIds: string[];
  timeline: Timeline | null; metadata: Metadata | null; outputs: Record<string, string>; error: string | null;
  createdAt: string; updatedAt: string; deletedAt: string | null;
}
const toProject = (r: Row): ProjectRow => ({
  id: String(r.id), name: String(r.name), status: r.status as ProjectStatus, options: J<ProjectOptions>(r.options, {} as ProjectOptions),
  sourceIds: J<string[]>(r.source_ids, []), timeline: J<Timeline | null>(r.timeline, null), metadata: J<Metadata | null>(r.metadata, null),
  outputs: J<Record<string, string>>(r.outputs, {}), error: (r.error as string) ?? null, createdAt: String(r.created_at),
  updatedAt: String(r.updated_at), deletedAt: (r.deleted_at as string) ?? null,
});
export function createProject(name: string, sourceIds: string[], options: ProjectOptions): ProjectRow {
  const id = randomUUID(); const t = now();
  db().prepare('INSERT INTO projects(id,name,status,options,source_ids,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(id, name, 'new', JSON.stringify(options), JSON.stringify(sourceIds), t, t);
  return getProject(id)!;
}
export function getProject(id: string): ProjectRow | null { const r = db().prepare('SELECT * FROM projects WHERE id=?').get(id); return r ? toProject(r) : null; }
export function listProjects(trash = false): ProjectRow[] {
  return db().prepare(`SELECT * FROM projects WHERE deleted_at IS ${trash ? 'NOT ' : ''}NULL ORDER BY updated_at DESC`).all().map(toProject);
}
export function updateProject(id: string, patch: Partial<Pick<ProjectRow, 'name' | 'status' | 'options' | 'sourceIds' | 'timeline' | 'metadata' | 'outputs' | 'error'>>, versionNote?: string) {
  const cols: string[] = []; const vals: unknown[] = [];
  const map: Record<string, string> = { name: 'name', status: 'status', options: 'options', sourceIds: 'source_ids', timeline: 'timeline', metadata: 'metadata', outputs: 'outputs', error: 'error' };
  for (const [k, v] of Object.entries(patch)) {
    cols.push(`${map[k]}=?`);
    vals.push(v === null ? null : typeof v === 'string' && (k === 'name' || k === 'status' || k === 'error') ? v : JSON.stringify(v));
  }
  if (!cols.length) return;
  cols.push('updated_at=?'); vals.push(now()); vals.push(id);
  db().prepare(`UPDATE projects SET ${cols.join(',')} WHERE id=?`).run(...vals);
  if (patch.timeline) {
    db().prepare('INSERT INTO project_versions(project_id,timeline,note,created_at) VALUES(?,?,?,?)').run(id, JSON.stringify(patch.timeline), versionNote ?? '자동 저장', now());
    // 프로젝트당 최근 50개 버전만 유지
    db().prepare('DELETE FROM project_versions WHERE project_id=? AND id NOT IN (SELECT id FROM project_versions WHERE project_id=? ORDER BY id DESC LIMIT 50)').run(id, id);
  }
}
export function listVersions(projectId: string) {
  return db().prepare('SELECT id, note, created_at FROM project_versions WHERE project_id=? ORDER BY id DESC').all(projectId)
    .map((r) => ({ id: Number(r.id), note: String(r.note ?? ''), createdAt: String(r.created_at) }));
}
export function getVersion(projectId: string, versionId: number): Timeline | null {
  const r = db().prepare('SELECT timeline FROM project_versions WHERE project_id=? AND id=?').get(projectId, versionId);
  return r ? J<Timeline | null>(r.timeline, null) : null;
}
export function trashProjects(ids: string[]) { const t = now(); for (const id of ids) db().prepare('UPDATE projects SET deleted_at=? WHERE id=?').run(t, id); }
export function restoreProjects(ids: string[]) { for (const id of ids) db().prepare('UPDATE projects SET deleted_at=NULL WHERE id=?').run(id); }
export function purgeProjects(ids: string[]) {
  for (const id of ids) {
    db().prepare('DELETE FROM project_versions WHERE project_id=?').run(id);
    db().prepare('DELETE FROM logs WHERE project_id=?').run(id);
    db().prepare('DELETE FROM jobs WHERE project_id=?').run(id);
    db().prepare('DELETE FROM projects WHERE id=? AND deleted_at IS NOT NULL').run(id);
  }
}
/** 가장 최근 프로젝트의 편집 설정 (이전 편집 설정 불러오기) */
export function lastOptions(): ProjectOptions | null {
  const r = db().prepare('SELECT options FROM projects WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1').get();
  return r ? J<ProjectOptions | null>(r.options, null) : null;
}

// ---------- 작업 대기열 ----------
export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled';
export type JobKind = 'auto' | 'analyze' | 'render' | 'discover' | 'download' | 'backup';
export interface JobRow {
  id: string; projectId: string | null; kind: JobKind; status: JobStatus; payload: Record<string, unknown>;
  stage: string; percent: number; message: string; error: string | null; attempts: number; createdAt: string; startedAt: string | null; finishedAt: string | null;
}
const toJob = (r: Row): JobRow => ({
  id: String(r.id), projectId: (r.project_id as string) ?? null, kind: r.kind as JobKind, status: r.status as JobStatus,
  payload: J<Record<string, unknown>>(r.payload, {}), stage: String(r.stage ?? ''), percent: Number(r.percent ?? 0), message: String(r.message ?? ''),
  error: (r.error as string) ?? null, attempts: Number(r.attempts ?? 0), createdAt: String(r.created_at), startedAt: (r.started_at as string) ?? null, finishedAt: (r.finished_at as string) ?? null,
});
export function enqueueJob(kind: JobKind, projectId: string | null, payload: Record<string, unknown> = {}): JobRow {
  const id = randomUUID();
  db().prepare('INSERT INTO jobs(id,project_id,kind,status,payload,created_at) VALUES(?,?,?,?,?,?)').run(id, projectId, kind, 'queued', JSON.stringify(payload), now());
  return getJob(id)!;
}
export function getJob(id: string): JobRow | null { const r = db().prepare('SELECT * FROM jobs WHERE id=?').get(id); return r ? toJob(r) : null; }
export function listJobs(limit = 100): JobRow[] { return db().prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?').all(limit).map(toJob); }
export function nextQueuedJob(): JobRow | null { const r = db().prepare("SELECT * FROM jobs WHERE status='queued' ORDER BY created_at ASC LIMIT 1").get(); return r ? toJob(r) : null; }
export function updateJob(id: string, patch: Partial<Pick<JobRow, 'status' | 'stage' | 'percent' | 'message' | 'error' | 'attempts' | 'startedAt' | 'finishedAt'>>) {
  const map: Record<string, string> = { status: 'status', stage: 'stage', percent: 'percent', message: 'message', error: 'error', attempts: 'attempts', startedAt: 'started_at', finishedAt: 'finished_at' };
  const cols = Object.keys(patch).map((k) => `${map[k]}=?`);
  if (!cols.length) return;
  db().prepare(`UPDATE jobs SET ${cols.join(',')} WHERE id=?`).run(...Object.values(patch), id);
}
/** 프로그램이 꺼져서 중단된 작업을 다시 대기열에 넣는다 (프로젝트 복구) */
export function recoverInterruptedJobs(): number {
  const r = db().prepare("UPDATE jobs SET status='queued', message='프로그램 재시작 후 자동 복구' WHERE status='running'").run();
  return Number(r.changes);
}

// ---------- 오류/작업 기록 ----------
export function addLog(level: 'info' | 'warn' | 'error', message: string, projectId: string | null = null, jobId: string | null = null) {
  db().prepare('INSERT INTO logs(project_id,job_id,level,message,created_at) VALUES(?,?,?,?,?)').run(projectId, jobId, level, message.slice(0, 4000), now());
}
export function listLogs(projectId: string | null, limit = 200) {
  const rows = projectId
    ? db().prepare('SELECT * FROM logs WHERE project_id=? ORDER BY id DESC LIMIT ?').all(projectId, limit)
    : db().prepare('SELECT * FROM logs ORDER BY id DESC LIMIT ?').all(limit);
  return rows.map((r) => ({ id: Number(r.id), projectId: (r.project_id as string) ?? null, jobId: (r.job_id as string) ?? null, level: String(r.level), message: String(r.message), createdAt: String(r.created_at) }));
}

// ---------- 해외 인기 영상 후보 ----------
export interface CandidateRow {
  id: string; platform: string; externalId: string; url: string; title: string; author: string; country: string;
  views: number | null; comments: number | null; likes: number | null; publishedAt: string | null; duration: number | null;
  license: string | null; permission: 'verified' | 'needs-permission' | 'unknown'; downloadUrl: string | null; thumbnail: string | null;
  discoveredOn: string; status: 'new' | 'downloaded' | 'rejected' | 'used';
}
const toCand = (r: Row): CandidateRow => ({
  id: String(r.id), platform: String(r.platform), externalId: String(r.external_id), url: String(r.url), title: String(r.title ?? ''),
  author: String(r.author ?? ''), country: String(r.country ?? ''), views: r.views == null ? null : Number(r.views), comments: r.comments == null ? null : Number(r.comments),
  likes: r.likes == null ? null : Number(r.likes), publishedAt: (r.published_at as string) ?? null, duration: r.duration == null ? null : Number(r.duration),
  license: (r.license as string) ?? null, permission: r.permission as CandidateRow['permission'], downloadUrl: (r.download_url as string) ?? null,
  thumbnail: (r.thumbnail as string) ?? null, discoveredOn: String(r.discovered_on), status: r.status as CandidateRow['status'],
});
export function candidateExists(platform: string, externalId: string): boolean { return !!db().prepare('SELECT 1 FROM candidates WHERE platform=? AND external_id=?').get(platform, externalId); }
export function candidateUrlExists(url: string): boolean { return !!db().prepare('SELECT 1 FROM candidates WHERE url=?').get(url); }
export function countCandidatesOn(day: string): number { return Number(db().prepare('SELECT COUNT(*) c FROM candidates WHERE discovered_on=?').get(day)?.c ?? 0); }
export function insertCandidate(c: Omit<CandidateRow, 'id' | 'status'> & { raw?: unknown }): CandidateRow {
  const id = randomUUID();
  db().prepare(`INSERT INTO candidates(id,platform,external_id,url,title,author,country,views,comments,likes,published_at,duration,license,permission,download_url,thumbnail,discovered_on,raw)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, c.platform, c.externalId, c.url, c.title, c.author, c.country, c.views, c.comments, c.likes,
    c.publishedAt, c.duration, c.license, c.permission, c.downloadUrl, c.thumbnail, c.discoveredOn, JSON.stringify(c.raw ?? null));
  return getCandidate(id)!;
}
export function getCandidate(id: string): CandidateRow | null { const r = db().prepare('SELECT * FROM candidates WHERE id=?').get(id); return r ? toCand(r) : null; }
export function listCandidates(limit = 200): CandidateRow[] { return db().prepare('SELECT * FROM candidates ORDER BY discovered_on DESC, views DESC LIMIT ?').all(limit).map(toCand); }
export function setCandidateStatus(id: string, status: CandidateRow['status']) { db().prepare('UPDATE candidates SET status=? WHERE id=?').run(status, id); }
