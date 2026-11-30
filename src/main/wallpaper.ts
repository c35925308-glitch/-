// Windows 배경화면 적용/복원. 기존 배경화면은 먼저 백업하고, 사용자 승인 후에만 변경한다.
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

function ps(script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true, timeout: 30000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message)); else resolve(stdout.trim());
    });
  });
}

const q = (s: string) => "'" + s.replace(/'/g, "''") + "'";

const SET_WALLPAPER = (path: string, style: string, tile: string) => `
$sig = @'
using System.Runtime.InteropServices;
public class JarvisWp { [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int SystemParametersInfo(int a, int b, string c, int d); }
'@
Add-Type -TypeDefinition $sig
Set-ItemProperty -Path 'HKCU:\\Control Panel\\Desktop' -Name WallpaperStyle -Value ${q(style)}
Set-ItemProperty -Path 'HKCU:\\Control Panel\\Desktop' -Name TileWallpaper -Value ${q(tile)}
[void][JarvisWp]::SystemParametersInfo(20, 0, ${q(path)}, 3)
"OK"`;

interface Backup { original: string; copy: string | null; style: string; tile: string; ts: number }

export async function currentWallpaper(): Promise<{ path: string; style: string; tile: string }> {
  const out = await ps(`$d = Get-ItemProperty -Path 'HKCU:\\Control Panel\\Desktop'; "$($d.WallPaper)|$($d.WallpaperStyle)|$($d.TileWallpaper)"`);
  const [path, style, tile] = out.split('|');
  return { path: path ?? '', style: style || '10', tile: tile || '0' };
}

export async function applyWallpaper(userData: string, sourcePng: string): Promise<string> {
  if (process.platform !== 'win32') throw new Error('Windows에서만 배경화면을 바꿀 수 있습니다');
  const dir = join(userData, 'wallpaper');
  const backupDir = join(userData, 'backup', 'wallpaper');
  mkdirSync(dir, { recursive: true });
  mkdirSync(backupDir, { recursive: true });
  const target = join(dir, basename(sourcePng));
  const cur = await currentWallpaper();
  const backupFile = join(backupDir, 'backup.json');
  // 이미 자비스 배경화면이면 백업을 덮어쓰지 않는다 (원래 배경화면 보존)
  if (!cur.path.startsWith(dir)) {
    let copy: string | null = null;
    let src = cur.path;
    if (!src || !existsSync(src)) {
      const transcoded = join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Themes', 'TranscodedWallpaper');
      if (existsSync(transcoded)) src = transcoded;
    }
    if (src && existsSync(src)) {
      copy = join(backupDir, `${Date.now()}-${basename(src)}${/\.\w+$/.test(src) ? '' : '.jpg'}`);
      copyFileSync(src, copy);
    }
    const b: Backup = { original: cur.path, copy, style: cur.style, tile: cur.tile, ts: Date.now() };
    writeFileSync(backupFile, JSON.stringify(b, null, 2));
  }
  copyFileSync(sourcePng, target);
  await ps(SET_WALLPAPER(target, '10', '0'));
  return target;
}

export async function restoreWallpaper(userData: string): Promise<string> {
  if (process.platform !== 'win32') throw new Error('Windows에서만 배경화면을 바꿀 수 있습니다');
  const backupFile = join(userData, 'backup', 'wallpaper', 'backup.json');
  if (!existsSync(backupFile)) throw new Error('백업된 배경화면이 없습니다. (자비스 배경화면을 적용한 적이 없습니다)');
  const b = JSON.parse(readFileSync(backupFile, 'utf8')) as Backup;
  const path = b.original && existsSync(b.original) ? b.original : b.copy && existsSync(b.copy) ? b.copy : '';
  await ps(SET_WALLPAPER(path, b.style, b.tile));
  return path || '(단색 배경)';
}
