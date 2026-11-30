// config/*_SETTINGS.json 기본값 파일 생성 (src/shared/settings.ts 기준)
import { build } from 'esbuild';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const tmp = join('node_modules', '.cache', 'jarvis-settings.mjs');
mkdirSync(join('node_modules', '.cache'), { recursive: true });
await build({ entryPoints: ['src/shared/settings.ts'], outfile: tmp, bundle: true, format: 'esm', platform: 'node', logLevel: 'error' });
const { DEFAULT_SETTINGS, SETTINGS_FILES } = await import(pathToFileURL(join(process.cwd(), tmp)).href);
mkdirSync('config', { recursive: true });
for (const [section, file] of Object.entries(SETTINGS_FILES)) {
  writeFileSync(join('config', file), JSON.stringify(DEFAULT_SETTINGS[section], null, 2) + '\n');
  console.log('생성:', file);
}
rmSync(tmp, { force: true });
