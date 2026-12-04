@echo off
chcp 65001 >nul
title ASTRA GLOBAL SHORTS AI - 설치
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\install-global-shorts.ps1" %*
echo.
pause
