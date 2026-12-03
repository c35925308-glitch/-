// 점검 도우미 E2E: PC 제어판에서 항목 넘기기·자동 측정(가짜 마이크 포함)·기록, iPhone에서 iPhone 항목만 기록 → PC 결과 파일에 합쳐짐
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { CHECK_ITEMS } from '../src/shared/checklist';

const ROOT = resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const ready = existsSync(CHROME) && existsSync(join(ROOT, 'dist', 'renderer', 'panel.html'));

describe.skipIf(!ready)('E2E: 점검 도우미', () => {
  let srv: JarvisServer;
  let ai: http.Server;
  let dir: string;
  // 전체 테스트에서는 실제 whisper 경로가 환경 변수로 주어짐 → 이 테스트는 "엔진 없음"을 보려고 잠시 비움
  const savedEnv = { bin: process.env.WHISPER_SERVER_BIN, model: process.env.WHISPER_MODEL };
  beforeAll(async () => {
    delete process.env.WHISPER_SERVER_BIN; delete process.env.WHISPER_MODEL;
    dir = mkdtempSync(join(tmpdir(), 'jarvis-e2e-check-'));
    ai = http.createServer((req, res) => { req.resume(); res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] })); });
    await new Promise<void>((r) => ai.listen(0, '127.0.0.1', () => r()));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
      whisperUrl: 'http://127.0.0.1:1', log: () => {}, updateSchedule: false,
    });
    srv.db.updateSection('ai', { ollamaUrl: `http://127.0.0.1:${(ai.address() as any).port}` });
    srv.db.updateSection('voice', { ttsEngine: 'browser' });
  });
  afterAll(async () => {
    await srv?.close(); ai?.close(); rmSync(dir, { recursive: true, force: true });
    if (savedEnv.bin) process.env.WHISPER_SERVER_BIN = savedEnv.bin;
    if (savedEnv.model) process.env.WHISPER_MODEL = savedEnv.model;
  });

  it('PC에서 점검 → iPhone에서 iPhone 항목 → 결과 파일', async () => {
    const { chromium, devices } = await import('playwright-core');
    // 가짜 마이크: Chromium 기본 가짜 장치는 삐 소리를 계속 냄 → 소리 크기 측정이 됨
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    const errors: string[] = [];
    try {
      const pc = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
      pc.on('pageerror', (e) => errors.push('PC: ' + e.message));
      await pc.goto(`${srv.desktopUrl}/panel.html#token=${srv.desktopToken}`);
      await pc.getByRole('button', { name: '🩺 점검 도우미' }).click();
      const dlg = pc.getByRole('dialog', { name: '점검 도우미' });
      await dlg.getByText(`1/${CHECK_ITEMS.length} · 설치와 시작`).waitFor();
      await dlg.getByText('설치 스크립트가 오류 없이 끝남').waitFor();
      // 1) 직접 고르기 + 메모
      await dlg.getByLabel('메모').fill('경고 1개 (방화벽 창)');
      await dlg.getByRole('button', { name: '⚠ 일부' }).click();
      await expect.poll(() => JSON.parse(srv.db.getMeta('checkResults') ?? '{}').install).toMatchObject({ status: 'partial', note: '경고 1개 (방화벽 창)' });
      // 2) 다음 항목: 자동 측정 (음성 인식 엔진 없음 → 안 됨)
      await dlg.getByRole('button', { name: '다음 ▶' }).click();
      await dlg.getByText('음성 인식 엔진(whisper)이 켜지고 빠르게 답함').waitFor();
      await dlg.getByRole('button', { name: '📏 자동 측정' }).click();
      await dlg.getByText(/측정: 음성 인식 엔진 오류/).waitFor({ timeout: 20000 });
      expect(await dlg.getByRole('button', { name: '❌ 안 됨' }).getAttribute('aria-pressed')).toBe('true');
      // 3) AI 자동 측정 → 됨
      await dlg.getByRole('button', { name: '다음 ▶' }).click();
      await dlg.getByRole('button', { name: '📏 자동 측정' }).click();
      await dlg.getByText(/측정: 연결됨 · exaone3\.5:7\.8b/).waitFor();
      expect(await dlg.getByRole('button', { name: '✅ 됨' }).getAttribute('aria-pressed')).toBe('true');
      // 4) 목록에서 마이크 항목으로 → 가짜 마이크로 3초 측정
      await dlg.getByRole('button', { name: '📋 목록' }).click();
      await dlg.getByRole('button', { name: /마이크 소리 크기/ }).click();
      await dlg.getByRole('button', { name: '📏 자동 측정' }).click();
      await dlg.getByText(/3초 동안 평소 목소리로 말하세요/).waitFor();
      await dlg.getByText(/측정: 최대 \d+% · 평균 \d+%/).waitFor({ timeout: 10000 });
      const mic = JSON.parse(srv.db.getMeta('checkResults')!)['mic-level'];
      expect(['pass', 'fail']).toContain(mic.status);
      expect(Number(/최대 (\d+)%/.exec(mic.measured)![1])).toBeGreaterThan(0);
      // 측정이 끝나면 이 화면의 마이크는 꺼짐
      await expect.poll(() => pc.evaluate(() => [...document.querySelectorAll('audio,video')].length)).toBe(0);

      // 5) iPhone: iPhone 항목만 보이고, 고른 결과가 PC로 합쳐짐
      const start = await (await fetch(srv.desktopUrl + '/api/pair/start', { method: 'POST', headers: { 'x-jarvis-token': srv.desktopToken } })).json();
      const ctx = await browser.newContext({ ...devices['iPhone 15'], ignoreHTTPSErrors: true });
      const ip = await ctx.newPage();
      ip.on('pageerror', (e) => errors.push('iPhone: ' + e.message));
      await ip.goto(`https://127.0.0.1:${srv.mobileInfo.httpsPort}/?pair=${start.code}&noguide=1`);
      await ip.getByRole('button', { name: '이 iPhone을 자비스에 등록' }).click();
      await ip.getByRole('button', { name: '🩺 점검 도우미' }).click();
      const idlg = ip.getByRole('dialog', { name: '점검 도우미' });
      const nIphone = CHECK_ITEMS.filter((i) => i.device === 'iphone').length;
      await idlg.getByRole('button', { name: '📋 목록' }).click();
      expect(await idlg.locator('.check-list li').count()).toBe(nIphone);
      await idlg.getByRole('button', { name: /iPhone으로 대화/ }).click();
      await idlg.getByLabel('메모').fill('PC 기록에도 나옴');
      await idlg.getByRole('button', { name: '✅ 됨' }).click();
      expect(await idlg.getByRole('button', { name: /결과 저장/ }).count()).toBe(0); // 결과 파일은 PC에서
      // PC 화면에도 몇 초 안에 보임
      await dlg.getByRole('button', { name: '📋 목록' }).click();
      await dlg.getByRole('button', { name: /✅ 됨 iPhone 연결 · iPhone으로 대화/ }).waitFor({ timeout: 10000 });

      // 6) 결과 저장 → 표
      await dlg.getByRole('button', { name: '돌아가기' }).click();
      await dlg.getByRole('button', { name: '📄 결과 저장 · 열기' }).click();
      const rep = dlg.getByLabel('점검 결과');
      await rep.waitFor();
      const text = await rep.textContent();
      const passN = Object.values(JSON.parse(srv.db.getMeta('checkResults')!)).filter((r: any) => r.status === 'pass').length;
      expect(text).toContain(`점검: 5/${CHECK_ITEMS.length} · 됨 ${passN} · 일부 1 · 안 됨 ${5 - passN - 1} · 건너뜀 0`);
      expect(text).toContain('| iPhone으로 대화 | iPhone | ✅ 됨 |  | PC 기록에도 나옴 |');
      const file = (await dlg.locator('code.url').textContent())!;
      expect(readFileSync(file, 'utf8')).toBe(text);
      if (process.env.SHOT_DIR) await pc.screenshot({ path: process.env.SHOT_DIR + '/check-report.png' });
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 120000);
});
