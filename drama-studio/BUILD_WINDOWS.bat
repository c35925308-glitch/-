@echo off
chcp 65001 >nul
setlocal
title ASTRA DRAMA STUDIO 8.0 - Windows 설치 파일 빌드
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js가 필요합니다. INSTALL_WINDOWS.bat을 먼저 실행하세요. & pause & exit /b 1)
echo [1/4] 라이브러리 설치
call npm install --no-audit --no-fund || goto :err
echo [2/4] 타입 검사 + 자동 테스트
call npm run typecheck || goto :err
call npm test || goto :err
echo [3/4] 설치 파일 빌드 (NSIS 설치 프로그램 + ZIP, 바탕화면 바로가기 자동 생성)
call npm run icon || goto :err
call npm run dist:win || goto :err
echo [4/4] 실행 파일 자체 시험
echo   (시험 영상이 있으면 [전체 자동 제작] 버튼 경로로 실제 제작까지 확인합니다)
set "STUDIO_SMOKE_OUT=%~dp0release\smoke-result.json"
set "STUDIO_USERDATA=%TEMP%\astra-drama-smoke"
if exist "samples\sample_drama.mp4" set "STUDIO_SMOKE_VIDEO=%~dp0samples\sample_drama.mp4"
"release\win-unpacked\ASTRA_DRAMA_STUDIO.exe" --smoke-test
node scripts\check-smoke.mjs "release\smoke-result.json"
echo.
echo 완료:
echo   설치 파일 : release\ASTRA_DRAMA_STUDIO_Setup_8.0.0.exe  (설치하면 바탕화면 바로가기 생성)
echo   압축 파일 : release\ASTRA_DRAMA_STUDIO_win_x64.zip
echo   바로 실행 : release\win-unpacked\ASTRA_DRAMA_STUDIO.exe
echo 서명되지 않은 프로그램이라 SmartScreen 경고가 나오면 "추가 정보 - 실행"을 누르세요.
pause
exit /b 0
:err
echo 빌드 실패. 위 오류를 확인하세요.
pause
exit /b 1
