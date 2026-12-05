@echo off
chcp 65001 >nul
title ASTRA GLOBAL SHORTS AI 5.0 - 빌드
cd /d "%~dp0"
where node >nul 2>nul || (echo [X] Node.js 가 없습니다. INSTALL_WINDOWS.bat 를 먼저 실행하세요. & pause & exit /b 1)
echo [1/4] 구성 요소 확인
call npm install --no-audit --no-fund || (pause & exit /b 1)
echo [2/4] 타입 검사
call npm run typecheck || (echo [X] 타입 오류 & pause & exit /b 1)
echo [3/4] 자동 시험
call npm test || (echo [X] 시험 실패 & pause & exit /b 1)
echo [4/4] 프로그램 빌드
call npm run build || (echo [X] 빌드 실패 & pause & exit /b 1)
echo.
echo 빌드 완료. START_ASTRA.bat 로 실행하세요.
pause
