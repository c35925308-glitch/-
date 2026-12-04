// ASTRA JARVIS 로컬 서버
// - 데스크톱: http://127.0.0.1 (이 PC 안에서만 접근 가능)
// - iPhone: https://<내부망 IP> (등록된 기기 토큰이 있어야만 API 사용 가능)
// - 인터넷에 포트를 직접 공개하지 않는다. 외부 접속은 VPN(Tailscale 등)으로만.
import http from 'node:http';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import QRCode from 'qrcode';
import { JarvisDB } from './db';
import { WhisperEngine } from './stt';
import { TtsEngine } from './tts';
import { chatStream, ollamaStatus, type ChatMessage } from './ollama';
import { ensureCertificates, lanAddresses } from './certs';
import { decodeWav, encodeWav, normalizePeak, resample, rms } from '../shared/wav';
import { detectWakeWord, hasExcludedWake, isSentenceComplete, postProcessTranscript, suggestCorrections } from '../shared/korean';
import { WHISPER_MODELS, recommendModel } from '../shared/models';
import { ALLOWED_APPS } from '../shared/assistant';
import { memoryPrompt } from '../shared/memory';
import { spawn } from 'node:child_process';
import { cpus, totalmem } from 'node:os';
import { DEFAULT_SETTINGS, type SettingsSection } from '../shared/settings';
import { DataManager, ConfirmRequired } from './data';
import { Updater } from './updater';
import { SETUP_STEPS } from '../shared/setup';
import { PLACES, WEATHER_CONSENT_TEXT, WEATHER_FAIL, WEATHER_OFF, WEATHER_TTL_MS, composeWeather, parseWeatherQuestion, round2, weatherUrl, type WeatherData } from '../shared/weather';
import { lastOccurrence, nextOccurrence, normalizeRepeat } from '../shared/reminders';
import { CHECK_ITEMS, sanitizeResult, checkReport, reportFileName, firewallVerdict, type CheckResult, type CheckStatus } from '../shared/checklist';

export const VERSION = '15.1.0';

export interface ServerOptions {
  dataDir: string;
  /** dist/renderer (정적 웹 파일) */
  staticDir: string;
  /** assets 폴더 (로고/아이콘/배경화면) */
  assetsDir: string;
  configDir: string | null;
  wasmPath: string;
  desktopPort?: number; // 0 = 임의 포트
  enableMobile?: boolean;
  mobilePortOverride?: number;
  certPortOverride?: number;
  whisperUrl?: string;
  toolsDir?: string;
  modelsDir?: string;
  ttsPlatform?: NodeJS.Platform;
  log?: (...a: any[]) => void;
  /** 허용된 프로그램 실행 방법 (테스트에서 바꿔 끼움). 기본: Windows에서만 실행 */
  appLauncher?: (cmd: string, args: string[]) => void;
  /** 업데이트 정보 주소 (테스트용 가짜 서버) */
  updateApiBase?: string;
  /** 하루 한 번 자동 업데이트 확인 예약 (기본: 켬, 단 사용자가 켠 경우에만 실제 확인) */
  updateSchedule?: boolean;
  /** AI 엔진 상태 확인 간격 (시험용) */
  aiWatchMs?: number;
  /** 처음 실행이면 제어판에서 시작 마법사를 자동으로 열기 (Electron 앱만. 시험 서버는 끔) */
  setupWizard?: boolean;
  /** 날씨 서비스 주소 (기본: Open-Meteo. 시험에서는 가짜 서버) */
  weatherApiBase?: string;
  /** 보관된 이전 EXE 경로 (되돌리기 가능 여부) */
  previousExe?: () => string | null;
}

function defaultLauncher(cmd: string, args: string[]) {
  if (process.platform !== 'win32') throw new Error('Windows에서만 프로그램을 열 수 있습니다');
  // 셸을 거치지 않고 고정된 실행 파일만 실행 (명령 주입 불가)
  const p = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false, shell: false });
  p.on('error', () => {});
  p.unref();
}

type Principal = { kind: 'desktop' } | { kind: 'device'; id: string; name: string };

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

// 원격 기기(iPhone)가 보낼 수 있는 명령 (PC 시스템 설정 변경은 PC에서만)
/** AI가 날씨를 지어내지 않도록 (날씨 질문은 AI 대신 날씨 기능이 답함) */
const NO_WEATHER_GUESS = '날씨·기온·비 소식은 따로 알려 주지 않으면 모릅니다. 짐작해서 말하지 말고 모른다고 답하세요.';
const DEVICE_COMMANDS = new Set(['wake', 'standby', 'stop-speaking', 'hologram-show', 'hologram-hide', 'mic-on', 'mic-off', 'sync']);

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function createJarvisServer(opts: ServerOptions) {
  const log = opts.log ?? ((...a: any[]) => console.log('[jarvis]', ...a));
  mkdirSync(opts.dataDir, { recursive: true });
  const db = await JarvisDB.open(join(opts.dataDir, 'jarvis.db'), opts.wasmPath, opts.configDir, join(opts.dataDir, 'backup'));
  const data = new DataManager(db, opts.dataDir, opts.wasmPath);
  data.applyBackupKeep(); // 사용자가 정한 백업 보관 개수가 있을 때만 정리
  const updater = new Updater({ db, dataDir: opts.dataDir, current: VERSION, apiBase: opts.updateApiBase, backup: (tag) => data.backupNow(tag), previousExe: opts.previousExe });
  if (opts.updateSchedule !== false) updater.startSchedule();
  const bus = new EventEmitter();
  const desktopToken = randomBytes(24).toString('hex');
  const settings0 = db.getSettings();
  const toolsDir = opts.toolsDir ?? join(opts.dataDir, 'tools');
  const modelsDir = opts.modelsDir ?? join(opts.dataDir, 'models');
  const whisper = new WhisperEngine({ url: opts.whisperUrl ?? 'http://127.0.0.1:8178', toolsDir, modelsDir, model: settings0.voice.whisperModel, autoStart: true });
  // 호출어 확인 전용 가벼운 엔진 (base 모델, 주 엔진 포트 + 1). 대기 중 CPU 사용을 줄인다.
  const WAKE_MODEL = 'ggml-base.bin';
  const mainUrl = new URL(opts.whisperUrl ?? 'http://127.0.0.1:8178');
  const wakeEngine = new WhisperEngine({ url: `${mainUrl.protocol}//${mainUrl.hostname}:${Number(mainUrl.port || 8178) + 1}`, toolsDir, modelsDir, model: WAKE_MODEL, autoStart: true, threads: 2 });
  /** 호출어 확인에 가벼운 엔진을 쓸지: 설정이 auto이고 base 모델이 설치돼 있고, 주 모델이 base가 아닐 때 */
  const useLightWake = () => db.getSettings().voice.wakeModel === 'auto' && whisper.opts.model !== WAKE_MODEL && existsSync(join(modelsDir, WAKE_MODEL));
  /** 가벼운 엔진은 걸러내기만 한다: 호출어로 들렸거나 이 점수 이상이면(애매하면) 주 모델로 다시 확인.
   *  (base 모델은 "서비스", "자전거"를 "자비스"로 잘못 듣는 경우가 있어 가벼운 엔진만으로 깨우지 않음) */
  const WAKE_CONFIRM_SCORE = 0.5;
  /** 가벼운 엔진이 짧게 호출어만 들었고 주 모델도 짧고 비슷하게(이 점수 이상) 들었으면 호출로 인정
   *  (느리고 낮은 "자비스"를 small이 "잘 비쓰"로 듣는 경우. 긴 문장이나 "서비스 센터…"는 인정하지 않음) */
  const WAKE_AGREE_SCORE = 0.6;
  const isShort = (t: string) => t.replace(/[\s.,!?~…]/g, '').length <= 6;
  const wakeStats = { light: 0, confirm: 0, main: 0 };
  /** 마지막으로 깨어난 말 (2분 안에 "부른 게 아니야"라고 하면 잘못 깬 것으로 기록) */
  let lastWake: { heard: string; score: number; ts: number } | null = null;
  /** 이 점수 이상이었는데 호출어로 인정하지 않은 말은 "거의 호출어"로 기록 (호출어를 놓쳤는지 확인용) */
  const WAKE_NEAR_LOG = 0.55;
  const tts = new TtsEngine(opts.ttsPlatform);
  // 음성 인식 엔진이 갑자기 꺼지면 바로 다시 켜고 화면에 알림 (다음 요청까지 기다리지 않음)
  const notice = (message: string, level: 'info' | 'warn' = 'warn') => { log('알림:', message); const n = { level, message, at: Date.now() }; notices.push(n); if (notices.length > 20) notices.shift(); broadcast({ type: 'notice', ...n }); };
  for (const [eng, name] of [[whisper, '음성 인식 엔진'], [wakeEngine, '호출어 엔진']] as const) {
    eng.onCrash = (why) => {
      notice(`${name}이 멈춰서 다시 켜는 중입니다.`);
      log(name + ' 멈춤:', why);
      setTimeout(() => { eng.ensureRunning().then(() => notice(`${name}을 다시 켰습니다.`, 'info'), (e) => notice(`${name}을 다시 켜지 못했습니다: ${e.message}`)); }, 1000).unref?.();
    };
  }
  const activeChats = new Set<AbortController>();
  let pairing: { code: string; expires: number; attempts: number } | null = null;

  // ---------- 인증 ----------
  /** 길이와 상관없이 비교 시간이 일정한 문자열 비교 (토큰·연결 코드를 한 글자씩 맞혀 보는 공격 방지) */
  const safeEqual = (x: string, y: string) => { const a = createHash('sha256').update(x).digest(); const b = createHash('sha256').update(y).digest(); return timingSafeEqual(a, b) && x.length === y.length; };
  function authenticate(token: string | null | undefined): Principal | null {
    if (!token || typeof token !== 'string' || token.length > 200) return null;
    if (safeEqual(token, desktopToken)) return { kind: 'desktop' };
    const dev = db.findDeviceByHash(sha256(token));
    if (dev) { db.touchDevice(dev.id); return { kind: 'device', id: dev.id, name: dev.name }; }
    return null;
  }

  // ---------- WebSocket 실시간 동기화 ----------
  const clients = new Map<WebSocket, Principal>();
  const startedAt = Date.now();
  // 이미 쓰던 사용자(대화 기록·등록 기기 있음)는 업데이트 뒤에 마법사를 자동으로 띄우지 않음 (제어판에서 열 수는 있음)
  if (!db.getMeta('setupWizard') && (db.historyCount() > 0 || db.listDevices().length > 0)) db.setMeta('setupWizard', JSON.stringify({ steps: {}, current: SETUP_STEPS[0], laterAt: null, finishedAt: null, existing: true }));
  let aiDowns = 0;
  const notices: Array<{ at: number; level: string; message: string }> = [];
  function broadcast(msg: any, except?: WebSocket) {
    const data = JSON.stringify(msg);
    for (const [ws] of clients) if (ws !== except && ws.readyState === WebSocket.OPEN) ws.send(data);
  }
  function kick(deviceId: string) {
    for (const [ws, p] of clients) if (p.kind === 'device' && p.id === deviceId) ws.close(4001, 'revoked');
  }

  // ---------- 유틸 ----------
  const send = (res: http.ServerResponse, code: number, body: any, headers: Record<string, string> = {}) => {
    const isBuf = body instanceof Uint8Array;
    res.writeHead(code, { 'content-type': isBuf ? 'application/octet-stream' : 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(isBuf ? body : JSON.stringify(body));
  };
  const readBody = (req: http.IncomingMessage, limit = 12 * 1024 * 1024) =>
    new Promise<Buffer>((resolveP, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => { size += c.length; if (size > limit) { reject(new Error('요청이 너무 큽니다')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolveP(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  const readJson = async (req: http.IncomingMessage) => { const b = await readBody(req, 1024 * 1024); return b.length ? JSON.parse(b.toString('utf8')) : {}; };

  function serveStatic(res: http.ServerResponse, pathname: string, isMobile: boolean) {
    let rel = decodeURIComponent(pathname);
    if (rel === '/' || rel === '') rel = isMobile ? '/index.html' : '/panel.html';
    let base = opts.staticDir;
    if (rel.startsWith('/assets-brand/')) { base = opts.assetsDir; rel = rel.slice('/assets-brand'.length); }
    const file = normalize(join(base, rel));
    if (!file.startsWith(resolve(base) + sep) && file !== resolve(base)) return send(res, 403, { error: 'forbidden' });
    if (!existsSync(file) || !statSync(file).isFile()) return send(res, 404, { error: '파일 없음' });
    const ext = extname(file).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'cache-control': ext === '.html' || file.endsWith('sw.js') ? 'no-cache' : 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      ...(ext === '.html' ? { 'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self' ws: wss:; style-src 'self' 'unsafe-inline'; script-src 'self'; worker-src 'self' blob:" } : {}),
    });
    res.end(readFileSync(file));
  }

  async function healthReport() {
    const s = db.getSettings();
    const [ai, stt, ttsS] = await Promise.all([ollamaStatus(s.ai), whisper.status(), tts.status()]);
    return { ok: true, version: VERSION, ai, stt, tts: ttsS, devices: db.listDevices().length, mobile: mobileInfo, time: Date.now(), runtime: runtimeReport() };
  }

  /** 오래 켜 두기 상태: 켜진 시간, 메모리, 엔진 재시작 횟수 (제어판 "상태" 화면) */
  function setupState(): { steps: Record<string, 'done' | 'skipped'>; current: string; laterAt: number | null; finishedAt: number | null; existing?: boolean } {
    const d = { steps: {}, current: SETUP_STEPS[0], laterAt: null, finishedAt: null };
    try { const v = JSON.parse(db.getMeta('setupWizard') ?? 'null'); return v && typeof v === 'object' ? { ...d, ...v, steps: { ...(v.steps ?? {}) } } : d; } catch { return d; }
  }

  // ---------- 날씨 (사용자가 동의하고 켰을 때만 외부 요청) ----------
  type WeatherSettings = { enabled: boolean; placeId: string; name: string; lat: number | null; lon: number | null; consentAt: number | null };
  function weatherSettings(): WeatherSettings {
    const d: WeatherSettings = { enabled: false, placeId: '', name: '', lat: null, lon: null, consentAt: null };
    try { const v = JSON.parse(db.getMeta('weather') ?? 'null'); return v && typeof v === 'object' ? { ...d, ...v } : d; } catch { return d; }
  }
  let weatherCache: { key: string; at: number; data: WeatherData } | null = null;
  let weatherRequests = 0;
  /** 날씨 자료: 30분 안에 같은 지역이면 다시 보내지 않음. 꺼져 있으면 외부 요청 없이 null */
  async function weatherData(): Promise<{ data: WeatherData; name: string } | 'off' | 'fail'> {
    const w = weatherSettings();
    if (!w.enabled || !w.consentAt || w.lat == null || w.lon == null) return 'off';
    const key = `${round2(w.lat)},${round2(w.lon)}`;
    if (weatherCache && weatherCache.key === key && Date.now() - weatherCache.at < WEATHER_TTL_MS) return { data: weatherCache.data, name: w.name };
    try {
      weatherRequests++;
      // 위도·경도와 고정 항목만 보냄 (헤더에도 기기·사용자 정보 없음)
      const r = await fetch(weatherUrl(opts.weatherApiBase ?? 'https://api.open-meteo.com', w.lat, w.lon), { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const data = (await r.json()) as WeatherData;
      if (!data?.daily?.time?.length) throw new Error('자료 없음');
      weatherCache = { key, at: Date.now(), data };
      return { data, name: w.name };
    } catch (e: any) { log('날씨 가져오기 실패:', e.message); return 'fail'; }
  }
  /** 날씨 질문 → 답 (AI를 쓰지 않음: 꺼져 있거나 자료가 없으면 지어내지 않음) */
  async function weatherAnswer(text: string): Promise<string | null> {
    const q = parseWeatherQuestion(text);
    if (!q) return null;
    const got = await weatherData();
    if (got === 'off') return WEATHER_OFF;
    if (got === 'fail') return WEATHER_FAIL;
    if (q === 'range') return '날씨는 오늘, 내일, 모레까지만 알려 드릴 수 있습니다.';
    return composeWeather(got.data, q, got.name);
  }

  function checkResults(): Record<string, CheckResult> {
    try { const v = JSON.parse(db.getMeta('checkResults') ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
  }

  /** 점검 도우미 자동 측정: 측정값 글과 추천 결과 (마이크는 화면에서 잰다) */
  async function autoCheck(kind: string): Promise<{ measured: string; suggest: CheckStatus }> {
    const t0 = Date.now();
    const ms = () => Date.now() - t0;
    if (kind === 'stt') {
      try {
        await whisper.ensureRunning();
        const t1 = Date.now();
        await whisper.transcribe(encodeWav({ sampleRate: 16000, samples: new Float32Array(16000) }), '', 1);
        const answer = Date.now() - t1;
        return { measured: `${whisper.opts.model} · 준비 ${t1 - t0}ms · 1초 소리 인식 ${answer}ms`, suggest: answer < 5000 ? 'pass' : 'partial' };
      } catch (e: any) { return { measured: '음성 인식 엔진 오류: ' + String(e.message).slice(0, 200), suggest: 'fail' }; }
    }
    if (kind === 'ai') {
      const st = await ollamaStatus(db.getSettings().ai);
      return { measured: st.ok ? `연결됨 · ${st.model} · ${ms()}ms` : '꺼짐 · ' + st.detail.slice(0, 200), suggest: st.ok ? 'pass' : 'fail' };
    }
    if (kind === 'voices') {
      const vs = (await tts.listVoices()).filter((v) => /^ko/i.test(v.culture));
      const male = vs.some((v) => /male/i.test(v.gender) && !/female/i.test(v.gender));
      return { measured: vs.length ? `한국어 음성 ${vs.length}개 (${vs.map((v) => v.name).join(', ').slice(0, 200)}) · 남성 음성 ${male ? '있음' : '없음'}` : '한국어 음성 없음', suggest: vs.length ? 'pass' : 'fail' };
    }
    if (kind === 'iphone') {
      const names = [...clients.values()].filter((c) => c.kind === 'device').map((c: any) => c.name);
      return { measured: names.length ? '연결됨: ' + [...new Set(names)].join(', ') : `연결된 iPhone 없음 (등록 ${db.listDevices().length}대)`, suggest: names.length ? 'pass' : 'fail' };
    }
    if (kind === 'uptime') {
      const r = runtimeReport();
      const h = r.uptimeSec / 3600;
      const crashes = r.stt.crashes + r.wake.crashes;
      return { measured: `켜진 시간 ${h.toFixed(1)}시간 · 메모리 ${r.memoryMB.rss}MB · 갑자기 멈춤 ${crashes}번 · AI 꺼짐 ${r.aiDowns}번`, suggest: h >= 8 && r.memoryMB.rss < 300 && crashes <= 1 ? 'pass' : 'partial' };
    }
    if (kind === 'firewall') {
      if (process.platform !== 'win32') return { measured: 'Windows가 아니라서 확인할 수 없습니다', suggest: 'skip' };
      const ps = "$r = Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue | Where-Object { $_.Program -like '*ASTRA_JARVIS*' } | Get-NetFirewallRule -ErrorAction SilentlyContinue; @($r | ForEach-Object { [pscustomobject]@{ n = $_.DisplayName; p = \"$($_.Profile)\"; a = \"$($_.Action)\"; e = \"$($_.Enabled)\" } }) | ConvertTo-Json -Compress";
      const out = await new Promise<string>((ok) => {
        const pr = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true });
        let o = ''; pr.stdout.on('data', (d) => (o += d));
        const t = setTimeout(() => pr.kill(), 15000);
        pr.on('close', () => { clearTimeout(t); ok(o.trim()); });
        pr.on('error', () => { clearTimeout(t); ok(''); });
      });
      return firewallVerdict(out);
    }
    return { measured: '자동으로 잴 수 없는 항목입니다', suggest: 'skip' };
  }

  function runtimeReport() {
    const mu = process.memoryUsage();
    const eng = (e: WhisperEngine) => ({ restarts: e.restarts, crashes: e.crashes, timeouts: e.timeouts, running: !!e.pid });
    return {
      startedAt, uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      memoryMB: { heap: +(mu.heapUsed / 1048576).toFixed(1), rss: +(mu.rss / 1048576).toFixed(1) },
      stt: eng(whisper), wake: eng(wakeEngine), aiDowns, ttsCache: tts.cacheSize, clients: clients.size, notices: notices.slice(-5),
    };
  }

  /**
   * whisper 힌트: 개인 발음 사전 단어와 자주 쓰는 표현.
   * 호출어("자비스")는 넣지 않는다 — 힌트에 "자비스"가 있으면 "자비스"를 말한 짧은 소리에서
   * "자비스 자비스 자비스…" 반복 환각이 생겨 느린 PC에서 수십 초 걸렸다 (CI 기록).
   * 호출어는 힌트 없이도 자모 유사도와 발음 사전으로 찾는다. 호출어 확인(wake)에는 힌트를 쓰지 않는다.
   */
  function sttPrompt(mode: string): string {
    if (mode === 'wake' || mode === 'wake-test') return '';
    const wake = new Set(db.getSettings().voice.wakeWords.map((w) => w.replace(/\s/g, '')));
    const dict = db.listDictionary().filter((d) => d.confirmed && !wake.has(d.intended.replace(/\s/g, '')));
    const words = [...dict.map((d) => d.intended), ...db.frequentPhrases(15)];
    return [...new Set(words)].join(', ');
  }

  // ---------- API ----------
  async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, isMobile: boolean) {
    const p = url.pathname;
    const method = req.method ?? 'GET';

    // 인증 없이 허용: 연결 확인, 기기 등록
    if (p === '/api/ping') return send(res, 200, { ok: true, name: 'ASTRA JARVIS AI', version: VERSION });
    if (p === '/api/pair' && method === 'POST') {
      const body = await readJson(req);
      if (!pairing || Date.now() > pairing.expires) return send(res, 410, { error: '연결 코드가 만료되었습니다. PC에서 QR코드를 다시 표시하세요.' });
      pairing.attempts++;
      if (pairing.attempts > 5) { pairing = null; return send(res, 429, { error: '시도 횟수를 초과했습니다. QR코드를 다시 표시하세요.' }); }
      // 연결 코드는 6자리 숫자 문자열만 (숫자·배열 등 다른 형태는 거부)
      if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code) || !safeEqual(body.code, pairing.code)) return send(res, 403, { error: '연결 코드가 올바르지 않습니다' });
      pairing = null;
      const token = randomBytes(32).toString('hex');
      const id = randomUUID();
      const name = String(body.name ?? 'iPhone').slice(0, 40);
      db.addDevice(id, name, sha256(token));
      broadcast({ type: 'devices', devices: db.listDevices() });
      bus.emit('paired', { id, name });
      log('기기 등록:', name);
      return send(res, 200, { token, id, name });
    }

    // HTTP API는 헤더로만 인증 (주소에 토큰을 넣으면 기록·화면 공유로 새어 나갈 수 있음). 주소 토큰은 WebSocket에서만 허용
    const who = authenticate(req.headers['x-jarvis-token'] as string | undefined);
    if (!who) return send(res, 401, { error: isMobile ? '등록되지 않은 기기입니다. PC에서 QR코드로 다시 연결하세요.' : '인증 실패' });
    const desktopOnly = () => { if (who.kind !== 'desktop') { send(res, 403, { error: 'PC에서만 가능한 기능입니다' }); return true; } return false; };

    if (p === '/api/health') return send(res, 200, await healthReport());

    if (p === '/api/settings' && method === 'GET') return send(res, 200, db.getSettings());
    if (p === '/api/settings' && method === 'PUT') {
      const body = await readJson(req);
      const updated: any = {};
      for (const section of Object.keys(body) as SettingsSection[]) {
        if (!(section in DEFAULT_SETTINGS)) continue;
        if (who.kind === 'device' && (section === 'desktop' || section === 'mobile' || section === 'ai')) continue;
        updated[section] = db.updateSection(section, body[section]);
      }
      if (updated.voice) whisper.opts.model = updated.voice.whisperModel;
      const all = db.getSettings();
      broadcast({ type: 'settings', settings: all });
      bus.emit('settings', all);
      return send(res, 200, all);
    }
    if (p === '/api/settings/reset' && method === 'POST') {
      if (desktopOnly()) return;
      const all = db.resetSettings();
      broadcast({ type: 'settings', settings: all });
      bus.emit('settings', all);
      return send(res, 200, all);
    }

    if (p === '/api/dictionary' && method === 'GET') return send(res, 200, db.listDictionary());
    if (p === '/api/dictionary' && method === 'POST') {
      const b = await readJson(req);
      const e = db.addDictionary(String(b.heard ?? ''), String(b.intended ?? ''), b.confirmed !== false);
      broadcast({ type: 'dictionary', dictionary: db.listDictionary() });
      return send(res, 200, e);
    }
    const dm = p.match(/^\/api\/dictionary\/(\d+)$/);
    if (dm && method === 'DELETE') {
      db.deleteDictionary(Number(dm[1]));
      broadcast({ type: 'dictionary', dictionary: db.listDictionary() });
      return send(res, 200, { ok: true });
    }
    if (p === '/api/recognitions') return send(res, 200, db.recentRecognitions(50));

    // ----- 알람 / 타이머 -----
    if (p === '/api/reminders' && method === 'GET') return send(res, 200, db.pendingReminders());
    if (p === '/api/reminders' && method === 'POST') {
      const b = await readJson(req);
      const kind = b.kind === 'alarm' ? 'alarm' : 'timer';
      const due = typeof b.ms === 'number' ? Date.now() + b.ms : Number(b.due);
      // 반복 알람: 시각(due)의 시·분과 규칙으로 다음 시각을 정함 (그래서 오늘 이미 지난 시각이어도 됨)
      const repeat = kind === 'alarm' ? normalizeRepeat(b.repeat) : '';
      if (!Number.isFinite(due) || (!repeat && due < Date.now() - 1000) || Math.abs(due - Date.now()) > 366 * 86400000) return send(res, 400, { error: '알림 시간이 올바르지 않습니다' });
      const at = repeat ? nextOccurrence(repeat, new Date(due).getHours(), new Date(due).getMinutes(), Date.now()) : due;
      const r = db.addReminder(kind, String(b.label ?? ''), at, who.kind === 'device' ? `iphone:${who.name}` : 'desktop', repeat);
      broadcast({ type: 'reminders', reminders: db.pendingReminders() });
      return send(res, 200, r);
    }
    // 반복 규칙·시각·이름 고치기 (화면에서)
    const remEdit = p.match(/^\/api\/reminders\/(\d+)$/);
    if (remEdit && method === 'PUT') {
      const r = db.getReminder(Number(remEdit[1]));
      if (!r || r.fired) return send(res, 404, { error: '없는 알림입니다' });
      const b = await readJson(req);
      const repeat = r.kind === 'alarm' && b.repeat !== undefined ? normalizeRepeat(b.repeat) : r.repeat;
      let hour = new Date(r.due).getHours(), minute = new Date(r.due).getMinutes();
      if (typeof b.time === 'string' && /^\d{1,2}:\d{2}$/.test(b.time)) { [hour, minute] = b.time.split(':').map(Number); if (hour > 23 || minute > 59) return send(res, 400, { error: '시각이 올바르지 않습니다' }); }
      let due = r.due;
      if (r.kind === 'alarm' && (b.repeat !== undefined || b.time !== undefined)) due = repeat ? nextOccurrence(repeat, hour, minute, Date.now()) : nextOccurrence('daily', hour, minute, Date.now());
      db.updateReminder(r.id, { repeat, due, label: typeof b.label === 'string' ? b.label : undefined });
      broadcast({ type: 'reminders', reminders: db.pendingReminders() });
      return send(res, 200, db.getReminder(r.id));
    }
    // 다시 알림: 울린 알람을 n분 뒤에 한 번 더 (반복 알람의 다음 회차는 그대로)
    const snz = p.match(/^\/api\/reminders\/(\d+)\/snooze$/);
    if (snz && method === 'POST') {
      const r = db.getReminder(Number(snz[1]));
      if (!r) return send(res, 404, { error: '없는 알림입니다' });
      const minutes = Math.round(Number((await readJson(req)).minutes ?? 5));
      if (!(minutes >= 1 && minutes <= 60)) return send(res, 400, { error: '1~60분 사이로 정해 주세요' });
      const n = db.addReminder('timer', r.label.replace(/ \(다시 알림\)$/, '') + ' (다시 알림)', Date.now() + minutes * 60000, who.kind === 'device' ? `iphone:${who.name}` : 'desktop');
      broadcast({ type: 'reminders', reminders: db.pendingReminders() });
      return send(res, 200, n);
    }
    if (p === '/api/reminders' && method === 'DELETE') { db.clearReminders(); broadcast({ type: 'reminders', reminders: [] }); return send(res, 200, { ok: true }); }
    const remm = p.match(/^\/api\/reminders\/(\d+)$/);
    if (remm && method === 'DELETE') { db.deleteReminder(Number(remm[1])); broadcast({ type: 'reminders', reminders: db.pendingReminders() }); return send(res, 200, { ok: true }); }

    // ----- 개인 기억 (PC SQLite에만 저장, 사용자가 보고 지울 수 있음) -----
    if (p === '/api/memories' && method === 'GET') return send(res, 200, db.listMemories());
    if (p === '/api/memories' && method === 'POST') {
      const b = await readJson(req);
      try { const m = db.addMemory(String(b.text ?? ''), b.importance === 1 ? 1 : 2); broadcast({ type: 'memories', memories: db.listMemories() }); return send(res, 200, m); } catch (e: any) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/memories' && method === 'DELETE') { db.clearMemories(); broadcast({ type: 'memories', memories: [] }); return send(res, 200, { ok: true }); }
    const memIdm = p.match(/^\/api\/memories\/(\d+)$/);
    if (memIdm && method === 'PUT') {
      try { db.updateMemory(Number(memIdm[1]), String((await readJson(req)).text ?? '')); } catch (e: any) { return send(res, 400, { error: e.message }); }
      broadcast({ type: 'memories', memories: db.listMemories() });
      return send(res, 200, { ok: true });
    }
    if (memIdm && method === 'DELETE') { db.deleteMemory(Number(memIdm[1])); broadcast({ type: 'memories', memories: db.listMemories() }); return send(res, 200, { ok: true }); }

    // ----- 오래된 대화 기록 요약 (원문 삭제는 사용자 선택) -----
    if (p === '/api/history/summary' && method === 'GET') return send(res, 200, { summary: db.getMeta('historySummary') ?? '', count: db.historyCount() });
    if (p === '/api/history/summarize' && method === 'POST') {
      const b = await readJson(req);
      const keep = Math.max(10, Math.min(200, Number(b.keep ?? 40)));
      const old = db.olderHistory(keep);
      if (old.length < 6) return send(res, 400, { error: `요약할 오래된 기록이 적습니다 (최근 ${keep}개는 그대로 둡니다)` });
      const s = db.getSettings();
      const st = await ollamaStatus(s.ai);
      if (!st.ok || !st.model) return send(res, 503, { error: st.detail });
      const prev = db.getMeta('historySummary') ?? '';
      const transcript = old.map((h) => (h.role === 'user' ? '사용자: ' : '자비스: ') + h.text).join('\n').slice(-12000);
      const messages: ChatMessage[] = [
        { role: 'system', content: '다음 대화 기록을 한국어로 10줄 이내로 요약하세요. 사용자에 대한 사실, 약속, 결정한 일을 빠짐없이 남기고, 인사말은 뺍니다. 목록 기호 없이 문장으로 씁니다.' },
        { role: 'user', content: (prev ? '기존 요약:\n' + prev + '\n\n' : '') + '새 대화 기록:\n' + transcript },
      ];
      let summary = '';
      try { summary = (await chatStream(s.ai, st.model, messages, () => {})).trim(); } catch (e: any) { return send(res, 500, { error: e.message }); }
      if (!summary) return send(res, 500, { error: '요약을 만들지 못했습니다' });
      db.setMeta('historySummary', summary.slice(0, 4000));
      let deleted = 0;
      if (b.deleteOriginal === true) { db.deleteHistoryUpTo(old[old.length - 1].id); deleted = old.length; broadcast({ type: 'history-cleared' }); broadcast({ type: 'sync', settings: db.getSettings(), history: db.recentHistory(50) }); }
      return send(res, 200, { summary, summarized: old.length, deleted });
    }

    // ----- 메모 -----
    if (p === '/api/memos' && method === 'GET') return send(res, 200, db.listMemos());
    if (p === '/api/memos' && method === 'POST') {
      try { const m = db.addMemo(String((await readJson(req)).text ?? '')); broadcast({ type: 'memos', memos: db.listMemos() }); return send(res, 200, m); } catch (e: any) { return send(res, 400, { error: e.message }); }
    }
    if (p === '/api/memos' && method === 'DELETE') { db.clearMemos(); broadcast({ type: 'memos', memos: [] }); return send(res, 200, { ok: true }); }
    const memm = p.match(/^\/api\/memos\/(\d+)$/);
    if (memm && method === 'DELETE') { db.deleteMemo(Number(memm[1])); broadcast({ type: 'memos', memos: db.listMemos() }); return send(res, 200, { ok: true }); }

    // ----- 허용된 PC 프로그램 열기 (PC에서만, 목록에 있는 것만) -----
    if (p === '/api/apps' && method === 'GET') return send(res, 200, ALLOWED_APPS.map((a) => ({ id: a.id, label: a.label })));
    if (p === '/api/apps/open' && method === 'POST') {
      if (who.kind !== 'desktop') return send(res, 403, { error: '프로그램 열기는 PC에서만 할 수 있습니다' });
      const wanted = String((await readJson(req)).app ?? '');
      const app = ALLOWED_APPS.find((a) => a.id === wanted);
      if (!app) return send(res, 400, { error: '허용되지 않은 프로그램입니다' });
      try { (opts.appLauncher ?? defaultLauncher)(app.win.cmd, [...app.win.args]); } catch (e: any) { return send(res, 500, { error: e.message }); }
      log('프로그램 실행:', app.label);
      return send(res, 200, { ok: true, label: app.label });
    }
    // 반복해서 다시 말한 기록으로 찾은 "추천 교정"
    if (p === '/api/suggestions') {
      const existing = db.listDictionary().map((d) => d.heard);
      return send(res, 200, suggestCorrections(db.recentRecognitions(500).reverse(), existing));
    }

    // ----- 음성 인식 모델 (비교/추천/변경/내려받기) -----
    if (p === '/api/stt/models' && method === 'GET') {
      const hw = { cpus: cpus().length, ramGB: Math.round(totalmem() / 1073741824) };
      const stats = whisper.statsList();
      return send(res, 200, {
        current: whisper.opts.model, running: whisper.runningModel, installed: whisper.installedModels(), catalog: WHISPER_MODELS,
        stats, hardware: hw, recommendation: recommendModel({ ...hw, current: whisper.opts.model, stats }), download: whisper.download,
        wake: { light: useLightWake(), mode: db.getSettings().voice.wakeModel, installed: existsSync(join(modelsDir, WAKE_MODEL)), model: WAKE_MODEL, stats: wakeStats },
      });
    }
    if (p === '/api/stt/model' && method === 'POST') {
      if (desktopOnly()) return;
      const model = String((await readJson(req)).model ?? '');
      try { await whisper.switchModel(model); } catch (e: any) { return send(res, 400, { error: e.message }); }
      db.updateSection('voice', { whisperModel: model });
      const all = db.getSettings();
      broadcast({ type: 'settings', settings: all });
      return send(res, 200, { ok: true, model });
    }
    if (p === '/api/stt/download' && method === 'POST') {
      if (desktopOnly()) return;
      try { return send(res, 200, whisper.startDownload(String((await readJson(req)).model ?? ''), process.env.WHISPER_MODEL_BASE_URL)); } catch (e: any) { return send(res, 400, { error: e.message }); }
    }

    if (p === '/api/history' && method === 'GET') return send(res, 200, db.recentHistory(Number(url.searchParams.get('limit') ?? 100)));
    if (p === '/api/history' && method === 'DELETE') {
      const b = await readJson(req);
      // "이전 백업에서도 지우기"는 PC에서, 확인한 경우에만
      if (b.backups === true && (who.kind !== 'desktop' || b.confirm !== true)) return send(res, who.kind !== 'desktop' ? 403 : 409, { error: '백업에서 지우려면 PC에서 확인이 필요합니다' });
      db.clearHistory();
      broadcast({ type: 'history-cleared' });
      const scrubbed = b.backups === true ? await data.scrubBackups() : null;
      return send(res, 200, { ok: true, backups: scrubbed });
    }

    // ----- 절전에서 돌아옴: 음성 인식 엔진이 살아 있는지 확인하고 아니면 다시 켬 -----
    if (p === '/api/resume' && method === 'POST') {
      let stt = true;
      try { await whisper.ensureRunning(); } catch { stt = false; }
      if (useLightWake()) wakeEngine.ensureRunning().catch(() => {});
      return send(res, 200, { ok: true, stt });
    }

    // ----- 호출어 기록 -----
    if (p === '/api/wake/log' && method === 'GET') return send(res, 200, db.listWakeLog());
    if (p === '/api/wake/log' && method === 'DELETE') { db.deleteWakeLog(); return send(res, 200, { ok: true }); }
    const wl = p.match(/^\/api\/wake\/log\/(\d+)$/);
    if (wl && method === 'DELETE') { db.deleteWakeLog(Number(wl[1])); return send(res, 200, { ok: true }); }
    if (p === '/api/wake/barge' && method === 'POST') {
      const heard = String((await readJson(req)).heard ?? '').replace(/[\u0000-\u001f]/g, ' ').trim();
      if (!heard) return send(res, 400, { error: '들린 말이 없습니다' });
      db.logWake('barge', heard, 1);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/wake/false' && method === 'POST') {
      // 방금 깨어난 말을 "잘못 깬 것"으로 기록 (2분이 지났으면 기록할 것 없음)
      if (!lastWake || Date.now() - lastWake.ts > 120000) return send(res, 200, { logged: false });
      db.logWake('false', lastWake.heard, lastWake.score);
      const heard = lastWake.heard;
      lastWake = null;
      return send(res, 200, { logged: true, heard });
    }

    // ----- 업데이트 (PC에서만) -----
    if (p.startsWith('/api/update/')) {
      if (desktopOnly()) return;
      try {
        if (p === '/api/update/status' && method === 'GET') return send(res, 200, updater.status());
        if (p === '/api/update/setting' && method === 'POST') {
          const on = (await readJson(req)).enabled === true;
          const st = updater.setEnabled(on);
          return send(res, 200, on ? await updater.check() : st);
        }
        if (p === '/api/update/check' && method === 'POST') return send(res, 200, await updater.check(true));
        if (p === '/api/update/download' && method === 'POST') return send(res, 200, await updater.download());
        if (p === '/api/update/cancel' && method === 'POST') { updater.cancel(); return send(res, 200, updater.status()); }
      } catch (e: any) { return send(res, 400, { error: e.message }); }
      return send(res, 404, { error: '없는 API: ' + p });
    }

    // ----- 내 데이터 (PC에서만) -----
    if (p.startsWith('/api/data/')) {
      if (desktopOnly()) return;
      try {
        if (p === '/api/data/summary' && method === 'GET') return send(res, 200, data.summary());
        if (p === '/api/data/backups/preview' && method === 'GET') return send(res, 200, { files: data.pruneCandidates(Number(url.searchParams.get('keep') ?? 0)) });
        if (p === '/api/data/backups/keep' && method === 'POST') { const b = await readJson(req); return send(res, 200, data.setBackupKeep(b.keep, b.confirm === true)); }
        if (p === '/api/data/export' && method === 'GET') {
          const out = data.exportData(url.searchParams.get('recordings') === '1', VERSION);
          const day = new Date().toISOString().slice(0, 10);
          return send(res, 200, out, { 'content-disposition': `attachment; filename="jarvis-data-${day}.json"` });
        }
        const readImport = async () => { const buf = await readBody(req, 64 * 1024 * 1024); try { return JSON.parse(buf.toString('utf8')); } catch { throw new Error('가져올 수 없는 파일입니다: JSON이 아님'); } };
        if (p === '/api/data/import/preview' && method === 'POST') return send(res, 200, data.preview(await readImport()));
        if (p === '/api/data/import' && method === 'POST') {
          const mode = url.searchParams.get('mode') as any;
          const r = data.importData(await readImport(), mode, url.searchParams.get('confirm') === '1', url.searchParams.get('recordings') === '1');
          broadcast({ type: 'sync', settings: db.getSettings(), dictionary: db.listDictionary(), history: db.recentHistory(50), profile: db.getProfile() });
          broadcast({ type: 'memories', memories: db.listMemories() });
          broadcast({ type: 'memos', memos: db.listMemos() });
          return send(res, 200, r);
        }
        if (p === '/api/data/reset' && method === 'POST') {
          const b = await readJson(req);
          const r = data.resetAll(b.confirm, b.recordings === true);
          for (const [ws, who2] of clients) if (who2.kind === 'device') ws.close(4001, 'revoked');
          broadcast({ type: 'history-cleared' });
          broadcast({ type: 'sync', settings: db.getSettings(), dictionary: [], history: [], profile: {} });
          broadcast({ type: 'memories', memories: [] });
          broadcast({ type: 'memos', memos: [] });
          broadcast({ type: 'reminders', reminders: [] });
          broadcast({ type: 'devices', devices: [] });
          return send(res, 200, r);
        }
      } catch (e: any) {
        if (e instanceof ConfirmRequired) return send(res, 409, { error: e.message, files: e.files, confirmRequired: true });
        return send(res, 400, { error: e.message });
      }
      return send(res, 404, { error: '없는 API: ' + p });
    }

    if (p === '/api/profile' && method === 'GET') return send(res, 200, db.getProfile());
    if (p === '/api/profile' && method === 'POST') {
      const b = await readJson(req);
      for (const [k, v] of Object.entries(b)) if (/^[a-zA-Z0-9_.-]{1,40}$/.test(k)) db.setProfile(k, v);
      broadcast({ type: 'profile', profile: db.getProfile() });
      return send(res, 200, db.getProfile());
    }

    // ----- 음성 인식 -----
    if (p === '/api/stt' && method === 'POST') {
      const body = await readBody(req);
      const mode = url.searchParams.get('mode') ?? 'utterance';
      let audio = decodeWav(new Uint8Array(body));
      audio = resample(audio, 16000);
      const level = rms(audio.samples);
      const wav = encodeWav({ sampleRate: 16000, samples: normalizePeak(audio.samples) });
      const s = db.getSettings();
      if (s.voice.saveRecordingsConsent) {
        const dir = join(opts.dataDir, 'recordings');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `${Date.now()}.wav`), wav);
      }
      let raw = '';
      // 화면이 닫히거나 연결이 끊기면 인식 차례가 와도 건너뛴다
      const ac = new AbortController();
      res.on('close', () => { if (!res.writableEnded) ac.abort(); });
      const dict = db.listDictionary();
      // 발음 사전에서 호출어로 확인된 변형 발음 (예: "차비스 → 자비스", "프라이 데이 → 프라이데이")
      const wakeSet = new Set(s.voice.wakeWords.map((w) => w.replace(/\s/g, '')));
      const variants = dict.filter((d) => wakeSet.has(d.intended.replace(/\s/g, ''))).map((d) => d.heard);
      const seconds = audio.samples.length / 16000;
      const recognize = async (engine: WhisperEngine) => {
        const r = await engine.transcribe(wav, sttPrompt(mode), seconds, ac.signal);
        const p = postProcessTranscript(r, { dictionary: dict, phrases: db.frequentPhrases(), correction: s.voice.pronunciationCorrection });
        const wake = detectWakeWord(p.text, variants, undefined, s.voice.wakeWords, s.voice.wakeExclude);
        // "깨지 않을 말"은 발음 사전이 호출어로 고치기 전의 들린 그대로에서도 확인 (사전이 "브라이대"를 "프라이데이"로 고쳐도 깨지 않게)
        if (wake.found && hasExcludedWake(r, s.voice.wakeExclude)) { wake.found = false; wake.rest = ''; }
        return { raw: r, ...p, wake };
      };
      let result: Awaited<ReturnType<typeof recognize>>;
      let wakeStage: 'light' | 'confirm' | 'main' | undefined;
      try {
        if ((mode === 'wake' || mode === 'wake-test') && useLightWake()) {
          // 1단계: 가벼운 base 모델로 확인 (small보다 약 3배 빠름)
          result = await recognize(wakeEngine);
          wakeStage = 'light';
          // 2단계: 호출어로 들렸거나 "자비수"처럼 애매하면 주 모델로 다시 확인 (오감지·놓침 방지)
          if (result.wake.found || result.wake.score >= WAKE_CONFIRM_SCORE) {
            const light = result;
            result = await recognize(whisper);
            wakeStage = 'confirm';
            if (!result.wake.found && light.wake.found && isShort(light.text) && isShort(result.text) && result.wake.score >= WAKE_AGREE_SCORE) result = light;
          }
        } else {
          result = await recognize(whisper);
          if (mode === 'wake' || mode === 'wake-test') wakeStage = 'main';
        }
      } catch (e: any) {
        if (ac.signal.aborted) { res.destroy(); return; }
        return send(res, 503, { error: e.message });
      }
      if (wakeStage) wakeStats[wakeStage]++;
      if (mode === 'wake') {
        // (호출어 등록 연습(wake-test)은 기록하지 않음)
        // 깨어난 말은 잠시 기억 ("방금은 부른 게 아니야"에 씀), 거의 호출어였지만 인정하지 않은 말은 기록
        if (result.wake.found) lastWake = { heard: result.text, score: result.wake.score, ts: Date.now() };
        else if (result.wake.score >= WAKE_NEAR_LOG && result.text) db.logWake('near', result.text, result.wake.score);
      }
      for (const c of result.corrections) if (c.kind !== 'phrase') db.bumpDictionary(c.from);
      if (result.text) db.logRecognition(result.raw, result.text);
      return send(res, 200, { mode, raw: result.raw, text: result.text, corrections: result.corrections, complete: isSentenceComplete(result.text), wake: result.wake, wakeStage, level, seconds });
    }

    // ----- 음성 합성 -----
    if (p === '/api/tts' && method === 'POST') {
      const b = await readJson(req);
      const s = db.getSettings();
      const voice = { ...s.voice, ...(b.preview ?? {}) };
      try {
        const r = await tts.synthesize(String(b.text ?? ''), voice);
        if (!r) return send(res, 204, {});
        return send(res, 200, r.wav, { 'content-type': 'audio/wav', 'x-tts-engine': r.engine, 'x-tts-voice': encodeURIComponent(r.voiceName) });
      } catch (e: any) {
        return send(res, 500, { error: e.message });
      }
    }
    if (p === '/api/voices') return send(res, 200, await tts.listVoices());

    // ----- 시작 마법사 (어디까지 했는지만 저장. 음성은 저장하지 않음) -----
    if (p === '/api/setup' && method === 'GET') {
      if (desktopOnly()) return;
      const w = setupState();
      return send(res, 200, { ...w, autoOpen: !!opts.setupWizard && !w.finishedAt && !w.existing && !(w.laterAt && w.laterAt >= startedAt) });
    }
    if (p === '/api/setup' && method === 'PUT') {
      if (desktopOnly()) return;
      const b = await readJson(req);
      const w = setupState();
      if (b.steps && typeof b.steps === 'object') for (const k of SETUP_STEPS) if (['done', 'skipped'].includes(b.steps[k])) w.steps[k] = b.steps[k];
      if (SETUP_STEPS.includes(b.current)) w.current = b.current;
      if (b.later === true) w.laterAt = Date.now();
      if (b.finished === true) w.finishedAt = Date.now();
      if (b.restart === true) { w.finishedAt = null; w.current = SETUP_STEPS[0]; }
      db.setMeta('setupWizard', JSON.stringify(w));
      return send(res, 200, w);
    }

    // ----- 날씨 설정 (켜기·지역 바꾸기는 PC에서만, 켤 때 동의 필요) -----
    if (p === '/api/weather/settings' && method === 'GET') {
      const w = weatherSettings();
      return send(res, 200, { enabled: w.enabled, placeId: w.placeId, name: w.name, lat: w.lat, lon: w.lon, consentAt: w.consentAt, places: PLACES, consentText: WEATHER_CONSENT_TEXT });
    }
    if (p === '/api/weather/settings' && method === 'PUT') {
      if (desktopOnly()) return;
      const b = await readJson(req);
      const w = weatherSettings();
      if (b.enabled === false) { db.setMeta('weather', JSON.stringify({ ...w, enabled: false })); weatherCache = null; return send(res, 200, { ...w, enabled: false }); }
      let place: { id: string; name: string; lat: number; lon: number } | undefined = PLACES.find((x) => x.id === b.placeId);
      if (!place && typeof b.lat === 'number' && typeof b.lon === 'number' && Math.abs(b.lat) <= 90 && Math.abs(b.lon) <= 180) place = { id: 'custom', name: String(b.name ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 20) || '내 지역', lat: round2(b.lat), lon: round2(b.lon) };
      if (!place && w.lat != null) place = { id: w.placeId, name: w.name, lat: w.lat, lon: w.lon! };
      if (!place) return send(res, 400, { error: '지역을 골라 주세요' });
      // 처음 켤 때는 안내를 보고 동의해야 함
      if (b.enabled === true && !w.consentAt && b.consent !== true) return send(res, 400, { error: '날씨를 켜려면 안내를 읽고 동의해 주세요' });
      const next = { enabled: b.enabled === true ? true : w.enabled, placeId: place.id, name: place.name, lat: round2(place.lat), lon: round2(place.lon), consentAt: b.consent === true ? Date.now() : w.consentAt };
      db.setMeta('weather', JSON.stringify(next));
      weatherCache = null;
      return send(res, 200, next);
    }
    if (p === '/api/weather' && method === 'GET') {
      const day = Math.max(0, Math.min(2, Number(url.searchParams.get('day') ?? 0) | 0));
      const got = await weatherData();
      if (got === 'off') return send(res, 200, { enabled: false, text: WEATHER_OFF });
      if (got === 'fail') return send(res, 200, { enabled: true, ok: false, text: WEATHER_FAIL });
      return send(res, 200, { enabled: true, ok: true, text: composeWeather(got.data, { dayOffset: day, focus: 'general' }, got.name), requests: weatherRequests });
    }

    // ----- 실기 점검 도우미 (결과는 PC 데이터 폴더에만) -----
    if (p === '/api/check' && method === 'GET') return send(res, 200, { items: CHECK_ITEMS, results: checkResults() });
    const chk = p.match(/^\/api\/check\/item\/([\w-]+)$/);
    if (chk && method === 'PUT') {
      const item = CHECK_ITEMS.find((i) => i.id === chk[1]);
      if (!item) return send(res, 404, { error: '없는 점검 항목입니다' });
      // iPhone은 iPhone 항목만 기록할 수 있음
      if (who.kind === 'device' && item.device !== 'iphone') return send(res, 403, { error: 'PC에서 기록하는 항목입니다' });
      const r = sanitizeResult(item.id, await readJson(req), who.kind === 'device' ? who.name : 'PC');
      if (!r) return send(res, 400, { error: '결과를 알 수 없습니다' });
      const all = { ...checkResults(), [item.id]: r };
      db.setMeta('checkResults', JSON.stringify(all));
      broadcast({ type: 'check', results: all });
      return send(res, 200, all);
    }
    if (chk && method === 'DELETE') {
      if (desktopOnly()) return;
      const all = checkResults(); delete all[chk[1]];
      db.setMeta('checkResults', JSON.stringify(all));
      broadcast({ type: 'check', results: all });
      return send(res, 200, all);
    }
    if (p === '/api/check' && method === 'DELETE') {
      if (desktopOnly()) return;
      if ((await readJson(req)).confirm !== true) return send(res, 400, { error: '확인이 필요합니다' });
      db.setMeta('checkResults', '{}');
      broadcast({ type: 'check', results: {} });
      return send(res, 200, {});
    }
    const auto = p.match(/^\/api\/check\/auto\/(\w+)$/);
    if (auto && method === 'POST') {
      if (desktopOnly()) return;
      return send(res, 200, await autoCheck(auto[1]));
    }
    if (p === '/api/check/report' && method === 'POST') {
      if (desktopOnly()) return;
      const now = new Date();
      const content = checkReport(checkResults(), { version: VERSION, date: now, device: `${process.platform} · CPU ${cpus().length}개 · 메모리 ${Math.round(totalmem() / 1073741824)}GB` });
      const file = join(opts.dataDir, reportFileName(now));
      writeFileSync(file, content, 'utf8');
      log('점검 결과 저장:', file);
      return send(res, 200, { file, content });
    }

    // ----- AI 대화 (스트리밍) -----
    if (p === '/api/chat' && method === 'POST') {
      const b = await readJson(req);
      const text = String(b.text ?? '').trim().slice(0, 2000);
      if (!text) return send(res, 400, { error: '내용이 없습니다' });
      // 날씨 질문은 AI에 보내지 않음 (실제 자료로만 답하고, 꺼져 있으면 꺼져 있다고)
      const wa = b.mode === 'easier' ? null : await weatherAnswer(text);
      if (wa) {
        const source = who.kind === 'device' ? `iphone:${who.name}` : 'desktop';
        broadcast({ type: 'history', row: db.addHistory('user', text, source) });
        broadcast({ type: 'history', row: db.addHistory('assistant', wa, source) });
        res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
        res.write(JSON.stringify({ type: 'sentence', text: wa }) + '\n');
        return void res.end(JSON.stringify({ type: 'done', reply: wa, model: 'weather' }) + '\n');
      }
      const s = db.getSettings();
      const st = await ollamaStatus(s.ai);
      if (!st.ok || !st.model) return send(res, 503, { error: st.detail });
      const source = who.kind === 'device' ? `iphone:${who.name}` : 'desktop';
      const history = db.recentHistory(s.ai.historyTurns * 2);
      const memo = memoryPrompt(db.listMemories(), db.getMeta('historySummary'));
      // 시스템 프롬프트에는 바뀌지 않는 내용만 둔다. 현재 시각처럼 매번 바뀌는 내용은 마지막 질문에 붙인다:
      // 앞부분(시스템 프롬프트 + 대화 기록)이 지난번과 같으면 Ollama가 계산을 재사용해 첫 문장이 빨라진다
      const messages: ChatMessage[] = [{ role: 'system', content: s.ai.systemPrompt + '\n' + NO_WEATHER_GUESS + (memo ? '\n\n' + memo : '') }];
      for (const h of history) messages.push({ role: h.role, content: h.text });
      const now = new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'full', timeStyle: 'short' });
      let userContent = text;
      if (b.mode === 'easier') userContent = `${text}\n(방금 답변을 초등학생도 이해할 수 있게 더 쉽고 짧게 다시 설명해 주세요.)`;
      messages.push({ role: 'system', content: `현재 시각: ${now}` });
      messages.push({ role: 'user', content: userContent });
      const userRow = db.addHistory('user', text, source);
      db.rememberPhrase(text);
      broadcast({ type: 'history', row: userRow });
      res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
      const ac = new AbortController();
      activeChats.add(ac);
      req.on('close', () => { if (!res.writableEnded) ac.abort(); });
      try {
        const reply = await chatStream(s.ai, st.model, messages, (sentence) => res.write(JSON.stringify({ type: 'sentence', text: sentence }) + '\n'), ac.signal);
        const row = db.addHistory('assistant', reply, source);
        broadcast({ type: 'history', row });
        res.end(JSON.stringify({ type: 'done', reply, model: st.model }) + '\n');
      } catch (e: any) {
        res.end(JSON.stringify({ type: 'error', message: ac.signal.aborted ? '중단됨' : e.message }) + '\n');
      } finally { activeChats.delete(ac); }
      return;
    }

    // ----- 명령 / 긴급 정지 -----
    if (p === '/api/command' && method === 'POST') {
      const b = await readJson(req);
      const cmd = String(b.cmd ?? '');
      if (who.kind === 'device' && !DEVICE_COMMANDS.has(cmd)) return send(res, 403, { error: 'PC에서만 가능한 명령입니다' });
      bus.emit('command', { cmd, args: b.args ?? {}, from: who.kind });
      broadcast({ type: 'command', cmd, args: b.args ?? {}, from: who.kind });
      return send(res, 200, { ok: true });
    }
    if (p === '/api/emergency-stop' && method === 'POST') {
      for (const ac of activeChats) ac.abort();
      activeChats.clear();
      bus.emit('emergency-stop');
      broadcast({ type: 'emergency-stop' });
      return send(res, 200, { ok: true });
    }

    // ----- iPhone 연결 -----
    if (p === '/api/pair/start' && method === 'POST') {
      if (desktopOnly()) return;
      if (!mobileInfo.running) return send(res, 503, { error: 'iPhone 연결 서버가 꺼져 있습니다: ' + mobileInfo.error });
      pairing = { code: String(randomInt(100000, 1000000)), expires: Date.now() + 5 * 60000, attempts: 0 };
      const s = db.getSettings();
      const host = s.mobile.vpnHost || mobileInfo.ips[0] || 'localhost';
      const pairUrl = `https://${host}:${mobileInfo.httpsPort}/?pair=${pairing.code}`;
      const certUrl = `http://${mobileInfo.ips[0] ?? 'localhost'}:${mobileInfo.certPort}/`;
      const qr = await QRCode.toString(pairUrl, { type: 'svg', margin: 1, color: { dark: '#000000', light: '#ffffff' } });
      const certQr = await QRCode.toString(certUrl, { type: 'svg', margin: 1 });
      return send(res, 200, { code: pairing.code, url: pairUrl, certUrl, qr, certQr, expires: pairing.expires, ips: mobileInfo.ips });
    }
    if (p === '/api/devices' && method === 'GET') return send(res, 200, db.listDevices());
    const devm = p.match(/^\/api\/devices\/([\w-]+)$/);
    if (devm && method === 'DELETE') {
      const target = devm[1] === 'me' && who.kind === 'device' ? who.id : devm[1];
      if (who.kind === 'device' && who.id !== target) return send(res, 403, { error: '권한 없음' });
      db.removeDevice(target);
      kick(target);
      broadcast({ type: 'devices', devices: db.listDevices() });
      return send(res, 200, { ok: true });
    }
    if (p === '/api/sync' && method === 'POST') {
      const payload = { type: 'sync', settings: db.getSettings(), dictionary: db.listDictionary(), history: db.recentHistory(50), profile: db.getProfile() };
      broadcast(payload);
      return send(res, 200, payload);
    }
    return send(res, 404, { error: '없는 API: ' + p });
  }

  function makeHandler(isMobile: boolean) {
    return async (req: http.IncomingMessage, res: http.ServerResponse) => {
      try {
        // 데스크톱 서버는 127.0.0.1/localhost 주소로 온 요청만 받음 (DNS 리바인딩: 다른 사이트 주소가 127.0.0.1을 가리키게 하는 공격 차단)
        if (!isMobile && !isLocalHost(req.headers.host)) return send(res, 403, { error: '허용되지 않은 주소' });
        const url = new URL(req.url ?? '/', 'http://x');
        if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url, isMobile);
        if (isMobile && (url.pathname === '/overlay.html' || url.pathname === '/panel.html')) return send(res, 404, { error: '없음' });
        return serveStatic(res, url.pathname, isMobile);
      } catch (e: any) {
        log('요청 오류', e?.message);
        if (!res.headersSent) send(res, 500, { error: e?.message ?? '서버 오류' });
        else res.end();
      }
    };
  }

  function isLocalHost(host: string | undefined) {
    const h = (host ?? '').toLowerCase().replace(/:\d+$/, '');
    return h === '127.0.0.1' || h === 'localhost' || h === '[::1]';
  }

  function attachWs(server: http.Server | https.Server, isMobile: boolean) {
    const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    server.on('upgrade', (req, socket, head) => {
      if (!isMobile && !isLocalHost(req.headers.host)) return socket.destroy();
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname !== '/ws') return socket.destroy();
      const who = authenticate(url.searchParams.get('token'));
      if (!who) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
      wss.handleUpgrade(req, socket, head, (ws) => {
        clients.set(ws, who);
        ws.send(JSON.stringify({ type: 'hello', version: VERSION, principal: who.kind, settings: db.getSettings(), dictionary: db.listDictionary(), history: db.recentHistory(50), profile: db.getProfile(), devices: db.listDevices(), reminders: db.pendingReminders(), memos: db.listMemos(), memories: db.listMemories() }));
        broadcast({ type: 'clients', count: clients.size, devices: [...clients.values()].filter((c) => c.kind === 'device').map((c: any) => c.name) });
        // 너무 큰 메시지 등 연결 오류: 처리하지 않으면 서버 전체가 멈출 수 있다.
        // ws 라이브러리가 알맞은 종료 코드(예: 1009)를 보내고 그 연결만 닫으므로 여기서는 오류만 받아 둔다
        // (바로 terminate하면 Windows에서 종료 코드가 전달되기 전에 연결이 끊김)
        ws.on('error', () => {});
        let alive = true;
        ws.on('pong', () => { alive = true; });
        const ping = setInterval(() => { if (!alive) return ws.terminate(); alive = false; ws.ping(); }, 15000);
        ws.on('message', (data) => {
          try {
            const m = JSON.parse(String(data));
            if (m.type === 'state') broadcast({ type: 'state', from: who.kind === 'device' ? who.name : 'desktop', state: m.state, text: typeof m.text === 'string' ? m.text.slice(0, 300) : undefined }, ws);
          } catch { /* 무시 */ }
        });
        ws.on('close', () => {
          clearInterval(ping);
          clients.delete(ws);
          broadcast({ type: 'clients', count: clients.size, devices: [...clients.values()].filter((c) => c.kind === 'device').map((c: any) => c.name) });
        });
      });
    });
  }

  // ---------- 데스크톱 서버 (127.0.0.1 전용) ----------
  const desktopServer = http.createServer(makeHandler(false));
  attachWs(desktopServer, false);
  await new Promise<void>((r, j) => { desktopServer.once('error', j); desktopServer.listen(opts.desktopPort ?? 0, '127.0.0.1', () => r()); });
  const desktopPort = (desktopServer.address() as any).port as number;
  const desktopUrl = `http://127.0.0.1:${desktopPort}`;
  log('데스크톱 서버:', desktopUrl);

  // ---------- iPhone 서버 (내부망 HTTPS) ----------
  const mobileInfo = { running: false, httpsPort: 0, certPort: 0, ips: [] as string[], error: '' };
  let mobileServer: https.Server | null = null;
  let certServer: http.Server | null = null;
  if (opts.enableMobile !== false && settings0.mobile.enabled) {
    try {
      const certs = ensureCertificates(join(opts.dataDir, 'certs'), [settings0.mobile.vpnHost]);
      mobileServer = https.createServer({ key: certs.key, cert: certs.cert }, makeHandler(true));
      attachWs(mobileServer, true);
      const hp = opts.mobilePortOverride ?? settings0.mobile.httpsPort;
      await new Promise<void>((r, j) => { mobileServer!.once('error', j); mobileServer!.listen(hp, '0.0.0.0', () => r()); });
      mobileInfo.httpsPort = (mobileServer.address() as any).port;
      // 인증서 설치 안내 페이지 (HTTP, 인증서 파일만 제공)
      certServer = http.createServer((req, res) => {
        const u = new URL(req.url ?? '/', 'http://x');
        if (u.pathname === '/JARVIS_CA.crt' || u.pathname === '/JARVIS_CA.cer') {
          res.writeHead(200, { 'content-type': 'application/x-x509-ca-cert', 'content-disposition': 'attachment; filename="JARVIS_CA.crt"' });
          return res.end(certs.caCertDer);
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(certGuideHtml(mobileInfo.httpsPort, certs.ips));
      });
      const cp = opts.certPortOverride ?? settings0.mobile.certPort;
      await new Promise<void>((r, j) => { certServer!.once('error', j); certServer!.listen(cp, '0.0.0.0', () => r()); });
      mobileInfo.certPort = (certServer.address() as any).port;
      mobileInfo.ips = certs.ips.length ? certs.ips : lanAddresses();
      mobileInfo.running = true;
      log('iPhone 서버:', mobileInfo.ips.map((ip) => `https://${ip}:${mobileInfo.httpsPort}`).join(', '));
    } catch (e: any) {
      mobileInfo.error = e?.code === 'EADDRINUSE' ? '포트가 이미 사용 중입니다 (설정에서 포트를 바꾸세요)' : String(e?.message ?? e);
      log('iPhone 서버 시작 실패:', mobileInfo.error);
    }
  }

  // ---------- 알람 스케줄러 (재시작해도 유지) ----------
  // 꺼져 있는 동안 지난 알림: 12시간 이내면 "놓친 알림"으로 바로 알리고, 그보다 오래되면 조용히 정리
  // 반복 알람은 기록을 남기지 않고 다음 시각으로 옮김 (여러 번 놓쳐도 쌓이지 않음)
  // 반복 알람은 "가장 최근에 놓친 회차"가 12시간 이내인지로 판단 (사흘 꺼져 있었어도 오늘 아침 것은 알림)
  for (const r of db.dueReminders(Date.now())) {
    const h = new Date(r.due).getHours(), m = new Date(r.due).getMinutes();
    const latest = r.repeat ? lastOccurrence(r.repeat, h, m, Date.now()) ?? r.due : r.due;
    if (Date.now() - latest <= 12 * 3600000) continue;
    if (r.repeat) db.moveReminder(r.id, nextOccurrence(r.repeat, h, m, Date.now()));
    else db.markReminderFired(r.id);
  }
  const schedulerStart = Date.now();
  const fireDue = () => {
    // 시작 직후에는 화면(오버레이/iPhone)이 연결될 때까지 최대 20초 기다렸다가 알린다 (아무도 못 듣는 알림 방지)
    if (clients.size === 0 && Date.now() - schedulerStart < 20000) return;
    for (const r of db.dueReminders(Date.now())) {
      // 반복 알람: 지금 이후의 다음 회차로 옮김 → 꺼져 있는 동안 여러 번 지났어도 한 번만 알림
      if (r.repeat) db.moveReminder(r.id, nextOccurrence(r.repeat, new Date(r.due).getHours(), new Date(r.due).getMinutes(), Date.now()));
      else db.markReminderFired(r.id);
      const missed = Date.now() - r.due > 60000;
      broadcast({ type: 'reminder', reminder: r, missed });
      broadcast({ type: 'reminders', reminders: db.pendingReminders() });
      bus.emit('reminder', { reminder: r, missed });
      log('알림:', r.label);
    }
  };
  // AI 엔진(Ollama) 상태 감시: 꺼지거나 다시 켜지면 알림 (상태가 바뀔 때만, 처음부터 없던 경우에는 알리지 않음)
  let aiOk: boolean | null = null;
  const watchAi = async () => {
    const st = await ollamaStatus(db.getSettings().ai).catch(() => ({ ok: false }) as any);
    if (aiOk === true && !st.ok) aiDowns++;
    if (aiOk === true && !st.ok) notice('AI 엔진(Ollama)이 꺼졌습니다. 대화는 안 되지만 알람·메모·음성 인식은 계속 동작합니다. Ollama를 다시 켜 주세요.');
    if (aiOk === false && st.ok) notice('AI 엔진(Ollama)이 다시 연결되었습니다.', 'info');
    aiOk = st.ok;
  };
  const aiWatch = setInterval(() => { watchAi().catch(() => {}); }, opts.aiWatchMs ?? 60000);
  aiWatch.unref?.();
  watchAi().catch(() => {});

  const scheduler = setInterval(fireDue, 1000);

  // 음성 인식 엔진 미리 시작 (실패해도 앱은 계속)
  whisper.ensureRunning().then(() => log('음성 인식 엔진 준비됨'), (e) => log('음성 인식 엔진:', e.message));

  return {
    db, data, updater, bus, whisper, wakeEngine, wakeStats, tts, desktopToken, desktopUrl, desktopPort, mobileInfo, broadcast,
    async close() {
      clearInterval(scheduler);
      clearInterval(aiWatch);
      updater.stop();
      whisper.dispose();
      wakeEngine.dispose();
      for (const ws of clients.keys()) ws.terminate();
      for (const ac of activeChats) ac.abort();
      // 처리 중인 요청·열어 둔 연결(keep-alive)이 끝나기를 기다리지 않고 닫는다 (기다리면 프로그램이 꺼지지 않고 멈출 수 있음)
      const servers = [desktopServer, mobileServer, certServer].filter(Boolean) as Array<http.Server | https.Server>;
      const closing = Promise.all(servers.map((s) => new Promise((r) => s.close(() => r(null)))));
      for (const s of servers) s.closeAllConnections();
      await closing;
      db.close();
    },
  };
}

export type JarvisServer = Awaited<ReturnType<typeof createJarvisServer>>;

function certGuideHtml(port: number, ips: string[]) {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>자비스 iPhone 보안 인증서</title><style>body{font-family:-apple-system,sans-serif;background:#020617;color:#e0f2fe;padding:20px;font-size:19px;line-height:1.6}
a.b{display:block;background:#38bdf8;color:#020617;text-align:center;padding:18px;border-radius:14px;font-weight:700;text-decoration:none;margin:16px 0}
li{margin:8px 0}</style></head><body><h1>J.A.R.V.I.S 보안 연결 준비</h1>
<p>iPhone에서 마이크를 사용하려면 보안 연결(HTTPS)이 필요합니다. 아래 순서대로 한 번만 설정하세요.</p>
<a class="b" href="/JARVIS_CA.crt">1. 자비스 인증서 내려받기</a>
<ol><li>"허용"을 누르면 프로파일이 다운로드됩니다.</li>
<li><b>설정 앱 → 프로파일이 다운로드됨 → 설치</b></li>
<li><b>설정 → 일반 → 정보 → 인증서 신뢰 설정</b>에서 "ASTRA JARVIS Local CA"를 켭니다.</li>
<li>PC 자비스 화면의 QR코드를 iPhone 카메라로 찍으면 연결됩니다.</li></ol>
${ips.map((ip) => `<a class="b" href="https://${ip}:${port}/">2. 자비스 열기 (${ip})</a>`).join('')}
</body></html>`;
}
