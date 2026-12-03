// ASTRA DRAMA STUDIO 실제 실행 테스트 (Electron 앱을 띄워 등록 → 권한 → 제작 → 결과 확인)
// 사용: node scripts/studio-e2e.mjs <원본영상> [스크린샷폴더]   (Linux는 xvfb-run으로 실행)
import { _electron as electron } from 'playwright-core';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const src = resolve(process.argv[2] ?? '');
const shots = process.argv[3] ? resolve(process.argv[3]) : null;
if (!existsSync(src)) { console.error('원본 영상이 필요합니다'); process.exit(1); }
const hash = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const before = { hash: hash(src), mtime: statSync(src).mtimeMs };
const home = mkdtempSync(join(tmpdir(), 'studio-e2e-'));
const app = await electron.launch({
  executablePath: require('electron'), args: ['dist-studio', '--no-sandbox'],
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), APPDATA: join(home, 'AppData') },
});
const page = await app.firstWindow();
page.on('console', (m) => { if (m.type() === 'error') console.log('[화면 오류]', m.text()); });
await page.waitForSelector('text=DRAMA STUDIO');
const fail = (m) => { console.error('[실패] ' + m); process.exitCode = 1; };
const tools = await page.evaluate(() => window.studio.invoke('tools:status'));
for (const t of tools) console.log(`${t.ok ? '✓' : '✗'} ${t.name}: ${t.detail}`);

const r = await page.evaluate((p) => window.studio.invoke('videos:import', [p]), src);
console.log('등록:', r.added.length, '제외:', r.skipped.length);
const id = r.added[0].id;
const list = () => page.evaluate(() => window.studio.invoke('videos:list'));
for (let k = 0; k < 240 && (await list()).find((x) => x.id === id)?.check_status === 'pending'; k++) await page.waitForTimeout(500);
const v = (await page.evaluate(() => window.studio.invoke('videos:list')))[0];
console.log('검사:', v.check_status, v.check_detail);
if (v.check_status !== 'ok') fail('손상 검사 결과가 정상이 아님');
await page.click('.vid');
await page.waitForSelector('video.player');
// 권한 미확인 상태에서는 제작이 거부돼야 함
const denied = await page.evaluate((id) => window.studio.invoke('jobs:start', [id]), id);
if (!denied.errors.length) fail('권한 미확인 영상 제작이 거부되지 않음'); else console.log('권한 미확인 → 거부:', denied.errors[0]);
// 화면에서 권한 저장
await page.selectOption('select[aria-label="사용 권한"]', 'own');
await page.fill('input[placeholder^="원작 표기"]', '자체 제작 시험 영상');
await page.check('text=이 영상을 편집·게시할 권한이 있음을 확인했고');
await page.click('text=권한 저장');
for (let k = 0; k < 20 && (await list())[0].rights !== 'own'; k++) await page.waitForTimeout(250);
if (shots) await page.screenshot({ path: join(shots, 'studio_1_registered.png') });
await page.click('text=이 영상으로 자동 제작 시작');
let lastStep = 0;
const t0 = Date.now();
for (;;) {
  const j = (await page.evaluate(() => window.studio.invoke('jobs:list')))[0];
  if (j && j.step !== lastStep) { lastStep = j.step; console.log(`  [${j.step}/12] ${j.step_label} (${Math.round(j.progress * 100)}%)`); if (shots && j.step === 6) await page.screenshot({ path: join(shots, 'studio_2_running.png') }); }
  if (j && ['done', 'failed', 'cancelled'].includes(j.status)) {
    console.log('결과:', j.status, j.error || '', '확인 필요:', j.failed_checks, `${Math.round((Date.now() - t0) / 1000)}초`);
    if (j.status !== 'done') fail('제작 실패');
    for (const f of ['shorts_9x16.mp4', 'youtube_16x9.mp4', 'subtitles.srt', 'timeline.json', 'capcut_guide.txt', 'copyright_check.txt', 'qa_report.txt', 'ASTRA_DRAMA_PROJECT.zip'])
      if (!existsSync(join(j.out_dir, f))) fail('결과 파일 없음: ' + f);
    console.log('결과 폴더:', j.out_dir);
    const tj = JSON.parse(readFileSync(join(j.out_dir, 'timeline.json'), 'utf8'));
    const faced = tj.items.filter((x) => x.faceKeys).length;
    console.log(`세로 화면: ${tj.tools.find((t) => t.startsWith('세로 화면')) ?? '?'} (얼굴 경로가 있는 조각 ${faced}/${tj.items.length})`);
    if (process.env.E2E_EXPECT_FACE && !faced) fail('얼굴 중심 세로 화면이 적용되지 않음');
    if (shots) { await page.click('.job'); await page.waitForTimeout(1500); await page.screenshot({ path: join(shots, 'studio_3_done.png') }); }
    break;
  }
  if (Date.now() - t0 > 20 * 60_000) { fail('시간 초과'); break; }
  await page.waitForTimeout(1000);
}
const after = { hash: hash(src), mtime: statSync(src).mtimeMs };
if (after.hash !== before.hash || after.mtime !== before.mtime) fail('원본 영상이 바뀌었습니다!'); else console.log('원본 보호 확인: 원본 파일 변경 없음');
if (!existsSync(join(home, 'AppData', 'ASTRA DRAMA STUDIO', 'studio.sqlite')) && !existsSync(join(home, '.config', 'ASTRA DRAMA STUDIO', 'studio.sqlite'))) fail('전용 DB 파일 없음');
await app.close();
console.log(process.exitCode ? 'E2E 실패' : 'E2E 통과');
