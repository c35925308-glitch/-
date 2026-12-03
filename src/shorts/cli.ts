// ASTRA DRAMA SHORTS AI – CINEMATIC PRO (명령줄)
// 영상 분석 → 하이라이트 선정 → 후킹 → 이야기 구성 → 내레이션 → 자막 → 장면 전환 → 배경음악·효과음 → 렌더링 → 업로드 자료 → 검사
import { produce, type Args } from './pipeline';

const HELP = `ASTRA DRAMA SHORTS AI – 드라마 쇼츠 자동 제작

사용법:
  node dist/shorts.cjs <원본영상> [옵션]

옵션:
  --out <폴더>             결과 폴더 (기본: deliverables/shorts_<파일이름>)
  --rights <상태>          원본 사용 권한: own(직접 제작) | licensed(사용 허가 받음) | unknown(확인 안 됨, 기본)
  --credit "<원작 표기>"   설명글에 넣을 원작 정보 (예: "작품명 3화 / 방송사")
  --duration <초>          완성 길이 (기본 60)
  --dialogue-srt <파일>    대사 자막(SRT)을 직접 제공 (음성 인식 대신 사용. 인식 결과를 고친 transcript.srt도 가능)
  --exclude <파일>         여러 편 만들기: 앞 편 edit_plan.json 경로 목록(JSON 배열)을 주면 그 구간은 다시 쓰지 않음
  --episode <n/전체>       편 번호 (제목에 "(n편)" 표시)
  --plan <파일>            고친 장면 구성(edit_plan.json: 후킹 구간, 장면 순서·구간·구성)으로 다시 만들기
  --script <파일>          고친 내레이션 대본(narration_script.json)으로 다시 만들기
  --narration-dir <폴더>   직접 녹음한 내레이션 (setup.wav, conflict.wav, rising.wav, climax.wav, ending.wav)
  --bgm <파일>             배경음악 파일 (사용 권한이 확인된 무료 음원만). 없으면 직접 합성한 저음 음악 사용
  --music-dir <폴더>       내 음원 폴더: 이야기 분위기(긴장/슬픔/밝음)에 맞는 곡을 자동 선택 (폴더·파일 이름에 분위기 단어)
  --bgm-license "<내용>"   배경음악 출처와 라이선스 (copyright_check.txt에 기록)
  --font "<글꼴>"          자막 글꼴 (기본: Windows 맑은 고딕, Linux 나눔고딕)
  --whisper <파일>         whisper-cli 실행 파일 경로
  --whisper-model <파일>   whisper 모델(ggml-*.bin) 경로
  --ollama-url <주소>      기본 http://127.0.0.1:11434
  --ollama-model <이름>    기본 exaone3.5:7.8b (없으면 설치된 모델 중 하나)
  --no-ai                  Ollama를 쓰지 않음
  --skip-sync-check        완성 영상 재인식(자막 싱크 검사) 생략
  --threads <n>            whisper 스레드 수
  --grade <색감>           natural(자연, 기본) | warm(따뜻함) | cool(차가움) | film(영화톤)
  --sub-style <자막>       basic(기본) | variety(예능형) | cinema(영화형)
  --watermark <이미지>     채널 로고·워터마크 (PNG 권장)  --watermark-pos tl|tr|bl|br  --watermark-opacity 0.8  --watermark-size 0.16
  --voice-gender <성별>    male(기본) | female (설치된 한국어 음성 중 선택)
  --voice-pitch <높낮이>   deep | low | natural    --voice-speed <배속> 0.85~1.15
  --framing <방식>         세로 화면: auto(기본, 얼굴이 충분히 보이면 얼굴 중심) | face(항상 얼굴 중심) | blur(원본 전체+흐린 배경)
  --face-model <파일>      얼굴 인식 ONNX 모델 (기본 assets/models/face_rfb640.onnx)
`;

function parseArgs(argv: string[]): { input?: string; a: Args } {
  const a: Args = {};
  let input: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x.startsWith('--')) {
      const k = x.slice(2);
      if (['no-ai', 'skip-sync-check', 'help'].includes(k)) a[k] = true;
      else a[k] = argv[++i];
    } else if (!input) input = x;
  }
  return { input, a };
}


export async function main(argv = process.argv.slice(2)) {
  const { input, a } = parseArgs(argv);
  if (!input || a.help) { console.log(HELP); process.exitCode = input ? 0 : 1; return; }
  await produce(input, a);
}

main().catch((e) => { console.error('\n[오류] ' + ((e as Error).message ?? e)); process.exitCode = 1; });
