@echo off
chcp 65001 >nul
title ASTRA JARVIS AI - 데스크톱 테스트
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\test-desktop.ps1" 
echo.
pause
