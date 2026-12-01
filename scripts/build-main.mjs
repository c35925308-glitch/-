// Electron main / preload / 독립 서버 번들링 (esbuild)
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
mkdirSync('dist', { recursive: true });
const common = { bundle: true, platform: 'node', target: 'node20', format: 'cjs', sourcemap: false, logLevel: 'warning' };
await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.cjs', external: ['electron'] });
await build({ ...common, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs', external: ['electron'] });
await build({ ...common, entryPoints: ['src/server/standalone.ts'], outfile: 'dist/server.cjs' });
await build({ ...common, entryPoints: ['src/shorts/cli.ts'], outfile: 'dist/shorts.cjs' });
copyFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'), 'dist/sql-wasm.wasm');
console.log('main/preload/server/shorts 번들 완료');
