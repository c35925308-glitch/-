// 내 데이터 화면 E2E: PC 제어판에서 실제로 눌러 보기 (확인 창, 내보내기·가져오기, 초기화 두 번 확인)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, existsSync, rmSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJarvisServer, type JarvisServer } from '../src/server/server';

const ROOT = resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const ready = existsSync(CHROME) && existsSync(join(ROOT, 'dist', 'renderer', 'panel.html'));

describe.skipIf(!ready)('E2E: 내 데이터', () => {
  let srv: JarvisServer;
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-e2e-data-'));
    const start = () => createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false, whisperUrl: 'http://127.0.0.1:1', log: () => {},
    });
    srv = await start();
    srv.db.addHistory('user', '백업에 남은 대화', 'desktop');
    await srv.close();
    srv = await start(); // 대화가 들어 있는 오늘 백업 생성
    srv.db.updateSection('voice', { ttsEngine: 'browser' });
    srv.db.addMemory('나는 등산을 좋아한다');
    srv.db.addMemo('약 먹기');
    srv.db.addDictionary('차비스', '자비스');
  }, 60000);
  afterAll(async () => { await srv?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('기록 지우기 확인 창 → 내 데이터 → 내보내기 → 초기화(두 번 확인) → 가져오기', async () => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.goto(`${srv.desktopUrl}/panel.html#token=${srv.desktopToken}`);

      // 1) 기록 지우기: 누르기만 해서는 지워지지 않고 확인 창이 뜸
      await page.getByRole('button', { name: '기록 지우기', exact: true }).click();
      const dlg = page.getByRole('dialog', { name: '대화 기록 지우기' });
      await dlg.waitFor();
      expect(srv.db.historyCount()).toBe(1);
      await dlg.getByLabel(/이전 백업 파일에서도/).check();
      await dlg.getByRole('button', { name: '대화와 백업 속 대화 지우기' }).click();
      await page.getByText(/백업 \d+개에서도 지움/).waitFor();
      expect(srv.db.historyCount()).toBe(0);
      for (const f of readdirSync(join(dir, 'backup'))) expect(readFileSync(join(dir, 'backup', f)).includes(Buffer.from('백업에 남은 대화'))).toBe(false);

      // 2) 내 데이터: 개수 표시
      await page.getByRole('button', { name: '📁 내 데이터' }).click();
      const data = page.getByRole('dialog', { name: '내 데이터' });
      await data.getByText(dir).waitFor();
      await expect.poll(() => data.locator('tr', { hasText: '기억' }).first().innerText()).toContain('1개');

      // 3) 내보내기 → 파일 내려받기
      const [dl] = await Promise.all([page.waitForEvent('download'), data.getByRole('button', { name: '💾 데이터 내보내기' }).click()]);
      expect(dl.suggestedFilename()).toMatch(/^jarvis-data-\d{4}-\d{2}-\d{2}\.json$/);
      const file = join(dir, 'export.json');
      await dl.saveAs(file);
      const exported = JSON.parse(readFileSync(file, 'utf8'));
      expect(exported.memories.map((m: any) => m.text)).toEqual(['나는 등산을 좋아한다']);

      // 4) 초기화: 첫 확인 → 문구 입력 전에는 버튼이 꺼져 있음 → 입력 후 초기화
      await data.getByRole('button', { name: '♻ 모든 데이터 초기화…' }).click();
      await data.getByRole('button', { name: '계속' }).click();
      const go = data.getByRole('button', { name: '초기화', exact: true });
      expect(await go.isDisabled()).toBe(true);
      await data.getByLabel('초기화 확인 문구').fill('초기화');
      expect(await go.isDisabled()).toBe(true);
      expect(srv.db.listMemories()).toHaveLength(1);
      await data.getByLabel('초기화 확인 문구').fill('모든 데이터 초기화');
      await go.click();
      await page.getByText(/모든 데이터를 초기화했습니다/).waitFor();
      expect(srv.db.listMemories()).toHaveLength(0);
      expect(srv.db.listDictionary()).toHaveLength(0);

      // 5) 가져오기: 파일 고르기 → 미리 보기 → 합쳐서 가져오기
      await data.getByLabel('가져올 파일').setInputFiles(file);
      await data.getByText(/발음 사전 1개, 기억 1개, 메모 1개/).waitFor();
      await data.getByRole('button', { name: '합쳐서 가져오기' }).click();
      await page.getByText(/가져왔습니다/).waitFor();
      expect(srv.db.listMemories().map((m) => m.text)).toEqual(['나는 등산을 좋아한다']);
      expect(srv.db.listDictionary().map((d) => d.heard)).toEqual(['차비스']);

      // 6) 잘못된 파일은 거부 메시지
      writeFileSync(join(dir, 'bad.json'), '{"format":"x"}');
      await data.getByLabel('가져올 파일').setInputFiles(join(dir, 'bad.json'));
      await page.getByText(/가져올 수 없는 파일/).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 90000);
});
