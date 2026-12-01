@echo off
chcp 65001 >nul
setlocal
title ASTRA DIGIMON AI 4.0 - 설치
cd /d "%~dp0"
echo ==========================================================
echo   ASTRA DIGIMON AI 4.0 설치 (무료/오픈소스, Python 사용 안 함)
echo ==========================================================
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js가 없습니다. winget으로 Node.js LTS 설치를 시도합니다...
  where winget >nul 2>nul && winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  where node >nul 2>nul || (
    echo.
    echo Node.js 설치 후 이 창을 닫고 INSTALL_WINDOWS.bat을 다시 실행하세요.
    echo 직접 설치: https://nodejs.org  ^(LTS 버전^)
    pause
    exit /b 1
  )
)
for /f "delims=" %%v in ('node -v') do echo Node.js %%v
echo.
echo [1/4] 라이브러리 설치 (Electron, React, OpenCV.js, Tesseract.js, sql.js)
call npm install --no-audit --no-fund || goto :err
echo [2/4] OCR 한국어/영어 데이터 준비 (오프라인 사용)
call npm run prepare-assets || goto :err
echo [3/4] 프로그램 빌드
call npm run build || goto :err
echo [4/4] 초기 SQLite 데이터베이스 생성 (예시 데이터 포함)
if not exist "data\digimon_ai.sqlite" call npm run seed-db || goto :err
echo.
echo 바탕화면 바로가기 만들기
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop')+'\ASTRA DIGIMON AI.lnk');$s.TargetPath='%~dp0START_DIGIMON_AI.bat';$s.WorkingDirectory='%~dp0';$s.Save()" >nul 2>nul
echo.
echo 설치 완료! START_DIGIMON_AI.bat 또는 바탕화면의 "ASTRA DIGIMON AI"로 실행하세요.
echo.
echo  (선택) 로컬 AI 조언: https://ollama.com 에서 Ollama 설치 후
echo         명령 프롬프트에서  ollama pull qwen2.5:7b  실행, 설정에서 "Ollama 로컬 AI 조언"을 켜세요.
echo  (선택) Windows 설치 파일(EXE)이 필요하면 BUILD_WINDOWS.bat을 실행하세요.
pause
exit /b 0
:err
echo.
echo 설치 중 오류가 발생했습니다. 위의 메시지를 확인하세요.
pause
exit /b 1
