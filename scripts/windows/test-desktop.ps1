# 데스크톱 실행 테스트: 자비스를 시험 모드로 실행해 위젯/홀로그램/서버 상태를 확인
. (Join-Path $PSScriptRoot 'common.ps1')
$app = Find-AppExe
if (-not $app) { Fail 'ASTRA_JARVIS.exe가 없습니다 (INSTALL_WINDOWS.bat 실행)'; exit 1 }
if (Get-Process -Name 'ASTRA_JARVIS' -ErrorAction SilentlyContinue) {
  if (-not (Ask '실행 중인 자비스를 잠시 종료하고 테스트할까요?')) { exit 0 }
  Stop-Jarvis; Start-Sleep 2
}
Title '데스크톱 테스트 (약 15초)'
$out = Join-Path $env:TEMP 'jarvis-smoke.txt'
Remove-Item $out -ErrorAction SilentlyContinue
$env:JARVIS_SMOKE_WAKE = '1'
$p = Start-Process -FilePath $app -ArgumentList '--smoke-test' -RedirectStandardOutput $out -PassThru
if (-not $p.WaitForExit(60000)) { Stop-Process -Id $p.Id -Force; Fail '시간 초과' }
Remove-Item Env:\JARVIS_SMOKE_WAKE
$lines = Get-Content $out -Encoding UTF8 -ErrorAction SilentlyContinue
$r = $lines | Where-Object { $_ -like 'SMOKE_RESULT *' } | Select-Object -First 1
$w = $lines | Where-Object { $_ -like 'SMOKE_WAKE *' } | Select-Object -First 1
if (-not $r) { Fail '결과를 받지 못했습니다'; $lines | Select-Object -Last 20; exit 1 }
$j = ($r -replace '^SMOKE_RESULT ', '') | ConvertFrom-Json
if ($j.overlayVisible) { Ok "작은 로고 위젯 표시: 위치 $($j.overlayBounds.x),$($j.overlayBounds.y) 크기 $($j.overlayBounds.width)" } else { Fail '위젯이 보이지 않습니다' }
if ($j.engineState.mic) { Ok "마이크 켜짐 / 상태: $($j.engineState.label)" } else { Fail "마이크 꺼짐: $($j.engineState.label)" }
if ($j.panelTitle -like 'J.A.R.V.I.S*') { Ok "제어판 표시 (큰 버튼 $(($j.panelTitle -split '\|')[1])개)" } else { Fail '제어판 오류' }
if ($j.health.mobile) { Ok 'iPhone 연결 서버 실행' } else { Fail 'iPhone 연결 서버 실패 (포트 8443 사용 중?)' }
if ($w) { $k = ($w -replace '^SMOKE_WAKE ', '') | ConvertFrom-Json; if ($k.mode -ne 'widget') { Ok "호출 시 홀로그램 등장: $($k.mode) $($k.bounds.width)x$($k.bounds.height)" } else { Fail '홀로그램 전환 실패' } }
Say ''
if (Ask '자비스를 다시 실행할까요?') { Start-Process $app }
