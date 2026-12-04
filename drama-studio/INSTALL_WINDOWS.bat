@echo off
chcp 65001 >nul
setlocal
title ASTRA DRAMA STUDIO 8.0 - 설치
cd /d "%~dp0"
echo ==========================================================
echo   ASTRA DRAMA STUDIO 8.0 설치 (무료/오픈소스, Python 사용 안 함)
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
echo [1/3] 라이브러리 설치 (Electron, React, OpenCV.js, sql.js)
call npm install --no-audit --no-fund || goto :err
echo [2/3] 프로그램 빌드
call npm run build || goto :err
echo [3/3] 바탕화면 바로가기 만들기
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop')+'\ASTRA DRAMA STUDIO 8.0.lnk');$s.TargetPath='%~dp0START_DRAMA_STUDIO.bat';$s.WorkingDirectory='%~dp0';$s.IconLocation='%~dp0assets\icon.ico';$s.Save()" >nul 2>nul
echo.
echo 설치 완료! 바탕화면의 "ASTRA DRAMA STUDIO 8.0" 또는 START_DRAMA_STUDIO.bat으로 실행하세요.
echo.
echo  처음 실행하면 [설정·도구] 화면에서 FFmpeg / whisper.cpp / 음성 인식 모델을
echo  [무료 자동 설치] 버튼으로 받을 수 있습니다.
echo  (선택) 로컬 AI: https://ollama.com 설치 후  ollama pull exaone3.5:7.8b
echo  (선택) 표정 분석: ollama pull llava
echo  (선택) Windows 설치 파일(EXE)이 필요하면 BUILD_WINDOWS.bat을 실행하세요.
pause
exit /b 0
:err
echo.
echo 설치 중 오류가 발생했습니다. 위의 메시지를 확인하세요.
pause
exit /b 1
