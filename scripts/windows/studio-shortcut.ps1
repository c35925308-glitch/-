# ASTRA DRAMA STUDIO 바탕화면 바로가기 만들기 (OneDrive 바탕화면도 지원)
param([Parameter(Mandatory = $true)][string]$Root)
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path $Root).Path
$desktop = [Environment]::GetFolderPath('Desktop')
$lnk = Join-Path $desktop 'ASTRA DRAMA STUDIO.lnk'
$exe = Join-Path $Root 'release-studio\win-unpacked\ASTRA_DRAMA_STUDIO.exe'
$icon = Join-Path $Root 'assets\studio\STUDIO_ICON.ico'
$sh = New-Object -ComObject WScript.Shell
$s = $sh.CreateShortcut($lnk)
if (Test-Path $exe) {
  $s.TargetPath = $exe
  $s.WorkingDirectory = Split-Path $exe
} else {
  $s.TargetPath = Join-Path $Root 'START_DRAMA_STUDIO.bat'
  $s.WorkingDirectory = $Root
  $s.WindowStyle = 7
}
$s.IconLocation = "$icon,0"
$s.Description = 'ASTRA DRAMA STUDIO 8.0 - 드라마 영상 자동 제작'
$s.Save()
Write-Host "바탕화면 바로가기 생성: $lnk -> $($s.TargetPath)"
