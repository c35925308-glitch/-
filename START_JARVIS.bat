@echo off
chcp 65001 >nul
set "EXE=%LOCALAPPDATA%\Programs\ASTRA JARVIS AI\ASTRA_JARVIS.exe"
if not exist "%EXE%" set "EXE=%~dp0release\win-unpacked\ASTRA_JARVIS.exe"
if not exist "%EXE%" set "EXE=%~dp0release\ASTRA_JARVIS.exe"
if not exist "%EXE%" (echo ASTRA_JARVIS.exe가 없습니다. INSTALL_WINDOWS.bat을 먼저 실행하세요. & pause & exit /b 1)
start "" "%EXE%"
echo 자비스를 실행했습니다. 화면 오른쪽 아래 로고를 확인하세요.
timeout /t 2 >nul
