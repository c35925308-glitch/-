# ASTRA JARVIS AI 설치 / 업데이트
param([switch]$Update, [switch]$Unattended, [switch]$NoLaunch)
. (Join-Path $PSScriptRoot 'common.ps1')

Say ''
Say '   J . A . R . V . I . S'
Say '   ASTRA JARVIS AI 15.0 FINAL ULTIMATE 설치'
Say ''

Title '1. 기존 프로젝트 검사 및 백업'
if (Test-Path $AppData) { Ok "기존 데이터 발견: $AppData (설정, 발음 사전, 대화 기록 유지)" } else { Ok '처음 설치합니다' }
Backup-Jarvis $(if ($Update) { 'update' } else { 'install' }) | Out-Null

Title '2. 개발 환경 검사'
$os = [Environment]::OSVersion.Version
if ($os.Major -lt 10) { Fail 'Windows 10 이상이 필요합니다'; exit 1 }
Ok "Windows $($os.Major).$($os.Build)"
if (-not [Environment]::Is64BitOperatingSystem) { Fail '64비트 Windows가 필요합니다'; exit 1 }
$ramGB = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
Ok "메모리 ${ramGB}GB"
if ($OfflineMode) { Ok "오프라인 설치 꾸러미 사용: $OfflineDir (내려받지 않고 검증 후 설치)" }
# 필요 공간: 프로그램 약 0.5GB + 음성 인식 모델(small 0.47 + base 0.15) + 엔진 + 여유 0.5GB
if (-not (Test-DiskSpace 1.7 $env:APPDATA)) { exit 1 }

Title '3. ASTRA_JARVIS.exe 준비'
$built = Join-Path $Root 'release\win-unpacked\ASTRA_JARVIS.exe'
$portable = @((Join-Path $Root 'release\ASTRA_JARVIS.exe'), (Join-Path $Root 'ASTRA_JARVIS.exe')) | Where-Object { Test-Path $_ } | Select-Object -First 1
$needBuild = $Update -or (-not (Test-Path $built) -and -not $portable)
if ($needBuild -and (Test-Path (Join-Path $Root 'package.json'))) {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) {
    Warn 'Node.js가 없습니다. 프로그램을 만들려면 Node.js(무료)가 필요합니다.'
    if ((Get-Command winget -ErrorAction SilentlyContinue) -and ($Unattended -or (Ask 'Node.js LTS를 winget으로 설치할까요?'))) {
      winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
      $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    } else { Fail 'https://nodejs.org 에서 Node.js LTS를 설치한 뒤 다시 실행하세요.'; exit 1 }
  }
  Ok "Node.js $(node -v)"
  Push-Location $Root
  try {
    Say '라이브러리 설치 중 (npm install)...'
    npm install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'npm install 실패' }
    Say 'Windows 실행 파일 빌드 중 (몇 분 걸립니다)...'
    npm run dist:win
    if ($LASTEXITCODE -ne 0) { throw '빌드 실패' }
  } finally { Pop-Location }
  Ok "빌드 완료: $built"
}

Stop-Jarvis
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
if (Test-Path $built) {
  & robocopy (Split-Path $built) "$InstallDir" /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
} elseif ($portable) {
  # 꾸러미의 실행 파일도 검증값이 맞을 때만 설치
  if ($OfflineMode -and ($portable -eq (Join-Path $Root 'ASTRA_JARVIS.exe'))) {
    try { $null = Get-OfflineFile 'ASTRA_JARVIS.exe' $Root } catch { Fail $_; exit 1 }
  }
  Copy-Item $portable $Exe -Force
} else { Fail 'ASTRA_JARVIS.exe를 찾을 수 없습니다. BUILD_WINDOWS.bat을 먼저 실행하세요.'; exit 1 }
Ok "설치 위치: $Exe"

Title '4. 한국어 음성 인식 엔진 (whisper.cpp, 로컬 처리)'
try { Install-Whisper } catch { Fail $_; if ($OfflineMode) { exit 1 }; Warn 'REPAIR_JARVIS.bat으로 다시 시도할 수 있습니다.' }
$model = 'ggml-small.bin'
if (-not $Unattended -and -not (Get-ChildItem $ModelsDir -Filter 'ggml-*.bin' -ErrorAction SilentlyContinue)) {
  Say '음성 인식 모델을 고르세요:'
  Say '  1) 보통 정확도, 빠름   - ggml-small.bin (466MB)  [기본]'
  Say '  2) 높은 정확도 (발음이 독특하거나 작은 목소리에 유리, CPU 12코어 이상 또는 고성능 PC 권장 - 보통 PC에서는 small보다 몇 배 느림) - ggml-large-v3-turbo-q5_0.bin (547MB)'
  if ((Read-Host '번호 (Enter=1)') -eq '2') { $model = 'ggml-large-v3-turbo-q5_0.bin' }
}
try { Install-WhisperModel $model } catch { Fail $_; if ($OfflineMode) { exit 1 } }
# 호출어("자비스") 대기용 가벼운 모델: 대기 중 CPU 사용을 약 3분의 1로 줄임 (없으면 주 모델로 확인)
try { Install-WhisperModel 'ggml-base.bin' } catch { if ($OfflineMode -and $_.ToString() -match '손상') { Fail $_; exit 1 }; Warn "호출어용 가벼운 모델을 받지 못했습니다. 주 모델로 대기합니다: $_" }

Title '5. 무료 로컬 AI (Ollama)'
$ollama = Find-Ollama
$ollamaSetup = Join-Path $OfflineDir 'OllamaSetup.exe'
if (-not $ollama -and $OfflineMode) {
  if ((Test-Path $ollamaSetup) -and -not $Unattended -and (Ask '꾸러미에 있는 Ollama 설치 파일을 실행할까요?')) { Start-Process -FilePath $ollamaSetup -Wait; $ollama = Find-Ollama }
  if (-not $ollama) { Warn 'Ollama(대화 엔진)는 꾸러미에 포함되지 않습니다. OFFLINE_README_KR.txt의 "Ollama를 USB로 옮기기"를 참고하세요. 그동안 음성 인식·알림·메모 등은 사용할 수 있습니다.' }
} elseif (-not $ollama) {
  Warn "Ollama가 없습니다. 자비스의 대화 엔진(무료, 로컬)입니다."
  if ((Get-Command winget -ErrorAction SilentlyContinue) -and ($Unattended -or (Ask "Ollama를 winget으로 설치할까요?"))) {
    winget install -e --id Ollama.Ollama --accept-source-agreements --accept-package-agreements
    $ollama = Find-Ollama
  } else { Warn "https://ollama.com/download 에서 설치할 수 있습니다." }
}
if ($ollama) {
  Ok "Ollama: $ollama"
  if (-not (Test-OllamaRunning)) {
    Start-Process -FilePath $ollama -ArgumentList "serve" -WindowStyle Hidden
    for ($k = 0; $k -lt 20 -and -not (Test-OllamaRunning); $k++) { Start-Sleep 1 }
  }
  $have = Invoke-Native $ollama @("list")
  if ($OfflineMode -and $have -notmatch "exaone|qwen|gemma|llama") {
    Warn 'AI 모델이 없습니다. 인터넷이 되는 PC에서 받은 모델을 OFFLINE_README_KR.txt 안내대로 옮기거나, 인터넷 연결 후 REPAIR_JARVIS.bat을 실행하세요.'
  } elseif ($have -notmatch "exaone|qwen|gemma|llama") {
    Say "한국어 AI 모델을 고르세요 (처음 한 번 내려받기):"
    Say "  1) exaone3.5:7.8b  - 한국어 최고 품질 (4.8GB, 메모리 16GB 권장) [기본]"
    Say "  2) exaone3.5:2.4b  - 가벼움 (1.6GB, 메모리 8GB)"
    $pick = if ($Unattended) { if ($ramGB -ge 14) { "1" } else { "2" } } else { Read-Host "번호 (Enter=1)" }
    $m = if ($pick -eq "2") { "exaone3.5:2.4b" } else { "exaone3.5:7.8b" }
    & $ollama pull $m
    $cfg = Join-Path $AppData "config"
    New-Item -ItemType Directory -Force -Path $cfg | Out-Null
    $aiFile = Join-Path $cfg "AI_SETTINGS.json"
    if (-not (Test-Path $aiFile)) { Copy-Item (Join-Path $Root "config\AI_SETTINGS.json") $aiFile }
    $ai = Get-Content $aiFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $ai.model = $m
    [IO.File]::WriteAllText($aiFile, ($ai | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false))
    Ok "AI 모델: $m (이미 설치된 자비스는 사용 가능한 모델을 자동으로 고릅니다)"
  } else { Ok "Ollama 모델이 이미 있습니다" }
}

Title '6. 한국어 음성 (TTS)'
$voices = @(Get-KoreanVoices)
if ($voices.Count -gt 0) { foreach ($v in $voices) { Ok "$($v.Name) ($($v.Gender))" } ; if (-not ($voices | Where-Object { $_.Gender -eq 'Male' })) { Ok '남성 한국어 음성이 없어 자비스가 중저음으로 변환합니다' } }
else {
  Warn '한국어 음성이 설치되어 있지 않습니다. 설정 > 시간 및 언어 > 언어 및 지역 > 한국어 > 언어 옵션 > 음성을 설치하세요.'
  if (-not $Unattended -and (Ask '지금 언어 설정 화면을 열까요?')) { Start-Process 'ms-settings:regionlanguage' }
}

Title '7. 바탕화면 바로가기 / 시작 메뉴'
New-JarvisShortcuts $Exe

Title '8. 방화벽 안내 (iPhone 연결)'
Say '자비스를 처음 실행하면 Windows 방화벽 창이 뜰 수 있습니다.'
Say '"개인 네트워크"만 허용하고 "공용 네트워크"는 체크하지 마세요. (인터넷에 포트를 직접 공개하지 않습니다)'

Title '설치 완료'
Ok '자비스는 Windows 로그인 시 자동 실행됩니다 (제어판에서 끌 수 있음).'
Ok '평소에는 화면 오른쪽 아래 작은 로고로 대기합니다. "자비스"라고 불러보세요.'
if (-not $NoLaunch -and ($Unattended -or (Ask '지금 자비스를 실행할까요?'))) { Start-Process $Exe }
