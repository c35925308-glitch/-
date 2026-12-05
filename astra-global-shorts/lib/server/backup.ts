// ZIP 백업: DB + 프로젝트 결과물(선택한 프로젝트 또는 전체). 원본 영상은 용량이 커서 옵션으로만 포함.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { dataDir, sub } from '../engine/config.ts';
import { writeZip } from '../engine/zip.ts';
import { db, dbPath, getProject, getSource, type JobRow } from './db.ts';
import type { Ctx } from './pipeline.ts';

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) walk(p, out); else out.push(p); }
  return out;
}

export async function runBackupJob(job: JobRow, ctx: Ctx) {
  const ids = (job.payload.projectIds as string[] | undefined) ?? [];
  const withMedia = !!job.payload.includeMedia;
  ctx.progress('백업', 10, 'DB 복사 중');
  const snap = join(sub('backups'), `db_snapshot_${Date.now()}.db`);
  db().exec(`VACUUM INTO '${snap.replace(/'/g, "''")}'`);
  const entries: Array<[string, string]> = [['astra.db', snap]];
  void dbPath;
  const root = dataDir();
  for (const id of ids.length ? ids : readdirSync(sub('projects'))) {
    for (const f of walk(join(root, 'projects', id, 'output'))) entries.push([relative(root, f), f]);
    if (withMedia) { const p = getProject(id); for (const sid of p?.sourceIds ?? []) { const s = getSource(sid); if (s && existsSync(s.path)) entries.push([relative(root, s.path), s.path]); } }
  }
  const out = join(sub('backups'), `ASTRA_BACKUP_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.zip`);
  ctx.progress('백업', 50, `${entries.length}개 파일 압축 중`);
  writeZip(out, entries);
  ctx.progress('완료', 100, out);
}

export function listBackups(): Array<{ name: string; size: number; path: string }> {
  const dir = sub('backups');
  return readdirSync(dir).filter((f) => f.endsWith('.zip')).map((f) => ({ name: f, size: statSync(join(dir, f)).size, path: join(dir, f) })).sort((a, b) => b.name.localeCompare(a.name));
}
