@echo off
chcp 65001 >nul
title ASTRA GLOBAL SHORTS AI 4.2
cd /d "%~dp0"
if not exist "dist\global-shorts.cjs" (echo 먼저 INSTALL_GLOBAL_SHORTS.bat 을 실행하세요. & pause & exit /b 1)
echo 쇼츠 제작 화면을 브라우저로 엽니다. 이 창을 닫으면 프로그램이 종료됩니다.
node dist\global-shorts.cjs serve --open
pause
