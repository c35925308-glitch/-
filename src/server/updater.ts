// 안전한 업데이트 알림
// - 확인: 사용자가 켠 경우에만 하루 한 번 GitHub Releases의 "최신 버전" 정보만 요청 (대화·음성·기기 정보는 보내지 않음)
// - 내려받기: 사용자가 "업데이트"를 눌렀을 때만. 릴리스에 함께 올린 SHA256과 맞지 않으면 버림
// - 설치(Windows): 프로그램이 꺼진 뒤 도우미 스크립트가 이전 EXE를 보관하고 새 EXE로 바꿔 실행.
//   새 버전이 90초 안에 "정상 시작" 표시를 남기지 않으면 이전 EXE로 자동 복구
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JarvisDB } from './db';

export const UPDATE_REPO = 'c35925308-glitch/-';
export const EXE_ASSET = 'ASTRA_JARVIS.exe';
const DAY = 24 * 3600 * 1000;
const MAX_DOWNLOAD = 400 * 1024 * 1024;

/** "v15.1.0" / "15.1.0" 비교. a가 크면 양수 */
export function compareVersions(a: string, b: string): number {
  const p = (v: string) => v.replace(/^v/i, '').split(/[.-]/).slice(0, 3).map((x) => parseInt(x, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

export type UpdateSetting = 'unset' | 'on' | 'off';
export interface UpdateStatus {
  setting: UpdateSetting;
  current: string;
  state: 'idle' | 'checking' | 'available' | 'latest' | 'downloading' | 'ready' | 'error';
  latest?: { version: string; notes: string; publishedAt: string; url: string; size: number };
  progress?: { received: number; total: number };
  error?: string;
  lastCheck?: number;
  readyFile?: string;
  /** 지난 업데이트 결과 (설치 후 첫 실행에서 알려 줌) */
  lastUpdate?: { from: string; to: string; ok: boolean; at: number };
  canRollback: boolean;
}

interface Asset { name: string; browser_download_url: string; size: number }

export interface UpdaterOptions {
  db: JarvisDB;
  dataDir: string;
  current: string;
  apiBase?: string;
  repo?: string;
  /** 데이터 백업 (업데이트 전) */
  backup?: (tag: string) => string;
  /** 이전 EXE가 보관되어 있는지 (되돌리기 가능 여부) */
  previousExe?: () => string | null;
}

export class Updater {
  private st: Omit<UpdateStatus, 'setting' | 'current' | 'canRollback' | 'lastCheck' | 'lastUpdate'> = { state: 'idle' };
  private assets: { exe?: Asset; sha?: Asset } = {};
  private abort: AbortController | null = null;
  private timer: NodeJS.Timeout | null = null;
  constructor(private o: UpdaterOptions) {}

  get dir() { return join(this.o.dataDir, 'updates'); }
  get setting(): UpdateSetting { const v = this.o.db.getMeta('updateCheck'); return v === 'on' || v === 'off' ? v : 'unset'; }

  status(): UpdateStatus {
    const lu = this.o.db.getMeta('lastUpdate');
    return {
      ...this.st, setting: this.setting, current: this.o.current,
      lastCheck: Number(this.o.db.getMeta('updateLastCheck') ?? 0) || undefined,
      lastUpdate: lu ? JSON.parse(lu) : undefined,
      canRollback: !!this.o.previousExe?.(),
    };
  }

  /** 사용자가 고른 업데이트 확인 설정 */
  setEnabled(on: boolean) {
    this.o.db.setMeta('updateCheck', on ? 'on' : 'off');
    if (!on && this.st.state !== 'downloading' && this.st.state !== 'ready') this.st = { state: 'idle' };
    return this.status();
  }

  /** 하루 한 번 자동 확인 (켠 경우에만) */
  /** 예약 확인: 켜져 있고 마지막 확인 후 하루가 지났을 때만 */
  async scheduledCheck(): Promise<boolean> {
    if (this.setting !== 'on') return false;
    const last = Number(this.o.db.getMeta('updateLastCheck') ?? 0);
    if (Date.now() - last < DAY) return false;
    await this.check();
    return true;
  }
  startSchedule() {
    const tick = () => { this.scheduledCheck().catch(() => {}); };
    this.first = setTimeout(tick, 60_000);
    this.first.unref?.();
    this.timer = setInterval(tick, 3600_000);
    this.timer.unref?.();
  }
  private first: NodeJS.Timeout | null = null;
  stop() { if (this.timer) clearInterval(this.timer); if (this.first) clearTimeout(this.first); this.abort?.abort(); }

  /** 최신 버전 확인: 요청은 이 주소 하나, 보내는 것은 버전 확인 요청뿐 */
  async check(manual = false): Promise<UpdateStatus> {
    if (this.setting !== 'on' && !manual) return this.status();
    if (this.st.state === 'downloading') return this.status();
    this.st = { ...this.st, state: 'checking', error: undefined };
    try {
      const url = `${this.o.apiBase ?? 'https://api.github.com'}/repos/${this.o.repo ?? UPDATE_REPO}/releases/latest`;
      const r = await fetch(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'ASTRA-JARVIS-Update-Check' }, signal: AbortSignal.timeout(15000) });
      this.o.db.setMeta('updateLastCheck', String(Date.now()));
      if (r.status === 404) { this.st = { state: 'latest' }; return this.status(); } // 아직 릴리스 없음
      if (!r.ok) throw new Error(`업데이트 정보를 받지 못했습니다 (HTTP ${r.status})`);
      const j: any = await r.json();
      const version = String(j.tag_name ?? '').replace(/^v/i, '');
      if (!/^\d+\.\d+\.\d+/.test(version)) throw new Error('업데이트 정보 형식이 올바르지 않습니다');
      const list: Asset[] = Array.isArray(j.assets) ? j.assets : [];
      this.assets = { exe: list.find((a) => a.name === EXE_ASSET), sha: list.find((a) => a.name === EXE_ASSET + '.sha256') };
      if (compareVersions(version, this.o.current) <= 0) { this.st = { state: 'latest' }; return this.status(); }
      if (!this.assets.exe || !this.assets.sha) throw new Error(`새 버전 ${version}에 설치 파일 또는 검증값(SHA256)이 없습니다`);
      const ready = this.readyPath(version);
      this.st = {
        state: existsSync(ready) ? 'ready' : 'available',
        readyFile: existsSync(ready) ? ready : undefined,
        latest: { version, notes: String(j.body ?? '').slice(0, 8000), publishedAt: String(j.published_at ?? ''), url: String(j.html_url ?? ''), size: Number(this.assets.exe.size) || 0 },
      };
    } catch (e: any) {
      this.st = { ...this.st, state: 'error', error: e?.name === 'TimeoutError' || /fetch failed|ENOTFOUND|ECONNREFUSED/i.test(String(e?.message ?? e) + String(e?.cause?.code ?? '')) ? '인터넷에 연결할 수 없어 업데이트를 확인하지 못했습니다' : e.message };
    }
    return this.status();
  }

  private readyPath(version: string) { return join(this.dir, `ASTRA_JARVIS-${version}.exe`); }

  /** 사용자가 "업데이트"를 눌렀을 때: 데이터 백업 → 내려받기 → SHA256 검증 */
  async download(): Promise<UpdateStatus> {
    if (this.st.state === 'ready') return this.status();
    if (this.st.state !== 'available' || !this.st.latest || !this.assets.exe || !this.assets.sha) throw new Error('먼저 새 버전을 확인하세요');
    const { version } = this.st.latest;
    const exe = this.assets.exe, sha = this.assets.sha;
    mkdirSync(this.dir, { recursive: true });
    const part = this.readyPath(version) + '.part';
    this.abort = new AbortController();
    this.st = { ...this.st, state: 'downloading', progress: { received: 0, total: exe.size || 0 }, error: undefined };
    const run = async () => {
      try {
        const shaText = await (await this.get(sha.browser_download_url, 64 * 1024)).text();
        const expected = (shaText.match(/\b[a-f0-9]{64}\b/i)?.[0] ?? '').toLowerCase();
        if (!expected) throw new Error('검증값(SHA256) 파일이 올바르지 않습니다');
        this.o.backup?.('before-update');
        const r = await this.get(exe.browser_download_url, MAX_DOWNLOAD);
        const total = Number(r.headers.get('content-length')) || exe.size || 0;
        if (total > MAX_DOWNLOAD) throw new Error('설치 파일이 너무 큽니다');
        const hash = createHash('sha256');
        const out = createWriteStream(part);
        let received = 0;
        const reader = r.body!.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.length;
          if (received > MAX_DOWNLOAD) throw new Error('설치 파일이 너무 큽니다');
          hash.update(value);
          if (!out.write(value)) await new Promise<void>((res) => out.once('drain', () => res()));
          this.st.progress = { received, total };
        }
        await new Promise<void>((res, rej) => out.end((e: any) => (e ? rej(e) : res())));
        const got = hash.digest('hex');
        if (got !== expected) throw new Error('내려받은 파일의 검증값(SHA256)이 맞지 않아 설치하지 않습니다. 파일이 손상되었거나 바뀌었을 수 있습니다.');
        renameSync(part, this.readyPath(version));
        this.st = { ...this.st, state: 'ready', readyFile: this.readyPath(version), progress: { received, total } };
      } catch (e: any) {
        rmSync(part, { force: true });
        this.st = { ...this.st, state: 'error', error: e?.name === 'AbortError' ? '내려받기를 취소했습니다' : e.message, progress: undefined };
      } finally { this.abort = null; }
    };
    await run();
    return this.status();
  }

  private async get(url: string, max: number) {
    if (!/^https:\/\//.test(url) && !(this.o.apiBase && url.startsWith('http://127.0.0.1'))) throw new Error('안전하지 않은 주소입니다');
    const r = await fetch(url, { headers: { 'user-agent': 'ASTRA-JARVIS-Update-Check' }, redirect: 'follow', signal: this.abort?.signal });
    if (!r.ok || !r.body) throw new Error(`내려받기 실패 (HTTP ${r.status})`);
    const len = Number(r.headers.get('content-length'));
    if (len && len > max) throw new Error('파일이 너무 큽니다');
    return r;
  }

  cancel() { this.abort?.abort(); }

  /** 새 버전이 정상으로 시작했음을 기록 (도우미가 이 표시를 기다림) */
  markStarted(version: string, markerFile: string, from?: string) {
    writeFileSync(markerFile, version);
    if (from) this.o.db.setMeta('lastUpdate', JSON.stringify({ from, to: version, ok: true, at: Date.now() }));
  }
  recordFailed(from: string, to: string) {
    this.o.db.setMeta('lastUpdate', JSON.stringify({ from, to, ok: false, at: Date.now() }));
  }
  /** 내려받은 파일이 여전히 검증된 그 파일인지 (설치 직전 확인) */
  verifyReady(expectedSize?: number) {
    const f = this.st.readyFile;
    if (!f || !existsSync(f)) throw new Error('설치할 파일이 없습니다. 다시 내려받으세요.');
    if (expectedSize && statSync(f).size !== expectedSize) throw new Error('설치 파일 크기가 다릅니다. 다시 내려받으세요.');
    return f;
  }
}

/**
 * Windows 설치 도우미 (PowerShell). 자비스가 꺼질 때까지 기다린 뒤
 * 1) 지금 EXE를 ASTRA_JARVIS.previous.exe로 보관 2) 새 EXE로 교체 3) --after-update로 실행
 * 4) 90초 안에 정상 시작 표시(marker)가 없으면 이전 EXE로 되돌리고 --update-failed로 실행
 * mode = rollback 이면 보관해 둔 이전 EXE로 되돌린다.
 */
export function installerScript(): string {
  return `param([int]$WaitPid, [string]$Target, [string]$NewExe, [string]$Marker, [string]$Mode = 'install', [int]$Timeout = 90, [string]$Log)
$ErrorActionPreference = 'Stop'
function L($m) { if ($Log) { Add-Content -Path $Log -Value ((Get-Date -Format s) + ' ' + $m) -Encoding UTF8 } }
# 꺼진 직후에는 EXE가 잠시 잠겨 있을 수 있어 30초까지 다시 시도
function CopyRetry($from, $to) { for ($i = 0; $i -lt 60; $i++) { try { Copy-Item $from $to -Force; return } catch { Start-Sleep -Milliseconds 500 } }; throw ('파일을 바꿀 수 없음: ' + $to) }
try {
  if ($WaitPid -gt 0) { try { Wait-Process -Id $WaitPid -Timeout 60 -ErrorAction SilentlyContinue } catch {} }
  Start-Sleep -Milliseconds 500
  $prev = [IO.Path]::ChangeExtension($Target, 'previous.exe')
  if ($Mode -eq 'rollback') {
    if (-not (Test-Path $prev)) { L '되돌릴 이전 버전 없음'; exit 2 }
    CopyRetry $prev $Target
    L '이전 버전으로 되돌림'
    Start-Process -FilePath $Target -ArgumentList '--update-rolled-back'
    exit 0
  }
  if (Test-Path $Marker) { Remove-Item $Marker -Force }
  CopyRetry $Target $prev
  L ('이전 버전 보관: ' + $prev)
  CopyRetry $NewExe $Target
  L '새 버전으로 교체'
  Start-Process -FilePath $Target -ArgumentList '--after-update'
  $t0 = Get-Date
  while (((Get-Date) - $t0).TotalSeconds -lt $Timeout) {
    if (Test-Path $Marker) { L '새 버전 정상 시작'; exit 0 }
    Start-Sleep -Seconds 1
  }
  L '새 버전이 정상 시작하지 않아 이전 버전으로 되돌림'
  Get-Process | Where-Object { $_.Path -eq $Target } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
  CopyRetry $prev $Target
  Start-Process -FilePath $Target -ArgumentList '--update-failed'
  exit 3
} catch {
  L ('오류: ' + $_)
  # 어떤 경우에도 자비스가 꺼진 채로 남지 않게 지금 있는 버전을 실행
  if (Test-Path $Target) { Start-Process -FilePath $Target -ArgumentList '--update-failed' }
  exit 1
}
`;
}

/** 도우미 스크립트 파일 쓰기 (UTF-8 BOM: Windows PowerShell 5.1에서 한국어가 깨지지 않게) */
export function writeInstallerScript(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const f = join(dir, 'install-update.ps1');
  writeFileSync(f, '﻿' + installerScript().replace(/\n/g, '\r\n'), 'utf8');
  return f;
}

export function readText(f: string) { return readFileSync(f, 'utf8'); }
