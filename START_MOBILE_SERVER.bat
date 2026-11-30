@echo off
chcp 65001 >nul
set "EXE=%LOCALAPPDATA%\Programs\ASTRA JARVIS AI\ASTRA_JARVIS.exe"
if not exist "%EXE%" set "EXE=%~dp0release\win-unpacked\ASTRA_JARVIS.exe"
if not exist "%EXE%" (echo ASTRA_JARVIS.exe가 없습니다. INSTALL_WINDOWS.bat을 먼저 실행하세요. & pause & exit /b 1)
tasklist /FI "IMAGENAME eq ASTRA_JARVIS.exe" | find /I "ASTRA_JARVIS.exe" >nul && (echo 자비스가 이미 실행 중이며 iPhone 서버도 함께 동작 중입니다. & timeout /t 4 >nul & exit /b 0)
start "" "%EXE%" --server-only
echo iPhone 연결 서버만 실행했습니다 (화면 없이). 종료: STOP_JARVIS.bat
echo 연결 점검: TEST_IPHONE.bat
timeout /t 4 >nul
