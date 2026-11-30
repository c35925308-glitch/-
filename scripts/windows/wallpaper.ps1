# Windows 배경화면 적용/복원 (앱과 같은 백업 위치 사용). 사용자 승인 후에만 변경.
param([switch]$Apply, [switch]$Restore)
. (Join-Path $PSScriptRoot 'common.ps1')
$sig = @'
using System.Runtime.InteropServices;
public class JarvisWp { [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int SystemParametersInfo(int a, int b, string c, int d); }
'@
Add-Type -TypeDefinition $sig
$desk = 'HKCU:\Control Panel\Desktop'
$backupDir = Join-Path $AppData 'backup\wallpaper'
$backupFile = Join-Path $backupDir 'backup.json'
function Set-Wp([string]$path, [string]$style, [string]$tile) {
  Set-ItemProperty -Path $desk -Name WallpaperStyle -Value $style
  Set-ItemProperty -Path $desk -Name TileWallpaper -Value $tile
  [void][JarvisWp]::SystemParametersInfo(20, 0, $path, 3)
}
if ($Apply) {
  Title 'Windows 배경화면 적용'
  Add-Type -AssemblyName System.Windows.Forms
  $sc = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $name = if ($sc.Width -ge 2560) { 'JARVIS_WALLPAPER_4K.png' } else { 'JARVIS_WALLPAPER_FHD.png' }
  $src = @((Join-Path $InstallDir "resources\assets\$name"), (Join-Path $Root "assets\$name")) | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $src) { Fail "배경화면 파일이 없습니다: $name"; exit 1 }
  $cur = Get-ItemProperty -Path $desk
  Say "현재 배경화면: $($cur.WallPaper)"
  if (-not (Ask "자비스 배경화면($name)으로 바꿀까요? 현재 배경화면은 백업됩니다")) { Warn '취소했습니다'; exit 0 }
  $wpDir = Join-Path $AppData 'wallpaper'
  New-Item -ItemType Directory -Force -Path $wpDir, $backupDir | Out-Null
  if (-not ("$($cur.WallPaper)".StartsWith($wpDir))) {
    $orig = "$($cur.WallPaper)"
    if (-not $orig -or -not (Test-Path $orig)) { $t = Join-Path $env:APPDATA 'Microsoft\Windows\Themes\TranscodedWallpaper'; if (Test-Path $t) { $orig = $t } }
    $copy = $null
    if ($orig -and (Test-Path $orig)) { $copy = Join-Path $backupDir ("$(Get-Date -Format yyyyMMddHHmmss)-" + (Split-Path $orig -Leaf)); if ($copy -notmatch '\.\w+$') { $copy += '.jpg' }; Copy-Item $orig $copy }
    $b = @{ original = "$($cur.WallPaper)"; copy = $copy; style = "$($cur.WallpaperStyle)"; tile = "$($cur.TileWallpaper)"; ts = [DateTimeOffset]::Now.ToUnixTimeMilliseconds() }
    [IO.File]::WriteAllText($backupFile, ($b | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
    Ok "기존 배경화면 백업: $backupFile"
  }
  $dst = Join-Path $wpDir $name
  Copy-Item $src $dst -Force
  Set-Wp $dst '10' '0'
  Ok '자비스 배경화면을 적용했습니다'
}
if ($Restore) {
  Title '기존 배경화면 복원'
  if (-not (Test-Path $backupFile)) { Fail '백업된 배경화면이 없습니다'; exit 1 }
  $b = Get-Content $backupFile -Raw -Encoding UTF8 | ConvertFrom-Json
  $path = if ($b.original -and (Test-Path $b.original)) { $b.original } elseif ($b.copy -and (Test-Path $b.copy)) { $b.copy } else { '' }
  Set-Wp $path "$($b.style)" "$($b.tile)"
  Ok "복원했습니다: $(if ($path) { $path } else { '(단색 배경)' })"
}
