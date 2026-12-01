// ASTRA DRAMA STUDIO 빌드 (esbuild): 메인 / preload / 화면 → dist-studio
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const out = 'dist-studio';
mkdirSync(out, { recursive: true });
const node = { bundle: true, platform: 'node', target: 'node20', format: 'cjs', logLevel: 'warning', external: ['electron'] };
await build({ ...node, entryPoints: ['src/studio/main.ts'], outfile: `${out}/main.cjs` });
await build({ ...node, entryPoints: ['src/studio/preload.ts'], outfile: `${out}/preload.cjs` });
await build({ entryPoints: ['src/studio/renderer/app.tsx'], outfile: `${out}/app.js`, bundle: true, platform: 'browser', target: 'chrome120', format: 'iife', jsx: 'automatic', minify: true, logLevel: 'warning', define: { 'process.env.NODE_ENV': '"production"' } });
copyFileSync('src/studio/renderer/index.html', `${out}/index.html`);
copyFileSync('src/studio/renderer/styles.css', `${out}/styles.css`);
copyFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'), `${out}/sql-wasm.wasm`);
if (existsSync('assets/studio/STUDIO_ICON_256.png')) copyFileSync('assets/studio/STUDIO_ICON_256.png', `${out}/icon.png`);
// 개발 실행(electron dist-studio)용: 자비스와 다른 이름·버전
writeFileSync(`${out}/package.json`, JSON.stringify({ name: 'astra-drama-studio', productName: 'ASTRA DRAMA STUDIO', version: '8.0.0', main: 'main.cjs' }, null, 2));
console.log('ASTRA DRAMA STUDIO 빌드 완료 → ' + out);
