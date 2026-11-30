# J.A.R.V.I.S — ASTRA JARVIS AI 15.0 FINAL ULTIMATE

영화 아이언맨의 자비스에서 영감을 받은 **한국어 개인 맞춤형 음성 AI 비서**입니다.
Windows PC가 AI 서버가 되고, iPhone은 같은 자비스를 PWA 앱으로 사용합니다.
모든 음성 인식과 AI 대화는 **내 PC 안에서(로컬로)** 처리되며, 유료 API를 쓰지 않습니다.

| 호출 시 홀로그램 | PC 제어판 | iPhone |
|---|---|---|
| ![홀로그램](docs/screenshot-hologram.png) | ![제어판](docs/screenshot-panel.png) | ![iPhone](docs/screenshot-iphone.png) |

---

## 1. 빠른 시작 (Windows 10/11)

1. 이 폴더를 PC에 내려받습니다 (예: `C:\ASTRA_JARVIS`).
2. **`INSTALL_WINDOWS.bat`** 을 더블클릭합니다. 설치 프로그램이 순서대로 진행합니다.
   - 기존 소스코드·데이터베이스 백업 → 환경 검사
   - `ASTRA_JARVIS.exe` 빌드 (Node.js가 없으면 winget으로 무료 설치 여부를 물어봅니다)
   - 음성 인식 엔진 **whisper.cpp** + 한국어 모델 내려받기
   - 무료 로컬 AI **Ollama** + 한국어 모델(EXAONE 3.5) 내려받기 (설치 여부를 물어봅니다)
   - 한국어 음성(TTS) 확인 → 바탕화면/시작 메뉴 바로가기 생성
3. 설치가 끝나면 화면 **오른쪽 아래에 작은 자비스 로고**가 나타납니다.
4. **"자비스"** 라고 불러 보세요. 화면 중앙에 홀로그램이 나타나고
   *"네, 자비스입니다. 무엇을 도와드릴까요?"* 라고 대답합니다.

> Python과 VS Code는 필요 없습니다. 처음 실행할 때 Windows 방화벽 창이 뜨면 **개인 네트워크만** 허용하세요.
> 서명되지 않은 프로그램이라 SmartScreen 경고가 나오면 "추가 정보 → 실행"을 누르세요.

## 2. 사용 방법

### 음성으로 쓰기 (버튼 없이)
| 말하기 | 동작 |
|---|---|
| "자비스" | 홀로그램 등장, 인사 후 듣기 시작 |
| "자비스, 오늘 날씨 알려줘" | 인사 없이 바로 질문 처리 |
| "그만" / "멈춰" | 자비스 말 중단 (자비스가 말할 때 크게 말해도 중단됨) |
| "다시 말해줘" | 마지막 답변 다시 듣기 |
| "쉽게 설명해줘" | 방금 내용을 더 쉽게 다시 설명 |
| "소리 키워" / "소리 줄여" | **자비스 목소리만** 조절 (Windows 볼륨은 그대로) |
| "천천히 말해" / "빨리 말해" | 말 속도 조절 |
| "홀로그램 숨겨" / "전체 화면" / "작게" | 화면 전환 |
| "날시를 날씨로 기억해" | 발음 사전에 저장 |
| "대기 모드" / "고마워 이제 됐어" | 작은 로고로 돌아가기 |
| "긴급 정지" | 마이크와 음성 출력 즉시 중지 |
| "지금 몇 시야" / "오늘 며칠이야" / "내일 무슨 요일이야" | AI 없이 바로 대답 |
| "10분 뒤에 알려줘" / "한 시간 반 뒤에 빨래 알려줘" | 타이머 (알림음 + 음성 + Windows 알림 + iPhone) |
| "내일 아침 일곱 시에 깨워줘" / "오후 3시 반에 회의 알려줘" | 알람 (PC를 껐다 켜도 유지, 놓친 알림은 켤 때 알려줌) |
| "알람 뭐 있어" / "알람 다 취소해줘" | 알림 목록 / 확인 후 전체 취소 |
| "우유 사기 메모해줘" / "메모 읽어줘" / "메모 다 지워줘" | 메모 추가 / 읽기 / 확인 후 전체 삭제 |
| "메모장 열어줘" / "계산기 켜줘" | **"메모장을 열까요?" 확인 후** 실행 (PC에서만, 허용된 프로그램만) |

### 단축키
- `Ctrl + Alt + J` 대화 시작 · `Ctrl + Alt + Q` 긴급 정지 · `Ctrl + Alt + P` 제어판
- 작은 로고: **클릭** = 제어판, **더블클릭** = 대화 시작, **드래그** = 위치 이동, **오른쪽 클릭** = 메뉴

### 제어판 버튼 (모두 실제 기능과 연결)
자비스 실행 · 음성 대화 · 마이크 켜기/끄기 · 내 목소리 등록 · 개인 발음 맞춤 · 음성 인식 테스트 · 발음 사전 ·
목소리 변경 · 음성 미리 듣기 · 음성 속도 · 문장 대기 시간 · 음성 볼륨 · 마이크 감도 · 소음 제거 · 에코 제거 ·
홀로그램 표시/숨기기 · 로고 색상/크기 · 빛 효과 · 회전 속도 · 전체 화면 · 작은 화면 · 화면 투명도 · 모니터 선택 ·
Windows 배경화면 적용/복원 · Windows 자동 실행 · 바탕화면 바로가기 · iPhone 연결 · QR코드 표시 · 연결 해제 ·
설정 동기화 · 설정 저장 · 기본 설정 복원 · 대기 모드 · 긴급 정지 · 글로 질문하기 · 대화 기록

## 3. 내 목소리에 맞추는 방식 (정직한 설명)

whisper.cpp 모델 자체를 사용자 목소리로 재학습하는 기능은 지원되지 않습니다. 대신 다음을 조합해 사용자의 발음에 적응합니다.

1. **내 목소리 등록** — 예문 5개를 읽으면 목소리 크기(작은 목소리)·말 빠르기·주변 소음을 측정해
   마이크 감도와 "말이 끝났다고 판단하는 시간"을 자동으로 맞춥니다. 다르게 인식된 단어는 **사용자가 확인한 것만** 발음 사전에 저장합니다.
2. **개인 발음 사전** — 자모(ㄱ,ㅏ…) 단위 유사도로 비슷하게 들린 말도 고칩니다 (예: "자빗스" → "자비스").
3. **인식 유도** — 사전 단어와 자주 쓰는 표현을 whisper에 힌트(initial prompt)로 줘서 내 어휘 쪽으로 인식시킵니다.
4. **한국어 문맥 보정** — 반복어("그 그 그거"), 말더듬, 무음에서 생기는 환각 문장("시청해 주셔서 감사합니다")을 정리합니다.
5. **자주 쓰는 표현 기억** — 두 번 이상 말한 짧은 명령은 조금 다르게 들려도 그 표현으로 맞춥니다.
6. **확인 질문** — 자비스가 잘못 알아들어서 같은 말을 곧바로 다시 하시면, 자비스가 *"혹시 ○○라고 하셨나요?"* 라고 묻습니다.
   "응"이라고 하면 달라진 단어를 발음 사전에 저장하고 대답합니다. "아니"라고 하면 천천히 다시 말해 달라고 합니다.
   ("오늘 날씨" → "내일 날씨"처럼 발음이 다른 단어는 다른 질문으로 보고 묻지 않습니다.)
7. **추천 교정** — 다시 말한 기록에서 자주 틀린 단어를 모아 "개인 발음 맞춤" 화면에 보여주고, 누르면 사전에 추가됩니다.
8. **음성 인식 모델 추천** — 제어판 "음성 인식 모델"에서 대화할 때마다 실제로 잰 인식 속도로 PC에 맞는 모델을 추천하고, 버튼으로 바꾸거나 내려받을 수 있습니다.
   참고 측정(그래픽카드 없는 4코어 CPU): small은 말한 시간의 약 56%, large-v3-turbo는 약 470% 걸렸습니다. 일반 PC는 small을 권장합니다.

정확한 발음을 요구하지 않습니다. 잘못 알아들으면 "개인 발음 맞춤"에서 단어를 눌러 고치면 다음부터 반영됩니다.

### 문장 중간 10초 대기
말을 잠깐 멈추면(약 0.9초) 자비스가 지금까지의 말을 미리 인식해 **문장이 끝났는지** 판단합니다.
"…해줘", "…예요?"처럼 끝난 문장이면 바로 대답하고, "그러니까 내일…"처럼 끝나지 않았으면 **최대 10초** 기다립니다.
다시 말을 시작하면 대기 시간이 처음부터 다시 셉니다. (제어판에서 1~30초로 변경)

### 남성 중저음 목소리
Windows에 기본으로 들어 있는 한국어 음성(Heami)은 여성 음성입니다. 자비스는 다음 순서로 남성 중저음을 만듭니다.
- 설치된 **한국어 남성 음성**이 있으면 그것을 사용합니다.
- 없으면 음성을 **빠르게 합성한 뒤 피치를 낮추며 원래 속도로 되돌리는** 방식으로 중저음을 만듭니다 (속도 1.0배 유지).
- 제어판 "음색"에서 남성 중저음 / 조금 낮게 / 원래 음성을 고를 수 있습니다.

## 4. 파일 안내

| 파일 | 설명 |
|---|---|
| `INSTALL_WINDOWS.bat` | 전체 설치 (백업 → 빌드 → 음성 엔진 → AI → 바로가기) |
| `START_JARVIS.bat` / `STOP_JARVIS.bat` | 실행 / 종료 |
| `UPDATE_JARVIS.bat` | 백업 후 업데이트 (git이 있으면 최신 코드로 다시 빌드, 없으면 GitHub Release의 최신 실행 파일을 SHA256 확인 후 교체, 데이터 유지) |
| `BUILD_WINDOWS.bat` | `release\ASTRA_JARVIS.exe` 빌드 |
| `REPAIR_JARVIS.bat` | 음성 엔진·모델·DB·바로가기 점검 및 복구 (데이터 삭제 없음) |
| `BACKUP_JARVIS.bat` | 소스코드 + 데이터베이스 백업 (`backup\날짜` 폴더) |
| `APPLY_WALLPAPER.bat` / `RESTORE_WALLPAPER.bat` | 배경화면 적용(기존 것 자동 백업, 승인 후 변경) / 복원 |
| `TEST_VOICE.bat` | 한국어 음성 출력 → 같은 음성을 whisper로 인식 → 마이크·AI 점검 |
| `TEST_DESKTOP.bat` | 자비스를 시험 모드로 실행해 위젯·홀로그램·서버 확인 |
| `TEST_IPHONE.bat` | iPhone 서버 포트·인증서·방화벽·네트워크 종류 점검 |
| `TEST_LOGO.bat` | 로고/배경화면 10개 파일 확인 |
| `START_MOBILE_SERVER.bat` | 화면 없이 iPhone용 서버만 실행 |
| `config\*_SETTINGS.json` | 기본 설정 (VOICE / DESKTOP / MOBILE / THEME / AI) |
| `assets\` | `JARVIS_LOGO.png/.svg`, `JARVIS_ICON.ico`, `JARVIS_ICON_512/192.png`, `JARVIS_APPLE_TOUCH_ICON.png`, `JARVIS_WALLPAPER_4K/FHD.png`, `JARVIS_IPHONE_WALLPAPER.png`, `JARVIS_IPHONE_LOCKSCREEN.png` |
| `IPHONE_SETUP_KR.md` | iPhone 연결·Siri 단축어·배경화면 설정 안내 |
| `PROMPT_NEXT_KR.md` | 다음 단계용 Claude Code 프롬프트 (1~4: 실기 검증, iPhone, 목소리 적응, 기능 확장) |
| `PROMPT_NEXT2_KR.md` | 추가 프롬프트 (5~11: 실기 점검 보고서, 대기 CPU 절약, 목소리 품질, 자동 빌드·배포, 개인 기억, 접근성, 보안 점검) |

**데이터 위치**: `%APPDATA%\ASTRA JARVIS AI\` — `jarvis.db`(SQLite: 설정·발음 사전·대화 기록·기기), `config\`(설정 JSON 자동 저장), `backup\`(하루 1회 DB 자동 백업), `tools\whisper`, `models\`
**프로그램 위치**: `%LOCALAPPDATA%\Programs\ASTRA JARVIS AI\ASTRA_JARVIS.exe`

## 5. 보안과 개인정보
- 음성은 PC에서만 글자로 바뀌고, **소리 파일은 저장하지 않습니다** (제어판 "음성 녹음 저장 동의"를 켠 경우에만 PC에 저장).
- 외부로 음성/대화를 보내지 않습니다. AI(Ollama)와 음성 인식(whisper.cpp) 모두 로컬입니다.
- PC 제어판 서버는 `127.0.0.1`(이 PC 안)에서만 열리고, 접속 토큰이 필요합니다.
- iPhone 서버는 내부망 HTTPS이며 **QR코드로 등록한 기기만** 사용할 수 있습니다 (코드 6자리, 5분, 1회용, 5회 실패 시 폐기). "연결 해제"하면 즉시 차단됩니다.
- 인터넷에 포트를 직접 열지 않습니다. 밖에서는 VPN(Tailscale 등)으로만 접속하세요.
- Electron `contextIsolation` 켜짐, `nodeIntegration` 꺼짐, `sandbox` 켜짐, 허용된 IPC 채널만 사용, 마이크 권한은 자비스 화면에만 허용.
- 긴급 정지 시 마이크 트랙과 음성 출력, 진행 중인 AI 요청을 모두 중단합니다.
- 기존 파일을 임의로 삭제하지 않습니다 (백업은 날짜별 새 폴더, 배경화면은 원본 백업 후 변경).

## 6. 테스트 현황
개발 환경(Linux 클라우드)에서 실제로 실행해 확인한 것과, Windows/iPhone 실기에서 확인해야 하는 것을 구분합니다.

**자동 테스트로 확인됨 (`npm test`, 95개 통과)**
- 한국어 처리: 호출어(부정확한 발음 포함), 문장 완결 판단, 반복어/환각 정리, 발음 사전, 자체 음성 오인식 방지, 음성 명령
- 10초 대기: 짧은 멈춤 확인 → 10초 후 종료, 다시 말하면 대기 시간 초기화
- 서버: 토큰 인증, 경로 탈출 차단, SQLite 저장 + 설정 JSON 자동 저장, 기본 설정 복원, Ollama 스트리밍(문장 단위)·이전 대화 기억·꺼짐 안내
- iPhone 연결: QR 코드 등록, 1회용 코드, 등록 전 거부, 해제 후 차단, iPhone이 PC 시스템 명령을 못 하게 제한, WebSocket 실시간 동기화, 인증서 페이지
- **실제 whisper.cpp 한국어 인식**, 부정확한 호출어를 발음 사전 등록 후 인식
- **종단 간 음성 대화 (실제 Chromium + 가짜 마이크 + 실제 whisper.cpp)**: QR 등록 → 시작 → "자비스" 호출 → 인사 음성 → 질문 인식 → AI 답변 → 음성 답변 → 기록 저장
- **iPhone 연결 E2E (Chromium iPhone 15 에뮬레이션)**: 등록 → PC→iPhone 동기화(발음 사전, 대화 기록) → iPhone→PC 동기화(설정) → PC 꺼짐 시 "연결할 수 없습니다" 안내 → PC 재실행 시 자동 재연결(홀로그램 정상 표시) → PC에서 연결 해제 시 즉시 차단
- iPhone HTTPS 인증서: Apple 요구사항(RSA 2048, SHA-256, IP 주소 포함 SAN, serverAuth, 유효기간 825일 이하) 충족, CA 체인 검증
- 확인 질문 E2E: 다시 말함 → "혹시 ○○라고 하셨나요?" → "응" 사전 저장·답변 / "아니" 재요청 / 다른 질문은 묻지 않음
- 추천 교정 API, 모델 내려받기(진행률), **실제 whisper.cpp 모델 전환(small ↔ large-v3-turbo)과 모델별 속도 측정**
- 비서 기능: 한국어 시간 표현 해석(일곱 시, 삼십 분, 오후/저녁, 내일/모레), 타이머 실제 알림(WebSocket), 재시작 후 놓친 알림, 메모, 날짜/시간 즉시 답변(AI 호출 없음)
- PC 프로그램 열기 보안: 허용 목록의 고정 명령만 실행, 명령 주입 거부, iPhone에서는 거부, 확인("응") 전에는 실행 안 함
- Electron 앱 실행: 오른쪽 아래 위젯 표시, 마이크 켜짐/대기, 제어판 표시, 호출 시 중앙 홀로그램 전환 (패키징된 앱으로도 확인)
- Windows EXE 빌드: `ASTRA_JARVIS.exe` 생성, 아이콘(7개 크기)·버전 정보 포함 확인

**Windows/iPhone 실기에서 확인 필요 (이 환경에서는 실행 불가)**
- `ASTRA_JARVIS.exe` 실제 실행, Windows SAPI 한국어 음성, 배경화면 적용/복원, 자동 실행, 바로가기, 방화벽
- `.bat`/PowerShell 스크립트 실행 (코드 검토만 함)
- 실제 사람 목소리 인식 품질, 실제 스피커 에코 상황에서의 말 끊기
- iPhone Safari 실기: QR 카메라 인식, 인증서 설치·신뢰, 홈 화면 추가, Siri 단축어, 실제 마이크 (WebKit 엔진 실기 동작)
→ `TEST_VOICE.bat`, `TEST_DESKTOP.bat`, `TEST_IPHONE.bat`, `TEST_LOGO.bat` 으로 실기 점검하세요.

## 7. 문제 해결
| 증상 | 해결 |
|---|---|
| "Ollama가 실행되고 있지 않습니다" | Ollama 실행 (시작 메뉴) 또는 `INSTALL_WINDOWS.bat` 다시 실행 |
| "음성 인식 엔진 없음" | `REPAIR_JARVIS.bat` |
| 작은 목소리를 못 알아들음 | 제어판 → 마이크 감도 "높음", 또는 "내 목소리 등록" |
| 자비스가 자기 목소리에 반응 | 에코 제거 켜기, 스피커 볼륨 낮추기, 헤드셋 사용 |
| 말을 끝내기 전에 대답함 | 문장 대기 시간 늘리기, "내 목소리 등록"(느린 말하기 자동 반영) |
| iPhone이 연결 안 됨 | `TEST_IPHONE.bat`, 같은 와이파이인지, 네트워크가 "개인"인지 확인 |
| 한국어 음성이 안 나옴 | Windows 설정에서 한국어 음성 팩 설치 (자동으로 브라우저 음성으로 대체됨) |

## 8. 자동 빌드·배포 (GitHub Actions)
- **CI** (`.github/workflows/ci.yml`): 코드를 올릴 때마다
  - Linux: 타입 검사 → 전체 테스트(실제 whisper.cpp 한국어 인식, Chromium E2E) → Electron 실행 시험
  - Windows: 테스트 → PowerShell 스크립트 문법·UTF-8 BOM 검사 → `ASTRA_JARVIS.exe` 빌드 → **실제 실행 시험**(위젯, 마이크 대기, 제어판, 서버, 호출 시 홀로그램)
- **배포** (`.github/workflows/release.yml`): `v15.0.1` 같은 태그를 올리면 Windows에서 빌드·실행 시험 후 GitHub Release에 `ASTRA_JARVIS.exe`, `ASTRA_JARVIS_win_x64.zip`, SHA256 파일을 올립니다.
  ```
  git tag v15.0.1
  git push origin v15.0.1
  ```

## 9. 개발자용
```
npm install          # 라이브러리 설치
npm run assets       # 로고·아이콘·배경화면 생성 (Node, resvg)
npm test             # 단위·통합·E2E 테스트 (whisper/espeak 없으면 일부 건너뜀)
npm start            # 빌드 후 Electron 실행
npm run dist:win     # release\ASTRA_JARVIS.exe
```
실제 음성 테스트: `WHISPER_SERVER_BIN=<whisper-server 경로> WHISPER_MODEL=<ggml 모델> npm test`

구조
```
src/shared/   한국어 처리(korean.ts), 음성 명령, VAD(10초 대기), WAV, 설정, 로고 SVG
src/server/   로컬 서버: SQLite(sql.js), whisper.cpp, Ollama, TTS, HTTPS 인증서, QR 연결, WebSocket
src/main/     Electron: 위젯/홀로그램 창, 트레이, 단축키, 자동 실행, 배경화면, 보안 IPC
src/renderer/ 음성 엔진(AudioWorklet), Three.js 홀로그램, PC 제어판(React), iPhone PWA
scripts/      자산 생성, 빌드, Windows 설치/테스트 PowerShell
tests/        자동 테스트
```
기술: Node.js · TypeScript · Electron · React · Three.js/WebGL · SVG · SQLite(sql.js) · PWA · WebSocket · Web Audio API · AudioWorklet · whisper.cpp · Ollama · Windows SAPI 한국어 TTS
