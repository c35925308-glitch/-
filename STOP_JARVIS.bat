@echo off
chcp 65001 >nul
echo 자비스를 종료합니다...
taskkill /IM ASTRA_JARVIS.exe /T >nul 2>nul
timeout /t 2 >nul
taskkill /IM ASTRA_JARVIS.exe /T /F >nul 2>nul
taskkill /IM whisper-server.exe /F >nul 2>nul
echo 종료했습니다.
timeout /t 2 >nul
