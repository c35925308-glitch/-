// 원본 영상 등록: 정보 확인 + 중복 영상 감지 (같은 파일이면 기존 원본을 재사용)
import { renameSync, copyFileSync, unlinkSync, existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { sub } from '../engine/config.ts';
import { probe } from '../engine/probe.ts';
import type { SourceRights } from '../engine/types.ts';
import { findSourceByHash, insertSource, updateSource, type SourceRow } from './db.ts';

export interface IngestResult { source: SourceRow; duplicate: boolean }

export async function ingestFile(tmpPath: string, originalName: string, rights: SourceRights, opts: { keepOriginal?: boolean } = {}): Promise<IngestResult> {
  const info = await probe(tmpPath);
  const dup = findSourceByHash(info.hash);
  if (dup && existsSync(dup.path)) {
    if (!opts.keepOriginal) try { unlinkSync(tmpPath); } catch { /* 무시 */ }
    // 권한 정보가 더 확실해졌으면 갱신
    if (rights.status !== 'unknown' && dup.rights.status === 'unknown') updateSource(dup.id, { rights });
    return { source: dup, duplicate: true };
  }
  const dir = sub('media');
  const dest = join(dir, `${randomUUID()}${extname(originalName) || '.mp4'}`);
  if (opts.keepOriginal) copyFileSync(tmpPath, dest);
  else { try { renameSync(tmpPath, dest); } catch { copyFileSync(tmpPath, dest); unlinkSync(tmpPath); } }
  const src = insertSource({ hash: info.hash, path: dest, name: originalName, info: { ...info, path: dest }, rights });
  return { source: src, duplicate: false };
}
