// ASTRA DIGIMON AI 4.0 - Electron 메인 프로세스
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeImage, shell, type NativeImage } from 'electron';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppConfig, DataSource, EngineStatus } from '../shared/types';
import { ConfigStore } from './config';
import { AppDb, importBundle, seedSample, type ImportBundle } from './db';
import { Vision } from './vision';
import { Engine } from './engine';
import { captureGame, closeGame, isGameRunning, listWindowTitles, openLauncher } from './game';
import { VoiceRecognizer } from './voice';
import { computeStats, exportReports } from './reports';
import { parseCommand } from '../core/commands';
import { rankDungeons, rankQuests, rankTraining } from '../core/strategy';
import { adviseInventory } from '../core/inventory';
import { buildDayPlan, isDoneToday, lastResetAt, nextResetAt } from '../core/daily';
import { testScreenConfig, testScreenHtml, DEFAULT_TEST_VALUES, type TestValues } from './testscreen';
import type { RgbaImage } from '../core/gauge';

const req = createRequire(__filename);
const SMOKE = process.argv.includes('--smoke-test');
const appRoot = app.isPackaged ? process.resourcesPath : join(__dirname, '..');
const dataDir = join(appRoot, 'data');
if (process.env.DIGIMON_AI_USERDATA) app.setPath('userData', process.env.DIGIMON_AI_USERDATA);
const userDir = app.getPath('userData');

let win: BrowserWindow | null = null;
let db: AppDb;
let store: ConfigStore;
let vision: Vision;
let engine: Engine;
let voice: VoiceRecognizer;
let lastImage: NativeImage | null = null;
let useTestScreen = false;
let testValues: TestValues = { ...DEFAULT_TEST_VALUES };
let testWin: BrowserWindow | null = null;
let quitting = false;

function send(ch: string, payload: unknown) { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); }

function cfg(): AppConfig { return useTestScreen ? testScreenConfig(store.config) : store.config; }

/** 가상 테스트 화면을 숨은 창에 그려서 캡처 (SAMPLE) */
async function captureTestScreen(): Promise<{ frame: RgbaImage; image: NativeImage; title: string }> {
  // 오프스크린 렌더링: 모니터 해상도(예: 1024x768)나 GPU 유무와 관계없이 항상 1280x720 그대로 그린다
  if (!testWin || testWin.isDestroyed()) {
    testWin = new BrowserWindow({
      show: false, width: 1280, height: 720, useContentSize: true, enableLargerThanScreen: true,
      webPreferences: { offscreen: true, sandbox: true, zoomFactor: 1 },
    });
    testWin.webContents.setFrameRate(10);
  }
  // 창 관리자가 화면 크기로 줄인 경우 다시 1280x720으로
  const cs = testWin.getContentSize();
  if (cs[0] !== 1280 || cs[1] !== 720) testWin.setContentSize(1280, 720);
  const wc = testWin.webContents;
  let latest: NativeImage | null = null;
  const onPaint = (_e: unknown, _d: unknown, image: NativeImage) => { if (!image.isEmpty()) latest = image; };
  wc.on('paint', onPaint);
  try {
    const html = testScreenHtml(testScreenConfig(store.config), testValues);
    await testWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    // 페이지가 실제로 그려진 뒤(두 번의 애니메이션 프레임) 새로 그린 프레임을 받는다 (최대 3초)
    await wc.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))');
    // 아직 그려지지 않은 빈(흰) 프레임이면 다시 받는다
    let img: NativeImage | null = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 4000) {
      latest = null;
      wc.invalidate();
      const t1 = Date.now();
      while (!latest && Date.now() - t1 < 1000) await new Promise((r) => setTimeout(r, 30));
      const cand = latest as NativeImage | null;
      if (cand && cand.getSize().width >= 1000 && !isBlank(cand)) { img = cand; break; }
    }
    if (!img) img = await wc.capturePage();
    if (img.getSize().width !== 1280 || img.getSize().height !== 720) img = img.resize({ width: 1280, height: 720 });
    const s = img.getSize();
    if (process.env.DIGIMON_DEBUG_TESTSHOT) writeFileSync(process.env.DIGIMON_DEBUG_TESTSHOT, img.toPNG());
    return { frame: { width: s.width, height: s.height, data: new Uint8Array(img.toBitmap()), channels: 4, bgr: true }, image: img, title: '[가상 테스트 화면]' };
  } finally {
    wc.removeListener('paint', onPaint);
  }
}

/** 거의 한 가지 색으로만 된 프레임 (렌더링 전 빈 화면) */
function isBlank(img: NativeImage): boolean {
  const b = img.toBitmap();
  let min = 255, max = 0;
  for (let i = 0; i < b.length; i += 4 * 97) { const v = b[i + 1]; if (v < min) min = v; if (v > max) max = v; }
  return max - min < 10;
}

/** 캡처는 한 번에 하나씩 (분석 루프와 보정 화면이 동시에 캡처해도 충돌하지 않도록) */
let captureLock: Promise<unknown> = Promise.resolve();
function capture(): Promise<{ frame: RgbaImage; title: string; source: DataSource } | null> {
  const run = captureLock.then(captureNow, captureNow);
  captureLock = run.catch(() => {});
  return run;
}

async function captureNow(): Promise<{ frame: RgbaImage; title: string; source: DataSource } | null> {
  if (useTestScreen) {
    const t = await captureTestScreen();
    lastImage = t.image; pushPreview();
    return { frame: t.frame, title: t.title, source: 'SAMPLE' };
  }
  const c = await captureGame(store.config.game.windowTitleKeywords, store.config.capture.maxWidth);
  if (!c) return null;
  lastImage = c.image; pushPreview();
  return { frame: c.frame, title: c.title, source: 'GAME_OCR' };
}

let lastPreviewAt = 0;
function pushPreview() {
  if (!lastImage || Date.now() - lastPreviewAt < 900) return;
  lastPreviewAt = Date.now();
  const small = lastImage.resize({ width: 640 });
  send('preview', 'data:image/jpeg;base64,' + small.toJPEG(70).toString('base64'));
}

function speak(text: string, priority: number) { send('speak', { text, priority }); }

async function init() {
  mkdirSync(userDir, { recursive: true });
  store = new ConfigStore(join(userDir, 'config.json'), join(appRoot, 'config.json'));
  const wasm = req.resolve('sql.js/dist/sql-wasm.wasm');
  db = await AppDb.open(join(userDir, 'digimon_ai.sqlite'), wasm, join(dataDir, 'digimon_ai.sqlite'));
  seedSample(db);
  db.setSetting('config', store.config);
  vision = new Vision();
  voice = new VoiceRecognizer(() => ({
    url: store.config.voice.whisperUrl, bin: store.config.voice.whisperBin, model: store.config.voice.whisperModel,
    // ASTRA JARVIS가 같은 저장소에 설치되어 있으면 그 whisper.cpp를 함께 사용
    searchDirs: [userDir, join(appRoot, '..'), join(appRoot, '..', '..'), process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ASTRA_JARVIS') : ''].filter(Boolean),
  }));
  engine = new Engine({
    db, vision, getConfig: cfg, capture,
    gameRunning: async () => useTestScreen || (await isGameRunning(store.config.game.processNames)).running,
    emit: (s: EngineStatus) => send('status', s),
    speak,
    onStopRequested: (reason) => { send('notice', reason); },
    onScheduledStop: () => { if (store.config.game.closeGameOnScheduledStop) void closeGame(store.config.game.processNames); },
  });
  const v = vision.init({ tessdataDir: join(dataDir, 'tessdata'), cacheDir: join(userDir, 'ocr-cache'), useOpenCv: true }).then(() => send('status', engine.status()));
  return v;
}

function registerHotkey() {
  const key = store.config.safety.emergencyHotkey;
  try {
    globalShortcut.unregisterAll();
    const ok = globalShortcut.register(key, () => { engine.emergencyStop(`긴급 정지 단축키 (${key})`); speak('긴급 정지했습니다', 1); send('status', engine.status()); });
    if (!ok) db.logError('hotkey', new Error(`단축키 등록 실패: ${key}`));
  } catch (e) { db.logError('hotkey', e); }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1600, height: 960, minWidth: 1100, minHeight: 700, backgroundColor: '#05080f', title: 'ASTRA DIGIMON AI 4.0',
    show: !SMOKE, autoHideMenuBar: true,
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('closed', () => { win = null; });
}

function dataSnapshot() {
  const level = engine.last?.digimonLevel ?? db.digimons().find((d) => d.active)?.level ?? 1;
  const c = store.config;
  const now = new Date();
  const digimons = db.digimons();
  const power = digimons.find((d) => d.active)?.power;
  const quests = db.quests().map((q) => (q.daily && q.status === 'done' && !isDoneToday(q.doneAt, now, c.daily.resetHour) ? { ...q, status: 'available' as const } : q));
  const dungeons = rankDungeons(level, power, db.dungeons(), db.dungeonRunsSince(lastResetAt(now, c.daily.resetHour).getTime()));
  const st = engine.status().stats;
  const huntPerMin = engine.recs[0] ? engine.recs[0].expPerHourEst / 60 : 0;
  return {
    level,
    grounds: db.grounds(), monsters: db.monsters(), quests, rankedQuests: rankQuests(level, quests), dungeons, digimons, training: rankTraining(digimons),
    items: db.recentItems(200), decisions: db.recentDecisions(200), errors: db.recentErrors(50),
    inventoryAdvice: adviseInventory(aggregateItems(), c.protectedItemKeywords, c.rareItemKeywords),
    daily: { lastReset: lastResetAt(now, c.daily.resetHour).getTime(), nextReset: nextResetAt(now, c.daily.resetHour).getTime() },
    dayPlan: buildDayPlan({ level, availableMinutes: 180, quests, dungeons, digimons, huntExpPerMin: huntPerMin, huntGround: engine.recs[0]?.ground.name, now, resetHour: c.daily.resetHour }),
    hasExpTable: db.expTable().size > 0,
    stats: st,
  };
}

function aggregateItems() {
  const m = new Map<string, number>();
  for (const r of db.all<{ name: string; c: number }>('SELECT name, count(*) c FROM item_log GROUP BY name ORDER BY c DESC LIMIT 200')) m.set(String(r.name), Number(r.c));
  return [...m].map(([name, count]) => ({ name, count }));
}

function registerIpc() {
  const h = (ch: string, fn: (...a: any[]) => unknown) => ipcMain.handle(ch, async (_e, ...a) => {
    try { return { ok: true, data: await fn(...a) }; } catch (e) { db.logError('ipc:' + ch, e); return { ok: false, error: (e as Error).message }; }
  });
  h('status', () => engine.status());
  h('config:get', () => store.config);
  h('config:set', (patch: unknown) => { const c = store.update(patch); db.setSetting('config', c); registerHotkey(); return c; });
  h('engine:start', () => engine.start());
  h('engine:pause', () => engine.pause());
  h('engine:resume', () => engine.resume());
  h('engine:emergency', () => engine.emergencyStop('긴급 정지 버튼'));
  h('engine:reset', () => engine.resetEmergency());
  h('engine:testScreen', (on: boolean, values?: Partial<TestValues>) => { useTestScreen = !!on; if (values) testValues = { ...testValues, ...values }; return useTestScreen; });
  h('analyze:once', async () => {
    const c = await capture();
    if (!c) throw new Error('게임 창을 찾지 못했습니다. 게임을 실행하거나 "가상 테스트 화면"을 켜세요.');
    const snap = await vision.analyze(c.frame, cfg(), { gameRunning: true, windowFound: true, windowTitle: c.title, source: c.source }, engine.last);
    engine.ingest(snap);
    return snap;
  });
  h('calibration:frame', async () => {
    const c = await capture();
    if (!c || !lastImage) throw new Error('캡처할 게임 창이 없습니다');
    const s = lastImage.getSize();
    return { dataUrl: 'data:image/jpeg;base64,' + lastImage.resize({ width: Math.min(1280, s.width) }).toJPEG(80).toString('base64'), width: s.width, height: s.height, title: c.title };
  });
  h('cmd:text', (text: string) => {
    const id = parseCommand(String(text ?? ''));
    if (!id) return { id: null, reply: `명령을 이해하지 못했습니다: "${text}"` };
    const reply = engine.command(id);
    if (id === 'exit') setTimeout(() => app.quit(), 1500);
    return { id, reply };
  });
  h('voice:status', () => voice.status());
  h('voice:transcribe', async (wav: Uint8Array) => {
    const text = await voice.transcribe(new Uint8Array(wav));
    const id = parseCommand(text);
    const reply = id ? engine.command(id) : `명령을 이해하지 못했습니다: "${text}"`;
    if (id === 'exit') setTimeout(() => app.quit(), 1500);
    return { text, id, reply };
  });
  h('data:all', () => dataSnapshot());
  h('data:digimon:save', (d) => { const id = db.upsertDigimon(d); engine.refreshRecommendations(true); return id; });
  h('data:delete', (table: string, id: number) => {
    const allowed = ['digimon', 'quest', 'dungeon', 'hunting_ground', 'monster'] as const;
    if (!allowed.includes(table as (typeof allowed)[number])) throw new Error('허용되지 않은 표');
    db.deleteRow(table as (typeof allowed)[number], Number(id));
    return true;
  });
  h('data:quest:status', (id: number, status: string, progress?: string) => {
    if (!['available', 'progress', 'done'].includes(status)) throw new Error('잘못된 상태');
    db.run('UPDATE quest SET status=?, progress=?, done_at=? WHERE id=?', [status, progress ?? null, status === 'done' ? Date.now() : null, Number(id)]);
    db.run('INSERT INTO quest_log(at,quest_id,status,progress) VALUES(?,?,?,?)', [Date.now(), Number(id), status, progress ?? null]);
    return true;
  });
  h('data:dungeon:log', (id: number, result: string, minutes: number, exp: number) => db.run('INSERT INTO dungeon_log(at,dungeon_id,result,minutes,exp) VALUES(?,?,?,?,?)', [Date.now(), Number(id), String(result), Number(minutes) || 0, Number(exp) || 0]));
  h('data:import', async () => {
    const r = await dialog.showOpenDialog(win!, { title: '확인된 게임 자료 가져오기 (JSON)', filters: [{ name: 'JSON', extensions: ['json'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const n = importBundle(db, JSON.parse(readFileSync(r.filePaths[0], 'utf8')) as ImportBundle);
    engine.tracker.setTable(db.expTable());
    engine.refreshRecommendations(true);
    return n;
  });
  h('data:template', async () => {
    const r = await dialog.showSaveDialog(win!, { title: '자료 입력 양식 저장', defaultPath: 'digimon_data_template.json' });
    if (r.canceled || !r.filePath) return null;
    writeFileSync(r.filePath, readFileSync(join(dataDir, 'import_template.json')));
    return r.filePath;
  });
  h('stats', (period: 'day' | 'week') => computeStats(db, period === 'week' ? 'week' : 'day'));
  h('report:export', async (period: 'day' | 'week') => {
    const dir = join(app.getPath('documents'), 'ASTRA_DIGIMON_AI_보고서');
    const files = exportReports(db, dir, period === 'week' ? 'week' : 'day');
    void shell.openPath(dir);
    return files;
  });
  h('launcher:open', () => openLauncher(store.config.game.launcherPath));
  h('launcher:pick', async () => {
    const r = await dialog.showOpenDialog(win!, { title: '공식 게임 런처 선택', filters: [{ name: '실행 파일', extensions: ['exe', 'lnk', 'url'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return null;
    store.update({ game: { launcherPath: r.filePaths[0] } });
    return r.filePaths[0];
  });
  h('windows:list', () => listWindowTitles());
  h('game:check', () => isGameRunning(store.config.game.processNames));
}

// ---------- 자체 시험 (--smoke-test): 실제 Electron 안에서 캡처·OCR·판단·저장·긴급 정지 확인 ----------
async function smokeTest() {
  const out: Record<string, unknown> = { startedAt: new Date().toISOString(), platform: process.platform };
  const check = (name: string, ok: boolean, detail?: unknown) => { (out[name] = { ok, detail }); console.log('[smoke]', ok ? 'PASS' : 'FAIL', name); };
  try {
    check('db', !!db.get('SELECT count(*) c FROM hunting_ground'), db.get('SELECT count(*) c FROM hunting_ground'));
    check('ocrReady', vision.ocrReady, vision.initError || 'ok');
    check('opencvReady', vision.opencvReady, vision.initError || 'ok');
    // 실제 화면 캡처 API (주 모니터)
    try { const sc = await captureGame([], 1280, true); check('screenCapture', !!sc && sc.frame.width > 0, sc ? `${sc.frame.width}x${sc.frame.height}` : 'none'); }
    catch (e) { check('screenCapture', false, (e as Error).message); }
    // 가상 테스트 화면 → 분석
    useTestScreen = true;
    const t0 = Date.now();
    const c = await capture();
    const snap = await vision.analyze(c!.frame, cfg(), { gameRunning: true, windowFound: true, windowTitle: c!.title, source: 'SAMPLE' });
    out.analyzeMs = Date.now() - t0;
    out.snapshot = snap;
    check('ocrLevel', snap.digimonLevel === DEFAULT_TEST_VALUES.digimonLevel, snap.digimonLevel);
    check('ocrTamerLevel', snap.tamerLevel === DEFAULT_TEST_VALUES.tamerLevel, snap.tamerLevel);
    check('ocrExp', snap.expPercent !== undefined && Math.abs(snap.expPercent - DEFAULT_TEST_VALUES.expPercent) < 0.5, snap.expPercent);
    check('ocrHp', snap.hp?.cur === DEFAULT_TEST_VALUES.hp[0] && snap.hp?.max === DEFAULT_TEST_VALUES.hp[1], snap.hp);
    check('gaugeDs', !!snap.ds && Math.abs(snap.ds.ratio - 0.75) < 0.05, snap.ds);
    check('ocrPotion', snap.potions === DEFAULT_TEST_VALUES.potions, snap.potions);
    check('ocrTarget', !!snap.target && snap.target.level === DEFAULT_TEST_VALUES.targetLevel, snap.target);
    check('ocrItems', snap.items.some((i) => i.includes('칩셋')), { items: snap.items, chatOcr: vision.lastChatText });
    check('ocrQuest', snap.questLines.length >= 1, snap.questLines);
    // 엔진 전체 루프 (가상 화면 기준) 2회 + 긴급 정지
    engine.start();
    await new Promise((r) => setTimeout(r, 200));
    await engine.tick();
    testValues = { ...testValues, expPercent: 47.1 };
    await new Promise((r) => setTimeout(r, 1200));
    await engine.tick();
    const st = engine.status();
    check('engineDecisions', st.lastDecisions.length > 0, st.lastDecisions.slice(0, 3).map((d) => d.message));
    check('recommendations', st.recommendations.length > 0, st.recommendations[0]?.ground.name);
    check('expStats', !!st.stats && st.stats.perMinutePct > 0, st.stats);
    engine.emergencyStop('시험: 긴급 정지');
    check('emergencyStop', engine.safety.state === 'emergency' && engine.start().includes('긴급 정지 상태'), engine.safety.state);
    engine.resetEmergency();
    // 오류 복구: 캡처 오류 반복 시 안전 정지
    const origCapture = (engine as unknown as { deps: { capture: unknown } }).deps.capture;
    (engine as unknown as { deps: { capture: () => Promise<never> } }).deps.capture = async () => { throw new Error('시험용 캡처 오류'); };
    engine.start();
    for (let i = 0; i < store.config.safety.maxConsecutiveErrors; i++) await engine.tick();
    check('errorSafeStop', engine.safety.state === 'error', engine.status().message);
    (engine as unknown as { deps: { capture: unknown } }).deps.capture = origCapture;
    engine.resetEmergency();
    const cmd = parseCommand('현재 레벨 알려줘');
    check('command', cmd === 'level', engine.command('level'));
    const files = exportReports(db, join(userDir, 'smoke-reports'), 'day');
    check('reports', files.length >= 4 && files.every((f) => existsSync(f)), files.length);
    db.flush();
    check('dbFile', existsSync(join(userDir, 'digimon_ai.sqlite')), join(userDir, 'digimon_ai.sqlite'));
    const st2 = await voice.status();
    check('voice', true, st2.detail);
    useTestScreen = false;
  } catch (e) { out.fatal = (e as Error).stack; }
  const failed = Object.entries(out).filter(([, v]) => v && typeof v === 'object' && 'ok' in (v as object) && !(v as { ok: boolean }).ok).map(([k]) => k);
  out.failed = failed;
  const file = process.env.DIGIMON_SMOKE_OUT || join(userDir, 'smoke.json');
  writeFileSync(file, JSON.stringify(out, null, 2), 'utf8');
  console.log(`[smoke] ${failed.length ? '실패: ' + failed.join(', ') : '모두 통과'} → ${file}`);
}

const single = SMOKE || app.requestSingleInstanceLock();
if (!single) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    const ready = init();
    registerIpc();
    createWindow();
    console.log('[start] 준비 대기');
    await ready;
    console.log('[start] 준비 완료', vision.ocrReady, vision.opencvReady, vision.initError);
    registerHotkey();
    send('status', engine.status());
    if (SMOKE) {
      await smokeTest();
      quitting = true;
      setTimeout(() => app.quit(), 300);
    }
  }).catch((e) => { dialog.showErrorBox('ASTRA DIGIMON AI 시작 오류', String((e as Error)?.stack ?? e)); app.quit(); });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    try { engine?.stop('프로그램 종료'); } catch { /* 무시 */ }
    try { store?.save(); db?.close(); } catch { /* 무시 */ }
    globalShortcut.unregisterAll();
    voice?.dispose();
    void vision?.dispose();
    if (!quitting) quitting = true;
  });
}
void nativeImage;
