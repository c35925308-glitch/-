// 인터넷 없이 설치하는 꾸러미: 만들기(모든 OS) + 실제 설치 시험(Windows CI)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, openSync, writeSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const ROOT = resolve(__dirname, '..');
const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex').toUpperCase();

/** 가짜 큰 파일 (설치 스크립트는 모델이 50MB보다 커야 정상으로 봄) */
function bigFile(path: string, mb: number, seed: number) {
  const fd = openSync(path, 'w');
  const chunk = Buffer.alloc(1024 * 1024, seed);
  for (let i = 0; i < mb; i++) { chunk[0] = i; writeSync(fd, chunk); }
  closeSync(fd);
}

function makeBundle(work: string, whisperZip: string) {
  const models = join(work, 'models');
  mkdirSync(models, { recursive: true });
  bigFile(join(models, 'ggml-small.bin'), 60, 1);
  bigFile(join(models, 'ggml-base.bin'), 55, 2);
  writeFileSync(join(work, 'ASTRA_JARVIS.exe'), 'MZ fake jarvis exe for install test');
  const out = join(work, 'bundle');
  execFileSync(process.execPath, [join(ROOT, 'scripts', 'make-offline-bundle.mjs'), '--exe', join(work, 'ASTRA_JARVIS.exe'), '--whisper-zip', whisperZip, '--models', models, '--out', out], { stdio: 'pipe' });
  return out;
}

describe('오프라인 꾸러미 만들기', () => {
  let work: string;
  let out: string;
  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'jarvis-offline-'));
    writeFileSync(join(work, 'whisper.zip'), 'fake whisper zip');
    out = makeBundle(work, join(work, 'whisper.zip'));
  });
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  it('설치 프로그램, 실행 파일, 음성 인식 엔진·모델, 안내서가 들어 있음', () => {
    for (const f of ['INSTALL_WINDOWS.bat', 'REPAIR_JARVIS.bat', 'ASTRA_JARVIS.exe', 'OFFLINE_README_KR.txt', 'scripts/windows/install.ps1', 'scripts/windows/common.ps1', 'config/AI_SETTINGS.json', 'assets/JARVIS_ICON.ico']) expect(existsSync(join(out, f)), f).toBe(true);
    expect(readdirSync(join(out, 'offline')).sort()).toEqual(['SHA256SUMS.txt', 'ggml-base.bin', 'ggml-small.bin', 'whisper-bin-x64.zip']);
  });

  it('검증값 목록이 실제 파일과 일치 (실행 파일 포함)', () => {
    const lines = readFileSync(join(out, 'offline', 'SHA256SUMS.txt'), 'utf8').trim().split(/\r?\n/);
    const map = Object.fromEntries(lines.map((l) => { const [h, n] = l.split(/\s+/); return [n, h]; }));
    expect(Object.keys(map).sort()).toEqual(['ASTRA_JARVIS.exe', 'ggml-base.bin', 'ggml-small.bin', 'whisper-bin-x64.zip']);
    expect(map['ASTRA_JARVIS.exe']).toBe(sha(join(out, 'ASTRA_JARVIS.exe')));
    for (const n of ['ggml-base.bin', 'ggml-small.bin', 'whisper-bin-x64.zip']) expect(map[n], n).toBe(sha(join(out, 'offline', n)));
  });

  it('PowerShell 스크립트의 UTF-8 BOM 유지 (Windows PowerShell 5.1 한국어)', () => {
    for (const f of readdirSync(join(out, 'scripts', 'windows')).filter((x) => x.endsWith('.ps1'))) {
      const b = readFileSync(join(out, 'scripts', 'windows', f));
      expect([b[0], b[1], b[2]], f).toEqual([0xef, 0xbb, 0xbf]);
    }
  });
});

// 실제 설치 시험: 인터넷 사용 금지 상태에서 꾸러미만으로 설치, 손상 파일·공간 부족이면 멈춤
describe.skipIf(process.platform !== 'win32')('오프라인 설치 (Windows, 인터넷 사용 금지)', () => {
  let work: string;
  let bundle: string;
  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'jarvis-offinst-'));
    // 실제 whisper.cpp 파일 (설치 스크립트가 공식 SHA256과도 비교함). 이 준비 단계에서만 내려받음
    const r = await fetch('https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.2/whisper-bin-x64.zip');
    writeFileSync(join(work, 'whisper-bin-x64.zip'), Buffer.from(await r.arrayBuffer()));
    bundle = makeBundle(work, join(work, 'whisper-bin-x64.zip'));
  }, 180000);
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  const install = (root: string, extraEnv: Record<string, string> = {}) => {
    const home = mkdtempSync(join(work, 'user-'));
    mkdirSync(join(home, 'Roaming'), { recursive: true });
    mkdirSync(join(home, 'Local'), { recursive: true });
    const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'windows', 'install.ps1'), '-Unattended', '-NoLaunch'], {
      encoding: 'utf8', timeout: 300000,
      env: { ...process.env, APPDATA: join(home, 'Roaming'), LOCALAPPDATA: join(home, 'Local'), JARVIS_NO_NETWORK: '1', ...extraEnv },
    });
    return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), appData: join(home, 'Roaming', 'ASTRA JARVIS AI'), installDir: join(home, 'Local', 'Programs', 'ASTRA JARVIS AI') };
  };

  it('꾸러미 파일만으로 설치 완료 (내려받기 시도 없음)', () => {
    const r = install(bundle);
    expect(r.out, r.out).not.toContain('인터넷 사용 금지 상태에서 내려받기');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('오프라인 설치 꾸러미 사용');
    expect(existsSync(join(r.installDir, 'ASTRA_JARVIS.exe'))).toBe(true);
    expect(existsSync(join(r.appData, 'tools', 'whisper', 'Release', 'whisper-server.exe')) || existsSync(join(r.appData, 'tools', 'whisper', 'whisper-server.exe'))).toBe(true);
    expect(sha(join(r.appData, 'models', 'ggml-small.bin'))).toBe(sha(join(bundle, 'offline', 'ggml-small.bin')));
    expect(existsSync(join(r.appData, 'models', 'ggml-base.bin'))).toBe(true);
  }, 300000);

  it('꾸러미 파일 하나가 손상되면 설치를 멈춤', () => {
    const broken = join(work, 'broken');
    // robocopy는 성공해도 종료 코드 1을 돌려주므로 spawnSync로 실행하고 8 미만이면 성공
    const rc = spawnSync('robocopy', [bundle, broken, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], { stdio: 'ignore' }).status ?? 16;
    expect(rc).toBeLessThan(8);
    const f = join(broken, 'offline', 'ggml-small.bin');
    const fd = openSync(f, 'r+'); writeSync(fd, Buffer.from([0x42]), 0, 1, 1234); closeSync(fd);
    const r = install(broken);
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toMatch(/꾸러미 파일이 손상되었습니다: ggml-small\.bin/);
  }, 300000);

  it('디스크 공간이 부족하면 설치하지 않음', () => {
    const r = install(bundle, { JARVIS_FAKE_FREE_GB: '0.5' });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/디스크 공간이 부족합니다/);
    expect(existsSync(join(r.installDir, 'ASTRA_JARVIS.exe'))).toBe(false);
  }, 300000);
});
