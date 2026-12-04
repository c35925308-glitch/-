// 웹 화면 서버 (내 PC 안에서만: 127.0.0.1, 접속 토큰 필요)
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { pipeline as streamPipeline } from 'node:stream/promises';
import { ProjectStore, type Project } from './project';
import { makeShorts } from './pipeline';
import { checkTools, resolveTools, type ShortsTools } from './tools';
import { exportForCapcut } from './capcut';
import { Discovery } from './discover';
import { DEFAULT_SETTINGS, type ShortsSettings } from './types';

export interface ShortsServerOptions { port?: number; dataDir?: string; tools?: ShortsTools; token?: string; uiFile?: string }
export interface ShortsServer { url: string; token: string; port: number; close(): Promise<void>; store: ProjectStore }

const MAX_UPLOAD = 4 * 1024 ** 3;
const MIME: Record<string, string> = { '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.png': 'image/png', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.srt': 'text/plain; charset=utf-8', '.ass': 'text/plain; charset=utf-8' };

export function defaultDataDir(): string {
  return process.env.SHORTS_DATA ?? (process.platform === 'win32' ? join(process.env.APPDATA ?? homedir(), 'ASTRA GLOBAL SHORTS AI') : join(homedir(), '.astra-shorts'));
}

/** 설정 값 검사: 허용 범위 밖은 무시 */
export function sanitizeSettings(input: unknown, base: ShortsSettings = DEFAULT_SETTINGS): ShortsSettings {
  const s = { ...base };
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if (o.length === 'auto') s.length = 'auto'; else if (Number.isFinite(Number(o.length)) && o.length !== undefined && o.length !== null) s.length = Math.max(15, Math.min(90, Math.round(Number(o.length))));
  if (o.speed === 'auto') s.speed = 'auto'; else if (o.speed !== undefined && Number.isFinite(Number(o.speed))) s.speed = Math.max(1, Math.min(1.2, Number(o.speed)));
  if (o.bubbleOpacity !== undefined && Number.isFinite(Number(o.bubbleOpacity))) s.bubbleOpacity = Math.max(0, Math.min(0.8, Number(o.bubbleOpacity)));
  for (const k of ['bubbles', 'translate', 'hookTitleOverlay'] as const) if (typeof o[k] === 'boolean') s[k] = o[k] as boolean;
  // 고정 값: 9:16, 1080×1920, 30fps, 내레이션 없음
  s.width = 1080; s.height = 1920; s.fps = 30; s.narration = false;
  return s;
}

export async function startShortsServer(opts: ShortsServerOptions = {}): Promise<ShortsServer> {
  const dataDir = opts.dataDir ?? defaultDataDir();
  mkdirSync(dataDir, { recursive: true });
  const store = new ProjectStore(join(dataDir, 'projects'));
  const discovery = new Discovery(join(dataDir, 'channels.json'));
  const tools = opts.tools ?? resolveTools();
  const token = opts.token ?? randomBytes(18).toString('base64url');
  const uiFile = opts.uiFile ?? [join(__dirname, 'global-shorts-ui.html'), join(__dirname, 'ui', 'index.html'), join(process.cwd(), 'src', 'shorts', 'ui', 'index.html')].find(existsSync);
  const running = new Map<string, AbortController>();
  const queue: string[] = [];

  // 서버가 꺼졌다 켜지면 '진행 중'이던 프로젝트는 실패로 표시
  for (const p of store.list()) if (p.status === 'running') store.update(p.id, (x) => { x.status = 'failed'; x.error = '프로그램이 종료되어 중단되었습니다. 다시 시작하세요.'; });

  const runNext = async () => {
    if (running.size || !queue.length) return;
    const id = queue.shift()!;
    const ctl = new AbortController();
    running.set(id, ctl);
    const p = store.get(id)!;
    const log = (m: string) => store.update(id, (x) => { x.log.push(`${new Date().toLocaleTimeString('ko-KR')} ${m}`); if (x.log.length > 300) x.log.splice(0, x.log.length - 300); });
    try {
      rmSync(store.outDir(id), { recursive: true, force: true });
      let lastStep = '';
      const r = await makeShorts({
        inputs: p.inputs.map((i) => join(store.dir(id), 'inputs', i.file)), outDir: store.outDir(id), settings: p.settings, tools, signal: ctl.signal,
        sourceNote: p.sourceNote || p.inputs.map((i) => i.source).filter(Boolean).join(' / '),
        onProgress: (step, pct, detail) => {
          store.update(id, (x) => { x.progress = { step, pct, detail }; });
          if (step !== lastStep || detail) log(`${step}${detail ? ': ' + detail : ''}`);
          lastStep = step;
        },
      });
      store.update(id, (x) => {
        x.status = 'done';
        x.result = { video: 'shorts_final.mp4', duration: r.plan.duration, mood: r.content.mood, qaOk: r.qa.ok, files: ['shorts_final.mp4', 'youtube.txt', 'youtube.json', 'report.md', 'qa.json', 'analysis.json', 'subtitles_ko.srt', 'subtitles_ko.ass', ...r.youtube.thumbnails.map((t) => t.file)] };
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      store.update(id, (x) => { x.status = ctl.signal.aborted ? 'cancelled' : 'failed'; x.error = msg; });
      log('오류: ' + msg);
    } finally {
      running.delete(id);
      void runNext();
    }
  };

  const tokenOk = (req: IncomingMessage, url: URL) => {
    const got = String(req.headers['x-shorts-token'] ?? url.searchParams.get('token') ?? '');
    const a = Buffer.from(got); const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const json = (res: ServerResponse, code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  const readJson = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    let s = ''; for await (const c of req) { s += c; if (s.length > 1e6) throw new Error('요청이 너무 큽니다'); }
    return s ? (JSON.parse(s) as Record<string, unknown>) : {};
  };
  const pub = (p: Project) => ({ ...p, running: running.has(p.id), queued: queue.indexOf(p.id) + 1 });

  const server = createServer(async (req, res) => {
    try {
      // 다른 사이트가 이 서버를 부르는 것(DNS 재바인딩) 막기
      const host = String(req.headers.host ?? '');
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return json(res, 403, { error: '허용되지 않은 주소' });
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const path = url.pathname;
      res.setHeader('x-content-type-options', 'nosniff');
      if (req.method === 'GET' && (path === '/' || path === '/index.html')) {
        if (!uiFile) return json(res, 500, { error: '화면 파일이 없습니다' });
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" });
        return res.end(readFileSync(uiFile));
      }
      if (!path.startsWith('/api/')) return json(res, 404, { error: '없음' });
      if (!tokenOk(req, url)) return json(res, 401, { error: '접속 토큰이 필요합니다. 프로그램이 알려 준 주소로 여세요.' });
      const seg = path.split('/').filter(Boolean).slice(1).map(decodeURIComponent); // ['projects', id, ...]

      if (path === '/api/status' && req.method === 'GET') return json(res, 200, { version: '4.2', tools: await checkTools(tools), dataDir, running: [...running.keys()], queue });
      if (seg[0] === 'projects' && seg.length === 1) {
        if (req.method === 'GET') return json(res, 200, store.list().map(pub));
        if (req.method === 'POST') { const b = await readJson(req); return json(res, 200, pub(store.create(String(b.name ?? '')))); }
      }
      if (seg[0] === 'projects' && seg[1]) {
        const id = seg[1];
        const p = store.get(id);
        if (!p) return json(res, 404, { error: '프로젝트가 없습니다' });
        const busy = running.has(id) || queue.includes(id);
        if (seg.length === 2) {
          if (req.method === 'GET') return json(res, 200, pub(p));
          if (req.method === 'PATCH') {
            const b = await readJson(req);
            return json(res, 200, pub(store.update(id, (x) => {
              if (typeof b.name === 'string') x.name = b.name.slice(0, 80);
              if (b.settings) x.settings = sanitizeSettings(b.settings, x.settings);
              if (typeof b.sourceNote === 'string') x.sourceNote = b.sourceNote.slice(0, 500);
              if (typeof b.rightsConfirmed === 'boolean') x.rightsConfirmed = b.rightsConfirmed;
            })));
          }
          if (req.method === 'DELETE') { if (busy) return json(res, 409, { error: '제작 중인 프로젝트는 지울 수 없습니다' }); store.remove(id); return json(res, 200, { ok: true }); }
        }
        if (seg[2] === 'inputs' && req.method === 'PUT') {
          if (busy) return json(res, 409, { error: '제작 중에는 영상을 바꿀 수 없습니다' });
          const len = Number(req.headers['content-length'] ?? 0);
          if (len > MAX_UPLOAD) return json(res, 413, { error: '파일이 너무 큽니다 (최대 4GB)' });
          const name = url.searchParams.get('name') ?? 'video.mp4';
          const { file, path: dest } = store.inputPath(id, name);
          let n = 0;
          req.on('data', (c: Buffer) => { n += c.length; if (n > MAX_UPLOAD) req.destroy(new Error('too large')); });
          try { await streamPipeline(req, createWriteStream(dest)); } catch (e) { rmSync(dest, { force: true }); throw e; }
          return json(res, 200, pub(store.addInput(id, file, name, url.searchParams.get('source') ?? '')));
        }
        if (seg[2] === 'inputs' && seg[3] && req.method === 'DELETE') { if (busy) return json(res, 409, { error: '제작 중입니다' }); return json(res, 200, pub(store.removeInput(id, seg[3]))); }
        if (seg[2] === 'reorder' && req.method === 'POST') { const b = await readJson(req); return json(res, 200, pub(store.reorder(id, Array.isArray(b.files) ? b.files.map(String) : []))); }
        if (seg[2] === 'run' && req.method === 'POST') {
          if (busy) return json(res, 409, { error: '이미 제작 중입니다' });
          if (!p.inputs.length) return json(res, 400, { error: '먼저 영상을 올려 주세요' });
          if (!p.rightsConfirmed) return json(res, 400, { error: '영상 사용 권한(본인 촬영, 허락, 자유 이용 라이선스)을 확인해 주세요' });
          store.update(id, (x) => { x.status = 'running'; x.error = undefined; x.result = undefined; x.progress = { step: '대기 중', pct: 0 }; x.log = []; });
          queue.push(id); void runNext();
          return json(res, 200, pub(store.get(id)!));
        }
        if (seg[2] === 'cancel' && req.method === 'POST') {
          const qi = queue.indexOf(id);
          if (qi >= 0) { queue.splice(qi, 1); store.update(id, (x) => { x.status = 'cancelled'; }); }
          running.get(id)?.abort();
          return json(res, 200, { ok: true });
        }
        if (seg[2] === 'capcut' && req.method === 'POST') {
          if (p.status !== 'done') return json(res, 400, { error: '먼저 자동 제작을 완료해 주세요' });
          const r = exportForCapcut(store.outDir(id), join(store.outDir(id), 'capcut'), p.name);
          return json(res, 200, { dir: r.dir, files: r.files.length });
        }
        if (seg[2] === 'files' && seg[3] && req.method === 'GET') {
          const f = store.outputFile(id, seg.slice(3).join('/'));
          if (!f) return json(res, 404, { error: '파일이 없습니다' });
          return sendFile(req, res, f);
        }
      }
      if (seg[0] === 'discover') {
        if (seg[1] === 'channels' && req.method === 'GET') return json(res, 200, discovery.channels());
        if (seg[1] === 'channels' && req.method === 'POST') { const b = await readJson(req); return json(res, 200, discovery.addChannel(String(b.id ?? '').trim(), String(b.name ?? ''))); }
        if (seg[1] === 'channels' && seg[2] && req.method === 'DELETE') return json(res, 200, discovery.removeChannel(seg[2]));
        if (seg.length === 1 && req.method === 'GET') return json(res, 200, await discovery.fetchAll());
      }
      return json(res, 404, { error: '없는 요청' });
    } catch (e) {
      if (!res.headersSent) json(res, 400, { error: e instanceof Error ? e.message : String(e) });
      else res.destroy();
    }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(opts.port ?? 17870, '127.0.0.1', () => resolve()); });
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/#token=${token}`, token, port, store,
    close: () => new Promise((resolve) => { for (const c of running.values()) c.abort(); server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

function sendFile(req: IncomingMessage, res: ServerResponse, f: string) {
  const size = statSync(f).size;
  const type = MIME[extname(f).toLowerCase()] ?? 'application/octet-stream';
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
  if (range) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
    if (start >= size || start > end) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { 'content-type': type, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes' });
    return createReadStream(f, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes' });
  createReadStream(f).pipe(res);
}
