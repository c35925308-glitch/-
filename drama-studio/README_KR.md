# ASTRA DRAMA STUDIO 8.0 – FULL AUTOMATION ULTIMATE

드라마 원본 영상 하나를 넣고 **🚀 전체 자동 제작** 버튼을 한 번 누르면
유튜브 쇼츠(9:16)와 일반 영상(16:9), 자막·내레이션·제목·썸네일·업로드 문안·CapCut 편집 파일까지 한 번에 만드는 Windows 데스크톱 프로그램입니다.

- Windows 10/11 · Node.js · TypeScript · React · Electron · SQLite(sql.js) · FFmpeg/FFprobe · whisper.cpp · OpenCV.js · Ollama(선택)
- **Python 사용 안 함 · 유료 API 사용/자동 결제 없음 · 음성 비서 기능 없음** · 화면은 모두 한국어
- 기존 프로젝트(루트의 `src/shorts`, `MAKE_DRAMA_SHORTS.bat`)는 그대로 두었고, 이 폴더는 그 엔진을 복사해 확장한 새 프로그램입니다.

---

## 1. 설치와 실행 (Windows)

1. `INSTALL_WINDOWS.bat` 더블클릭 → 라이브러리 설치, 빌드, **바탕화면 바로가기 "ASTRA DRAMA STUDIO 8.0"** 생성
2. 바로가기(또는 `START_DRAMA_STUDIO.bat`)로 실행
3. 처음 한 번 **⚙ 설정·도구** 화면에서 FFmpeg / whisper.cpp / 음성 인식 모델(ggml-small, 약 470MB)을 **[무료 자동 설치]**
4. 설치 파일(EXE)이 필요하면 `BUILD_WINDOWS.bat` → `release\ASTRA_DRAMA_STUDIO_Setup_8.0.0.exe` (설치 시 바탕화면 바로가기 자동 생성)

선택: [Ollama](https://ollama.com) 설치 후 `ollama pull exaone3.5:7.8b` (해설·제목·번역을 AI로), `ollama pull llava` (표정 분석)

## 2. 가장 쉬운 사용법

1. **📂 영상 가져오기** → 내가 권리를 가진(또는 사용 허가를 받은) 드라마 영상 선택
2. **🚀 전체 자동 제작** 클릭
3. 끝나면 완성 영상이 화면에서 바로 재생되고, 아래에 FFprobe 검사 결과와 파일 목록이 나옵니다.

## 3. 버튼

| 버튼 | 하는 일 |
|---|---|
| 🔎 인기 드라마 발굴 | YouTube Data API(무료 할당량)로 한국·해외·최신·명작·공식 클립 검색, 실제 조회수·댓글 반응·증가 속도·쇼츠 적합도, 하루 최대 20개, 중복 제외 |
| 📂 영상 가져오기 | 내 PC의 영상 파일 (여러 개 가능). 주소 가져오기는 공식 다운로드가 허용된 파일 주소만 (유튜브·넷플릭스 등은 차단) |
| 🧠 영상 분석 | 장면 전환, 소리 크기, 대사 인식(언어 자동 감지), 목소리로 화자 구분, 얼굴 위치, 감정 곡선, 지루한 구간, 하이라이트, 후킹 후보 5개, 장르 추천 |
| ✍️ 후킹 제목 5개 생성 | 스릴러형·궁금증형·반전형·사이다형·감동형 (실제 대사 인용) |
| ⏱ 30/60/90초 자동 제작 | 해당 길이로 제작 (15·20·40·45·50초·직접 입력은 오른쪽 [길이·화면] 탭) |
| 🎙 내레이션 선택 | 남성 중저음(기본)·여성·스릴러·감동·예고편·재미있는 해설, 속도·볼륨, 미리 듣기, 끄기 |
| 💬 투명 말풍선 자막 | 말하는 인물 얼굴 옆 반투명 말풍선, 인물 이동 시 따라감, 얼굴 안 가림 |
| 📱 쇼츠 / 🖥 일반 영상 자동 제작 | 9:16만 / 16:9만 |
| 🚀 전체 자동 제작 | 9:16 + 16:9 (+ 선택한 1:1) 동시 제작과 전체 결과 파일 |
| ▶ 영상 미리보기 | 완성 영상 재생 (원본 탭에서는 제목 실시간 미리보기·두 번 눌러 수정) |
| 🎬 CapCut 가져오기 | CapCut 실행 + 가져오기 파일 폴더 열기 |
| ⬇ MP4 다운로드 / 🗜 전체 파일 ZIP 저장 | 원하는 위치에 저장 |
| ⏸ 제작 일시정지 / ⏹ 제작 취소 / 🔁 실패 작업 다시 시작 | 대기열 제어 (취소 시 실행 중인 FFmpeg도 즉시 종료) |

## 4. 결과 파일 (프로젝트 폴더 `output\`)

`shorts_9x16.mp4` · `youtube_16x9.mp4` · (`sns_1x1.mp4`) · `narration.wav` · `subtitles.srt` · `subtitles.ass` · `timeline.json` ·
`thumbnail_01.png`~`03.png` · `youtube_titles.txt` · `youtube_description.txt` · `hashtags.txt` · `search_tags.txt` · `pinned_comment.txt` · `thumbnail_texts.txt` ·
`capcut_edit_guide.txt` · `cuts\` (컷별 원본 영상) · `sources.json` · `qa_report.txt` · `analysis_report.txt` · `transcript.srt` · `final_package.zip`

영상 규격: MP4 H.264 + AAC 48kHz, 30fps(또는 원본 유지), 1080×1920 / 1920×1080, 소리 −14 LUFS

## 5. 실제로 시험한 결과 (이 저장소에서 직접 실행)

자체 제작 시험 영상(139.8초, 등장인물 3명, `npm run sample`)으로 실제 렌더링 후 FFprobe 검사:

| 길이 | 결과 길이 | 해상도 | 코덱 | 소리 | 자막-음성 싱크 | 제작 시간 |
|---|---|---|---|---|---|---|
| 30초 | 30.03초 | 1080×1920 / 1920×1080 | H.264/AAC | −14.2 LUFS | 최대 36ms | 약 2분 45초 |
| 60초 | 60.03초 | 1080×1920 / 1920×1080 | H.264/AAC | −14.2 LUFS | 최대 40ms | 약 5분 35초 |

(Linux 컨테이너, whisper ggml-small 기준. 분석 결과는 저장되어 두 번째 제작부터는 분석을 다시 하지 않습니다.)

다시 시험하기: `npm run render-test -- samples/sample_drama.mp4 --durations 30,60 --whisper <whisper-cli> --whisper-model <모델>`

## 6. 명령줄 (선택)

```
node dist/cli.cjs "D:\드라마\3화.mp4" --duration 60 --ratios 9x16,16x9 --genre auto --voice male_deep --rights licensed --credit "작품명 3화 / 방송사"
```
옵션: `--narration-dir 폴더` (직접 녹음한 내레이션), `--crop face` (얼굴 중심 꽉 찬 화면), `--music none|original_only|file`, `--no-bubble`, `--no-title`, `--no-slowmo`, `--keep-fps`, `--dialogue-srt 자막.srt`, `--analyze-only`

## 7. 원칙과 정직한 한계

- **지어내지 않음**: 자막·제목·인용은 실제 인식된 대사만 씁니다. 분석하지 못한 항목은 "분석 안 함/확인 불가"로 표시합니다. 조회수가 비공개면 "비공개"로 표시하고 숫자를 만들지 않습니다. 작품명·회차를 모르면 "확인 불가".
- **권리**: 유튜브 영상은 내려받지 않습니다. 권리 상태는 직접 지정하며 `sources.json`에 기록됩니다. 저작권 확인은 자동으로 할 수 없습니다.
- **음악**: 기본 배경음·효과음은 프로그램이 직접 합성(저작권 없음). 내 음원은 사용 허가 정보를 적어야만 사용합니다.
- **업로드**: YouTube Data API + OAuth, 사용자가 버튼을 누를 때만, 기본 **비공개**.
- **화자 구분**은 목소리 특징(높이·음색)으로 추정한 값입니다. 목소리가 비슷하거나 음질이 나쁘면 인물 수가 실제와 다를 수 있습니다 (시험 영상: 실제 3명 → 6명으로 추정).
- **표정 분석**은 Ollama 비전 모델(llava 등)이 있을 때만 합니다. 없으면 하지 않고 그렇게 표시합니다 (감정 곡선은 소리·대사·컷으로 계산).
- **얼굴 위치**는 OpenCV Haar 검출이라 옆얼굴·어두운 화면에서는 놓칠 수 있고, 그때 말풍선은 기본 자막 위치로 갑니다.
- **CapCut 프로젝트 파일**(draft_content.json)은 형식이 비공개이고 버전마다 바뀌어 호환성을 확인할 수 없으므로 **만들지 않습니다**. 대신 컷별 영상·내레이션 WAV·SRT/ASS·timeline.json·편집 안내서로 가져오기 패키지를 만듭니다.
- **내레이션 음성**: Windows 기본 한국어 음성(SAPI)을 피치 조절해 씁니다. 더 자연스러운 목소리는 직접 녹음한 setup/conflict/rising/climax/ending.wav를 `--narration-dir 폴더`로 쓸 수 있습니다 (명령줄).
- Ollama가 없으면 제목·해설은 원본 대사를 인용한 기본 문장입니다.
