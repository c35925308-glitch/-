ASTRA JARVIS AI - 인터넷 없이 설치하기
=========================================

이 꾸러미에는 자비스 설치에 필요한 파일이 들어 있습니다.
  - ASTRA_JARVIS.exe            자비스 프로그램
  - offline\whisper-bin-x64.zip  한국어 음성 인식 엔진 (whisper.cpp)
  - offline\ggml-small.bin       음성 인식 모델 (보통 정확도)
  - offline\ggml-base.bin        호출어("자비스") 대기용 가벼운 모델
  - offline\SHA256SUMS.txt       파일 검증값

설치 순서
---------
1. 꾸러미 zip 파일을 원하는 폴더에 압축 풉니다. (USB에서 바로 실행하지 말고 PC로 복사하세요)
2. INSTALL_WINDOWS.bat 을 두 번 누릅니다.
3. 설치 프로그램이
   - 디스크 공간이 충분한지 먼저 확인합니다 (약 1.7GB 필요, 부족하면 설치하지 않음).
   - 꾸러미 파일의 검증값(SHA256)을 확인하고, 하나라도 다르면 설치를 멈춥니다.
     → "꾸러미 파일이 손상되었습니다"가 나오면 꾸러미를 다시 받으세요.
   - 인터넷에서 아무것도 내려받지 않습니다.

직접 검증하기 (선택)
--------------------
PowerShell에서:  Get-FileHash offline\ggml-small.bin
나온 값이 offline\SHA256SUMS.txt 의 값과 같아야 합니다.

대화 AI (Ollama)는 따로 옮겨야 합니다
-------------------------------------
Ollama와 한국어 AI 모델은 크기가 커서(수 GB) 꾸러미에 넣지 않았습니다.
Ollama가 없어도 음성 인식, 알람·타이머, 메모, 기억 등은 사용할 수 있습니다.

인터넷이 되는 다른 PC에서 준비해 USB로 옮기는 방법:
1. 인터넷이 되는 PC에서
   - https://ollama.com/download 에서 OllamaSetup.exe 를 받습니다.
   - Ollama를 설치하고 명령 프롬프트에서  ollama pull exaone3.5:2.4b  (메모리 16GB 이상이면 exaone3.5:7.8b)
   - 모델 폴더  %USERPROFILE%\.ollama\models  전체를 USB로 복사합니다.
2. 설치할 PC에서
   - OllamaSetup.exe 를 이 꾸러미의 offline 폴더에 넣으면 INSTALL_WINDOWS.bat 이 설치할지 물어봅니다.
     (또는 OllamaSetup.exe 를 직접 실행)
   - USB의 models 폴더를  %USERPROFILE%\.ollama\models  로 복사합니다.
   - 명령 프롬프트에서  ollama list  로 모델이 보이는지 확인합니다.
3. 자비스를 다시 켜면 설치된 모델을 자동으로 찾습니다.

꾸러미 크기
-----------
약 750MB입니다. GitHub Releases 한 파일 제한(2GB)보다 작아 한 파일로 올립니다.
나중에 2GB를 넘게 되면 7-Zip 분할 압축(.zip.001, .zip.002 ...)으로 올리고,
모든 조각을 같은 폴더에 받은 뒤 .zip.001 을 7-Zip으로 풀면 됩니다.
