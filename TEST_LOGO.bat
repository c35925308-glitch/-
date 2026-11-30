@echo off
chcp 65001 >nul
title ASTRA JARVIS AI - 로고 테스트
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\test-logo.ps1" 
echo.
pause
