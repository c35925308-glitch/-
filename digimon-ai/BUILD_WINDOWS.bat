@echo off
chcp 65001 >nul
setlocal
title ASTRA DIGIMON AI 4.0 - Windows 설치 파일 빌드
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js가 필요합니다. INSTALL_WINDOWS.bat을 먼저 실행하세요. & pause & exit /b 1)
echo [1/4] 라이브러리 설치
call npm install --no-audit --no-fund || goto :err
echo [2/4] 타입 검사 + 자동 테스트
call npm run typecheck || goto :err
call npm test || goto :err
echo [3/4] 설치 파일 빌드 (NSIS 설치 프로그램 + ZIP)
call npm run dist:win || goto :err
echo [4/4] 실행 파일 자체 시험 (화면 캡처, OCR, AI 판단, 저장, 긴급 정지)
set "DIGIMON_SMOKE_OUT=%~dp0release\smoke-result.json"
set "DIGIMON_AI_USERDATA=%TEMP%\astra-digimon-smoke"
"release\win-unpacked\ASTRA_DIGIMON_AI.exe" --smoke-test
node scripts\check-smoke.mjs "release\smoke-result.json"
echo.
echo 완료:
echo   설치 파일 : release\ASTRA_DIGIMON_AI_Setup_4.0.0.exe
echo   압축 파일 : release\ASTRA_DIGIMON_AI_win_x64.zip
echo   바로 실행 : release\win-unpacked\ASTRA_DIGIMON_AI.exe
echo 서명되지 않은 프로그램이라 SmartScreen 경고가 나오면 "추가 정보 - 실행"을 누르세요.
pause
exit /b 0
:err
echo 빌드 실패. 위 오류를 확인하세요.
pause
exit /b 1
