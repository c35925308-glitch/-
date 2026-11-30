// 접근성 E2E: axe-core 자동 검사, 키보드만으로 사용, 아주 큰 글씨·고대비, 음성 설정, 처음 사용 안내
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, existsSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { encodeWav } from '../src/shared/wav';

const ROOT = resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const ready = existsSync(CHROME) && existsSync(join(ROOT, 'dist', 'renderer', 'index.html'));
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
// 이름 없는 버튼/입력, 잘못된 aria, 언어 미지정 등 (색 대비는 고대비 모드에서 따로 검사)
const RULES = ['button-name', 'label', 'link-name', 'image-alt', 'html-has-lang', 'document-title', 'aria-allowed-attr', 'aria-required-attr', 'aria-valid-attr', 'aria-valid-attr-value', 'aria-roles', 'select-name', 'input-button-name', 'duplicate-id-aria'];

async function axe(page: any, rules: string[]) {
  await page.addScriptTag({ content: AXE });
  const r = await page.evaluate(async (ids: string[]) => {
    const res = await (window as any).axe.run(document, { runOnly: { type: 'rule', values: ids } });
    return res.violations.map((v: any) => `${v.id}: ${v.nodes.map((n: any) => n.target.join(' ')).slice(0, 5).join(' | ')}`);
  }, rules);
  return r as string[];
}

describe.skipIf(!ready)('E2E: 접근성', () => {
  let srv: JarvisServer;
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-a11y-'));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
      whisperUrl: 'http://127.0.0.1:1', log: () => {},
    });
    srv.db.updateSection('voice', { ttsEngine: 'browser' });
    writeFileSync(join(dir, 'silence.wav'), encodeWav({ sampleRate: 48000, samples: new Float32Array(48000 * 5) }));
  });
  afterAll(async () => { await srv?.close(); rmSync(dir, { recursive: true, force: true }); });

  const launch = async () => {
    const { chromium, devices } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, 'silence.wav')}`] });
    return { browser, devices };
  };

  it('PC 제어판: 모든 버튼·입력에 이름, 키보드만으로 사용, 대화상자 포커스, 큰 글씨·고대비', async () => {
    const { browser } = await launch();
    // axe 검사 스크립트를 넣기 위해 테스트에서만 CSP를 우회 (앱의 보안 정책은 그대로)
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, bypassCSP: true })).newPage();
    try {
      await page.goto(`${srv.desktopUrl}/panel.html#token=${srv.desktopToken}`);
      await page.getByRole('button', { name: /자비스 실행/ }).waitFor();
      expect(await axe(page, RULES)).toEqual([]);

      // 키보드: 첫 Tab은 "주요 버튼으로 건너뛰기", 이후 모든 포커스에 눈에 보이는 테두리
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('주요 버튼으로 건너뛰기');
      let checked = 0;
      for (let i = 0; i < 60; i++) {
        await page.keyboard.press('Tab');
        const f = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement;
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return { tag: el.tagName, name: el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 20), outline: cs.outlineStyle, width: parseFloat(cs.outlineWidth), visible: r.width > 0 && r.height > 0 };
        });
        if (f.tag === 'BODY') continue;
        expect(f.visible, JSON.stringify(f)).toBe(true);
        expect(f.outline !== 'none' && f.width >= 2, '포커스 테두리 없음: ' + JSON.stringify(f)).toBe(true);
        checked++;
      }
      expect(checked).toBeGreaterThan(40);

      // 대화상자: 열면 안으로 포커스, Tab은 안에서만, Esc로 닫으면 원래 버튼으로
      const dictBtn = page.getByRole('button', { name: /발음 사전/ });
      await dictBtn.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('dialog', { name: '발음 사전' }).waitFor();
      const inDialog = () => page.evaluate(() => !!document.activeElement?.closest('[role=dialog]'));
      expect(await inDialog()).toBe(true);
      for (let i = 0; i < 12; i++) { await page.keyboard.press('Tab'); expect(await inDialog()).toBe(true); }
      expect(await axe(page, RULES)).toEqual([]);
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'detached' });
      expect(await page.evaluate(() => document.activeElement?.textContent)).toMatch(/발음 사전/);

      // 아주 큰 글씨 / 고대비 (설정 → 화면 즉시 반영)
      await fetch(srv.desktopUrl + '/api/settings', { method: 'PUT', headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' }, body: JSON.stringify({ theme: { largeText: true, highContrast: true } }) });
      await page.waitForFunction(() => document.body.classList.contains('large-text') && document.body.classList.contains('high-contrast'));
      const sizes = await page.evaluate(() => ({ body: parseFloat(getComputedStyle(document.body).fontSize), btn: document.querySelector('button.big')!.getBoundingClientRect().height }));
      expect(sizes.body).toBeGreaterThanOrEqual(28); // 20px × 1.4
      expect(sizes.btn).toBeGreaterThanOrEqual(98); // 76px × 1.3
      // 고대비 모드에서 색 대비 검사 (WCAG AA)
      expect(await axe(page, ['color-contrast'])).toEqual([]);
      await fetch(srv.desktopUrl + '/api/settings', { method: 'PUT', headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' }, body: JSON.stringify({ theme: { largeText: false, highContrast: false } }) });
    } finally { await browser.close(); }
  }, 120000);

  it('iPhone: 처음 사용 안내(건너뛰기), 음성으로 설정, 접근성 검사', async () => {
    const { browser, devices } = await launch();
    const ctx = await browser.newContext({ ...devices['iPhone 15'], ignoreHTTPSErrors: true, bypassCSP: true });
    const page = await ctx.newPage();
    try {
      const pair = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken } })).json();
      await page.goto(`https://127.0.0.1:${srv.mobileInfo.httpsPort}/?pair=${pair.code}&debug=1`);
      expect(await axe(page, RULES)).toEqual([]); // 등록 화면
      await page.getByRole('button', { name: '이 iPhone을 자비스에 등록' }).click();
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).click();
      // 처음 시작: 사용법 안내 + 건너뛰기 버튼
      await page.getByText(/자비스 사용법을 알려드리겠습니다/).first().waitFor({ timeout: 5000 });
      const skip = page.getByRole('button', { name: /안내 건너뛰기/ });
      if (await skip.isVisible()) { await skip.click(); await skip.waitFor({ state: 'detached' }); }
      expect(await axe(page, RULES)).toEqual([]);

      const say = (t: string) => page.evaluate((x) => (window as any).__jarvis.handleUtterance(x), t);
      // 안내에서 들은 말("글씨 크게")을 따라 해도 자비스 자신의 메아리로 오인하지 않아야 한다.
      // (메아리는 자비스 말이 끝난 뒤 1.2초 안에 시작된 소리만 해당 → 사람처럼 잠시 뒤에 말한다)
      await page.waitForTimeout(1500);
      await say('글씨 크게');
      await page.waitForFunction(() => document.body.classList.contains('large-text'));
      expect(srv.db.getSettings().theme.largeText).toBe(true);
      await say('고대비 켜줘');
      await page.waitForFunction(() => document.body.classList.contains('high-contrast'));
      expect(await axe(page, ['color-contrast'])).toEqual([]);
      await say('대기 시간 15초로');
      await expect.poll(() => srv.db.getSettings().voice.pauseSeconds).toBe(15);
      await page.getByText('말씀이 끝날 때까지 최대 15초 기다리겠습니다.').waitFor({ timeout: 5000 });
      // 진짜 메아리: 자비스가 방금 한 말이 곧바로 다시 들어오면 무시해야 한다
      const ignored = await page.evaluate(async () => {
        const j = (window as any).__jarvis; let hit = '';
        const off = j.on('ignored', (p: any) => { hit = p.reason; });
        await j.handleUtterance('말씀이 끝날 때까지 최대 15초 기다리겠습니다');
        off(); return hit;
      });
      expect(ignored).toBe('자비스 자신의 음성');
      await say('마이크 감도 높게');
      await expect.poll(() => srv.db.getSettings().voice.micSensitivity).toBe('high');
      await say('목소리 조금 낮게');
      await expect.poll(() => srv.db.getSettings().voice.pitchPreset).toBe('low');
      await say('글씨 원래대로');
      await page.waitForFunction(() => !document.body.classList.contains('large-text'));
      await say('사용법 알려줘');
      await page.getByText(/자비스 사용법을 알려드리겠습니다/).first().waitFor({ timeout: 5000 });

      // 설정 대화상자도 검사
      await page.getByRole('button', { name: /음성·디자인 설정/ }).click();
      await page.getByRole('dialog').waitFor();
      expect(await axe(page, RULES)).toEqual([]);
      await page.keyboard.press('Escape');

      // 다시 열면 안내는 나오지 않음 (기기마다 한 번)
      await page.reload();
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).click();
      await page.waitForTimeout(1500);
      expect(await page.getByRole('button', { name: /안내 건너뛰기/ }).count()).toBe(0);
    } finally { await browser.close(); }
  }, 120000);
});
