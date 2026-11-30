@echo off
chcp 65001 >nul
title ASTRA JARVIS AI - 백업
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\backup.ps1" 
echo.
pause
