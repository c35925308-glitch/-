@echo off
chcp 65001 >nul
title ASTRA DRAMA STUDIO 8.0
cd /d "%~dp0"
rem 1) 빌드된 실행 파일이 있으면 그것을 실행
if exist "release\win-unpacked\ASTRA_DRAMA_STUDIO.exe" (
  start "" "release\win-unpacked\ASTRA_DRAMA_STUDIO.exe"
  exit /b 0
)
rem 2) 설치가 안 되어 있으면 설치부터
if not exist "node_modules\electron" (
  echo 처음 실행입니다. 설치를 먼저 진행합니다.
  call "%~dp0INSTALL_WINDOWS.bat"
)
if not exist "dist\main.cjs" call npm run build
start "" "node_modules\electron\dist\electron.exe" .
exit /b 0
