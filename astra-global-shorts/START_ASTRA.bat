@echo off
chcp 65001 >nul
setlocal
title ASTRA GLOBAL SHORTS AI 5.0
cd /d "%~dp0"
where node >nul 2>nul || (echo [X] Node.js 가 없습니다. INSTALL_WINDOWS.bat 를 먼저 실행하세요. & pause & exit /b 1)
if not exist "node_modules\next" (echo 구성 요소가 없습니다. INSTALL_WINDOWS.bat 를 먼저 실행하세요. & pause & exit /b 1)
if not exist ".next\BUILD_ID" (
  echo 처음 실행: 프로그램을 빌드합니다 ^(1~2분^)...
  call npm run build || (echo [X] 빌드 실패 & pause & exit /b 1)
)
rem 이미 실행 중이면 브라우저만 엶
powershell -NoProfile -Command "try{(Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://localhost:3939/api/meta)|Out-Null;exit 0}catch{exit 1}" && (start "" "http://localhost:3939" & exit /b 0)
echo.
echo  ASTRA GLOBAL SHORTS 를 시작합니다. 이 창을 닫으면 프로그램이 꺼집니다.
echo  컴퓨터: http://localhost:3939
echo  휴대폰: 같은 와이파이에서 화면의 설정 탭에 나오는 주소 / QR
echo.
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep 4; Start-Process 'http://localhost:3939'"
call npm run start
pause
