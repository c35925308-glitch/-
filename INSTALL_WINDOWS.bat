@echo off
chcp 65001 >nul
title ASTRA JARVIS AI - 설치
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\install.ps1" %*
echo.
pause
