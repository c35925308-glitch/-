// Electron 없이 서버만 실행 (START_MOBILE_SERVER.bat / 테스트용)
// 사용법: node dist/server.cjs [--data <폴더>] [--port <데스크톱포트>]
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { createJarvisServer } from './server';

const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const root = resolve(__dirname, '..');
const dataDir = arg('--data') ?? process.env.JARVIS_DATA ?? (process.platform === 'win32' ? join(process.env.APPDATA ?? homedir(), 'ASTRA JARVIS AI') : join(homedir(), '.astra-jarvis'));

createJarvisServer({
  dataDir,
  staticDir: join(root, 'dist', 'renderer'),
  assetsDir: existsSync(join(root, 'assets')) ? join(root, 'assets') : join(root, '..', 'assets'),
  configDir: join(root, 'config'),
  wasmPath: join(__dirname, 'sql-wasm.wasm'),
  desktopPort: Number(arg('--port') ?? process.env.JARVIS_PORT ?? 17860),
  mobilePortOverride: arg('--https-port') ? Number(arg('--https-port')) : undefined,
  certPortOverride: arg('--cert-port') ? Number(arg('--cert-port')) : undefined,
  whisperUrl: process.env.WHISPER_URL,
}).then((s) => {
  console.log('ASTRA JARVIS 서버 실행 중');
  console.log('PC 제어판:', `${s.desktopUrl}/panel.html#token=${s.desktopToken}`);
  if (process.env.JARVIS_PRINT_TOKEN_FILE) require('node:fs').writeFileSync(process.env.JARVIS_PRINT_TOKEN_FILE, JSON.stringify({ url: s.desktopUrl, token: s.desktopToken, mobile: s.mobileInfo }));
  const stop = () => s.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}).catch((e) => { console.error('서버 시작 실패:', e); process.exit(1); });
