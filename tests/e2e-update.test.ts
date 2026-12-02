// 업데이트 알림 E2E: 제어판에서 켜기 → 새 버전 알림 → 바뀐 점 보기 → 업데이트(내려받기·검증) → 나중에
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJarvisServer, type JarvisServer } from '../src/server/server';

const ROOT = resolve(__dirname, '..');
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const ready = existsSync(CHROME) && existsSync(join(ROOT, 'dist', 'renderer', 'panel.html'));

describe.skipIf(!ready)('E2E: 업데이트 알림', () => {
  let srv: JarvisServer;
  let rel: http.Server;
  let dir: string;
  const urls: string[] = [];
  const EXE = Buffer.alloc(300000, 7);
  beforeAll(async () => {
    rel = http.createServer((req, res) => {
      urls.push(req.url!);
      const base = `http://127.0.0.1:${(rel.address() as any).port}`;
      if (req.url!.endsWith('/releases/latest')) return res.end(JSON.stringify({ tag_name: 'v99.0.0', body: '- 호출어 인식 개선\n- 목소리 개선', assets: [{ name: 'ASTRA_JARVIS.exe', size: EXE.length, browser_download_url: base + '/a.exe' }, { name: 'ASTRA_JARVIS.exe.sha256', size: 80, browser_download_url: base + '/a.sha256' }] }));
      if (req.url === '/a.exe') return res.end(EXE);
      if (req.url === '/a.sha256') return res.end(createHash('sha256').update(EXE).digest('hex') + '  ASTRA_JARVIS.exe');
      res.statusCode = 404; res.end();
    });
    await new Promise<void>((r) => rel.listen(0, '127.0.0.1', () => r()));
    dir = mkdtempSync(join(tmpdir(), 'jarvis-e2e-upd-'));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'dist', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false, whisperUrl: 'http://127.0.0.1:1', log: () => {},
      updateApiBase: `http://127.0.0.1:${(rel.address() as any).port}`,
    });
    srv.db.updateSection('voice', { ttsEngine: 'browser' });
  });
  afterAll(async () => { await srv?.close(); rel?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('켜기 전에는 요청 없음 → 켜면 새 버전 알림 → 업데이트 누르면 내려받고 검증', async () => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    try {
      await page.goto(`${srv.desktopUrl}/panel.html#token=${srv.desktopToken}`);
      await page.getByText(/최신 버전 번호만/).waitFor();
      expect(urls).toEqual([]);
      await page.getByRole('button', { name: '알림 켜기' }).click();
      await page.getByText('새 버전 99.0.0이(가) 있습니다').waitFor();
      expect(urls).toEqual(['/repos/c35925308-glitch/-/releases/latest']); // 아직 내려받지 않음
      await page.getByRole('button', { name: '바뀐 점 보기' }).click();
      await page.getByText(/호출어 인식 개선/).waitFor();
      await page.getByRole('button', { name: '업데이트', exact: true }).click();
      await page.getByText(/검증값\(SHA256\)을 확인했습니다/).waitFor();
      expect(urls.slice(1)).toEqual(['/a.sha256', '/a.exe']);
      // 브라우저(개발용)에서는 설치하지 않고 안내만
      await page.getByRole('button', { name: /지금 설치/ }).click();
      await page.getByText('PC 프로그램에서만 설치할 수 있습니다').waitFor();
      await page.getByRole('button', { name: '나중에' }).click();
      expect(await page.getByText('새 버전 99.0.0이(가) 있습니다').count()).toBe(0);
      await page.getByRole('button', { name: '자동 확인 끄기' }).click();
      await page.getByText('자동 확인 꺼짐').waitFor();
      expect(srv.db.getMeta('updateCheck')).toBe('off');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 90000);
});
