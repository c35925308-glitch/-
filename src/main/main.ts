// ASTRA JARVIS AI - Electron 메인 프로세스
import { app, BrowserWindow, Tray, Menu, ipcMain, screen, shell, dialog, globalShortcut, session, nativeImage, Notification, powerMonitor, type Display } from 'electron';
import { join } from 'node:path';
import { existsSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { createJarvisServer, type JarvisServer } from '../server/server';
import { applyWallpaper, restoreWallpaper } from './wallpaper';
import type { AllSettings } from '../shared/settings';
import { isOwnUrl } from '../shared/security';
import { spawn } from 'node:child_process';
import { writeInstallerScript } from '../server/updater';
import { VERSION } from '../server/server';

const args = process.argv.slice(1);
const SERVER_ONLY = args.includes('--server-only');
const START_HIDDEN = args.includes('--hidden');
const AFTER_UPDATE = args.includes('--after-update');
const UPDATE_FAILED = args.includes('--update-failed');
const SMOKE_TEST = args.includes('--smoke-test');

app.setName('ASTRA JARVIS AI');
if (process.platform === 'win32') app.setAppUserModelId('ai.astra.jarvis');
// 오버레이에서 사용자 클릭 없이도 자비스 음성이 나오도록
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (process.env.JARVIS_FAKE_MIC) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
  if (process.env.JARVIS_FAKE_MIC !== '1') app.commandLine.appendSwitch('use-file-for-fake-audio-capture', process.env.JARVIS_FAKE_MIC);
}

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const RES = app.isPackaged ? process.resourcesPath : join(__dirname, '..');
const ASSETS = join(RES, 'assets');
const USER = app.getPath('userData');

let srv: JarvisServer;
let overlay: BrowserWindow | null = null;
let panel: BrowserWindow | null = null;
let tray: Tray | null = null;
let mode: 'widget' | 'hologram' | 'fullscreen' | 'hidden' = 'widget';
let engineState: any = { state: 'off', label: '시작 중', mic: false };
let quitting = false;
/** 시험 실행 진단: 오버레이가 어떤 경로로 표시되었는지 */
/** 시작 진단: readyMs = 프로그램 시작부터 위젯이 보일 준비까지, standbyMs = 호출어 대기 상태가 될 때까지 (ms) */
const overlayDiag = { readyToShow: false, loads: 0, crashes: 0, shownBy: '', readyMs: 0, standbyMs: 0 };

const settings = (): AllSettings => srv.db.getSettings();
const log = (...a: any[]) => console.log('[main]', ...a);

function targetDisplay(): Display {
  const id = settings().desktop.displayId;
  return screen.getAllDisplays().find((d) => d.id === id) ?? screen.getPrimaryDisplay();
}

function boundsFor(m: typeof mode) {
  const d = targetDisplay();
  const wa = d.workArea;
  const ds = settings().desktop;
  if (m === 'fullscreen') return d.bounds;
  if (m === 'hologram') {
    const side = Math.round(Math.min(wa.width, wa.height) * 0.86);
    return { x: Math.round(wa.x + (wa.width - side) / 2), y: Math.round(wa.y + (wa.height - side) / 2), width: side, height: side };
  }
  const size = ds.widgetSize;
  const pos = ds.widgetPosition;
  if (pos && screen.getAllDisplays().some((x) => pos.x >= x.bounds.x && pos.x < x.bounds.x + x.bounds.width && pos.y >= x.bounds.y && pos.y < x.bounds.y + x.bounds.height)) {
    return { x: pos.x, y: pos.y, width: size, height: size };
  }
  return { x: wa.x + wa.width - size - 24, y: wa.y + wa.height - size - 24, width: size, height: size };
}

function setMode(m: typeof mode) {
  if (!overlay) return;
  mode = m;
  const ds = settings().desktop;
  if (m === 'hidden') { overlay.hide(); updateTray(); return; }
  overlay.setBounds(boundsFor(m), false);
  overlay.setAlwaysOnTop(ds.alwaysOnTop || m !== 'widget', 'screen-saver');
  // 홀로그램은 마우스 클릭 통과 (작업 방해 없음), 위젯은 클릭 가능
  overlay.setIgnoreMouseEvents(m !== 'widget' && ds.clickThrough, { forward: true });
  overlay.setOpacity(ds.opacity);
  overlay.webContents.send('overlay:mode', m === 'fullscreen' ? 'fullscreen' : m === 'hologram' ? 'hologram' : 'widget');
  if (!overlay.isVisible()) overlay.showInactive();
  updateTray();
}

function securePrefs() {
  return {
    preload: join(__dirname, 'preload.cjs'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    backgroundThrottling: false,
    spellcheck: false,
  };
}

function lockNavigation(win: BrowserWindow) {
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!isOwnUrl(url, srv.desktopUrl)) e.preventDefault(); });
  win.webContents.on('will-redirect', (e, url) => { if (!isOwnUrl(url, srv.desktopUrl)) e.preventDefault(); });
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
}

function createOverlay() {
  overlay = new BrowserWindow({
    ...boundsFor('widget'),
    transparent: true,
    frame: false,
    resizable: false,
    movable: true,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    focusable: true,
    show: false,
    backgroundColor: '#00000000',
    title: 'J.A.R.V.I.S',
    webPreferences: securePrefs(),
  });
  lockNavigation(overlay);
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setVisibleOnAllWorkspaces(true);
  // 시험 실행(--smoke-test)에서는 처음 사용 안내를 건너뛴다
  overlay.loadURL(`${srv.desktopUrl}/overlay.html${SMOKE_TEST ? '?noguide=1' : ''}`);
  // 투명 창은 Windows에서 ready-to-show가 늦거나 오지 않는 경우가 있어, 먼저 오는 신호로 위젯을 표시한다
  let shown = false;
  const showOnce = (by: string) => { if (shown || !overlay || overlay.isDestroyed()) return; shown = true; overlayDiag.shownBy = by; setMode('widget'); };
  overlay.once('ready-to-show', () => { overlayDiag.readyToShow = true; overlayDiag.readyMs = Math.round(performance.now()); showOnce('ready-to-show'); });
  overlay.webContents.on('did-finish-load', () => {
    overlayDiag.loads++;
    if (!shown) setTimeout(() => showOnce('did-finish-load'), 300);
    else if (mode !== 'hidden') setMode(mode); // 다시 불러온 뒤에도 현재 화면 상태 유지
  });
  setTimeout(() => showOnce('timeout'), 5000);
  overlay.on('close', (e) => { if (!quitting) { e.preventDefault(); setMode('hidden'); } });
  overlay.webContents.on('render-process-gone', (_e, d) => { overlayDiag.crashes++; log('오버레이 재시작:', d.reason); if (!quitting) setTimeout(() => overlay?.reload(), 1000); });
}

function openPanel(dialogName?: string) {
  if (panel && !panel.isDestroyed()) {
    panel.show(); panel.focus();
    if (dialogName) panel.webContents.send('panel:dialog', dialogName);
    return;
  }
  panel = new BrowserWindow({
    width: 1180, height: 900, minWidth: 420, minHeight: 500,
    title: 'ASTRA JARVIS AI',
    icon: join(ASSETS, 'JARVIS_ICON.ico'),
    backgroundColor: '#020617',
    autoHideMenuBar: true,
    show: false,
    webPreferences: securePrefs(),
  });
  lockNavigation(panel);
  panel.loadURL(`${srv.desktopUrl}/panel.html`);
  panel.once('ready-to-show', () => { panel!.show(); if (dialogName) panel!.webContents.send('panel:dialog', dialogName); });
  panel.on('close', (e) => { if (!quitting) { e.preventDefault(); panel!.hide(); } });
}

function engineCommand(cmd: string, a: any = {}) { overlay?.webContents.send('engine:command', { cmd, args: a }); }

function trayMenu() {
  return Menu.buildFromTemplate([
    { label: `자비스: ${engineState.label ?? ''}`, enabled: false },
    { type: 'separator' },
    { label: '제어판 열기', click: () => openPanel() },
    { label: '음성 대화 시작 (Ctrl+Alt+J)', click: () => engineCommand('wake') },
    { label: engineState.mic ? '마이크 끄기' : '마이크 켜기', click: () => engineCommand(engineState.mic ? 'mic-off' : 'mic-on') },
    { label: '대기 모드', click: () => engineCommand('standby') },
    { type: 'separator' },
    { label: '홀로그램 표시', click: () => setMode('hologram') },
    { label: '홀로그램 숨기기', click: () => setMode('hidden') },
    { label: '작은 화면', click: () => setMode('widget') },
    { label: '전체 화면', click: () => setMode('fullscreen') },
    { type: 'separator' },
    { label: 'iPhone 연결 (QR코드)', click: () => openPanel() },
    { label: '시작 마법사', click: () => openPanel('setup') },
    { label: '긴급 정지 (Ctrl+Alt+Q)', click: () => emergencyStop() },
    { type: 'separator' },
    { label: '종료', click: () => { quitting = true; app.quit(); } },
  ]);
}
function updateTray() { if (tray) { tray.setContextMenu(trayMenu()); tray.setToolTip(`ASTRA JARVIS AI · ${engineState.label ?? ''}`); } }

function emergencyStop() {
  engineCommand('emergency-stop');
  srv.bus.emit('emergency-stop');
  srv.broadcast({ type: 'emergency-stop' });
  setMode('widget');
}

/** 시험 실행 결과: 화면 출력 + (JARVIS_SMOKE_OUT이 있으면) 파일. Windows GUI 프로그램은 콘솔 출력이 안 보일 수 있어 파일도 쓴다 */
function smokeLog(line: string) {
  console.log(line);
  if (process.env.JARVIS_SMOKE_OUT) { try { require('node:fs').appendFileSync(process.env.JARVIS_SMOKE_OUT, line + '\n', 'utf8'); } catch { /* */ } }
}

// ---------- 업데이트 설치 (Windows EXE에서만) ----------
const updatesDir = () => join(USER, 'updates');
function previousExePath() { return app.isPackaged && process.platform === 'win32' ? exePath().replace(/\.exe$/i, '.previous.exe') : null; }
function runUpdateHelper(extra: string[]) {
  const script = writeInstallerScript(updatesDir());
  const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script, '-WaitPid', String(process.pid), '-Target', exePath(), '-Log', join(updatesDir(), 'update-log.txt'), ...extra], { detached: true, stdio: 'ignore', windowsHide: true });
  p.unref();
  quitting = true;
  setTimeout(() => app.quit(), 300);
}
function installUpdate() {
  if (!app.isPackaged || process.platform !== 'win32') return { message: '업데이트 설치는 Windows용 자비스(EXE)에서만 할 수 있습니다' };
  const st = srv.updater.status();
  if (st.state !== 'ready' || !st.latest) throw new Error('먼저 새 버전을 내려받으세요');
  const file = srv.updater.verifyReady(st.latest.size);
  srv.db.setMeta('pendingUpdate', JSON.stringify({ from: VERSION, to: st.latest.version }));
  srv.db.flush();
  runUpdateHelper(['-NewExe', file, '-Marker', join(updatesDir(), `started-${st.latest.version}.txt`)]);
  return { message: `자비스를 껐다가 ${st.latest.version} 버전으로 다시 켭니다` };
}
function rollbackUpdate() {
  const prev = previousExePath();
  if (!prev || !existsSync(prev)) return { message: '되돌릴 이전 버전이 없습니다' };
  runUpdateHelper(['-Mode', 'rollback']);
  return { message: '이전 버전으로 되돌리고 다시 켭니다' };
}
/** 업데이트 후 첫 실행: 정상 시작 표시를 남겨 도우미가 이전 버전으로 되돌리지 않게 한다 */
function afterUpdateCheck() {
  const pending = srv.db.getMeta('pendingUpdate');
  if (!pending) return;
  const { from, to } = JSON.parse(pending);
  if (UPDATE_FAILED) { srv.updater.recordFailed(from, to); srv.db.setMeta('pendingUpdate', ''); return; }
  if (!AFTER_UPDATE) return;
  // 위젯이 보이고 서버가 응답하면 정상으로 본다
  setTimeout(async () => {
    const ok = !!overlay && !overlay.isDestroyed() && overlay.isVisible() && (await fetch(srv.desktopUrl + '/api/ping').then((r) => r.ok).catch(() => false));
    if (!ok) return;
    mkdirSync(updatesDir(), { recursive: true });
    srv.updater.markStarted(VERSION, join(updatesDir(), `started-${VERSION}.txt`), from);
    srv.db.setMeta('pendingUpdate', '');
  }, 5000);
}

function exePath() { return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath; }

function setAutoLaunch(enabled: boolean) {
  if (!app.isPackaged) return app.getLoginItemSettings().openAtLogin;
  app.setLoginItemSettings({ openAtLogin: enabled, path: exePath(), args: ['--hidden'], name: 'ASTRA JARVIS AI' });
  return app.getLoginItemSettings({ path: exePath(), args: ['--hidden'] }).openAtLogin;
}

function createShortcuts(): string[] {
  if (process.platform !== 'win32') throw new Error('Windows에서만 바로가기를 만들 수 있습니다');
  const made: string[] = [];
  const opts = { target: exePath(), icon: join(ASSETS, 'JARVIS_ICON.ico'), iconIndex: 0, description: 'ASTRA JARVIS AI - 한국어 음성 AI 비서', appUserModelId: 'ai.astra.jarvis' };
  const desktop = join(app.getPath('desktop'), 'ASTRA JARVIS AI.lnk');
  if (shell.writeShortcutLink(desktop, existsSync(desktop) ? 'replace' : 'create', opts)) made.push(desktop);
  const startMenu = join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'ASTRA JARVIS AI.lnk');
  if (shell.writeShortcutLink(startMenu, existsSync(startMenu) ? 'replace' : 'create', opts)) made.push(startMenu);
  return made;
}

function registerIpc() {
  ipcMain.on('desktop:token', (e) => {
    // 자비스 자체 창에만 토큰 제공
    const url = e.sender.getURL();
    e.returnValue = isOwnUrl(url, srv.desktopUrl) ? srv.desktopToken : '';
  });
  // 모든 IPC 요청은 자비스 자체 화면에서 온 것만 처리 (다른 페이지가 열리더라도 PC 기능 호출 불가)
  const own = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => isOwnUrl(e.senderFrame?.url ?? e.sender.getURL(), srv.desktopUrl);
  const on = (ch: string, fn: (e: Electron.IpcMainEvent, ...a: any[]) => void) => ipcMain.on(ch, (e, ...a) => { if (own(e)) fn(e, ...a); else log('거부된 IPC:', ch); });
  const handle = (ch: string, fn: (e: Electron.IpcMainInvokeEvent, ...a: any[]) => any) => ipcMain.handle(ch, (e, ...a) => { if (!own(e)) throw new Error('허용되지 않은 화면'); return fn(e, ...a); });
  on('engine:state', (_e, st) => { engineState = { ...engineState, ...st }; if (st?.state === 'standby' && !overlayDiag.standbyMs) overlayDiag.standbyMs = Math.round(performance.now()); panel?.webContents.send('engine:state', st); updateTray(); });
  on('engine:mic', (_e, on) => { if (on && !engineState.mic) micOpens++; engineState.mic = on; panel?.webContents.send('engine:mic', on); updateTray(); });
  on('engine:error', (_e, m) => log('엔진 오류:', m));
  on('engine:server', () => {});
  const MODES = ['widget', 'hologram', 'fullscreen', 'hidden'];
  on('overlay:request-mode', (_e, m) => { if (MODES.includes(m)) setMode(m); });
  on('overlay:move', (_e, d) => {
    const dx = Number(d?.dx), dy = Number(d?.dy);
    if (!overlay || mode !== 'widget' || !Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) > 5000 || Math.abs(dy) > 5000) return;
    const [x, y] = overlay.getPosition();
    overlay.setPosition(Math.round(x + dx), Math.round(y + dy));
  });
  on('overlay:move-end', () => {
    if (!overlay) return;
    const [x, y] = overlay.getPosition();
    const n = srv.db.updateSection('desktop', { widgetPosition: { x, y } });
    void n;
  });
  on('ui:command', (_e, c) => {
    if (c === 'hologram-show') setMode('hologram');
    else if (c === 'hologram-hide') setMode('hidden');
    else if (c === 'fullscreen') setMode('fullscreen');
    else if (c === 'small') setMode('widget');
  });
  on('panel:open', () => openPanel());
  on('tray:menu', () => trayMenu().popup());
  on('emergency-stop', () => emergencyStop());
  handle('engine:get-state', () => engineState);
  // 시작 마법사의 "그 자리에서 고치기": 정해진 Windows 설정 화면만 열 수 있음 (임의 주소·명령 불가)
  handle('desktop:open-settings', async (_e, which: string) => {
    const pages: Record<string, string> = { mic: 'ms-settings:privacy-microphone', sound: 'ms-settings:sound' };
    if (!pages[which]) throw new Error('열 수 없는 설정입니다');
    if (process.platform !== 'win32') return { message: 'Windows에서만 열 수 있습니다' };
    await shell.openExternal(pages[which]);
    return { message: 'Windows 설정을 열었습니다' };
  });
  handle('update:install', () => installUpdate());
  handle('update:rollback', () => rollbackUpdate());
  handle('overlay:set-mode', (_e, m) => { if (!MODES.includes(m)) throw new Error('알 수 없는 화면 모드'); setMode(m); return { message: m === 'hidden' ? '홀로그램을 숨겼습니다 (음성 호출은 계속 동작)' : undefined }; });
  handle('desktop:displays', () => screen.getAllDisplays().map((d) => ({ id: d.id, width: d.size.width, height: d.size.height, primary: d.id === screen.getPrimaryDisplay().id })));
  handle('desktop:autolaunch-get', () => app.getLoginItemSettings({ path: exePath(), args: ['--hidden'] }).openAtLogin);
  handle('desktop:autolaunch-set', (_e, enabled: boolean) => {
    if (!app.isPackaged) return { enabled: false, message: '개발 모드에서는 자동 실행을 설정하지 않습니다 (EXE에서 동작)' };
    const r = setAutoLaunch(!!enabled);
    srv.db.updateSection('desktop', { autoLaunch: r });
    return { enabled: r, message: r ? 'Windows 로그인 시 자비스가 자동 실행됩니다' : '자동 실행을 껐습니다' };
  });
  handle('desktop:shortcut', () => {
    const made = createShortcuts();
    return { message: `바로가기를 만들었습니다: 바탕화면, 시작 메뉴 (${made.length}개)` };
  });
  handle('wallpaper:apply', async () => {
    const d = targetDisplay();
    const big = d.size.width * d.scaleFactor >= 2560;
    const file = join(ASSETS, big ? 'JARVIS_WALLPAPER_4K.png' : 'JARVIS_WALLPAPER_FHD.png');
    const r = await dialog.showMessageBox({
      type: 'question', buttons: ['적용', '취소'], defaultId: 1, cancelId: 1, title: 'Windows 배경화면 변경',
      message: '자비스 배경화면을 적용할까요?', detail: `현재 배경화면은 먼저 백업되며, "기존 배경화면 복원" 버튼으로 언제든 되돌릴 수 있습니다.\n적용할 파일: ${big ? '4K' : 'FHD'}`,
    });
    if (r.response !== 0) return { message: '취소했습니다' };
    await applyWallpaper(USER, file);
    return { message: '자비스 배경화면을 적용했습니다 (기존 배경화면 백업 완료)' };
  });
  handle('wallpaper:restore', async () => {
    const p = await restoreWallpaper(USER);
    return { message: '기존 배경화면으로 복원했습니다: ' + p };
  });
}

function ensureUserConfig() {
  // 설정 JSON 파일을 사용자 폴더로 복사 (최초 1회). 기존 파일은 덮어쓰지 않는다.
  const dst = join(USER, 'config');
  mkdirSync(dst, { recursive: true });
  const src = join(RES, 'config');
  if (existsSync(src)) for (const f of readdirSync(src)) if (f.endsWith('.json') && !existsSync(join(dst, f))) copyFileSync(join(src, f), join(dst, f));
  return dst;
}

async function main() {
  await app.whenReady();
  const configDir = ensureUserConfig();
  srv = await createJarvisServer({
    dataDir: USER,
    staticDir: join(__dirname, 'renderer'),
    assetsDir: ASSETS,
    configDir,
    wasmPath: join(__dirname, 'sql-wasm.wasm'),
    desktopPort: 0,
    whisperUrl: process.env.WHISPER_URL,
    setupWizard: !SMOKE_TEST,
    log: (...a) => console.log('[server]', ...a),
    previousExe: () => { const p = previousExePath(); return p && existsSync(p) ? p : null; },
  });
  registerIpc();

  // 마이크 권한: 자비스 자체 화면에만 허용
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'media' && isOwnUrl(wc.getURL(), srv.desktopUrl)));
  session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media' && !!wc && isOwnUrl(wc.getURL(), srv.desktopUrl));

  srv.bus.on('settings', (s: AllSettings) => {
    if (!overlay) return;
    if (mode !== 'hidden') setMode(mode);
    void s;
  });
  srv.bus.on('command', ({ cmd }: { cmd: string }) => {
    if (cmd === 'hologram-show') setMode('hologram');
    if (cmd === 'hologram-hide') setMode('hidden');
  });
  // 알람/타이머: 음성과 함께 Windows 알림도 표시 (소리를 꺼 두었을 때도 보이도록)
  srv.bus.on('reminder', ({ reminder, missed }: any) => {
    if (Notification.isSupported()) new Notification({ title: missed ? '자비스 - 놓친 알림' : '자비스 알림', body: reminder.label, icon: join(ASSETS, 'JARVIS_ICON_192.png') }).show();
  });
  srv.bus.on('paired', ({ name }: { name: string }) => log('iPhone 연결:', name));

  if (SERVER_ONLY) { log('서버 전용 모드'); return; }

  createOverlay();
  const icon = nativeImage.createFromPath(join(ASSETS, process.platform === 'win32' ? 'JARVIS_ICON.ico' : 'JARVIS_TRAY.png'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.on('click', () => openPanel());
  tray.on('double-click', () => engineCommand('wake'));
  updateTray();

  globalShortcut.register('CommandOrControl+Alt+J', () => engineCommand('wake'));
  globalShortcut.register('CommandOrControl+Alt+Q', () => emergencyStop());
  globalShortcut.register('CommandOrControl+Alt+P', () => openPanel());

  // 최초 실행: 바탕화면/시작 메뉴 바로가기, Windows 자동 실행
  if (app.isPackaged && process.platform === 'win32' && !srv.db.getMeta('firstRunDone')) {
    try { createShortcuts(); } catch (e) { log('바로가기 생성 실패', e); }
    if (settings().desktop.autoLaunch) setAutoLaunch(true);
    srv.db.setMeta('firstRunDone', String(Date.now()));
  }
  if (!START_HIDDEN) openPanel();
  afterUpdateCheck();
  powerMonitor.on('resume', () => setTimeout(() => onResume('절전 해제'), 2000));
  powerMonitor.on('unlock-screen', () => onResume('화면 잠금 해제'));

  if (SMOKE_TEST) {
    // 자동 실행 테스트: 창과 서버가 정상인지 확인 후 결과 출력
    setTimeout(async () => {
      // 느린 PC·CI에서는 위젯 준비가 늦을 수 있음: 정해진 시간만 기다리지 말고 호출어 대기(마이크 켜짐)까지 최대 60초 더 기다림
      // (끝내 준비되지 않으면 그대로 결과를 남겨 실패로 보임)
      const waitEnd = Date.now() + 60000;
      while (!(engineState?.state === 'standby' && engineState?.mic) && Date.now() < waitEnd) await new Promise((r) => setTimeout(r, 250));
      const ok = !!overlay && !overlay.isDestroyed() && overlay.isVisible();
      const health = await fetch(srv.desktopUrl + '/api/health', { headers: { 'x-jarvis-token': srv.desktopToken } }).then((r) => r.json()).catch((e) => ({ error: String(e) }));
      const overlayState = await overlay?.webContents.executeJavaScript('document.body.className + "|" + document.getElementById("state").textContent').catch((e) => 'ERR ' + e);
      const panelTitle = await panel?.webContents.executeJavaScript('document.querySelector(".title")?.textContent + "|" + document.querySelectorAll("button.big").length').catch((e) => 'ERR ' + e);
      smokeLog('SMOKE_RESULT ' + JSON.stringify({ overlayVisible: ok, overlayBounds: overlay?.getBounds(), overlayState, panelTitle, engineState, health: { version: health.version, mobile: health.mobile?.running }, overlayDiag }));
      if (process.env.JARVIS_SMOKE_WAKE) {
        engineCommand('wake');
        await new Promise((r) => setTimeout(r, 4000));
        smokeLog('SMOKE_WAKE ' + JSON.stringify({ mode, bounds: overlay?.getBounds(), engineState }));
      }
      if (process.env.JARVIS_SMOKE_RESUME) {
        // 절전·잠금 해제 흉내: 실제 powerMonitor 이벤트를 보내 마이크가 다시 열리는지 확인
        engineCommand('standby');
        await new Promise((r) => setTimeout(r, 1500));
        const waitMic = async (n: number, ms: number) => { const end = Date.now() + ms; while (micOpens < n && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return micOpens >= n; };
        const m0 = micOpens;
        powerMonitor.emit('unlock-screen');
        const unlock = await waitMic(m0 + 1, 10000);
        const m1 = micOpens;
        powerMonitor.emit('resume'); // 2초 뒤 다시 준비
        const resume = await waitMic(m1 + 1, 15000);
        await new Promise((r) => setTimeout(r, 500));
        smokeLog('SMOKE_RESUME ' + JSON.stringify({ unlock, resume, resumeCount, micOpens, engineState }));
      }
      if (process.env.JARVIS_SMOKE_SHOT) {
        const { writeFileSync } = await import('node:fs');
        if (overlay) writeFileSync(join(process.env.JARVIS_SMOKE_SHOT, 'overlay.png'), (await overlay.webContents.capturePage()).toPNG());
        if (panel) { await panel.webContents.executeJavaScript("document.querySelector('h3')?.scrollIntoView()").catch(() => {}); await new Promise((r) => setTimeout(r, 300)); writeFileSync(join(process.env.JARVIS_SMOKE_SHOT, 'panel.png'), (await panel.webContents.capturePage()).toPNG()); }
      }
      quitting = true;
      app.quit();
    }, Number(process.env.JARVIS_SMOKE_DELAY ?? 6000));
  }
}

app.on('second-instance', () => openPanel());
// 절전에서 깨어나거나 화면 잠금을 풀면 마이크와 음성 인식 엔진을 다시 준비
/** 절전 해제·화면 잠금 해제 → 화면(overlay)에 다시 준비 명령 (시험에서 powerMonitor 이벤트를 흉내 내 확인) */
function onResume(why: string) { resumeCount++; log('다시 준비:', why); engineCommand('resume'); }
let resumeCount = 0;
/** 마이크가 꺼짐 → 켜짐으로 바뀐 횟수 (시험용) */
let micOpens = 0;
app.on('window-all-closed', () => { /* 트레이에서 계속 실행 */ });
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', async (e) => {
  globalShortcut.unregisterAll();
  if (srv) {
    e.preventDefault();
    const s = srv;
    srv = undefined as any;
    // 종료 정리가 어떤 이유로든 늦어지면 5초 뒤 강제로 끝냄 (CI에서 종료 대기로 멈춘 적 있음)
    await Promise.race([s.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
    app.exit(0);
  }
});

main().catch((e) => {
  console.error(e);
  dialog.showErrorBox('ASTRA JARVIS AI 시작 실패', String(e?.stack ?? e));
  app.exit(1);
});
