# 자비스 복구: 백업 → 프로그램/음성 엔진/모델/바로가기/자동 실행 점검 및 복구 (데이터는 지우지 않음)
. (Join-Path $PSScriptRoot 'common.ps1')
Title 'ASTRA JARVIS 복구'
Backup-Jarvis 'repair' | Out-Null
Stop-Jarvis

Title '프로그램 파일'
$app = Find-AppExe
if (-not $app) { Warn '실행 파일이 없습니다. 설치를 다시 진행합니다.'; & (Join-Path $PSScriptRoot 'install.ps1'); exit }
if ($app -ne $Exe) {
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  if ($app -like '*win-unpacked*') { & robocopy (Split-Path $app) "$InstallDir" /MIR /NFL /NDL /NJH /NJS /NP | Out-Null } else { Copy-Item $app $Exe -Force }
}
Ok $Exe

Title '음성 인식 엔진 / 모델'
try { Install-Whisper } catch { Fail $_ }
if (-not (Get-ChildItem $ModelsDir -Filter 'ggml-*.bin' -ErrorAction SilentlyContinue)) { try { Install-WhisperModel 'ggml-small.bin' } catch { Fail $_ } } else { Ok '모델 있음' }
try { Install-WhisperModel 'ggml-base.bin' } catch { Warn "호출어용 가벼운 모델을 받지 못했습니다 (주 모델로 대기): $_" }

Title '데이터베이스'
$db = Join-Path $AppData 'jarvis.db'
if (Test-Path $db) {
  $head = [System.Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($db)[0..14])
  if ($head -eq 'SQLite format 3') { Ok "정상: $db" } else {
    $bad = "$db.broken-$(Get-Date -Format yyyyMMddHHmmss)"
    Move-Item $db $bad
    $last = Get-ChildItem (Join-Path $AppData 'backup') -Filter 'jarvis-*.db' -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
    if ($last) { Copy-Item $last.FullName $db; Ok "손상된 DB를 $bad 로 옮기고 백업 $($last.Name) 으로 복구했습니다" } else { Warn "손상된 DB를 $bad 로 옮겼습니다. 새 DB로 시작합니다." }
  }
} else { Ok '처음 실행 시 새로 만들어집니다' }

Title '바로가기 / 자동 실행'
New-JarvisShortcuts $Exe
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$val = (Get-ItemProperty $run -ErrorAction SilentlyContinue).'ASTRA JARVIS AI'
if ($val) { Ok "자동 실행 등록됨: $val" } else { Warn '자동 실행이 꺼져 있습니다. 자비스 제어판의 "Windows 자동 실행" 버튼으로 켤 수 있습니다.' }

Ok '복구 완료'
if (Ask '자비스를 실행할까요?') { Start-Process $Exe }
