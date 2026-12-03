// 호출어 화면 E2E: 바꾸기(경고) → 5번 말해 등록 → 기록 보고 고치기 (가짜 음성 인식, 가짜 마이크)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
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

describe.skipIf(!ready)('E2E: 호출어 화면', () => {
  let srv: JarvisServer;
  let whisper: http.Server;
  let dir: string;
  // 등록 때 들린 말 (차례대로)
  const heard = ['프라이데이', '브라이대', '프라이데이', '프라이 대이', '프라이데이'];
  let n = 0;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-e2e-wake-'));
    whisper = http.createServer((req, res) => { if (req.url !== '/inference') return res.end('ok'); req.resume(); req.on('end', () => res.end(JSON.stringify({ text: heard[n++ % heard.length] }))); });
    await new Promise<void>((r) => whisper.listen(0, '127.0.0.1', () => r()));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
      whisperUrl: `http://127.0.0.1:${(whisper.address() as any).port}`, log: () => {}, updateSchedule: false,
    });
    srv.db.updateSection('voice', { ttsEngine: 'browser' });
    // 가짜 마이크: 말소리 1초 + 조용함 2초를 반복
    const f = join(dir, 'say.wav');
    execFileSync('espeak-ng', ['-v', 'ko', '-a', '180', '-w', f, '프라이데이']);
    const speech = resample(decodeWav(readFileSync(f)), 48000).samples;
    const mic = new Float32Array(48000 * 3);
    mic.set(speech.subarray(0, Math.min(speech.length, 48000)), 4800);
    writeFileSync(join(dir, 'mic.wav'), encodeWav({ sampleRate: 48000, samples: mic }));
  });
  afterAll(async () => { await srv?.close(); whisper?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('호출어 바꾸기 → 5번 등록 → 다르게 들린 발음 저장 → 기록 고치기', async () => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${join(dir, 'mic.wav')}`] });
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.goto(`${srv.desktopUrl}/panel.html#token=${srv.desktopToken}`);
      await page.getByRole('button', { name: '📣 호출어' }).click();
      const dlg = page.getByRole('dialog', { name: '호출어' });

      // 1) 짧은 말은 경고, 바꾸고 "자비스"도 유지
      await dlg.getByLabel('호출어').fill('야');
      await dlg.getByText(/3음절 이상/).waitFor();
      await dlg.getByLabel('호출어').fill('프라이데이');
      expect(await dlg.getByRole('alert').count()).toBe(0);
      await dlg.getByLabel(/"자비스"라고 불러도/).check();
      await dlg.getByRole('button', { name: '호출어 저장' }).click();
      await expect.poll(() => srv.db.getSettings().voice.wakeWords).toEqual(['프라이데이', '자비스']);

      // 2) 5번 말해 등록
      await dlg.getByRole('button', { name: '🎤 등록 시작' }).click();
      const en = page.getByRole('dialog', { name: /호출어 등록/ });
      for (let k = 0; k < 5; k++) {
        await en.getByRole('button', { name: '🎤 말하기' }).click();
        await en.getByText(new RegExp(`^${k + 1}\\. `)).waitFor({ timeout: 15000 });
      }
      await en.getByText(/5번 중 4번/).waitFor(); // "브라이대"만 바로 못 알아들음 ("프라이 대이"는 충분히 비슷)
      await en.getByText('“브라이대” → “프라이데이”').waitFor();
      await en.getByText('“프라이 대이” → “프라이데이”').waitFor();
      await en.getByRole('button', { name: '저장' }).click();
      await expect.poll(() => srv.db.listDictionary().map((d) => `${d.heard}>${d.intended}`).sort()).toEqual(['브라이대>프라이데이', '프라이 대이>프라이데이']);

      // 3) 기록: 잘못 깸 → "이 말에는 깨지 않기", 거의 호출어 → "호출어로 인정"
      srv.db.logWake('false', '브라이대', 0.9);
      srv.db.logWake('near', '프라이팬 꺼내', 0.6);
      // 저장하면 등록 화면이 닫히고 호출어 화면으로 돌아옴 (화면이 바뀐 뒤에 닫기)
      await en.waitFor({ state: 'detached' });
      await page.getByRole('dialog', { name: '호출어' }).getByRole('button', { name: '닫기' }).click();
      await page.getByRole('button', { name: '📣 호출어' }).click();
      const dlg2 = page.getByRole('dialog', { name: '호출어' });
      await dlg2.getByText(/잘못 깸 · “브라이대”/).waitFor();
      await dlg2.getByRole('button', { name: '이 말에는 깨지 않기' }).click();
      await expect.poll(() => srv.db.getSettings().voice.wakeExclude).toEqual(['브라이대']);
      await expect.poll(() => srv.db.listDictionary().map((d) => d.heard)).toEqual(['프라이 대이']); // 반대되는 사전 항목은 지움
      await dlg2.getByRole('button', { name: '호출어로 인정' }).click();
      await expect.poll(() => srv.db.listDictionary().map((d) => d.heard).sort()).toEqual(['프라이 대이', '프라이팬']);
      await expect.poll(() => srv.db.listWakeLog().length).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 180000);
});
