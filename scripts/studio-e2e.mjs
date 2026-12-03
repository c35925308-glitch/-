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
// 제작 옵션: 2편 × 30초
await page.waitForSelector('[aria-label="제작 옵션"]');
await page.click('[aria-label="제작 옵션"] >> text=30초');
await page.click('[aria-label="제작 옵션"] >> text=2편');
if (shots) await page.screenshot({ path: join(shots, 'studio_1b_options.png') });
await page.click('[aria-label="제작 옵션"] >> text=제작 시작');
/** 작업이 끝날 때까지 기다린다 */
async function waitJob(id, label) {
  let lastStep = 0;
  const t0 = Date.now();
  for (;;) {
    const j = (await page.evaluate(() => window.studio.invoke('jobs:list'))).find((x) => x.id === id);
    if (j && j.step !== lastStep) { lastStep = j.step; console.log(`  ${label} [${j.step}/12] ${j.step_label} (${Math.round(j.progress * 100)}%)`); if (shots && j.step === 6 && label === '제작') await page.screenshot({ path: join(shots, 'studio_2_running.png') }); }
    if (j && ['done', 'failed', 'cancelled'].includes(j.status)) {
      console.log(`${label} 결과:`, j.status, j.error || '', '확인 필요:', j.failed_checks, `${Math.round((Date.now() - t0) / 1000)}초`);
      if (j.status !== 'done') fail(label + ' 실패');
      for (const f of ['shorts_9x16.mp4', 'youtube_16x9.mp4', 'subtitles.srt', 'timeline.json', 'edit_plan.json', 'capcut_guide.txt', 'copyright_check.txt', 'qa_report.txt', 'ASTRA_DRAMA_PROJECT.zip'])
        if (!existsSync(join(j.out_dir, f))) fail('결과 파일 없음: ' + f);
      console.log('결과 폴더:', j.out_dir);
      return j;
    }
    if (Date.now() - t0 > 20 * 60_000) { fail('시간 초과'); return j; }
    await page.waitForTimeout(1000);
  }
}
const listed = (await page.evaluate(() => window.studio.invoke('jobs:list'))).sort((x, y) => x.id - y.id);
if (listed.length !== 2) fail('2편 작업이 만들어지지 않음: ' + listed.length);
const firstId = listed[0].id;
const j1 = await waitJob(firstId, '1편');
const j1b = await waitJob(listed[1].id, '2편');
{
  const p1 = JSON.parse(readFileSync(join(j1.out_dir, 'edit_plan.json'), 'utf8'));
  const p2 = JSON.parse(readFileSync(join(j1b.out_dir, 'edit_plan.json'), 'utf8'));
  const r1 = [p1.hook, ...p1.scenes], r2 = [p2.hook, ...p2.scenes];
  const ov = r2.filter((b) => r1.some((a) => Math.min(a.end, b.end) - Math.max(a.start, b.start) > 0.3 * (b.end - b.start)));
  if (ov.length) fail(`2편이 1편 장면과 겹침: ${JSON.stringify(ov)}`); else console.log(`여러 편: 1편 구간 ${r1.length}개, 2편 구간 ${r2.length}개, 겹침 없음`);
  const t1 = JSON.parse(readFileSync(join(j1.out_dir, 'timeline.json'), 'utf8')), t2 = JSON.parse(readFileSync(join(j1b.out_dir, 'timeline.json'), 'utf8'));
  for (const [n, t] of [['1편', t1], ['2편', t2]]) { if (Math.abs(t.output.duration - 30) > 3) fail(`${n} 길이 ${t.output.duration}초 (목표 30초)`); else console.log(`${n} 길이 ${t.output.duration}초 (목표 30초)`); }
  if (!readFileSync(join(j1b.out_dir, 'youtube_titles.txt'), 'utf8').includes('(2편)')) fail('2편 제목 표시 없음'); else console.log('2편 제목에 "(2편)" 표시 확인');
}
const tj = JSON.parse(readFileSync(join(j1.out_dir, 'timeline.json'), 'utf8'));
const faced = tj.items.filter((x) => x.faceKeys).length;
console.log(`세로 화면: ${tj.tools.find((t) => t.startsWith('세로 화면')) ?? '?'} (얼굴 경로가 있는 조각 ${faced}/${tj.items.length})`);
if (process.env.E2E_EXPECT_FACE && !faced) fail('얼굴 중심 세로 화면이 적용되지 않음');
await page.click('.job');
await page.waitForTimeout(1500);
if (shots) await page.screenshot({ path: join(shots, 'studio_3_done.png') });

// ── 결과 화면: 업로드 문구 복사, 썸네일 고르기, 검사 결과 표, CapCut 폴더 ──
{
  await page.click(`.job.done:has-text("#${firstId} ")`);
  await page.waitForSelector('.details table.qa');
  await page.click('.details >> text=제목 복사');
  const clip = await app.evaluate(({ clipboard }) => clipboard.readText());
  const best = readFileSync(join(j1.out_dir, 'youtube_titles.txt'), 'utf8').match(/\[최종 추천 제목\]\n(.+)/)[1].trim();
  if (clip !== best) fail(`제목 복사 실패: "${clip}" / "${best}"`); else console.log('제목 복사 확인:', clip);
  await page.click('[aria-label="썸네일 2 선택"]');
  await page.waitForTimeout(500);
  if (!readFileSync(join(j1.out_dir, 'thumbnail.jpg')).equals(readFileSync(join(j1.out_dir, 'thumbnail_candidates', 'thumb_2.jpg')))) fail('썸네일 고르기 반영 안 됨'); else console.log('썸네일 2번 선택 반영 확인');
  const rows = await page.$eval('.details table.qa tr', (t) => t.length);
  console.log('검사 결과 표 행:', rows);
  await page.click('text=CapCut용 폴더 내보내기');
  await page.waitForTimeout(800);
  const cc = join(j1.out_dir, 'CapCut_편집자료');
  if (!existsSync(join(cc, '2_자막.srt')) || !existsSync(join(cc, '1_클립'))) fail('CapCut 폴더 내보내기 실패'); else console.log('CapCut 폴더 확인:', cc);
  if (shots) await page.screenshot({ path: join(shots, 'studio_3b_results.png'), fullPage: true });
  await page.click('text=AI 도구 설치');
  await page.waitForSelector('[aria-label="AI 도구 설치"] >> text=whisper 모델 small');
  if (shots) await page.screenshot({ path: join(shots, 'studio_3c_installer.png') });
  await page.click('[aria-label="AI 도구 설치"] >> text=닫기');
  console.log('AI 도구 설치 창 확인');
}

// ── 편집 화면: 후킹 문구, 장면 빼기·순서 바꾸기, 내레이션 고치고 미리 듣기 → 새 버전 ──
const plan1 = JSON.parse(readFileSync(join(j1.out_dir, 'edit_plan.json'), 'utf8'));
console.log(`편집 전: 장면 ${plan1.scenes.length}개`);
await page.click(`.job.done:has-text("#${firstId} ") >> text=편집`);
await page.waitForSelector('.editor .scenes li');
await page.fill('[aria-label="후킹 문구"]', '편집 시험 후킹');
const n = plan1.scenes.length;
await page.click(`[aria-label="장면 ${n} 빼기"]`);
if (n >= 3) await page.click('[aria-label="장면 2 위로"]');
await page.fill('[aria-label="사건의 시작 내레이션"]', '편집 화면에서 고친 내레이션입니다.');
await page.click('.ed-col >> text=미리 듣기 >> nth=0');
await page.waitForSelector('.editor audio', { timeout: 60000 });
console.log('내레이션 미리 듣기: 음성 생성됨');
if (shots) await page.screenshot({ path: join(shots, 'studio_4_editor.png') });
await page.click('text=새 버전으로 다시 만들기');
await page.waitForSelector('.editor', { state: 'detached' });
const j2id = (await page.evaluate(() => window.studio.invoke('jobs:list')))[0].id;
if (j2id === firstId || j2id === listed[1].id) fail('새 버전 작업이 만들어지지 않음');
const j2 = await waitJob(j2id, '편집본');
if (j2.out_dir === j1.out_dir) fail('편집본이 이전 결과 폴더를 덮어씀');
const plan2 = JSON.parse(readFileSync(join(j2.out_dir, 'edit_plan.json'), 'utf8'));
const tl2 = JSON.parse(readFileSync(join(j2.out_dir, 'timeline.json'), 'utf8'));
const scr2 = JSON.parse(readFileSync(join(j2.out_dir, 'narration_script.json'), 'utf8'));
const want = plan1.scenes.slice(0, n - 1);
if (n >= 3) [want[0], want[1]] = [want[1], want[0]];
if (JSON.stringify(plan2.scenes.map((s) => s.start)) !== JSON.stringify(want.map((s) => s.start))) fail(`편집한 장면 순서가 반영되지 않음: ${plan2.scenes.map((s) => s.start)} / 기대 ${want.map((s) => s.start)}`);
else console.log(`편집 반영: 장면 ${n}개 → ${plan2.scenes.length}개, 순서 바꿈 확인`);
if (tl2.script.hookText !== '편집 시험 후킹') fail('후킹 문구가 반영되지 않음: ' + tl2.script.hookText); else console.log('후킹 문구 반영 확인');
if (scr2.narration.setup !== '편집 화면에서 고친 내레이션입니다.') fail('내레이션이 반영되지 않음'); else console.log('내레이션 반영 확인');
if (!existsSync(join(j1.out_dir, 'shorts_9x16.mp4'))) fail('이전 결과가 사라짐');
await page.click(`.job >> nth=0`);
await page.waitForTimeout(1200);
if (shots) await page.screenshot({ path: join(shots, 'studio_5_versions.png') });
// 캐시 정리: 결과물은 그대로
await page.click('text=설정');
await page.click('text=캐시·작업 폴더 정리');
await page.waitForSelector('text=/MB 확보/');
console.log('캐시 정리:', await page.textContent('text=/MB 확보/'));
await page.click('.modal >> text=취소');
for (const j of [j1, j1b, j2]) if (!existsSync(join(j.out_dir, 'shorts_9x16.mp4'))) fail('캐시 정리 후 결과물이 사라짐: ' + j.out_dir);
const after = { hash: hash(src), mtime: statSync(src).mtimeMs };
if (after.hash !== before.hash || after.mtime !== before.mtime) fail('원본 영상이 바뀌었습니다!'); else console.log('원본 보호 확인: 원본 파일 변경 없음');
if (!existsSync(join(home, 'AppData', 'ASTRA DRAMA STUDIO', 'studio.sqlite')) && !existsSync(join(home, '.config', 'ASTRA DRAMA STUDIO', 'studio.sqlite'))) fail('전용 DB 파일 없음');
await app.close();
console.log(process.exitCode ? 'E2E 실패' : 'E2E 통과');
