# 음성 기능 실제 테스트: 한국어 음성 출력 → 같은 음성을 whisper.cpp로 인식 → 마이크/AI 점검
. (Join-Path $PSScriptRoot 'common.ps1')
$pass = 0; $failc = 0
function P([string]$m) { Ok $m; $script:pass++ }
function F([string]$m) { Fail $m; $script:failc++ }

Title '1. 한국어 음성 (TTS)'
$voices = @(Get-KoreanVoices)
if ($voices.Count) { P "한국어 음성 $($voices.Count)개: $(($voices | ForEach-Object { "$($_.Name)/$($_.Gender)" }) -join ', ')" } else { F '한국어 음성 없음 (설정 > 시간 및 언어 > 언어 > 한국어 > 음성 설치)' }
if ($voices.Count) {
  Add-Type -AssemblyName System.Speech
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $male = $voices | Where-Object { $_.Gender -eq 'Male' } | Select-Object -First 1
  $s.SelectVoice($(if ($male) { $male.Name } else { $voices[0].Name }))
  Say '스피커로 인사말을 재생합니다...'
  $s.Speak('네, 자비스입니다. 무엇을 도와드릴까요?')
  $wav = Join-Path $env:TEMP 'jarvis-voice-test.wav'
  $fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
  $s.SetOutputToWaveFile($wav, $fmt)
  $s.Speak('오늘 날씨 알려줘')
  $s.SetOutputToNull(); $s.Dispose()
  P "음성 합성 파일 생성: $wav"
}

Title '2. 음성 인식 (whisper.cpp, 로컬)'
$srv = Find-WhisperServer
$cli = if ($srv) { Join-Path (Split-Path $srv) 'whisper-cli.exe' } else { $null }
$model = Get-ChildItem $ModelsDir -Filter 'ggml-*.bin' -ErrorAction SilentlyContinue | Sort-Object Length -Descending | Select-Object -First 1
if (-not $srv) { F 'whisper.cpp 없음 → REPAIR_JARVIS.bat' } elseif (-not $model) { F '음성 인식 모델 없음 → REPAIR_JARVIS.bat' } else {
  P "엔진: $srv"; P "모델: $($model.Name)"
  if ($voices.Count -and (Test-Path $cli)) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $text = Invoke-Native $cli @('-m', $model.FullName, '-l', 'ko', '-nt', '-np', '-f', $wav)
    $sw.Stop()
    Say "  합성 음성 '오늘 날씨 알려줘' → 인식 결과: '$($text.Trim())' ($([math]::Round($sw.Elapsed.TotalSeconds,1))초)"
    if ($text -match '날씨') { P '음성 인식 정상' } else { F '인식 결과가 다릅니다 (모델을 large-v3-turbo로 바꾸면 정확도가 올라갑니다)' }
  }
}

Title '3. 마이크'
$mics = @(Get-CimInstance Win32_PnPEntity -Filter "PNPClass='AudioEndpoint'" -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '마이크|Microphone|Mic|헤드셋|Headset' })
if ($mics.Count) { P "마이크: $(($mics | ForEach-Object Name) -join ', ')" } else { F '마이크를 찾지 못했습니다 (연결 상태와 Windows 개인 정보 > 마이크 권한 확인)' }
Say '  실제 내 목소리 테스트: 자비스 제어판 → "음성 인식 테스트" 버튼'

Title '4. AI (Ollama)'
try { $t = Invoke-RestMethod 'http://127.0.0.1:11434/api/tags' -TimeoutSec 3; P "Ollama 모델: $(($t.models | ForEach-Object name) -join ', ')" } catch { F 'Ollama가 실행되고 있지 않습니다' }

Title "결과: 통과 $pass / 실패 $failc"
