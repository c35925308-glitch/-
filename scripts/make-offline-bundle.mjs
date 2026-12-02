// 인터넷 없이 설치하는 꾸러미 만들기
// 사용법: node scripts/make-offline-bundle.mjs --exe <ASTRA_JARVIS.exe> --whisper-zip <whisper-bin-x64.zip> --models <모델 폴더> --out <만들 폴더> [--ollama-setup <OllamaSetup.exe>]
// 결과 폴더를 zip으로 묶어 USB나 GitHub Releases로 옮기면 됩니다 (zip은 CI에서 7-Zip으로 만듦).
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
for (const k of ['exe', 'whisper-zip', 'models', 'out']) if (!args[k]) { console.error(`--${k} 가 필요합니다`); process.exit(1); }
const ROOT = resolve(import.meta.dirname, '..');
const out = resolve(args.out);
const MODELS = ['ggml-small.bin', 'ggml-base.bin'];

const sha256 = (f) => new Promise((res, rej) => { const h = createHash('sha256'); createReadStream(f).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex').toUpperCase())).on('error', rej); });

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'offline'), { recursive: true });
// 설치 프로그램과 설정 (설치 스크립트는 꾸러미 폴더를 프로젝트 폴더처럼 사용)
for (const f of ['INSTALL_WINDOWS.bat', 'REPAIR_JARVIS.bat', 'START_JARVIS.bat', 'STOP_JARVIS.bat']) copyFileSync(join(ROOT, f), join(out, f));
cpSync(join(ROOT, 'scripts', 'windows'), join(out, 'scripts', 'windows'), { recursive: true });
cpSync(join(ROOT, 'config'), join(out, 'config'), { recursive: true });
mkdirSync(join(out, 'assets'), { recursive: true });
copyFileSync(join(ROOT, 'assets', 'JARVIS_ICON.ico'), join(out, 'assets', 'JARVIS_ICON.ico'));
copyFileSync(join(ROOT, 'docs', 'OFFLINE_README_KR.txt'), join(out, 'OFFLINE_README_KR.txt'));
// 실행 파일과 내려받아야 했던 파일들
copyFileSync(resolve(args.exe), join(out, 'ASTRA_JARVIS.exe'));
copyFileSync(resolve(args['whisper-zip']), join(out, 'offline', 'whisper-bin-x64.zip'));
for (const m of MODELS) {
  const src = join(resolve(args.models), m);
  if (!existsSync(src)) { console.error('모델이 없습니다: ' + src); process.exit(1); }
  copyFileSync(src, join(out, 'offline', m));
}
if (args['ollama-setup']) copyFileSync(resolve(args['ollama-setup']), join(out, 'offline', 'OllamaSetup.exe'));

// 검증값 목록: 설치 스크립트가 이 값과 다른 파일은 쓰지 않는다
const files = [join(out, 'ASTRA_JARVIS.exe'), ...readdirSync(join(out, 'offline')).map((f) => join(out, 'offline', f))];
const lines = [];
let total = 0;
for (const f of files) { lines.push(`${await sha256(f)}  ${basename(f)}`); total += statSync(f).size; }
writeFileSync(join(out, 'offline', 'SHA256SUMS.txt'), lines.join('\r\n') + '\r\n');
console.log(lines.join('\n'));
console.log(`꾸러미: ${out} (큰 파일 합계 ${(total / 1048576).toFixed(0)}MB)`);
