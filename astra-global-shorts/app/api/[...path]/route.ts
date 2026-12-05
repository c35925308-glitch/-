// ASTRA GLOBAL SHORTS API (하나의 라우터로 모든 요청 처리)
import { createReadStream, createWriteStream, existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import QRCode from 'qrcode';
import { sub } from '@/lib/engine/config.ts';
import { calibrateFont } from '@/lib/engine/fontmetrics.ts';
import { getFontMetrics } from '@/lib/engine/geom.ts';
import { DEFAULT_OPTIONS, MODE_LABELS, NARRATION_LABELS, ALL_OUTPUTS, type ProjectOptions, type SourceRights, type Timeline } from '@/lib/engine/types.ts';
import { PLATFORM_LABEL, PLATFORM_SUPPORT, registerLink } from '@/lib/engine/discover.ts';
import { bgmLabel, libraryTracks } from '@/lib/engine/audiofx.ts';
import { CAPCUT_NOTE } from '@/lib/engine/capcut.ts';
import {
  addLog, createProject, getCandidate, getJob, getProject, getSetting, getSource, getVersion, insertCandidate, lastOptions, listCandidates, listJobs, listLogs,
  listProjects, listSources, listVersions, purgeProjects, restoreProjects, setCandidateStatus, setSetting, trashProjects, updateProject, candidateExists, countCandidatesOn,
} from '@/lib/server/db.ts';
import { cancel, ensureWorker, queueState, retry, submit } from '@/lib/server/queue.ts';
import { ingestFile } from '@/lib/server/ingest.ts';
import { lanAddresses, toolStatus } from '@/lib/server/status.ts';
import { loadAnalysis, prepareAudio, projectDir } from '@/lib/server/pipeline.ts';
import { apiKeys, DAILY_LIMIT, today } from '@/lib/server/discovery.ts';
import { listBackups } from '@/lib/server/backup.ts';
import type { Analysis, Mode } from '@/lib/engine/types.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const fail = (msg: string, status = 400) => json({ error: msg }, status);

const MIME: Record<string, string> = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.jpg': 'image/jpeg', '.png': 'image/png', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.srt': 'text/plain; charset=utf-8', '.ass': 'text/plain; charset=utf-8', '.zip': 'application/zip', '.wav': 'audio/wav' };

/** 파일 → 웹 스트림. 브라우저가 영상 요청을 중간에 끊어도(탐색·닫기) 서버가 죽지 않도록 직접 관리 */
function fileStream(file: string, range?: { start: number; end: number }): ReadableStream<Uint8Array> {
  const rs = createReadStream(file, range);
  let done = false;
  return new ReadableStream<Uint8Array>({
    start(ctrl) {
      rs.on('data', (c) => { if (done) return; try { ctrl.enqueue(new Uint8Array(c as Buffer)); if ((ctrl.desiredSize ?? 1) <= 0) rs.pause(); } catch { done = true; rs.destroy(); } });
      rs.on('end', () => { if (done) return; done = true; try { ctrl.close(); } catch { /* 이미 닫힘 */ } });
      rs.on('error', (e) => { if (done) return; done = true; try { ctrl.error(e); } catch { /* 이미 닫힘 */ } });
    },
    pull() { rs.resume(); },
    cancel() { done = true; rs.destroy(); },
  });
}

/** 영상 미리보기용 Range 요청 지원 (iPhone Safari 필수) */
function serveFile(file: string, req: Request, download = false): Response {
  if (!existsSync(file)) return fail('파일이 없습니다.', 404);
  const size = statSync(file).size;
  const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
  const headers: Record<string, string> = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  if (download) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(basename(file))}`;
  const range = req.headers.get('range');
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? Number(m[1]) : 0; let end = m && m[2] ? Number(m[2]) : size - 1;
    if (m && !m[1] && m[2]) { start = Math.max(0, size - Number(m[2])); end = size - 1; }
    if (start >= size || end >= size || start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    headers['content-range'] = `bytes ${start}-${end}/${size}`; headers['content-length'] = String(end - start + 1);
    return new Response(fileStream(file, { start, end }), { status: 206, headers });
  }
  headers['content-length'] = String(size);
  return new Response(fileStream(file), { status: 200, headers });
}

async function saveBody(req: Request, dest: string) {
  if (!req.body) throw new Error('파일 내용이 없습니다.');
  await pipeline(Readable.fromWeb(req.body as never), createWriteStream(dest));
}

function projectSummary(id: string) {
  const p = getProject(id); if (!p) return null;
  const jobs = listJobs(300).filter((j) => j.projectId === id);
  return { ...p, timeline: undefined, hasTimeline: !!p.timeline, job: jobs[0] ?? null, duration: p.timeline ? undefined : undefined };
}

async function handle(req: Request, path: string[]): Promise<Response> {
  ensureWorker();
  const [a, b, c, d] = path;
  const M = req.method;
  const url = new URL(req.url);
  const body = async <T,>() => (await req.json()) as T;

  // ---------- 상태 ----------
  if (a === 'status' && M === 'GET') {
    const port = Number(url.port || process.env.PORT || 3939);
    const lan = lanAddresses(port);
    const qr = lan[0] ? await QRCode.toDataURL(lan[0], { margin: 1, width: 240 }) : null;
    return json({ tools: await toolStatus(), queue: queueState(), lan, qr, capcut: CAPCUT_NOTE });
  }
  if (a === 'meta' && M === 'GET') {
    return json({ modes: MODE_LABELS, narration: NARRATION_LABELS, outputs: ALL_OUTPUTS, bgm: (['none', 'auto', 'comic', 'touching', 'tension'] as const).map((k) => ({ key: k, label: k === 'auto' ? '제작 모드에 맞춰 자동' : bgmLabel(k) })), defaults: DEFAULT_OPTIONS, last: lastOptions(), library: libraryTracks().map((t) => ({ name: t.name, kind: t.kind, license: t.license })) });
  }

  // ---------- 업로드 ----------
  if (a === 'upload' && M === 'POST') {
    const name = decodeURIComponent(req.headers.get('x-file-name') ?? 'video.mp4');
    if (!/\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(name)) return fail('영상 파일(mp4, mov, webm, mkv, avi)만 올릴 수 있습니다.');
    const rights = JSON.parse(decodeURIComponent(req.headers.get('x-rights') ?? '%7B%7D')) as Partial<SourceRights>;
    const tmp = join(sub('uploads'), `${randomUUID()}${extname(name)}`);
    await saveBody(req, tmp);
    try {
      const r = await ingestFile(tmp, name, { origin: rights.origin ?? 'upload', url: rights.url ?? null, author: rights.author ?? null, license: rights.license ?? null, status: rights.status === 'user-confirmed' ? 'user-confirmed' : 'unknown', note: rights.note ?? '' });
      return json(r);
    } catch (e) { return fail(`영상을 읽을 수 없습니다: ${(e as Error).message}`); }
  }
  if (a === 'upload-audio' && M === 'POST') {
    const name = decodeURIComponent(req.headers.get('x-file-name') ?? 'voice.wav');
    if (!/\.(wav|mp3|m4a|ogg|flac)$/i.test(name)) return fail('음성 파일(wav, mp3, m4a, ogg, flac)만 가능합니다.');
    const dest = join(sub('uploads'), `audio_${randomUUID()}${extname(name)}`);
    await saveBody(req, dest);
    return json({ file: dest, name });
  }
  if (a === 'sources' && M === 'GET' && !b) return json(listSources());
  if (a === 'sources' && b && M === 'PATCH') {
    const s = getSource(b); if (!s) return fail('원본이 없습니다.', 404);
    const r = await body<{ rights: SourceRights }>();
    const { updateSource } = await import('@/lib/server/db.ts');
    updateSource(b, { rights: { ...s.rights, ...r.rights } });
    return json(getSource(b));
  }

  // ---------- 미디어 ----------
  if (a === 'media' && b === 'source' && c && M === 'GET') { const s = getSource(c); return s ? serveFile(s.path, req) : fail('원본이 없습니다.', 404); }
  if (a === 'files' && b && c && M === 'GET') {
    const p = getProject(b); if (!p) return fail('프로젝트가 없습니다.', 404);
    const f = p.outputs[decodeURIComponent(c)]; if (!f) return fail('결과 파일이 없습니다.', 404);
    return serveFile(f, req, url.searchParams.has('download'));
  }

  // ---------- 프로젝트 ----------
  if (a === 'projects' && !b && M === 'GET') {
    const trash = url.searchParams.has('trash');
    const jobs = listJobs(500);
    return json(listProjects(trash).map((p) => ({ id: p.id, name: p.name, status: p.status, error: p.error, createdAt: p.createdAt, updatedAt: p.updatedAt, deletedAt: p.deletedAt, sourceIds: p.sourceIds, mode: p.options.mode, outputs: Object.keys(p.outputs), thumb: p.outputs['thumbnail.jpg'] ? `/api/files/${p.id}/thumbnail.jpg` : null, job: jobs.find((j) => j.projectId === p.id) ?? null, title: p.metadata?.recommended ?? null })));
  }
  if (a === 'projects' && !b && M === 'POST') {
    const r = await body<{ name?: string; sourceIds: string[]; options?: Partial<ProjectOptions>; auto?: boolean }>();
    if (!r.sourceIds?.length) return fail('원본 영상을 먼저 올려 주세요.');
    for (const id of r.sourceIds) if (!getSource(id)) return fail(`원본이 없습니다: ${id}`);
    const options: ProjectOptions = { ...DEFAULT_OPTIONS, ...(r.options ?? {}), bubble: { ...DEFAULT_OPTIONS.bubble, ...(r.options?.bubble ?? {}) } };
    if (!options.outputs.length) return fail('만들 결과물을 하나 이상 고르세요.');
    const name = r.name?.trim() || `${getSource(r.sourceIds[0])!.name.replace(/\.[^.]+$/, '')}${r.sourceIds.length > 1 ? ` 외 ${r.sourceIds.length - 1}개` : ''}`;
    const p = createProject(name, r.sourceIds, options);
    const job = r.auto !== false ? submit('auto', p.id) : null;
    return json({ project: p, job });
  }
  if (a === 'projects' && b === 'actions' && M === 'POST') {
    const r = await body<{ action: 'trash' | 'restore' | 'purge'; ids: string[] }>();
    if (!r.ids?.length) return fail('선택한 프로젝트가 없습니다.');
    if (r.action === 'trash') trashProjects(r.ids); else if (r.action === 'restore') restoreProjects(r.ids); else if (r.action === 'purge') purgeProjects(r.ids);
    return json({ ok: true, count: r.ids.length });
  }
  if (a === 'projects' && b) {
    const p = getProject(b); if (!p) return fail('프로젝트가 없습니다.', 404);
    if (!c && M === 'GET') {
      const jobs = listJobs(500).filter((j) => j.projectId === b);
      const sources = p.sourceIds.map((id) => getSource(id)).filter(Boolean).map((s) => ({ id: s!.id, name: s!.name, info: s!.info, rights: s!.rights }));
      return json({ project: p, jobs, logs: listLogs(b, 200), versions: listVersions(b).slice(0, 30), sources });
    }
    if (!c && M === 'PATCH') {
      const r = await body<{ name?: string; timeline?: Timeline; options?: Partial<ProjectOptions>; metadata?: unknown; note?: string }>();
      const patch: Parameters<typeof updateProject>[1] = {};
      if (r.name) patch.name = r.name;
      if (r.timeline) patch.timeline = r.timeline;
      if (r.options) patch.options = { ...p.options, ...r.options };
      if (r.metadata) patch.metadata = r.metadata as never;
      updateProject(b, patch, r.note);
      return json({ ok: true, updatedAt: getProject(b)!.updatedAt });
    }
    if (c === 'run' && M === 'POST') {
      const r = await body<{ kind: 'auto' | 'render' | 'analyze'; options?: Partial<ProjectOptions> }>();
      if (r.options) updateProject(b, { options: { ...p.options, ...r.options } });
      if (r.kind === 'render' && !p.timeline) return fail('먼저 자동 제작을 실행하세요.');
      return json({ job: submit(r.kind, b) });
    }
    if (c === 'versions' && d && M === 'GET') { const t = getVersion(b, Number(d)); return t ? json(t) : fail('버전이 없습니다.', 404); }
    if (c === 'editor' && M === 'GET') {
      await calibrateFont();
      const sources = p.sourceIds.map((id) => getSource(id)).filter(Boolean).map((s) => {
        const an = loadAnalysis(s!);
        return { id: s!.id, name: s!.name, width: s!.info.width, height: s!.info.height, duration: s!.info.duration, hasAudio: s!.info.hasAudio,
          tracks: (an?.tracks ?? []).map((t) => ({ ...t, samples: t.samples.map((x) => ({ t: x.t, mouth: x.mouth, box: { x: Math.round(x.box.x), y: Math.round(x.box.y), w: Math.round(x.box.w), h: Math.round(x.box.h), score: x.box.score, lm: x.box.lm.map(Math.round) } })) })),
          notes: an?.notes ?? [], mode: an?.mode ?? null, language: an?.language ?? null };
      });
      const reasons: Record<string, string> = {};
      for (const s of p.sourceIds) { const f = join(projectDir(b), `speaker_reasons_${s.slice(0, 8)}.json`); if (existsSync(f)) Object.assign(reasons, JSON.parse(readFileSync(f, 'utf8'))); }
      return json({ project: p, sources, metrics: getFontMetrics(), reasons });
    }
    if (c === 'audio' && M === 'POST') {
      const r = await body<{ voice: Timeline['narration']['voice']; bgm: Timeline['bgm']['kind'] | 'auto'; sfx: boolean; typecastFile?: string | null; timeline: Timeline; mode?: Mode }>();
      const tl = r.timeline ?? p.timeline; if (!tl) return fail('타임라인이 없습니다.');
      const analyses: Record<string, Analysis> = {};
      for (const id of p.sourceIds) { const s = getSource(id); const an = s ? loadAnalysis(s) : null; if (an) analyses[id] = an; }
      const mode = r.mode ?? (p.options.mode !== 'auto' ? p.options.mode : Object.values(analyses)[0]?.mode.mode ?? 'funny');
      const logs: string[] = [];
      try { await prepareAudio(b, tl, mode, analyses, r.voice, r.typecastFile ?? p.options.typecastFile, r.sfx, r.bgm, (m) => logs.push(m)); } catch (e) { return fail((e as Error).message); }
      updateProject(b, { timeline: tl, options: { ...p.options, narration: r.voice, sfx: r.sfx, bgm: r.bgm, typecastFile: r.typecastFile ?? p.options.typecastFile } }, '소리 다시 만들기');
      for (const m of logs) addLog('info', m, b);
      return json({ timeline: tl, logs });
    }
  }

  // ---------- 작업 ----------
  if (a === 'jobs' && !b && M === 'GET') return json({ jobs: listJobs(200), queue: queueState() });
  if (a === 'jobs' && b && M === 'POST') {
    const r = await body<{ action: 'cancel' | 'retry' }>();
    if (!getJob(b)) return fail('작업이 없습니다.', 404);
    if (r.action === 'cancel') { cancel(b); return json({ ok: true }); }
    const j = retry(b); return j ? json({ job: j }) : fail('실패하거나 취소된 작업만 다시 시도할 수 있습니다.');
  }
  if (a === 'logs' && M === 'GET') return json(listLogs(url.searchParams.get('project'), 300));

  // ---------- 설정 ----------
  if (a === 'settings' && M === 'GET') {
    const keys = getSetting<Record<string, string>>('apiKeys', {});
    return json({ apiKeys: Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, v ? '••••' + String(v).slice(-4) : ''])), ollamaModel: getSetting<string | null>('ollamaModel', null), allowModelDownload: getSetting('allowModelDownload', true) });
  }
  if (a === 'settings' && M === 'POST') {
    const r = await body<{ apiKeys?: Record<string, string>; ollamaModel?: string | null; allowModelDownload?: boolean }>();
    if (r.apiKeys) {
      const cur = getSetting<Record<string, string>>('apiKeys', {});
      for (const [k, v] of Object.entries(r.apiKeys)) { if (v === '') delete cur[k]; else if (!v.startsWith('••••')) cur[k] = v.trim(); }
      setSetting('apiKeys', cur);
    }
    if (r.ollamaModel !== undefined) setSetting('ollamaModel', r.ollamaModel || null);
    if (r.allowModelDownload !== undefined) setSetting('allowModelDownload', r.allowModelDownload);
    return json({ ok: true });
  }

  // ---------- 해외 영상 발굴 ----------
  if (a === 'discover' && M === 'GET') return json({ candidates: listCandidates(300), today: countCandidatesOn(today()), limit: DAILY_LIMIT, platforms: Object.fromEntries(Object.entries(PLATFORM_SUPPORT).map(([k, v]) => [k, { ...v, label: PLATFORM_LABEL[k as keyof typeof PLATFORM_LABEL] }])) });
  if (a === 'discover' && M === 'POST') {
    const r = await body<{ action: 'run' | 'register' | 'download' | 'reject' | 'use'; topic?: string; countries?: string[]; platforms?: string[]; url?: string; id?: string }>();
    if (r.action === 'run') return json({ job: submit('discover', null, { topic: r.topic ?? 'funny', countries: r.countries, platforms: r.platforms }) });
    if (r.action === 'register') {
      if (!r.url) return fail('링크를 입력하세요.');
      if (countCandidatesOn(today()) >= DAILY_LIMIT) return fail(`하루 최대 ${DAILY_LIMIT}개까지 등록합니다.`);
      try {
        const c0 = await registerLink(r.url, apiKeys());
        if (candidateExists(c0.platform, c0.externalId)) return fail('이미 등록된 영상입니다 (중복 제외).');
        return json(insertCandidate({ ...c0, discoveredOn: today() }));
      } catch (e) { return fail((e as Error).message); }
    }
    if (!r.id || !getCandidate(r.id)) return fail('후보가 없습니다.', 404);
    if (r.action === 'download') return json({ job: submit('download', null, { candidateId: r.id }) });
    if (r.action === 'reject') { setCandidateStatus(r.id, 'rejected'); return json({ ok: true }); }
    if (r.action === 'use') { setCandidateStatus(r.id, 'used'); return json({ ok: true }); }
  }

  // ---------- 백업 ----------
  if (a === 'backup' && M === 'GET' && !b) return json(listBackups().map((x) => ({ name: x.name, size: x.size })));
  if (a === 'backup' && b === 'file' && M === 'GET') { const f = listBackups().find((x) => x.name === url.searchParams.get('name')); return f ? serveFile(f.path, req, true) : fail('백업이 없습니다.', 404); }
  if (a === 'backup' && M === 'POST') { const r = await body<{ projectIds?: string[]; includeMedia?: boolean }>(); return json({ job: submit('backup', null, r) }); }

  return fail(`알 수 없는 요청: ${M} /api/${path.join('/')}`, 404);
}

async function entry(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  try { return await handle(req, path); }
  catch (e) { addLog('error', `API 오류 /${path.join('/')}: ${(e as Error).message}`); return fail((e as Error).message || '서버 오류', 500); }
}

export const GET = entry; export const POST = entry; export const PATCH = entry; export const DELETE = entry;
