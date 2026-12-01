@echo off
chcp 65001 >nul
rem ASTRA DRAMA SHORTS - 원본 드라마 영상 파일을 이 파일 위에 끌어다 놓으면 60초 쇼츠를 만듭니다.
cd /d "%~dp0"
if "%~1"=="" (echo 원본 영상 파일을 MAKE_DRAMA_SHORTS.bat 위에 끌어다 놓으세요. & echo 예: MAKE_DRAMA_SHORTS.bat "D:\드라마\1화.mp4" --rights licensed & pause & exit /b 1)
where node >nul 2>nul || (echo [X] Node.js가 없습니다. INSTALL_WINDOWS.bat을 먼저 실행하세요. & pause & exit /b 1)
where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo [!] FFmpeg가 설치되어 있지 않습니다. 영상 렌더링에 꼭 필요합니다.
  where winget >nul 2>nul && (
    set /p ANS="winget으로 FFmpeg를 설치할까요? (Y/N) "
    call :install
  )
  where ffmpeg >nul 2>nul || (echo FFmpeg 설치 후 이 창을 닫고 다시 실행하세요. & pause & exit /b 1)
)
if not exist node_modules\esbuild (echo 필요한 구성 요소 설치 중... & call npm install --no-audit --no-fund || (pause & exit /b 1))
call npm run build:shorts >nul || (echo [X] 빌드 실패 & pause & exit /b 1)
node dist\shorts.cjs %*
echo.
pause
exit /b

:install
if /i "%ANS%"=="Y" winget install -e --id Gyan.FFmpeg --accept-source-agreements --accept-package-agreements
exit /b
