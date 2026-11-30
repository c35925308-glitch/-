@echo off
chcp 65001 >nul
title ASTRA JARVIS AI - 복구
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\repair.ps1" 
echo.
pause
