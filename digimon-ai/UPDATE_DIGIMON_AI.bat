@echo off
chcp 65001 >nul
setlocal
title ASTRA DIGIMON AI 4.0 - 업데이트
cd /d "%~dp0"
for /f %%t in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd_HHmmss"') do set STAMP=%%t
set "BK=%~dp0backup\%STAMP%"
echo [1/4] 사용자 데이터 백업 → %BK%
mkdir "%BK%" >nul 2>nul
if exist "%APPDATA%\ASTRA DIGIMON AI\digimon_ai.sqlite" copy /y "%APPDATA%\ASTRA DIGIMON AI\digimon_ai.sqlite" "%BK%\" >nul
if exist "%APPDATA%\ASTRA DIGIMON AI\config.json" copy /y "%APPDATA%\ASTRA DIGIMON AI\config.json" "%BK%\" >nul
if exist "%APPDATA%\astra-digimon-ai\digimon_ai.sqlite" copy /y "%APPDATA%\astra-digimon-ai\digimon_ai.sqlite" "%BK%\" >nul
if exist "%APPDATA%\astra-digimon-ai\config.json" copy /y "%APPDATA%\astra-digimon-ai\config.json" "%BK%\" >nul
echo [2/4] 최신 코드 받기
where git >nul 2>nul && (git -C "%~dp0.." pull --ff-only || echo git 업데이트를 건너뜁니다. 직접 받은 경우 새 파일을 덮어쓰세요.)
echo [3/4] 라이브러리 업데이트
call npm install --no-audit --no-fund || goto :err
call npm run prepare-assets || goto :err
echo [4/4] 다시 빌드 (기존 설정·기록은 유지됩니다)
call npm run build || goto :err
echo.
echo 업데이트 완료. 백업 위치: %BK%
pause
exit /b 0
:err
echo 업데이트 실패. 백업은 %BK% 에 있습니다.
pause
exit /b 1
