// ASTRA DRAMA STUDIO – Electron 메인 프로세스
// 드라마 영상 제작 전용 독립 프로그램. 데이터는 %APPDATA%\ASTRA DRAMA STUDIO 에만 저장한다 (다른 프로그램 데이터 변경 없음).
import { app, BrowserWindow, clipboard, dialog, ipcMain, protocol, shell } from 'electron';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import { extname, join } from 'node:path';
import { StudioDB } from './db';
import { JobQueue } from './jobs';
import { checkMedia, collectVideos, makeProxy, needsProxy, thumbnail } from './media';
import { addToolsToPath, toolStatus } from './tools';
import { findOnPath } from '../shorts/exec';
import { loadEdit, type EditInput } from './edit';
import { ITEMS, installItem } from './installer';
import { findWhisper } from '../shorts/exec';
import { jobDetails, setThumbnail, exportCapcut, cleanCache } from './results';
import { synthesizeNarration } from '../shorts/voice';
import { voiceChoice } from '../shorts/pipeline';
import { jobArgs } from './types';
import { mkdtempSync, mkdirSync as mkdirP } from 'node:fs';
import { VIDEO_EXTS, type ImportResult, type Rights, type StudioSettings } from './types';

app.setName('ASTRA DRAMA STUDIO');
app.setPath('userData', join(app.getPath('appData'), 'ASTRA DRAMA STUDIO'));
if (!app.requestSingleInstanceLock()) app.quit();

protocol.registerSchemesAsPrivileged([{ scheme: 'astra-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: false } }]);

const DATA = app.getPath('userData');
const TOOLS = join(DATA, 'tools');
const CACHE = join(DATA, 'cache');
let win: BrowserWindow | null = null;
let db: StudioDB;
let queue: JobQueue;
/** 화면에서 재생을 허락한 파일 (등록된 원본, 결과물, 미리보기 사본만) */
const allowed = new Set<string>();
const key = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);

const MIME: Record<string, string> = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.jpg': 'image/jpeg', '.png': 'image/png', '.wav': 'audio/wav' };

/** 로컬 영상 재생 (Range 요청 지원, 읽기 전용) */
function serveFile(req: Request): Response {
  const p = decodeURIComponent(new URL(req.url).searchParams.get('p') ?? '');
  if (!allowed.has(key(p)) || !existsSync(p)) return new Response('허용되지 않은 파일', { status: 403 });
  const size = statSync(p).size;
  const type = MIME[extname(p).toLowerCase()] ?? 'application/octet-stream';
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') ?? '');
  if (m) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
    if (start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    const body = Readable.toWeb(createReadStream(p, { start, end })) as unknown as ReadableStream;
    return new Response(body, { status: 206, headers: { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' } });
  }
  return new Response(Readable.toWeb(createReadStream(p)) as unknown as ReadableStream, { headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
}
const mediaUrl = (p: string) => { allowed.add(key(p)); return 'astra-media://file/?p=' + encodeURIComponent(p); };

function send(channel: string, payload: unknown) { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); }

function tool(name: 'ffmpeg' | 'ffprobe'): string {
  const p = findOnPath(name);
  if (!p) throw new Error('FFmpeg/FFprobe가 설치되어 있지 않습니다. 상단 "도구 상태"를 확인하세요.');
  return p;
}

const checking = new Set<number>();
async function runCheck(id: number, mode: 'quick' | 'full') {
  const v = db.video(id);
  if (!v || checking.has(id)) return;
  checking.add(id);
  try {
    if (!existsSync(v.path)) { db.setMedia(id, { status: 'broken', detail: '원본 파일을 찾을 수 없습니다', info: null }); return; }
    const c = await checkMedia(tool('ffmpeg'), tool('ffprobe'), v.path, mode);
    db.setMedia(id, c);
    if (c.info) {
      const t = await thumbnail(tool('ffmpeg'), v.path, c.info.duration, CACHE).catch(() => null);
      if (t) send('video:thumb', { id, url: mediaUrl(t) });
    }
  } catch (e) {
    db.setMedia(id, { status: 'pending', detail: '검사하지 못함: ' + String((e as Error).message ?? e), info: null });
  } finally {
    checking.delete(id);
    send('video:updated', db.video(id));
  }
}

async function importPaths(paths: string[]): Promise<ImportResult> {
  const { files, skipped } = collectVideos(paths);
  const added = [];
  for (const f of files) {
    try {
      const st = statSync(f);
      added.push(db.upsertVideo({ path: f, name: f.split(/[\\/]/).pop()!, size: st.size, mtime: Math.round(st.mtimeMs) }));
    } catch (e) { skipped.push({ path: f, reason: String((e as Error).message) }); }
  }
  db.flush();
  // 검사는 뒤에서 하나씩 (화면은 바로 목록을 보여줌)
  void (async () => { for (const v of added) if (v.check_status === 'pending') await runCheck(v.id, 'quick'); })();
  return { added, skipped };
}

function registerIpc() {
  const h = <A extends unknown[], R>(ch: string, fn: (...a: A) => R | Promise<R>) => ipcMain.handle(ch, (_e, ...a) => fn(...(a as A)));
  h('tools:status', () => toolStatus(db.settings(), TOOLS));
  h('tools:open-dir', async () => { const { mkdirSync } = await import('node:fs'); mkdirSync(TOOLS, { recursive: true }); await shell.openPath(TOOLS); return TOOLS; });
  h('videos:list', () => db.videos());
  h('videos:pick-files', async () => {
    const r = await dialog.showOpenDialog(win!, { title: '원본 영상 선택', properties: ['openFile', 'multiSelections'], filters: [{ name: '영상', extensions: VIDEO_EXTS.map((e) => e.slice(1)) }] });
    return r.canceled ? { added: [], skipped: [] } : importPaths(r.filePaths);
  });
  h('videos:pick-folder', async () => {
    const r = await dialog.showOpenDialog(win!, { title: '영상 폴더 선택 (하위 폴더 포함)', properties: ['openDirectory'] });
    return r.canceled ? { added: [], skipped: [] } : importPaths(r.filePaths);
  });
  h('videos:import', (paths: string[]) => importPaths(Array.isArray(paths) ? paths.map(String) : []));
  h('videos:check', (id: number, mode: 'quick' | 'full') => { void runCheck(id, mode === 'full' ? 'full' : 'quick'); return true; });
  h('videos:set-rights', (id: number, rights: Rights, credit: string) => {
    if (!['unknown', 'own', 'licensed'].includes(rights)) throw new Error('잘못된 권한 값');
    db.setRights(id, rights, String(credit ?? '').slice(0, 300));
    return db.video(id);
  });
  h('videos:remove', (id: number) => { db.removeVideo(id); return true; });
  h('videos:preview', async (id: number) => {
    const v = db.video(id);
    if (!v) throw new Error('영상 없음');
    if (needsProxy({ videoCodec: v.video_codec }, v.path)) return { url: mediaUrl(await makeProxy(tool('ffmpeg'), v.path, CACHE)), proxy: true };
    return { url: mediaUrl(v.path), proxy: false };
  });
  h('videos:preview-proxy', async (id: number) => { const v = db.video(id); if (!v) throw new Error('영상 없음'); return { url: mediaUrl(await makeProxy(tool('ffmpeg'), v.path, CACHE)), proxy: true }; });
  h('videos:thumb', async (id: number) => { const v = db.video(id); if (!v?.duration) return null; const t = await thumbnail(tool('ffmpeg'), v.path, v.duration, CACHE).catch(() => null); return t ? mediaUrl(t) : null; });
  h('videos:reveal', (id: number) => { const v = db.video(id); if (v) shell.showItemInFolder(v.path); });

  h('jobs:list', () => db.jobs());
  h('jobs:start', (ids: number[], o?: { count?: number; duration?: number }) => {
    const started = [], errors: string[] = [];
    const count = Number(o?.count ?? 1), duration = Number(o?.duration ?? db.settings().duration);
    for (const id of ids) { try { started.push(...queue.enqueueSeries(id, count, duration)); } catch (e) { errors.push(String((e as Error).message)); } }
    return { started, errors };
  });
  h('jobs:cancel', (id: number) => { queue.cancel(id); return true; });
  h('jobs:logs', (id: number) => db.logs(id));
  h('jobs:open', (id: number) => { const j = db.job(id); if (j && existsSync(j.out_dir)) void shell.openPath(j.out_dir); });
  h('jobs:result', (id: number) => {
    const j = db.job(id);
    if (!j) return null;
    const f = (n: string) => (existsSync(join(j.out_dir, n)) ? mediaUrl(join(j.out_dir, n)) : null);
    return { shorts: f('shorts_9x16.mp4'), youtube: f('youtube_16x9.mp4'), thumbnail: f('thumbnail.jpg') };
  });

  h('edit:load', (id: number) => {
    const j = db.job(id);
    if (!j || j.status !== 'done') throw new Error('완료된 결과만 편집할 수 있습니다.');
    const v = db.video(j.video_id);
    if (!v || !existsSync(v.path)) throw new Error('원본 영상을 찾을 수 없습니다.');
    const opts = JSON.parse(j.options) as { settings?: { duration?: number }; duration?: number; edit?: { args?: { duration?: string } } };
    const data = loadEdit(j.out_dir, Number(opts.edit?.args?.duration ?? opts.duration ?? opts.settings?.duration ?? 60));
    return { ...data, sourceUrl: mediaUrl(v.path), sourceDuration: v.duration, videoName: v.name, proxy: needsProxy({ videoCodec: v.video_codec }, v.path) };
  });
  h('edit:source-proxy', async (id: number) => { const j = db.job(id); const v = j && db.video(j.video_id); if (!v) throw new Error('영상 없음'); return mediaUrl(await makeProxy(tool('ffmpeg'), v.path, CACHE)); });
  h('edit:tts-preview', async (text: string) => {
    const t = String(text ?? '').trim().slice(0, 200);
    if (!t) throw new Error('문장을 입력하세요.');
    const work = mkdtempSync(join(CACHE, 'tts-'));
    const r = await synthesizeNarration({ ffmpeg: tool('ffmpeg'), ffprobe: tool('ffprobe'), work, lines: { climax: t }, voice: voiceChoice(jobArgs(db.settings(), { rights: 'own', credit: '' }, '', TOOLS)), log: () => {} });
    const f = r.narration.climax?.file;
    if (!f) throw new Error('내레이션 음성을 만들지 못했습니다.');
    return { url: mediaUrl(f), duration: r.narration.climax!.duration, engine: r.engine };
  });
  h('edit:rerender', (id: number, input: EditInput) => queue.enqueueEdit(id, input));
  // ── AI 도구 설치 도우미 ──
  const installing = new Map<string, AbortController>();
  h('install:items', () => {
    const wh = findWhisper([TOOLS]);
    return ITEMS.map((it) => ({
      ...it,
      supported: !it.platforms || it.platforms.includes(process.platform),
      installed: it.id === 'whisper-bin' ? !!wh.bin : it.url && it.id.startsWith('whisper-') ? existsSync(join(TOOLS, it.url.split('/').pop()!)) : false,
      running: installing.has(it.id),
    }));
  });
  h('install:run', async (id: string) => {
    if (installing.has(id)) throw new Error('이미 내려받는 중입니다.');
    const ac = new AbortController();
    installing.set(id, ac);
    try {
      const s = db.settings();
      return await installItem(id, { toolsDir: TOOLS, ollamaUrl: s.ollamaUrl, ollamaModel: s.ollamaModel, signal: ac.signal, onProgress: (p) => send('install:progress', p) });
    } finally { installing.delete(id); }
  });
  h('install:cancel', (id: string) => { installing.get(id)?.abort(); return true; });
  h('install:ollama-site', () => shell.openExternal('https://ollama.com/download'));

  // ── 결과 화면 ──
  h('jobs:details', (id: number) => { const j = db.job(id); if (!j) throw new Error('작업 없음'); const d = jobDetails(j.out_dir); return { ...d, thumbs: d.thumbs.map((t) => (t ? mediaUrl(t) : null)) }; });
  h('jobs:set-thumbnail', (id: number, k: number) => { const j = db.job(id); if (!j) throw new Error('작업 없음'); return mediaUrl(setThumbnail(j.out_dir, k)) + '&t=' + Date.now(); });
  h('jobs:capcut', async (id: number) => { const j = db.job(id); if (!j) throw new Error('작업 없음'); const dir = exportCapcut(j.out_dir); await shell.openPath(dir); return dir; });
  h('clip:write', (text: string) => { clipboard.writeText(String(text ?? '')); return true; });
  h('cache:clean', () => cleanCache(CACHE, queue.outputRoot(), db.jobs().filter((j) => j.status === 'running' || j.status === 'queued').map((j) => j.out_dir)));

  h('settings:get', () => ({ ...db.settings(), outputRoot: queue.outputRoot() }));
  h('settings:save', (s: Partial<StudioSettings>) => db.saveSettings(s));
  h('settings:pick', async (kind: 'dir' | 'file') => {
    const r = await dialog.showOpenDialog(win!, { properties: [kind === 'dir' ? 'openDirectory' : 'openFile', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  h('app:info', () => ({ version: app.getVersion(), dataDir: DATA, toolsDir: TOOLS }));
}

app.whenReady().then(async () => {
  addToolsToPath(TOOLS);
  mkdirP(CACHE, { recursive: true });
  protocol.handle('astra-media', serveFile);
  const wasm = [join(__dirname, 'sql-wasm.wasm'), join(process.resourcesPath ?? '', 'sql-wasm.wasm')].find(existsSync) ?? null;
  db = await StudioDB.open(join(DATA, 'studio.sqlite'), wasm);
  queue = new JobQueue(db, {
    toolsDir: TOOLS,
    defaultOutputRoot: join(app.getPath('documents'), 'ASTRA DRAMA STUDIO'),
    notify: (job, log) => send('job:update', { job, log }),
  });
  registerIpc();
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 1000, minHeight: 680, title: 'ASTRA DRAMA STUDIO', backgroundColor: '#0d1117',
    icon: join(__dirname, 'icon.png'),
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu();
  // 영상을 창에 떨어뜨렸을 때 페이지가 바뀌지 않게
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  await win.loadFile(join(__dirname, 'index.html'));
  if (process.env.STUDIO_SMOKE) setTimeout(() => app.quit(), Number(process.env.STUDIO_SMOKE) || 3000);
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', (e) => {
  if (queue?.running() !== null && queue?.running() !== undefined && !process.env.STUDIO_SMOKE) {
    const r = dialog.showMessageBoxSync(win!, { type: 'warning', buttons: ['계속 제작', '중단하고 종료'], defaultId: 0, message: '영상을 제작하는 중입니다. 종료하면 제작이 중단됩니다.' });
    if (r === 0) { e.preventDefault(); return; }
    queue.cancel(queue.running()!);
  }
  db?.flush();
});
