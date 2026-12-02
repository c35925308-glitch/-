// 시작 마법사 E2E: 처음 실행하면 자동으로 열리고, 키보드만으로 ① 마이크 → ② "자비스" 세 번 → ③ 목소리 → ④ AI → ⑤ iPhone(건너뛰기)까지,
// 단계마다 접근성 검사(axe-core). 가짜 마이크(espeak "자비스"), 가짜 음성 인식, 가짜 AI. 처음에는 AI가 꺼져 있어 설치 안내 → 켜고 "다시 확인".
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { createRequire } from 'node:module';
import { mkdtempSync, existsSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { encodeWav, decodeWav, resample } from '../src/shared/wav';

const ROOT = resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const hasEspeak = (() => { try { execFileSync('espeak-ng', ['--version']); return true; } catch { return false; } })();
const ready = existsSync(CHROME) && existsSync(join(ROOT, 'dist', 'renderer', 'panel.html')) && hasEspeak && process.platform !== 'win32';
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const RULES = ['button-name', 'label', 'link-name', 'html-has-lang', 'aria-allowed-attr', 'aria-required-attr', 'aria-valid-attr', 'aria-valid-attr-value', 'aria-roles', 'select-name', 'duplicate-id-aria', 'color-contrast'];

describe.skipIf(!ready)('E2E: 시작 마법사', () => {
  let srv: JarvisServer;
  let whisper: http.Server, ai: http.Server;
  let aiPort = 0;
  let dir: string;
  // 전체 테스트의 실제 whisper 경로를 비움 (음성 인식 엔진이 없을 때 안내를 보려고)
  const savedEnv = { bin: process.env.WHISPER_SERVER_BIN, model: process.env.WHISPER_MODEL };
  const aiHandler: http.RequestListener = (req, res) => { req.resume(); res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] })); };
  beforeAll(async () => {
    delete process.env.WHISPER_SERVER_BIN; delete process.env.WHISPER_MODEL;
    dir = mkdtempSync(join(tmpdir(), 'jarvis-e2e-setup-'));
    whisper = http.createServer((req, res) => { if (req.url !== '/inference') return res.end('ok'); req.resume(); req.on('end', () => res.end(JSON.stringify({ text: '자비스' }))); });
    await new Promise<void>((r) => whisper.listen(0, '127.0.0.1', () => r()));
    // AI는 처음에 꺼져 있음 (포트만 잡아 두고 닫음)
    ai = http.createServer(aiHandler);
    await new Promise<void>((r) => ai.listen(0, '127.0.0.1', () => r()));
    aiPort = (ai.address() as any).port;
    await new Promise<void>((r) => ai.close(() => r()));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
      whisperUrl: `http://127.0.0.1:${(whisper.address() as any).port}`, log: () => {}, updateSchedule: false, setupWizard: true,
    });
    srv.db.updateSection('voice', { ttsEngine: 'browser' });
    srv.db.updateSection('ai', { ollamaUrl: `http://127.0.0.1:${aiPort}` });
    // 가짜 마이크: "자비스" 1초 + 조용함 2초 반복
    const f = join(dir, 'say.wav');
    execFileSync('espeak-ng', ['-v', 'ko', '-a', '180', '-w', f, '자비스']);
    const speech = resample(decodeWav(readFileSync(f)), 48000).samples;
    const mic = new Float32Array(48000 * 3);
    mic.set(speech.subarray(0, Math.min(speech.length, 48000)), 4800);
    writeFileSync(join(dir, 'mic.wav'), encodeWav({ sampleRate: 48000, samples: mic }));
  });
  afterAll(async () => {
    await srv?.close(); whisper?.close(); ai?.close(); rmSync(dir, { recursive: true, force: true });
    if (savedEnv.bin) process.env.WHISPER_SERVER_BIN = savedEnv.bin;
    if (savedEnv.model) process.env.WHISPER_MODEL = savedEnv.model;
  });

  it('키보드만으로 끝까지, 단계마다 접근성 검사', async () => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, 'mic.wav')}`] });
    // axe 검사 스크립트를 넣기 위해 테스트에서만 CSP를 우회
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, bypassCSP: true })).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const axe = async (where: string) => {
      await page.addScriptTag({ content: AXE });
      const v = await page.evaluate(async (ids) => (await (window as any).axe.run(document.querySelector('[role=dialog]'), { runOnly: { type: 'rule', values: ids } })).violations.map((x: any) => `${x.id}: ${x.nodes.map((n: any) => n.target.join(' ')).slice(0, 3).join(' | ')}`), RULES);
      expect(v, where).toEqual([]);
    };
    // Tab만 눌러 원하는 버튼에 닿은 뒤 Enter (마우스 없이)
    const press = async (name: RegExp | string) => {
      for (let i = 0; i < 60; i++) {
        await page.keyboard.press('Tab');
        const label = await page.evaluate(() => { const a = document.activeElement as HTMLElement | null; return a ? (a.getAttribute('aria-label') || a.textContent || '').trim() : ''; });
        if (typeof name === 'string' ? label === name : name.test(label)) {
          expect(await page.evaluate(() => !(document.activeElement as HTMLButtonElement).disabled)).toBe(true);
          await page.keyboard.press('Enter');
          return;
        }
      }
      throw new Error('키보드로 닿지 못함: ' + name);
    };
    const step = (t: string) => page.getByRole('heading', { name: t }).waitFor({ timeout: 15000 });
    try {
      await page.goto(`${srv.desktopUrl}/panel.html#token=${srv.desktopToken}`);
      const dlg = page.getByRole('dialog', { name: '시작 마법사' });
      await dlg.waitFor({ timeout: 10000 }); // 처음 실행: 자동으로 열림

      // ① 마이크: 막대가 움직이면 "다음"
      await step('① 마이크');
      await dlg.getByText('✔ 소리가 잘 들립니다').waitFor({ timeout: 15000 });
      expect(await dlg.getByRole('meter', { name: '마이크 소리 크기' }).count()).toBe(1);
      await axe('① 마이크');
      await press('다음 ▶');

      // ② "자비스" 세 번
      await step('② "자비스" 불러 보기');
      for (let k = 1; k <= 3; k++) {
        await press(new RegExp(`말하기 \\(${k}번째\\)`));
        await expect.poll(() => dlg.locator('.setup-tries li').count(), { timeout: 20000 }).toBe(k);
      }
      await dlg.getByText('세 번 모두 알아들었습니다.').waitFor();
      await axe('② 호출어');
      await press('다음 ▶');

      // ③ 목소리: 들어 보기 → 다음
      await step('③ 목소리');
      expect(await dlg.getByRole('button', { name: '다음 ▶' }).isDisabled()).toBe(true);
      await press('🔊 들어 보기');
      await axe('③ 목소리');
      await press('다음 ▶');

      // ④ AI: 꺼져 있으면 설치 안내, 켜고 "다시 확인" → 다음
      await step('④ AI 연결');
      await dlg.getByRole('link', { name: 'ollama.com' }).waitFor();
      await dlg.getByText('ollama pull exaone3.5:7.8b').waitFor();
      await axe('④ AI(꺼짐)');
      ai = http.createServer(aiHandler);
      await new Promise<void>((r) => ai.listen(aiPort, '127.0.0.1', () => r()));
      await press('다시 확인');
      await dlg.getByText('✔ 연결되었습니다: exaone3.5:7.8b').waitFor({ timeout: 10000 });
      await press('다음 ▶');

      // ⑤ iPhone: QR을 띄워 보고 건너뛰기
      await step('⑤ iPhone 연결');
      await press('📱 QR코드 표시');
      await dlg.getByText('② 자비스 연결', { exact: true }).waitFor();
      await axe('⑤ iPhone');
      await press('건너뛰기');

      // 끝: 요약, 저장된 진행 상태
      await step('준비가 끝났습니다');
      await dlg.getByText('✅ ① 마이크 · 완료').waitFor();
      await dlg.getByText('— ⑤ iPhone 연결 · 건너뜀').waitFor();
      const w = JSON.parse(srv.db.getMeta('setupWizard')!);
      expect(w.steps).toEqual({ mic: 'done', wake: 'done', voice: 'done', ai: 'done', iphone: 'skipped' });
      expect(w.finishedAt).toBeGreaterThan(0);
      await press('끝내기');
      await dlg.waitFor({ state: 'detached' });
      // 다시 열어도 자동으로는 안 열림, 제어판 버튼으로는 열림
      await page.reload();
      await page.getByRole('button', { name: '🧭 시작 마법사' }).waitFor();
      await page.waitForTimeout(800);
      expect(await page.getByRole('dialog', { name: '시작 마법사' }).count()).toBe(0);
      // 음성은 저장하지 않음 (기록 테이블에 남지 않음)
      expect(srv.db.historyCount()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 180000);

  it('문제가 있으면 그 자리에서 안내: 마이크가 막힘 → 다시 시도, 음성 인식 엔진 없음 → REPAIR_JARVIS.bat', async () => {
    await fetch(srv.desktopUrl + '/api/setup', { method: 'PUT', headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' }, body: '{"restart":true}' });
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    try {
      const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
      // 처음에는 Windows가 마이크를 막은 것처럼
      await page.addInitScript(() => {
        const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        (window as any).__block = true;
        navigator.mediaDevices.getUserMedia = async (c) => { if ((window as any).__block) throw new DOMException('Permission denied', 'NotAllowedError'); return orig(c); };
      });
      await page.goto(`${srv.desktopUrl}/panel.html#token=${srv.desktopToken}`);
      const dlg = page.getByRole('dialog', { name: '시작 마법사' });
      await dlg.getByRole('alert').getByText(/마이크 사용이 막혀 있습니다/).waitFor({ timeout: 10000 });
      // 브라우저에서는 Windows 설정 열기 버튼이 없음 (PC 앱에서만)
      expect(await dlg.getByRole('button', { name: 'Windows 마이크 설정 열기' }).count()).toBe(0);
      expect(await dlg.getByRole('button', { name: '다음 ▶' }).isDisabled()).toBe(true);
      await page.evaluate(() => { (window as any).__block = false; });
      await dlg.getByRole('button', { name: '다시 시도' }).click();
      await expect.poll(() => dlg.getByRole('alert').count()).toBe(0);

      // 음성 인식 엔진이 꺼져 있으면 REPAIR 안내 → 켜고 "다시 확인"
      whisper.close(); whisper.closeAllConnections();
      await dlg.getByRole('button', { name: '건너뛰기' }).click();
      await dlg.getByText(/음성 인식 엔진이 준비되지 않았습니다/).waitFor({ timeout: 15000 });
      await dlg.locator('b', { hasText: 'REPAIR_JARVIS.bat' }).waitFor();
      const port = Number(new URL(srv.whisper.opts.url).port);
      whisper = http.createServer((req, res) => { if (req.url !== '/inference') return res.end('ok'); req.resume(); req.on('end', () => res.end(JSON.stringify({ text: '자비스' }))); });
      await new Promise<void>((r) => whisper.listen(port, '127.0.0.1', () => r()));
      await dlg.getByRole('button', { name: '다시 확인' }).click();
      await dlg.getByRole('button', { name: /말하기 \(1번째\)/ }).waitFor({ timeout: 15000 });
      // "나중에" → 닫히고 이번 실행에서는 다시 자동으로 안 열림
      await dlg.getByRole('button', { name: '나중에' }).click();
      await dlg.waitFor({ state: 'detached' });
      await page.reload();
      await page.getByRole('button', { name: '🧭 시작 마법사' }).waitFor();
      await page.waitForTimeout(800);
      expect(await page.getByRole('dialog', { name: '시작 마법사' }).count()).toBe(0);
      expect(JSON.parse(srv.db.getMeta('setupWizard')!)).toMatchObject({ current: 'wake', steps: { mic: 'skipped' } });
    } finally {
      await browser.close();
    }
  }, 120000);
});
