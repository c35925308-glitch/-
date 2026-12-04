// ASTRA DRAMA STUDIO 8.0 — Electron 메인 프로세스
import { app, BrowserWindow, dialog, ipcMain, net, protocol, safeStorage, shell } from 'electron';
import { spawn } from 'node:child_process';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline as streamPipeline } from 'node:stream/promises';
import initSqlJs from 'sql.js';
import { ollamaInfo } from '../engine/ai';
import { probe } from '../engine/analyze';
import { mustRun, studioDataDir } from '../engine/exec';
import { DEFAULT_OPTIONS, normalizeOptions, RATIO_SIZE, type Ratio, type StudioOptions } from '../engine/options';
import { detectTools, type Tools } from '../engine/pipeline';
import { speak } from '../engine/voice';
import { StudioDb, type JobKind } from './db';
import { JobRunner, type JobPayload } from './jobs';
import { discover, oauthLogin, refreshIfNeeded, uploadVideo, type OAuthTokens } from './youtube';

const SMOKE = process.argv.includes('--smoke-test');
if (process.env.STUDIO_USERDATA) app.setPath('userData', process.env.STUDIO_USERDATA);
if (!SMOKE && !app.requestSingleInstanceLock()) app.quit();

protocol.registerSchemesAsPrivileged([{ scheme: 'studio-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: true } }]);

let win: BrowserWindow | null = null;
let db: StudioDb;
let runner: JobRunner;
let toolsCache: Tools | null = null;
const userData = () => app.getPath('userData');

function projectsRoot(): string {
  const custom = db?.getSetting<string>('projectsDir', '');
  return custom || join(app.getPath('documents'), 'ASTRA DRAMA STUDIO');
}

function appAssetsDir(): string {
  const cands = [join(process.resourcesPath ?? '', 'assets'), join(__dirname, '..', 'assets'), join(process.cwd(), 'assets')];
  return cands.find((d) => existsSync(join(d, 'haarcascade_frontalface_default.xml'))) ?? cands[1];
}

async function getTools(force = false): Promise<Tools> {
  if (toolsCache && !force) return toolsCache;
  const s = db.getSetting<{ whisper?: string; whisperModel?: string; ffmpegDir?: string }>('tools', {});
  const ffDir = s.ffmpegDir || (existsSync(join(studioDataDir(), 'tools', 'ffmpeg', 'bin')) ? join(studioDataDir(), 'tools', 'ffmpeg', 'bin') : undefined);
  toolsCache = await detectTools({ whisper: s.whisper || process.env.WHISPER_CLI_BIN, whisperModel: s.whisperModel || process.env.WHISPER_MODEL, ffmpegDir: ffDir });
  return toolsCache;
}

function send(ev: string, data?: unknown) { win?.webContents.send('studio:event', ev, data); }

function findCapCut(): string | null {
  const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
  const cands = [join(local, 'CapCut', 'Apps', 'CapCut.exe'), 'C:\\Program Files\\CapCut\\CapCut.exe', 'C:\\Program Files (x86)\\CapCut\\CapCut.exe',
    join(local, 'JianyingPro', 'Apps', 'JianyingPro.exe'), '/Applications/CapCut.app'];
  const custom = db.getSetting<string>('capcutPath', '');
  return [custom, ...cands].find((p) => p && existsSync(p)) ?? null;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1680, height: 1020, minWidth: 1280, minHeight: 800, backgroundColor: '#05070d', title: 'ASTRA DRAMA STUDIO 8.0',
    icon: join(appAssetsDir(), 'icon.png'), show: !SMOKE || !!process.env.STUDIO_SMOKE_SHOW,
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  win.setMenuBarVisibility(false);
  void win.loadFile(join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
}

/** 바탕화면 바로가기 (Windows, 설치본 첫 실행 때 한 번) */
function ensureDesktopShortcut() {
  if (process.platform !== 'win32' || !app.isPackaged || db.getSetting('shortcutDone', false)) return;
  try {
    const lnk = join(app.getPath('desktop'), 'ASTRA DRAMA STUDIO 8.0.lnk');
    if (!existsSync(lnk)) shell.writeShortcutLink(lnk, { target: process.execPath, cwd: dirname(process.execPath), description: 'ASTRA DRAMA STUDIO 8.0 드라마 쇼츠 자동 제작', icon: process.execPath, iconIndex: 0 });
    db.setSetting('shortcutDone', true);
  } catch { /* 권한 없음 */ }
}

const safeName = (s: string) => s.replace(/[^\w가-힣.-]+/g, '_').slice(0, 60) || 'project';

function createProjectFrom(file: string, opts: { name?: string; url?: string; options?: Partial<StudioOptions> } = {}): number {
  const name = opts.name || basename(file, extname(file));
  const options = normalizeOptions({ ...db.getSetting<Partial<StudioOptions>>('defaultOptions', DEFAULT_OPTIONS), ...opts.options, sourceUrl: opts.url });
  const id = db.createProject(name, file, '', options, opts.url);
  const dir = join(projectsRoot(), `${String(id).padStart(4, '0')}_${safeName(name)}`);
  mkdirSync(dir, { recursive: true });
  db.updateProject(id, { dir });
  writeFileSync(join(dir, 'project.json'), JSON.stringify({ id, name, source: file, url: opts.url ?? null, created: new Date().toISOString() }, null, 2));
  send('projects');
  return id;
}

/** 공식적으로 다운로드가 허용된 파일 주소만 (유튜브·SNS 페이지는 약관상 내려받지 않음) */
const BLOCKED_HOSTS = /(^|\.)(youtube\.com|youtu\.be|googlevideo\.com|tiktok\.com|instagram\.com|facebook\.com|netflix\.com|tving\.com|wavve\.com|coupangplay\.com|disneyplus\.com|naver\.com|kakao\.com)$/i;

async function downloadAllowed(url: string, rightsConfirmed: boolean, onProgress: (p: number) => void): Promise<string> {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new Error('http/https 주소만 가져올 수 있습니다');
  if (BLOCKED_HOSTS.test(u.hostname)) throw new Error('이 사이트의 영상은 이용 약관상 프로그램으로 내려받을 수 없습니다. 권리자에게 받은 원본 파일을 [영상 가져오기]로 넣어 주세요. (본인 채널 영상은 YouTube Studio에서 내려받을 수 있습니다)');
  if (!rightsConfirmed) throw new Error('사용 권리를 보유했거나 다운로드가 공식 허용된 영상인지 확인해 주세요 (확인란 체크).');
  const dir = join(projectsRoot(), '_downloads');
  mkdirSync(dir, { recursive: true });
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok || !r.body) throw new Error('내려받기 실패: HTTP ' + r.status);
  const type = r.headers.get('content-type') ?? '';
  if (/text\/html/.test(type)) throw new Error('영상 파일 주소가 아니라 웹페이지 주소입니다. 영상 파일(.mp4 등)을 직접 가리키는 주소를 넣어 주세요.');
  const total = Number(r.headers.get('content-length') ?? 0);
  const name = safeName(basename(u.pathname, extname(u.pathname)) || 'download') + (extname(u.pathname) || '.mp4');
  const out = join(dir, `${Date.now()}_${name}`);
  let got = 0;
  const body = Readable.fromWeb(r.body as never);
  body.on('data', (d: Buffer) => { got += d.length; if (total) onProgress(got / total); });
  await streamPipeline(body, createWriteStream(out));
  const t = await getTools();
  await probe(t.ffprobe, out).catch((e) => { rmSync(out, { force: true }); throw new Error('내려받은 파일이 영상이 아닙니다: ' + (e as Error).message); });
  return out;
}

async function downloadFile(url: string, out: string, label: string): Promise<void> {
  mkdirSync(dirname(out), { recursive: true });
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok || !r.body) throw new Error(`${label} 내려받기 실패: HTTP ${r.status}`);
  const total = Number(r.headers.get('content-length') ?? 0);
  let got = 0, last = 0;
  const body = Readable.fromWeb(r.body as never);
  body.on('data', (d: Buffer) => { got += d.length; if (total && Date.now() - last > 300) { last = Date.now(); send('install', { label, progress: got / total }); } });
  await streamPipeline(body, createWriteStream(out + '.part'));
  copyFileSync(out + '.part', out);
  rmSync(out + '.part', { force: true });
}

function runPs(script: string): Promise<void> {
  return new Promise((res, rej) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (c) => (c === 0 ? res() : rej(new Error(err.slice(-500) || 'PowerShell 실패'))));
    p.on('error', rej);
  });
}

/** 무료 도구 설치 (Windows): FFmpeg(winget 또는 직접), whisper.cpp 실행 파일, whisper 한국어 모델 */
async function installTool(kind: 'ffmpeg' | 'whisper' | 'model'): Promise<string> {
  const base = join(studioDataDir(), 'tools');
  if (process.platform !== 'win32') {
    return kind === 'ffmpeg' ? 'Linux: sudo apt install ffmpeg 를 실행하세요.' : kind === 'whisper' ? 'whisper.cpp를 빌드한 뒤 설정에서 whisper-cli 경로를 지정하세요.' : await (async () => {
      await downloadFile('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin', join(studioDataDir(), 'models', 'ggml-small.bin'), 'whisper 모델');
      toolsCache = null;
      return '모델 설치 완료: ' + join(studioDataDir(), 'models', 'ggml-small.bin');
    })();
  }
  if (kind === 'ffmpeg') {
    const zip = join(base, 'ffmpeg.zip');
    await downloadFile('https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip', zip, 'FFmpeg');
    await runPs(`Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${join(base, 'ffmpeg_x').replace(/'/g, "''")}' -Force; $d = Get-ChildItem '${join(base, 'ffmpeg_x').replace(/'/g, "''")}' -Directory | Select-Object -First 1; if (Test-Path '${join(base, 'ffmpeg').replace(/'/g, "''")}') { Remove-Item -Recurse -Force '${join(base, 'ffmpeg').replace(/'/g, "''")}' }; Move-Item $d.FullName '${join(base, 'ffmpeg').replace(/'/g, "''")}'`);
    rmSync(zip, { force: true });
    db.setSetting('tools', { ...db.getSetting('tools', {}), ffmpegDir: join(base, 'ffmpeg', 'bin') });
  } else if (kind === 'whisper') {
    const zip = join(base, 'whisper.zip');
    await downloadFile('https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.2/whisper-bin-x64.zip', zip, 'whisper.cpp');
    await runPs(`Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${join(base, 'whisper').replace(/'/g, "''")}' -Force`);
    rmSync(zip, { force: true });
  } else {
    await downloadFile('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin', join(studioDataDir(), 'models', 'ggml-small.bin'), 'whisper 모델');
  }
  toolsCache = null;
  return `${kind} 설치 완료`;
}

function encryptJson(v: unknown): string {
  const s = JSON.stringify(v);
  return safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(s).toString('base64') : 'raw:' + s;
}
function decryptJson<T>(s: string | null): T | null {
  if (!s) return null;
  try { return JSON.parse(s.startsWith('enc:') ? safeStorage.decryptString(Buffer.from(s.slice(4), 'base64')) : s.slice(4)) as T; } catch { return null; }
}

function projectView(id: number) {
  const p = db.getProject(id);
  if (!p) return null;
  const parse = (s: string | null) => (s ? JSON.parse(s) : null);
  return { ...p, options: normalizeOptions(JSON.parse(p.options_json)), analysis: parse(p.analysis_summary), outputs: parse(p.outputs_json), pack: parse(p.pack_json) };
}

function registerIpc() {
  const h = <A extends unknown[], R>(ch: string, fn: (...a: A) => R | Promise<R>) => ipcMain.handle(ch, async (_e, ...a) => {
    try { return { ok: true, data: await fn(...(a as A)) }; } catch (e) { return { ok: false, error: (e as Error).message }; }
  });

  h('tools:status', async (force?: boolean) => {
    const opts = normalizeOptions(db.getSetting('defaultOptions', DEFAULT_OPTIONS));
    let tools: Tools | null = null; let err = '';
    try { tools = await getTools(!!force); } catch (e) { err = (e as Error).message; }
    const ai = await ollamaInfo(opts.ai.url, opts.ai.model, opts.ai.visionModel);
    return { tools, error: err, ollama: ai, capcut: findCapCut(), platform: process.platform, dataDir: studioDataDir(), projectsDir: projectsRoot(), version: app.getVersion() };
  });
  h('tools:install', (kind: 'ffmpeg' | 'whisper' | 'model') => installTool(kind));
  h('tools:setPaths', (s: { whisper?: string; whisperModel?: string; ffmpegDir?: string; capcut?: string; projectsDir?: string }) => {
    db.setSetting('tools', { ...db.getSetting('tools', {}), ...Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'capcut' && k !== 'projectsDir')) });
    if (s.capcut !== undefined) db.setSetting('capcutPath', s.capcut);
    if (s.projectsDir !== undefined) db.setSetting('projectsDir', s.projectsDir);
    toolsCache = null;
    return true;
  });
  h('dialog:pick', async (kind: 'video' | 'file' | 'folder' | 'srt' | 'audio') => {
    const filters = kind === 'video' ? [{ name: '영상', extensions: ['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'ts', 'wmv'] }]
      : kind === 'srt' ? [{ name: '자막', extensions: ['srt'] }] : kind === 'audio' ? [{ name: '음원', extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'] }] : [];
    const r = await dialog.showOpenDialog(win!, { properties: kind === 'folder' ? ['openDirectory', 'createDirectory'] : kind === 'video' ? ['openFile', 'multiSelections'] : ['openFile'], filters });
    return r.canceled ? [] : r.filePaths;
  });

  // ── 프로젝트
  h('project:import', async (files: string[], o: { rights?: StudioOptions['rights']; url?: string } = {}) => {
    const t = await getTools();
    const ids: number[] = [];
    for (const f of files) {
      await probe(t.ffprobe, f); // 영상이 맞는지 확인
      ids.push(createProjectFrom(f, { url: o.url, options: { rights: o.rights ?? 'unknown' } }));
    }
    return ids;
  });
  h('project:importUrl', async (url: string, rightsConfirmed: boolean, rights: StudioOptions['rights']) => {
    const f = await downloadAllowed(url, rightsConfirmed, (p) => send('install', { label: '영상 내려받기', progress: p }));
    return createProjectFrom(f, { url, options: { rights } });
  });
  h('project:list', (trash?: boolean) => db.listProjects(!!trash).map((p) => ({ id: p.id, name: p.name, status: p.status, source: p.source_path, updated: p.updated_at, deleted: p.deleted_at, hasOutput: !!p.outputs_json, error: p.error })));
  h('project:get', (id: number) => projectView(id));
  h('project:saveOptions', (id: number, o: Partial<StudioOptions>) => { db.updateProject(id, { options_json: JSON.stringify(normalizeOptions(o)) }); return projectView(id); });
  h('project:savePack', (id: number, pack: unknown) => { db.updateProject(id, { pack_json: JSON.stringify(pack) }); return true; });
  h('project:rename', (id: number, name: string) => { db.updateProject(id, { name }); send('projects'); return true; });
  h('project:trash', (ids: number[]) => { for (const id of ids) for (const j of db.listJobs(500)) if (j.project_id === id && ['running', 'paused', 'queued'].includes(j.status)) runner.cancel(j.id); db.trashProjects(ids); send('projects'); return true; });
  h('project:restore', (ids: number[]) => { db.restoreProjects(ids); send('projects'); return true; });
  h('project:purge', (ids: number[], removeFiles: boolean) => {
    for (const id of ids) { const p = db.getProject(id); if (p && removeFiles && p.dir && existsSync(p.dir) && p.dir.startsWith(projectsRoot())) rmSync(p.dir, { recursive: true, force: true }); }
    db.purgeProjects(ids); send('projects'); return true;
  });
  h('project:frame', async (id: number, t: number) => {
    const p = db.getProject(id);
    if (!p) throw new Error('프로젝트 없음');
    const tools = await getTools();
    const out = join(tmpdir(), `studio_frame_${id}.jpg`);
    await mustRun('미리보기 장면', tools.ffmpeg, ['-y', '-v', 'error', '-ss', String(Math.max(0, t)), '-i', p.source_path, '-frames:v', '1', '-vf', 'scale=960:-2', '-q:v', '4', out]);
    return 'data:image/jpeg;base64,' + readFileSync(out).toString('base64');
  });

  // ── 작업
  h('job:enqueue', (projectId: number, kind: JobKind, label: string, payload: JobPayload) => runner.enqueue(projectId, kind, label, payload));
  h('job:list', () => db.listJobs(100).map((j) => ({ ...j, log: j.log.split('\n').slice(-60).join('\n'), project: db.getProject(j.project_id)?.name ?? '(삭제됨)' })));
  h('job:pause', (id: number) => runner.pause(id));
  h('job:resume', (id: number) => runner.resume(id));
  h('job:cancel', (id: number) => runner.cancel(id));
  h('job:retry', (id: number) => runner.retry(id));
  h('job:log', (id: number) => db.getJob(id)?.log ?? '');

  // ── 미리 듣기
  h('voice:preview', async (style: StudioOptions['narration']['style'], speed: number, text: string) => {
    const tools = await getTools();
    const out = join(tmpdir(), `studio_voice_${Date.now()}.wav`);
    await speak({ ffmpeg: tools.ffmpeg, text: text || '그리고 마침내, 모든 것이 바뀌는 순간이 찾아옵니다.', style, speed, out, work: tmpdir() });
    return out;
  });

  // ── 파일
  h('file:saveAs', async (src: string, defName?: string) => {
    if (!existsSync(src)) throw new Error('파일이 아직 없습니다: ' + basename(src));
    const r = await dialog.showSaveDialog(win!, { defaultPath: join(app.getPath('downloads'), defName ?? basename(src)) });
    if (r.canceled || !r.filePath) return null;
    copyFileSync(src, r.filePath);
    return r.filePath;
  });
  h('shell:open', (p: string) => shell.openPath(p));
  h('shell:show', (p: string) => { shell.showItemInFolder(p); return true; });
  h('shell:url', (u: string) => { if (/^https:\/\//.test(u)) void shell.openExternal(u); return true; });

  // ── CapCut
  h('capcut:launch', async (projectId?: number) => {
    const exe = findCapCut();
    const p = projectId ? db.getProject(projectId) : undefined;
    const out = p?.outputs_json ? (JSON.parse(p.outputs_json) as { outDir: string }).outDir : null;
    if (out) shell.showItemInFolder(join(out, 'capcut_edit_guide.txt'));
    if (!exe) throw new Error('CapCut이 설치되어 있지 않거나 위치를 찾지 못했습니다. 설정에서 CapCut.exe 위치를 지정하세요. (가져오기 파일 폴더는 열어 두었습니다)');
    if (exe.endsWith('.app')) spawn('open', ['-a', exe], { detached: true }); else spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
    return { exe, out };
  });

  // ── 인기 드라마 발굴
  h('discover:run', async () => {
    const key = decryptJson<string>(db.getSetting<string | null>('ytApiKey', null)) ?? '';
    return discover(fetch, key, db);
  });
  h('discover:list', () => db.listDiscoveries(200));
  h('discover:setRights', (id: string, status: string) => { db.setRights(id, status); return true; });

  // ── 설정
  h('settings:get', () => ({ ...db.allSettings(), ytApiKey: undefined, ytTokens: undefined, ytClientSecret: undefined,
    hasApiKey: !!decryptJson(db.getSetting<string | null>('ytApiKey', null)), hasOauth: !!decryptJson(db.getSetting<string | null>('ytTokens', null)),
    defaultOptions: normalizeOptions(db.getSetting('defaultOptions', DEFAULT_OPTIONS)) }));
  h('settings:set', (k: string, v: unknown) => {
    if (k === 'ytApiKey' || k === 'ytClientSecret') db.setSetting(k, encryptJson(v)); else db.setSetting(k, k === 'defaultOptions' ? normalizeOptions(v as Partial<StudioOptions>) : v);
    return true;
  });
  h('settings:backup', async () => {
    const r = await dialog.showOpenDialog(win!, { title: '백업을 저장할 폴더', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : db.backup(r.filePaths[0]);
  });
  h('settings:restore', async () => {
    const r = await dialog.showOpenDialog(win!, { filters: [{ name: '백업', extensions: ['json'] }], properties: ['openFile'] });
    return r.canceled ? 0 : db.restoreSettings(r.filePaths[0]);
  });

  // ── 유튜브 업로드 (선택)
  h('youtube:login', async () => {
    const id = db.getSetting<string>('ytClientId', '');
    const secret = decryptJson<string>(db.getSetting<string | null>('ytClientSecret', null)) ?? '';
    const t = await oauthLogin(id, secret, (u) => void shell.openExternal(u));
    db.setSetting('ytTokens', encryptJson(t));
    return true;
  });
  h('youtube:upload', async (projectId: number, ratio: Ratio, meta: { title: string; description: string; tags: string[]; privacy?: 'private' | 'unlisted' | 'public' }) => {
    const p = db.getProject(projectId);
    if (!p?.outputs_json) throw new Error('먼저 영상을 제작하세요');
    const file = join((JSON.parse(p.outputs_json) as { outDir: string }).outDir, RATIO_SIZE[ratio].file);
    if (!existsSync(file)) throw new Error('업로드할 영상이 없습니다: ' + basename(file));
    const id = db.getSetting<string>('ytClientId', '');
    const secret = decryptJson<string>(db.getSetting<string | null>('ytClientSecret', null)) ?? '';
    let tok = decryptJson<OAuthTokens>(db.getSetting<string | null>('ytTokens', null));
    if (!tok) throw new Error('먼저 [유튜브 로그인]을 하세요');
    tok = await refreshIfNeeded(tok, id, secret);
    db.setSetting('ytTokens', encryptJson(tok));
    return uploadVideo(tok.access_token, file, { ...meta, privacy: meta.privacy ?? 'private' }, fetch, (pr) => send('install', { label: '유튜브 업로드', progress: pr }));
  });
}

async function smokeTest() {
  // 화면의 [전체 자동 제작] 버튼과 같은 경로로 실제 영상을 만들고 FFprobe로 확인한다
  const out = process.env.STUDIO_SMOKE_OUT ?? join(process.cwd(), 'smoke.json');
  const res: Record<string, unknown> = { started: new Date().toISOString() };
  try {
    await new Promise<void>((r) => win!.webContents.once('did-finish-load', () => r()));
    const video = process.env.STUDIO_SMOKE_VIDEO;
    res.uiTitle = await win!.webContents.executeJavaScript('document.title');
    res.buttons = await win!.webContents.executeJavaScript('[...document.querySelectorAll("button")].map(b=>b.textContent.trim()).filter(Boolean)');
    if (video) {
      // 화면 버튼 클릭: 영상 가져오기는 파일 대화상자 대신 경로 전달, 그다음 [전체 자동 제작] 버튼을 실제로 누른다
      const ids = await win!.webContents.executeJavaScript(`window.studio.call('project:import', [${JSON.stringify(video)}], { rights: 'own' })`);
      res.import = ids;
      const pid = (ids as { data: number[] }).data[0];
      await win!.webContents.executeJavaScript(`window.__studioSelect && window.__studioSelect(${pid})`);
      await new Promise((r) => setTimeout(r, 1500));
      const dur = Number(process.env.STUDIO_SMOKE_DURATION ?? 30);
      await win!.webContents.executeJavaScript(`window.__studioSetDuration && window.__studioSetDuration(${dur})`);
      await new Promise((r) => setTimeout(r, 500));
      res.clicked = await win!.webContents.executeJavaScript(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('전체 자동 제작'));if(!b)return false;b.click();return true;})()`);
      const t0 = Date.now();
      for (;;) {
        await new Promise((r) => setTimeout(r, 3000));
        const jobs = db.listJobs(5).filter((j) => j.project_id === pid);
        if (jobs.length && jobs.every((j) => ['done', 'failed', 'cancelled'].includes(j.status))) { res.jobs = jobs.map((j) => ({ status: j.status, error: j.error, step: j.step })); break; }
        if (Date.now() - t0 > 40 * 60000) { res.jobs = 'timeout'; break; }
      }
      const pv = projectView(pid);
      res.outputs = pv?.outputs;
      const tools = await getTools();
      const checks: Record<string, unknown> = {};
      for (const f of ['shorts_9x16.mp4', 'youtube_16x9.mp4']) {
        const file = pv?.outputs ? join(pv.outputs.outDir, f) : '';
        if (file && existsSync(file)) {
          const r = await mustRun('ffprobe', tools.ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,width,height,r_frame_rate', '-of', 'json', file]);
          checks[f] = { size: statSync(file).size, probe: JSON.parse(r.stdout) };
        } else checks[f] = 'missing';
      }
      res.ffprobe = checks;
      await new Promise((r) => setTimeout(r, 1500));
    }
    const img = await win!.webContents.capturePage();
    writeFileSync(out.replace(/\.json$/, '.png'), img.toPNG());
    res.ok = true;
  } catch (e) { res.ok = false; res.error = (e as Error).stack; }
  writeFileSync(out, JSON.stringify(res, null, 2));
  app.exit(0);
}

app.whenReady().then(async () => {
  protocol.handle('studio-media', (req) => {
    const p = decodeURIComponent(new URL(req.url).pathname.replace(/^\/+/, ''));
    const file = process.platform === 'win32' ? p : '/' + p;
    return net.fetch(pathToFileURL(file).toString(), { headers: req.headers });
  });
  const SQL = await initSqlJs({ locateFile: (f: string) => require.resolve('sql.js/dist/' + f) });
  db = new StudioDb(join(userData(), 'studio.sqlite'));
  await db.open(SQL);
  runner = new JobRunner(db, () => getTools(), send);
  registerIpc();
  const n = runner.recover(db.getSetting('autoResume', true));
  createWindow();
  ensureDesktopShortcut();
  if (n) win!.webContents.once('did-finish-load', () => send('notice', `프로그램이 종료되어 멈췄던 작업 ${n}개를 복구해 다시 시작합니다.`));
  if (SMOKE) void smokeTest();
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => { db?.saveNow(); app.quit(); });
