// 15.1.0 배포 준비: 버전 번호가 모든 곳에서 같음, 15.0 사용자에게 새 버전 알림, 배포 설명(검증값·SmartScreen·확인 못 한 것), 배포 작업 설정
import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { VERSION } from '../src/server/server';
import { Updater } from '../src/server/updater';
import { JarvisDB } from '../src/server/db';
// @ts-expect-error 스크립트(.mjs)를 시험에서 직접 불러옴
import { releaseNotes, changelogSection, shaTable } from '../scripts/release-notes.mjs';

const ROOT = resolve(__dirname, '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
const changelog = readFileSync(join(ROOT, 'CHANGELOG_KR.md'), 'utf8');
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe('버전 15.1.0', () => {
  it('package.json, package-lock.json, 서버(화면·업데이트 확인에 쓰는 값)가 같음', () => {
    expect(pkg.version).toBe('15.1.0');
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages[''].version).toBe(pkg.version);
    expect(VERSION).toBe(pkg.version);
  });
  it('CHANGELOG에 이 버전 부분이 있고, 확인하지 못한 것을 숨기지 않음', () => {
    const s = changelogSection(changelog, pkg.version);
    expect(s).toMatch(/### 아직 실제 기기에서 확인하지 못한 것/);
    expect(s).toMatch(/SmartScreen/);
    expect(() => changelogSection(changelog, '99.0.0')).toThrow(/99\.0\.0/);
  });
});

describe('업데이트 알림이 새 버전을 정확히 알려 줌', () => {
  const check = async (current: string, latestTag: string) => {
    const server = http.createServer((req, res) => { req.resume(); res.end(JSON.stringify({ tag_name: latestTag, body: changelogSection(changelog, '15.1.0'), published_at: '2026-12-03T00:00:00Z', html_url: 'x', assets: [
      // 실제 배포처럼 설치 파일과 검증값이 있어야 알림 (없으면 업데이트 기능이 거부)
      { name: 'ASTRA_JARVIS.exe', size: 100, browser_download_url: 'http://127.0.0.1:1/x.exe' },
      { name: 'ASTRA_JARVIS.exe.sha256', size: 90, browser_download_url: 'http://127.0.0.1:1/x.exe.sha256' },
    ] })); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-rel-')); dirs.push(dir);
    const db = await JarvisDB.open(join(dir, 'j.db'), join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), null, null);
    db.setMeta('updateCheck', 'on');
    try { return await new Updater({ db, dataDir: dir, current, apiBase: `http://127.0.0.1:${(server.address() as any).port}` }).check(); } finally { server.close(); }
  };
  it('15.0.0 사용자 → 15.1.0 있음 (바뀐 점 함께)', async () => {
    const st: any = await check('15.0.0', 'v15.1.0');
    expect(st.state).toBe('available');
    expect(st.latest.version).toBe('15.1.0');
    expect(st.latest.notes).toMatch(/시작 마법사/);
  });
  it('15.1.0 사용자 → 최신 / 더 낮은 릴리스면 최신', async () => {
    expect((await check('15.1.0', 'v15.1.0') as any).state).toBe('latest');
    expect((await check('15.1.0', 'v15.0.9') as any).state).toBe('latest');
  });
});

describe('배포 설명', () => {
  it('파일 검증값 표, SmartScreen 안내, 바뀐 점, 확인하지 못한 것이 모두 들어감', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-notes-')); dirs.push(dir);
    const H = 'ab'.repeat(32);
    writeFileSync(join(dir, 'ASTRA_JARVIS.exe.sha256'), `${H}  ASTRA_JARVIS.exe\n`);
    writeFileSync(join(dir, 'ASTRA_JARVIS_offline_win_x64.zip.sha256'), `${'CD'.repeat(32)}  ASTRA_JARVIS_offline_win_x64.zip\n`);
    const notes = releaseNotes('15.1.0', changelog, shaTable(dir));
    expect(notes).toMatch(/^# ASTRA JARVIS AI 15\.1\.0/);
    expect(notes).toContain(`| \`ASTRA_JARVIS.exe\` | \`${H.toUpperCase()}\` |`);
    expect(notes).toContain('| `ASTRA_JARVIS_offline_win_x64.zip` | `' + 'CD'.repeat(32) + '` |');
    expect(notes).toMatch(/"추가 정보" → "실행"/);
    expect(notes).toMatch(/Get-FileHash/);
    expect(notes).toMatch(/### 아직 실제 기기에서 확인하지 못한 것/);
    expect(notes).toMatch(/반복 알람/);
    expect(notes).not.toMatch(/## 15\.1\.0\n/); // 머리글은 한 번만
  });
  it('검증값 형식이 아니면 멈춤', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-notes-')); dirs.push(dir);
    writeFileSync(join(dir, 'x.sha256'), 'not-a-hash  x\n');
    expect(() => shaTable(dir)).toThrow(/검증값 형식/);
  });
});

describe('배포 작업 (release.yml)', () => {
  const yml = readFileSync(join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  it('태그와 package.json 버전이 다르면 멈춤', () => {
    expect(yml).toMatch(/package\.json 버전/);
  });
  it('배포 설명은 스크립트로 만들고(검증값 포함), 시험 실행(dry_run)에서는 GitHub Release를 만들지 않음', () => {
    expect(yml).toMatch(/node scripts\/release-notes\.mjs/);
    expect(yml).toMatch(/body_path: release-notes\.md/);
    expect(yml).toMatch(/dry_run/);
    expect(yml).toMatch(/if: \$\{\{ !inputs\.dry_run \}\}/);
  });
});
