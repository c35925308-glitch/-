@echo off
chcp 65001 >nul
title ASTRA DRAMA STUDIO - 설치
cd /d "%~dp0"
echo ASTRA DRAMA STUDIO 8.0 설치 (자비스 등 다른 프로그램 파일·데이터는 건드리지 않습니다)
where node >nul 2>nul || (echo [X] Node.js가 없습니다. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행하세요. & pause & exit /b 1)
where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo [!] FFmpeg가 없습니다. 영상 제작에 꼭 필요합니다.
  where winget >nul 2>nul && (
    set /p ANS="winget으로 FFmpeg를 무료 설치할까요? (Y/N) "
    call :ffmpeg
  )
)
echo 구성 요소 설치 중...
call npm install --no-audit --no-fund || (pause & exit /b 1)
call node scripts\build-studio.mjs || (echo [X] 빌드 실패 & pause & exit /b 1)
echo 실행 파일(EXE) 만드는 중...
call npx electron-builder --win dir --x64 --publish never -c electron-builder.studio.json
if errorlevel 1 echo [!] EXE를 만들지 못했습니다. 바로가기는 START_DRAMA_STUDIO.bat 으로 연결합니다.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\studio-shortcut.ps1" -Root "%~dp0."
echo.
echo 설치 완료. 바탕화면의 "ASTRA DRAMA STUDIO" 아이콘을 두 번 눌러 실행하세요.
pause
exit /b 0

:ffmpeg
if /i "%ANS%"=="Y" winget install -e --id Gyan.FFmpeg --accept-source-agreements --accept-package-agreements
exit /b
