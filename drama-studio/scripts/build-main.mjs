// 메인 프로세스·preload·명령줄 제작기를 esbuild로 묶기
import { build } from 'esbuild';
const common = { bundle: true, platform: 'node', target: 'node20', format: 'cjs', sourcemap: false, logLevel: 'info',
  external: ['electron', 'sql.js', '@techstark/opencv-js'] };
await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.cjs' });
await build({ ...common, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs' });
await build({ ...common, entryPoints: ['src/engine/cli.ts'], outfile: 'dist/cli.cjs' });
