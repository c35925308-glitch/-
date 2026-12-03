// 알람 E2E: 말로 반복 알람 맞추기, 그날 일정 묻기, 못 하는 표현 안내, 알람이 울리면 호출어 없이 "5분 뒤에 다시"·버튼으로 다시 알림,
// iPhone에서 알람 목록 보기·반복 바꾸기·끄기, PC 제어판에서 요일 골라 반복 알람 추가
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { encodeWav } from '../src/shared/wav';

const ROOT = resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const ready = existsSync(CHROME) && existsSync(join(ROOT, 'dist', 'renderer', 'index.html'));

describe.skipIf(!ready)('E2E: 알람·일정', () => {
  let srv: JarvisServer;
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-e2e-alarm-'));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
      whisperUrl: 'http://127.0.0.1:1', log: () => {}, updateSchedule: false,
    });
    srv.db.updateSection('voice', { ttsEngine: 'browser' });
    writeFileSync(join(dir, 'silence.wav'), encodeWav({ sampleRate: 48000, samples: new Float32Array(48000 * 5) }));
  });
  afterAll(async () => { await srv?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('iPhone: 말로 반복 알람 → 일정 묻기 → 울리면 "5분 뒤에 다시" → 목록에서 반복 바꾸기·끄기', async () => {
    const { chromium, devices } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, 'silence.wav')}`, '--autoplay-policy=no-user-gesture-required'] });
    const page = await (await browser.newContext({ ...devices['iPhone 15'], ignoreHTTPSErrors: true })).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      const pair = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken } })).json();
      await page.goto(`https://127.0.0.1:${srv.mobileInfo.httpsPort}/?pair=${pair.code}&debug=1&noguide=1`);
      await page.getByRole('button', { name: '이 iPhone을 자비스에 등록' }).click();
      await page.getByRole('button', { name: /탭하여 자비스 시작/ }).click();
      await page.waitForFunction(() => (window as any).__jarvis?.settings?.voice?.ttsEngine === 'browser');
      const say = (t: string) => page.evaluate((x) => (window as any).__jarvis.handleUtterance(x), t);

      // 1) 반복 알람
      await say('매일 밤 11시 59분에 약 먹으라고 알려줘');
      await page.getByText(/^매일 오후 11시 59분에 "약 먹기" 알람을 맞췄습니다/).waitFor({ timeout: 5000 });
      await expect.poll(() => srv.db.pendingReminders().map((r) => `${r.label}|${r.repeat}`)).toEqual(['약 먹기|daily']);
      // 2) 그날 일정: 반복 알람은 내일도 나옴
      await say('내일 알람 뭐야');
      await page.getByText('내일 알람이 1개 있습니다. 오후 11시 59분 약 먹기(매일).').waitFor({ timeout: 5000 });
      // 3) 못 하는 표현은 못 한다고
      await say('공휴일 빼고 매일 7시에 깨워줘');
      await page.getByText(/공휴일은 아직 구분하지 못합니다/).waitFor({ timeout: 5000 });
      expect(srv.db.pendingReminders()).toHaveLength(1);

      // 4) 알람이 울림 → 버튼과 함께 표시, 호출어 없이 바로 듣는 상태
      await page.evaluate(() => (window as any).__jarvis.standby(false)); // 호출어 대기 중에 알람이 울린 경우
      await expect.poll(() => page.evaluate(() => (window as any).__jarvis.state)).toBe('standby');
      const r = await (await fetch(srv.desktopUrl + '/api/reminders', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'alarm', label: '회의', due: Date.now() + 1500 }) })).json();
      const banner = page.getByRole('alertdialog', { name: '알람' });
      await banner.getByText('⏰ 알림 · 회의').waitFor({ timeout: 10000 });
      await expect.poll(() => page.evaluate(() => (window as any).__jarvis.state), { timeout: 10000 }).toBe('listening');
      await say('5분 뒤에 다시');
      await page.getByText('5분 뒤에 다시 알려 드리겠습니다.').waitFor({ timeout: 5000 });
      await expect.poll(() => srv.db.pendingReminders().filter((x) => x.label === '회의 (다시 알림)').length).toBe(1);
      const sn = srv.db.pendingReminders().find((x) => x.label === '회의 (다시 알림)')!;
      expect(Math.abs(sn.due - (Date.now() + 5 * 60000))).toBeLessThan(10000);
      // 버튼으로도 다시 알림
      await banner.getByRole('button', { name: '⏰ 5분 뒤 다시' }).click();
      await banner.waitFor({ state: 'detached' });
      await expect.poll(() => srv.db.pendingReminders().filter((x) => x.label === '회의 (다시 알림)').length).toBe(2);
      expect(srv.db.getReminder(r.id)!.fired).toBeGreaterThan(0);

      // 5) iPhone 알람 목록: 반복 표시, 반복을 주말로 바꾸기, 끄기
      await page.getByRole('button', { name: /알람 · 메모/ }).click();
      const dlg = page.getByRole('dialog', { name: '알람 · 메모' });
      await dlg.getByText('· 매일').waitFor();
      await dlg.getByLabel('약 먹기 반복').selectOption('weekends');
      await expect.poll(() => srv.db.pendingReminders().find((x) => x.label === '약 먹기')?.repeat).toBe('weekends');
      expect([0, 6]).toContain(new Date(srv.db.pendingReminders().find((x) => x.label === '약 먹기')!.due).getDay());
      await dlg.getByText('· 주말').waitFor();
      await dlg.getByRole('row', { name: /약 먹기/ }).getByRole('button', { name: '끄기' }).click();
      await expect.poll(() => srv.db.pendingReminders().some((x) => x.label === '약 먹기')).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 120000);

  it('PC 제어판: 요일을 골라 반복 알람 추가', async () => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME });
    try {
      const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
      await page.goto(`${srv.desktopUrl}/panel.html#token=${srv.desktopToken}`);
      await page.getByLabel('알람 시각').fill('08:15');
      await page.getByLabel('알림 이름').fill('수영');
      await page.getByLabel('새 알람 반복').selectOption('custom');
      const days = page.getByRole('group', { name: '새 알람 반복 요일' });
      await days.getByRole('button', { name: '화' }).click();
      await days.getByRole('button', { name: '목' }).click();
      await days.getByRole('button', { name: '월' }).click(); // 월은 처음부터 골라져 있음 → 해제
      expect(await days.getByRole('button', { name: '화' }).getAttribute('aria-pressed')).toBe('true');
      await page.getByRole('button', { name: '알람 추가' }).click();
      await expect.poll(() => srv.db.pendingReminders().find((x) => x.label === '수영')?.repeat).toBe('days:2,4');
      const r = srv.db.pendingReminders().find((x) => x.label === '수영')!;
      expect([new Date(r.due).getHours(), new Date(r.due).getMinutes()]).toEqual([8, 15]);
      expect([2, 4]).toContain(new Date(r.due).getDay());
      await page.getByText('· 매주 화·목').waitFor();
    } finally {
      await browser.close();
    }
  }, 60000);
});
