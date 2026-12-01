// 메인 프로세스와 preload를 esbuild로 묶기
import { build } from 'esbuild';
const common = { bundle: true, platform: 'node', target: 'node20', format: 'cjs', sourcemap: false, logLevel: 'info',
  external: ['electron', 'sql.js', 'tesseract.js', '@techstark/opencv-js'] };
await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.cjs' });
await build({ ...common, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs' });
