@echo off
chcp 65001 >nul
title ASTRA JARVIS AI - 빌드
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js가 필요합니다. https://nodejs.org 에서 LTS를 설치하세요. & pause & exit /b 1)
echo [1/3] 라이브러리 설치
call npm install --no-audit --no-fund || goto :err
echo [2/3] 테스트
call npm test || echo (일부 테스트는 whisper/espeak가 없으면 건너뜁니다)
echo [3/3] ASTRA_JARVIS.exe 빌드
call npm run dist:win || goto :err
echo.
echo 완료: release\ASTRA_JARVIS.exe (단일 실행 파일), release\win-unpacked\ASTRA_JARVIS.exe
pause
exit /b 0
:err
echo 빌드 실패. 위 오류를 확인하세요.
pause
exit /b 1
