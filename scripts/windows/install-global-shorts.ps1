# ASTRA GLOBAL SHORTS AI 4.2 - Windows 설치 (UTF-8 BOM으로 저장)
# 무료 도구만 설치합니다: FFmpeg, whisper.cpp + 모델, 음성 구간 모델(VAD), 얼굴 검출 모델(YuNet), 한국어 글꼴(나눔고딕), Ollama 한국어 모델(EXAONE 3.5 2.4B)
param([switch]$Unattended)
. (Join-Path $PSScriptRoot 'common.ps1')

$FontsDir = Join-Path $AppData 'fonts'
$FfmpegZipUrl = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n7.1-latest-win64-gpl-7.1.zip'
$VadUrl  = 'https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin'
$FaceUrl = 'https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx'
$FontBase = 'https://raw.githubusercontent.com/google/fonts/main/ofl/nanumgothic'

Title 'ASTRA GLOBAL SHORTS AI 4.2 설치'
Say '영상은 내 PC 안에서만 처리하며, 유료 API를 사용하지 않습니다.'

Title '1. Node.js 확인'
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  if ($Unattended -or (Ask 'Node.js(무료)가 없습니다. winget으로 설치할까요?')) { winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements; $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'Node.js를 설치한 뒤 다시 실행하세요 (https://nodejs.org)'; exit 1 }
}
Ok "Node.js $(node -v)"

Title '2. 프로그램 빌드'
Push-Location $Root
try {
  $env:ONNXRUNTIME_NODE_INSTALL = 'skip'
  & npm ci --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw 'npm ci 실패' }
  & npm run build:main; if ($LASTEXITCODE -ne 0) { throw '빌드 실패' }
  Ok 'dist\global-shorts.cjs 준비됨'
} finally { Pop-Location }

Title '3. FFmpeg (영상 편집 엔진, libass 포함)'
$ff = Join-Path $ToolsDir 'ffmpeg\bin\ffmpeg.exe'
if (Test-Path $ff) { Ok "설치되어 있음: $ff" } else {
  $zip = Join-Path $env:TEMP 'shorts-ffmpeg.zip'
  Say 'FFmpeg 내려받는 중 (약 130MB, 처음 한 번만)...'
  Download $FfmpegZipUrl $zip
  $tmp = Join-Path $env:TEMP 'shorts-ffmpeg'
  if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
  Expand-Archive -Path $zip -DestinationPath $tmp -Force
  $inner = Get-ChildItem $tmp -Directory | Select-Object -First 1
  $dest = Join-Path $ToolsDir 'ffmpeg'
  if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
  Move-Item $inner.FullName $dest
  Ok "FFmpeg 설치 완료: $ff"
}

Title '4. 음성 인식 (whisper.cpp)'
Install-Whisper
Install-WhisperModel 'ggml-small.bin'
$vad = Join-Path $ModelsDir 'ggml-silero-v5.1.2.bin'
if (-not (Test-Path $vad)) { Say '음성 구간 검출 모델 내려받는 중 (1MB)...'; Download $VadUrl $vad }
Ok '음성 구간 검출(VAD) 모델 준비됨'

Title '5. 얼굴 검출 모델 (YuNet, 화자 위치 판단)'
$face = Join-Path $ModelsDir 'face_detection_yunet_2023mar.onnx'
if (-not (Test-Path $face)) { Download $FaceUrl $face }
if ((Get-Item $face).Length -lt 100KB) { Fail '얼굴 모델 파일이 올바르지 않습니다'; Remove-Item $face } else { Ok '얼굴 검출 모델 준비됨' }

Title '6. 한국어 글꼴 (나눔고딕, SIL 오픈 폰트 라이선스)'
New-Item -ItemType Directory -Force -Path $FontsDir | Out-Null
foreach ($f in @('NanumGothic-ExtraBold.ttf', 'NanumGothic-Bold.ttf', 'OFL.txt')) { $o = Join-Path $FontsDir $f; if (-not (Test-Path $o)) { try { Download "$FontBase/$f" $o } catch { Warn "$f 를 받지 못했습니다. 맑은 고딕을 사용합니다." } } }
Ok "글꼴 폴더: $FontsDir"

Title '7. 번역·분석 AI (Ollama, 무료 로컬)'
$ol = Find-Ollama
if (-not $ol) { Warn 'Ollama가 없습니다. JARVIS 설치(INSTALL_WINDOWS.bat) 또는 https://ollama.com 에서 설치하면 한국어 번역이 켜집니다. 없으면 원문 자막으로 만듭니다.' }
else {
  $list = Invoke-Native $ol @('list')
  if ($list -match 'exaone3\.5') { Ok 'EXAONE 3.5 모델 있음' }
  elseif ($Unattended -or (Ask '한국어 번역용 EXAONE 3.5 2.4B 모델(약 1.6GB)을 내려받을까요?')) { & $ol pull exaone3.5:2.4b; Ok 'EXAONE 3.5 2.4B 준비됨' }
}

Title '8. 확인'
& node (Join-Path $Root 'dist\global-shorts.cjs') check
Ok '설치 완료! START_GLOBAL_SHORTS.bat 으로 실행하세요.'
