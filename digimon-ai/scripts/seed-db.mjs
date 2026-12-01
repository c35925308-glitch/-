// 배포용 초기 SQLite 데이터베이스(data/digimon_ai.sqlite) 생성: 표 구조 + 예시(SAMPLE) 데이터
import { build } from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
const require = createRequire(import.meta.url);
mkdirSync('data', { recursive: true });
const tmp = resolve('dist/seed-tool.cjs');
await build({ stdin: { contents: "export { AppDb, seedSample } from './src/main/db';", resolveDir: resolve('.'), loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile: tmp, external: ['sql.js'], logLevel: 'error' });
const { AppDb, seedSample } = require(tmp);
const file = resolve('data/digimon_ai.sqlite');
rmSync(file, { force: true });
const db = await AppDb.open(file, require.resolve('sql.js/dist/sql-wasm.wasm'));
seedSample(db);
const g = db.get('SELECT count(*) c FROM hunting_ground').c, m = db.get('SELECT count(*) c FROM monster').c;
db.close();
rmSync(tmp, { force: true });
console.log(`초기 DB 생성: ${file} (예시 사냥터 ${g}, 예시 몬스터 ${m})`);
