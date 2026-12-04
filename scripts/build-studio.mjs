// ASTRA DRAMA STUDIO 빌드 (esbuild): 메인 / preload / 화면 → dist-studio
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, existsSync, writeFileSync, cpSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const out = 'dist-studio';
mkdirSync(out, { recursive: true });
const node = { bundle: true, platform: 'node', target: 'node20', format: 'cjs', logLevel: 'warning', external: ['electron', 'onnxruntime-node'] };
// 대상 운영체제 (기본: 지금 운영체제). Windows용 EXE를 만들 때는 --platform win32
const argPlat = process.argv.indexOf('--platform');
const plat = argPlat > 0 ? process.argv[argPlat + 1] : process.platform;
const arch = 'x64';
await build({ ...node, entryPoints: ['src/studio/main.ts'], outfile: `${out}/main.cjs` });
await build({ ...node, entryPoints: ['src/studio/preload.ts'], outfile: `${out}/preload.cjs` });
await build({ entryPoints: ['src/studio/renderer/app.tsx'], outfile: `${out}/app.js`, bundle: true, platform: 'browser', target: 'chrome120', format: 'iife', jsx: 'automatic', minify: true, logLevel: 'warning', define: { 'process.env.NODE_ENV': '"production"' } });
copyFileSync('src/studio/renderer/index.html', `${out}/index.html`);
copyFileSync('src/studio/renderer/styles.css', `${out}/styles.css`);
copyFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'), `${out}/sql-wasm.wasm`);
// 얼굴 인식: 모델 + ONNX Runtime(대상 운영체제 바이너리만, GPU 전용 라이브러리 제외)
mkdirSync(`${out}/models`, { recursive: true });
for (const f of readdirSync('assets/models')) copyFileSync(join('assets/models', f), join(out, 'models', f));
const nm = `${out}/node_modules`;
rmSync(nm, { recursive: true, force: true });
for (const p of ['onnxruntime-common']) cpSync(`node_modules/${p}`, `${nm}/${p}`, { recursive: true });
const ortSrc = 'node_modules/onnxruntime-node', ortDst = `${nm}/onnxruntime-node`;
copyFileSync(`${ortSrc}/package.json`, (mkdirSync(ortDst, { recursive: true }), `${ortDst}/package.json`));
cpSync(`${ortSrc}/dist`, `${ortDst}/dist`, { recursive: true });
const binDir = `bin/napi-v6/${plat}/${arch}`;
if (existsSync(`${ortSrc}/${binDir}`)) {
  mkdirSync(`${ortDst}/${binDir}`, { recursive: true });
  for (const f of readdirSync(`${ortSrc}/${binDir}`)) if (!/cuda|tensorrt/i.test(f)) copyFileSync(`${ortSrc}/${binDir}/${f}`, `${ortDst}/${binDir}/${f}`);
} else console.warn('[!] ONNX Runtime 바이너리 없음: ' + binDir + ' (얼굴 인식 없이 흐린 배경 방식으로 동작)');
if (existsSync('assets/studio/STUDIO_ICON_256.png')) copyFileSync('assets/studio/STUDIO_ICON_256.png', `${out}/icon.png`);
// 개발 실행(electron dist-studio)용: 자비스와 다른 이름·버전
writeFileSync(`${out}/package.json`, JSON.stringify({ name: 'astra-drama-studio', productName: 'ASTRA DRAMA STUDIO', version: '8.0.0', main: 'main.cjs' }, null, 2));
console.log('ASTRA DRAMA STUDIO 빌드 완료 → ' + out);
