@echo off
chcp 65001 >nul
title ASTRA JARVIS AI - 업데이트
cd /d "%~dp0"
echo 자비스를 업데이트합니다. 기존 설정, 발음 사전, 대화 기록은 유지되고 먼저 백업됩니다.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\update.ps1"
echo.
pause
