# ASTRA JARVIS AI - Windows 공통 함수 (UTF-8 BOM으로 저장해야 한국어가 깨지지 않습니다)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# PowerShell 7 창에서 실행해도 Windows PowerShell 5.1이 자기 모듈(Get-FileHash, Expand-Archive 등)을 쓰도록 모듈 경로를 기본값으로
if ($PSVersionTable.PSEdition -eq 'Desktop') {
  $env:PSModulePath = @((Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'WindowsPowerShell\Modules'), (Join-Path $env:ProgramFiles 'WindowsPowerShell\Modules'), (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules')) -join ';'
}
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$Root       = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$AppData    = Join-Path $env:APPDATA 'ASTRA JARVIS AI'
$InstallDir = Join-Path $env:LOCALAPPDATA 'Programs\ASTRA JARVIS AI'
$Exe        = Join-Path $InstallDir 'ASTRA_JARVIS.exe'
$ToolsDir   = Join-Path $AppData 'tools'
$ModelsDir  = Join-Path $AppData 'models'
$WhisperVersion = 'v1.8.2'
$WhisperZipUrl  = "https://github.com/ggml-org/whisper.cpp/releases/download/$WhisperVersion/whisper-bin-x64.zip"
$WhisperZipSha  = 'B1514EBC099765E39FA37EB780B92A140A94C86BB0B3B3D98226B38825979732'
$ModelBaseUrl   = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main'
# 자동 업데이트용 GitHub Release (git 없이 업데이트할 때 사용)
$ReleaseRepo    = 'c35925308-glitch/-'
$ReleaseBaseUrl = "https://github.com/$ReleaseRepo/releases/latest/download"
# 오프라인 설치 꾸러미: 설치 폴더 옆 offline\ 에 파일과 SHA256SUMS.txt가 있으면 내려받지 않고 사용
$OfflineDir = Join-Path $Root 'offline'
$OfflineMode = Test-Path (Join-Path $OfflineDir 'SHA256SUMS.txt')

function Say([string]$m, [string]$c = 'Cyan') { Write-Host $m -ForegroundColor $c }
function Ok([string]$m)   { Write-Host "  [OK] $m" -ForegroundColor Green }
function Warn([string]$m) { Write-Host "  [!] $m" -ForegroundColor Yellow }
function Fail([string]$m) { Write-Host "  [X] $m" -ForegroundColor Red }
function Ask([string]$q) { $a = Read-Host "$q (Y/N)"; return ($a -match '^\s*[Yyㅛ]') }
function Title([string]$t) { Write-Host ''; Write-Host "==== $t ====" -ForegroundColor Cyan }

# SHA256 (대문자 16진수). Get-FileHash 대신 .NET을 직접 사용:
# PowerShell 7 창에서 실행하면 Windows PowerShell 5.1이 다른 버전 모듈을 읽어 Get-FileHash가 없을 수 있음 (CI에서 확인)
function Get-Sha256([string]$path) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $fs = [System.IO.File]::OpenRead($path)
  try { return ([System.BitConverter]::ToString($sha.ComputeHash($fs))).Replace('-', '') } finally { $fs.Dispose(); $sha.Dispose() }
}

function Download([string]$url, [string]$out) {
  # 시험용: 인터넷을 쓰지 않아야 하는 설치에서 내려받기를 시도하면 바로 실패
  if ($env:JARVIS_NO_NETWORK -eq '1') { throw "인터넷 사용 금지 상태에서 내려받기를 시도했습니다: $url" }
  New-Item -ItemType Directory -Force -Path (Split-Path $out) | Out-Null
  $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
  if ($curl) {
    # 이어받기 지원 (-C -)
    & curl.exe -L --fail --retry 3 -C - -o "$out" "$url"
    if ($LASTEXITCODE -ne 0) { throw "다운로드 실패: $url" }
  } else {
    Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing
  }
}

function Find-AppExe {
  foreach ($p in @($Exe, (Join-Path $Root 'release\win-unpacked\ASTRA_JARVIS.exe'), (Join-Path $Root 'release\ASTRA_JARVIS.exe'), (Join-Path $Root 'ASTRA_JARVIS.exe'))) {
    if (Test-Path $p) { return $p }
  }
  return $null
}

# 소스코드와 데이터베이스 백업 (기존 파일은 지우지 않음)
function Backup-Jarvis([string]$reason = 'backup') {
  $ts = Get-Date -Format 'yyyyMMdd-HHmmss'
  $dest = Join-Path $Root "backup\$ts-$reason"
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  $src = Join-Path $dest 'source'
  & robocopy "$Root" "$src" /E /NFL /NDL /NJH /NJS /NP /XD node_modules release dist backup offline .git /XF *.exe | Out-Null
  if (Test-Path $AppData) {
    $data = Join-Path $dest 'data'
    New-Item -ItemType Directory -Force -Path $data | Out-Null
    foreach ($f in @('jarvis.db')) { $p = Join-Path $AppData $f; if (Test-Path $p) { Copy-Item $p $data } }
    $cfg = Join-Path $AppData 'config'
    if (Test-Path $cfg) { Copy-Item $cfg (Join-Path $data 'config') -Recurse }
  }
  Ok "백업 완료: $dest"
  return $dest
}

function New-JarvisShortcuts([string]$target) {
  $ws = New-Object -ComObject WScript.Shell
  $icon = Join-Path (Split-Path $target) 'resources\assets\JARVIS_ICON.ico'
  if (-not (Test-Path $icon)) { $icon = Join-Path $Root 'assets\JARVIS_ICON.ico' }
  $links = @(
    (Join-Path ([Environment]::GetFolderPath('Desktop')) 'ASTRA JARVIS AI.lnk'),
    (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\ASTRA JARVIS AI.lnk')
  )
  foreach ($l in $links) {
    # 시작 메뉴 폴더가 없는 계정도 있으므로 먼저 만든다
    New-Item -ItemType Directory -Force -Path (Split-Path $l) | Out-Null
    $s = $ws.CreateShortcut($l)
    $s.TargetPath = $target
    $s.WorkingDirectory = Split-Path $target
    $s.IconLocation = "$icon,0"
    $s.Description = 'ASTRA JARVIS AI - 한국어 음성 AI 비서'
    $s.Save()
    Ok "바로가기: $l"
  }
}

function Get-KoreanVoices {
  Add-Type -AssemblyName System.Speech
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $v = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'ko-KR' } | ForEach-Object { $_.VoiceInfo }
  $s.Dispose()
  return $v
}

function Find-WhisperServer {
  foreach ($p in @((Join-Path $ToolsDir 'whisper\Release\whisper-server.exe'), (Join-Path $ToolsDir 'whisper\whisper-server.exe'), (Join-Path $ToolsDir 'whisper\bin\whisper-server.exe'))) {
    if (Test-Path $p) { return $p }
  }
  return $null
}

# 꾸러미 안의 파일: SHA256SUMS.txt에 적힌 값과 같을 때만 사용. 다르면 설치를 멈춘다
function Get-OfflineFile([string]$name, [string]$dir = $OfflineDir) {
  if (-not $OfflineMode) { return $null }
  $p = Join-Path $dir $name
  if (-not (Test-Path $p)) { return $null }
  $line = Get-Content (Join-Path $OfflineDir 'SHA256SUMS.txt') -Encoding UTF8 | Where-Object { $_ -match ('\s\*?' + [regex]::Escape($name) + '$') } | Select-Object -First 1
  if (-not $line) { throw "꾸러미 검증값 목록에 $name 이(가) 없습니다. 꾸러미를 다시 받으세요." }
  $want = ($line -split '\s+')[0].ToUpper()
  Say "  $name 검증 중..."
  $got = Get-Sha256 $p
  if ($got -ne $want) { throw "꾸러미 파일이 손상되었습니다: $name (SHA256 불일치). 꾸러미를 다시 받으세요. 설치를 멈춥니다." }
  return $p
}

# 설치에 필요한 디스크 공간(GB) 확인. 부족하면 설치하지 않는다
function Test-DiskSpace([double]$needGB, [string]$path) {
  $qual = (Split-Path -Qualifier $path).TrimEnd(':')
  $drive = Get-PSDrive -Name $qual
  $freeGB = [math]::Round($drive.Free / 1GB, 1)
  if ($env:JARVIS_FAKE_FREE_GB) { $freeGB = [double]$env:JARVIS_FAKE_FREE_GB }
  if ($freeGB -lt $needGB) { Fail "디스크 공간이 부족합니다: $($qual): 드라이브 남은 공간 $freeGB GB, 필요 $needGB GB. 공간을 비운 뒤 다시 실행하세요."; return $false }
  Ok "디스크 공간: $($qual): 드라이브 남은 공간 $freeGB GB (필요 $needGB GB)"
  return $true
}

function Install-Whisper {
  $srv = Find-WhisperServer
  if ($srv) { Ok "whisper.cpp 설치되어 있음: $srv"; return }
  $zip = Get-OfflineFile 'whisper-bin-x64.zip'
  if ($zip) { Say "whisper.cpp $WhisperVersion 꾸러미에서 설치 중..." } else {
    Say "whisper.cpp $WhisperVersion 내려받는 중 (무료, 오픈소스, 약 5MB)..."
    $zip = Join-Path $env:TEMP 'jarvis-whisper-bin-x64.zip'
    Download $WhisperZipUrl $zip
  }
  $hash = Get-Sha256 $zip
  if ($hash -ne $WhisperZipSha) { throw "whisper.cpp 파일 검증 실패 (SHA256 불일치: $hash)" }
  $dest = Join-Path $ToolsDir 'whisper'
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  Expand-Archive -Path $zip -DestinationPath $dest -Force
  Ok "whisper.cpp 설치 완료: $(Find-WhisperServer)"
}

function Install-WhisperModel([string]$name = 'ggml-small.bin') {
  New-Item -ItemType Directory -Force -Path $ModelsDir | Out-Null
  $out = Join-Path $ModelsDir $name
  if ((Test-Path $out) -and ((Get-Item $out).Length -gt 50MB)) { Ok "음성 인식 모델 있음: $name"; return }
  $local = Get-OfflineFile $name
  if ($local) { Say "음성 인식 모델 $name 꾸러미에서 복사 중..."; Copy-Item $local $out -Force }
  else {
    Say "음성 인식 모델 $name 내려받는 중 (수백 MB, 처음 한 번만)..."
    Download "$ModelBaseUrl/$name" $out
  }
  if ((Get-Item $out).Length -lt 50MB) { throw "모델 파일이 올바르지 않습니다: $out" }
  Ok "모델 설치 완료: $out"
}

function Stop-Jarvis {
  foreach ($n in @('ASTRA_JARVIS', 'whisper-server')) {
    Get-Process -Name $n -ErrorAction SilentlyContinue | ForEach-Object { $_.CloseMainWindow() | Out-Null; Start-Sleep -Milliseconds 800; if (-not $_.HasExited) { Stop-Process -Id $_.Id -Force } }
  }
}

# Windows PowerShell 5.1에서 stderr를 쓰는 프로그램(whisper, ollama)이 오류로 중단되지 않도록 실행
function Invoke-Native([string]$exe, [string[]]$argList) {
  $old = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { $out = & $exe @argList 2>$null; return ($out -join "`n") } finally { $ErrorActionPreference = $old }
}

function Find-Ollama {
  $c = Get-Command ollama -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  $p = Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"
  if (Test-Path $p) { return $p }
  return $null
}

function Test-OllamaRunning { try { $null = Invoke-RestMethod "http://127.0.0.1:11434/api/tags" -TimeoutSec 3; return $true } catch { return $false } }
