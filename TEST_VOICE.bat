@echo off
chcp 65001 >nul
title ASTRA JARVIS AI - 음성 테스트
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\test-voice.ps1" 
echo.
pause
