// 해외 인기 영상 발굴 작업 (하루 최대 20개, 중복 제외)
import { join } from 'node:path';
import { sub } from '../engine/config.ts';
import { discoverAll, downloadFile, rankCandidates, type Keys, type Platform } from '../engine/discover.ts';
import type { SourceRights } from '../engine/types.ts';
import { addLog, candidateExists, candidateUrlExists, countCandidatesOn, getCandidate, getSetting, insertCandidate, setCandidateStatus, type JobRow } from './db.ts';
import { ingestFile } from './ingest.ts';
import type { Ctx } from './pipeline.ts';

export const DAILY_LIMIT = 20;
export const today = () => new Date().toISOString().slice(0, 10);

export function apiKeys(): Keys { return getSetting<Keys>('apiKeys', {}); }

export async function runDiscoverJob(job: JobRow, ctx: Ctx) {
  const day = today();
  const left = DAILY_LIMIT - countCandidatesOn(day);
  if (left <= 0) { ctx.progress('완료', 100, `오늘은 이미 ${DAILY_LIMIT}개를 찾았습니다.`); return; }
  ctx.progress('검색', 10, '공식 API 로 해외 인기 영상을 찾는 중');
  const res = await discoverAll(apiKeys(), { topic: String(job.payload.topic ?? 'funny'), countries: job.payload.countries as string[] | undefined, platforms: job.payload.platforms as Platform[] | undefined });
  for (const r of res) addLog(r.ok ? 'info' : 'warn', `[발굴] ${r.platform}: ${r.message}`, null, job.id);
  const fresh = rankCandidates(res.flatMap((r) => r.items)).filter((c) => !candidateExists(c.platform, c.externalId) && !candidateUrlExists(c.url));
  const seen = new Set<string>();
  let added = 0;
  for (const c of fresh) {
    if (added >= left) break;
    const key = `${c.platform}:${c.externalId}`; if (seen.has(key)) continue; seen.add(key);
    insertCandidate({ ...c, discoveredOn: day });
    added++;
  }
  ctx.progress('완료', 100, `새 후보 ${added}개 (중복 ${res.reduce((a, r) => a + r.items.length, 0) - added}개 제외)`);
}

/** 라이선스가 확인된 후보만 자동으로 내려받는다 (Pexels, Pixabay, Wikimedia, CC 표시 영상 파일 주소가 있는 경우) */
export async function runDownloadJob(job: JobRow, ctx: Ctx) {
  const c = getCandidate(String(job.payload.candidateId));
  if (!c) throw new Error('후보를 찾을 수 없습니다.');
  if (c.permission !== 'verified' || !c.downloadUrl) throw new Error('사용 권한이 확인된 영상만 자동으로 내려받습니다. 권한을 받은 뒤 직접 받은 파일을 업로드하세요.');
  ctx.progress('다운로드', 10, c.title);
  const tmp = join(sub('uploads'), `dl_${c.id}.mp4`);
  await downloadFile(c.downloadUrl, tmp);
  const rights: SourceRights = { origin: c.platform as SourceRights['origin'], url: c.url, author: c.author, license: c.license, status: 'verified', note: c.title };
  const r = await ingestFile(tmp, `${c.platform}_${c.externalId}.mp4`, rights);
  setCandidateStatus(c.id, 'downloaded');
  addLog('info', `[발굴] ${c.title} 다운로드 완료${r.duplicate ? ' (이미 있는 영상)' : ''}`, null, job.id);
  ctx.progress('완료', 100, r.source.id);
}
