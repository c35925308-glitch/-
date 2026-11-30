@echo off
chcp 65001 >nul
title ASTRA JARVIS AI - iPhone 연결 테스트
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\test-iphone.ps1" 
echo.
pause
