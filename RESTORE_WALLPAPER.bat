@echo off
chcp 65001 >nul
title ASTRA JARVIS AI - 배경화면 복원
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\wallpaper.ps1" -Restore
echo.
pause
