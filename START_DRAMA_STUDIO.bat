@echo off
chcp 65001 >nul
title ASTRA DRAMA STUDIO
cd /d "%~dp0"
rem 설치된 실행 파일이 있으면 그것을 실행
if exist "release-studio\win-unpacked\ASTRA_DRAMA_STUDIO.exe" (start "" "release-studio\win-unpacked\ASTRA_DRAMA_STUDIO.exe" & exit /b 0)
where node >nul 2>nul || (echo [X] Node.js가 없습니다. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행하세요. & pause & exit /b 1)
where ffmpeg >nul 2>nul || echo [!] FFmpeg가 없습니다. 프로그램은 열리지만 영상 분석·제작이 되지 않습니다. 설치: winget install -e --id Gyan.FFmpeg
if not exist node_modules\electron\dist (echo 필요한 구성 요소 설치 중... 처음 한 번만 몇 분 걸립니다. & call npm install --no-audit --no-fund || (pause & exit /b 1))
call node scripts\build-studio.mjs || (echo [X] 빌드 실패 & pause & exit /b 1)
start "" "node_modules\electron\dist\electron.exe" dist-studio
exit /b 0
