# 로고/배경화면 파일 점검 (10개 출력 파일)
. (Join-Path $PSScriptRoot 'common.ps1')
Add-Type -AssemblyName System.Drawing
$dir = @((Join-Path $InstallDir 'resources\assets'), (Join-Path $Root 'assets')) | Where-Object { Test-Path $_ } | Select-Object -First 1
Title "로고 파일 점검: $dir"
$files = 'JARVIS_LOGO.png','JARVIS_LOGO.svg','JARVIS_ICON.ico','JARVIS_ICON_512.png','JARVIS_ICON_192.png','JARVIS_APPLE_TOUCH_ICON.png','JARVIS_WALLPAPER_4K.png','JARVIS_WALLPAPER_FHD.png','JARVIS_IPHONE_WALLPAPER.png','JARVIS_IPHONE_LOCKSCREEN.png'
$okc = 0
foreach ($f in $files) {
  $p = Join-Path $dir $f
  if (-not (Test-Path $p)) { Fail "$f 없음"; continue }
  $size = "{0:N0}KB" -f ((Get-Item $p).Length / 1KB)
  if ($f -like '*.png') { $img = [System.Drawing.Image]::FromFile($p); Ok "$f  $($img.Width)x$($img.Height)  $size"; $img.Dispose() } else { Ok "$f  $size" }
  $okc++
}
Title "결과: $okc / $($files.Count)"
Start-Process (Join-Path $dir 'JARVIS_LOGO.png')
Start-Process $dir
