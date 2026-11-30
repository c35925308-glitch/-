@echo off
chcp 65001 >nul
title ASTRA JARVIS AI - 업데이트
cd /d "%~dp0"
echo 자비스를 업데이트합니다. 기존 설정, 발음 사전, 대화 기록은 유지되고 먼저 백업됩니다.
where git >nul 2>nul && if exist ".git" (
  echo 최신 소스코드 받는 중...
  git pull --ff-only
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\install.ps1" -Update
echo.
pause
