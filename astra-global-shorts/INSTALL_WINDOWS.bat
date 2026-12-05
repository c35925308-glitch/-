@echo off
chcp 65001 >nul
setlocal EnableExtensions
title ASTRA GLOBAL SHORTS AI 5.0 - 설치
cd /d "%~dp0"
echo.
echo  ============================================================
echo    ASTRA GLOBAL SHORTS AI 5.0 ULTIMATE 설치
echo    해외 영상 → 실제 대사 투명 말풍선 한국어 쇼츠
echo  ============================================================
echo.
echo  [1/6] 기존 데이터 백업
if exist "data\astra.db" (
  if not exist "data\backups\install" mkdir "data\backups\install"
  copy /y "data\astra.db" "data\backups\install\astra_%DATE:~0,4%%DATE:~5,2%%DATE:~8,2%_%RANDOM%.db" >nul && echo   기존 데이터베이스를 data\backups\install 에 백업했습니다.
) else echo   처음 설치합니다.

echo  [2/6] Node.js 확인 (22.13 이상 필요)
where node >nul 2>nul
if errorlevel 1 (
  echo   Node.js 가 없습니다. winget 으로 무료 Node.js LTS 를 설치합니다...
  where winget >nul 2>nul || (echo   [X] winget 이 없습니다. https://nodejs.org 에서 LTS 를 설치한 뒤 다시 실행하세요. & pause & exit /b 1)
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  set "PATH=%PATH%;%ProgramFiles%\nodejs"
)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)" || (echo   [X] Node.js 22.13 이상이 필요합니다. https://nodejs.org 에서 LTS 로 업데이트하세요. & pause & exit /b 1)
for /f %%v in ('node -v') do echo   Node.js %%v 확인

echo  [3/6] 프로그램 구성 요소 설치 (npm install, 처음 한 번 몇 분)
call npm install --no-audit --no-fund || (echo   [X] npm install 실패 & pause & exit /b 1)

echo  [4/6] FFmpeg · whisper.cpp · 얼굴 모델 · 음성 인식 모델 · 오프라인 번역 모델 내려받기
echo        (모두 무료·오픈소스, 합계 약 1.3GB. 이미 있으면 건너뜁니다)
call npm run models -- --tools --whisper small || echo   [!] 일부 모델을 받지 못했습니다. 인터넷 연결 후 INSTALL_WINDOWS.bat 를 다시 실행하세요.

echo  [5/6] Ollama (선택: 더 자연스러운 번역과 제목)
where ollama >nul 2>nul
if errorlevel 1 (
  choice /c YN /n /m "   무료 Ollama 를 설치할까요? 없으면 오프라인 번역을 씁니다. [Y/N] "
  if not errorlevel 2 (
    winget install -e --id Ollama.Ollama --accept-source-agreements --accept-package-agreements && echo   설치 후 새 창에서: ollama pull qwen2.5:7b
  )
) else (
  echo   Ollama 확인됨. 번역 모델이 없으면 받습니다: qwen2.5:7b
  ollama list | findstr /i "qwen2.5" >nul || ollama pull qwen2.5:7b
)

echo  [6/6] 프로그램 빌드
call npm run build || (echo   [X] 빌드 실패. BUILD_WINDOWS.bat 로 다시 시도하세요. & pause & exit /b 1)

echo.
echo  설치가 끝났습니다. START_ASTRA.bat 를 두 번 눌러 실행하세요.
echo  (휴대폰에서 쓰려면 실행 후 화면의 설정 → 휴대폰 주소/QR 을 보세요)
echo.
pause
