# 자비스 업데이트: git 저장소면 최신 코드로 다시 빌드, 아니면 GitHub Release의 최신 실행 파일로 교체 (데이터 유지)
. (Join-Path $PSScriptRoot 'common.ps1')
Title 'ASTRA JARVIS 업데이트'

$git = Get-Command git -ErrorAction SilentlyContinue
if ($git -and (Test-Path (Join-Path $Root '.git'))) {
  Say '최신 소스코드를 받습니다 (git pull)...'
  Push-Location $Root
  try { git pull --ff-only; if ($LASTEXITCODE -ne 0) { throw 'git pull 실패 (수정한 파일이 있으면 먼저 정리하세요)' } } finally { Pop-Location }
  & (Join-Path $PSScriptRoot 'install.ps1') -Update
  exit
}

Say 'GitHub Release에서 최신 실행 파일을 확인합니다...'
Backup-Jarvis 'update' | Out-Null
$tmp = Join-Path $env:TEMP 'jarvis-update'
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$zip = Join-Path $tmp 'ASTRA_JARVIS_win_x64.zip'
$sha = Join-Path $tmp 'ASTRA_JARVIS_win_x64.zip.sha256'
Remove-Item $zip, $sha -ErrorAction SilentlyContinue
try {
  Download "$ReleaseBaseUrl/ASTRA_JARVIS_win_x64.zip.sha256" $sha
  Download "$ReleaseBaseUrl/ASTRA_JARVIS_win_x64.zip" $zip
} catch { Fail "내려받기 실패: $_"; Warn '인터넷 연결을 확인하거나, 저장소 페이지의 Releases에서 직접 받으세요.'; exit 1 }
$expected = ((Get-Content $sha -Raw) -split '\s+')[0].Trim().ToUpper()
$actual = (Get-FileHash $zip -Algorithm SHA256).Hash
if ($expected -ne $actual) { Fail "파일 검증 실패 (SHA256 불일치). 업데이트하지 않습니다."; exit 1 }
Ok '파일 검증 통과 (SHA256)'
$unz = Join-Path $tmp 'app'
Remove-Item $unz -Recurse -Force -ErrorAction SilentlyContinue
Expand-Archive -Path $zip -DestinationPath $unz -Force
$newExe = Get-ChildItem $unz -Recurse -Filter 'ASTRA_JARVIS.exe' | Select-Object -First 1
if (-not $newExe) { Fail '압축 파일에 ASTRA_JARVIS.exe가 없습니다'; exit 1 }
Stop-Jarvis
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
& robocopy $newExe.DirectoryName "$InstallDir" /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
Ok "업데이트 완료: $Exe (설정, 발음 사전, 대화 기록, 알람, 메모는 그대로입니다)"
if (Ask '자비스를 실행할까요?') { Start-Process $Exe }
