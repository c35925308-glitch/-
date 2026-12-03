// 실기 점검 도우미: 남은 실기 점검(프롬프트 1·5·15·19·20)을 한 목록으로. PC·iPhone 화면이 함께 쓴다.
// 결과는 PC 데이터 폴더에만 저장하고 외부로 보내지 않는다. 음성은 저장하지 않는다 (소리 크기 같은 숫자만).

export type CheckStatus = 'pass' | 'partial' | 'fail' | 'skip';
export type CheckDevice = 'pc' | 'iphone';
/** 버튼 하나로 자동 측정할 수 있는 항목 */
export type AutoKind = 'mic' | 'stt' | 'ai' | 'voices' | 'firewall' | 'iphone' | 'uptime';

export interface CheckItem {
  id: string;
  group: string;
  device: CheckDevice;
  title: string;
  /** 무엇을 하는지 (차례대로) */
  how: string[];
  /** 무엇이 보이면/들리면 통과인지 */
  pass: string;
  auto?: AutoKind;
}

export interface CheckResult { status: CheckStatus; note: string; measured?: string; at: number; by: string }

export const STATUS_LABEL: Record<CheckStatus, string> = { pass: '✅ 됨', partial: '⚠ 일부', fail: '❌ 안 됨', skip: '— 건너뜀' };

export const CHECK_ITEMS: CheckItem[] = [
  // ----- 설치와 시작 (프롬프트 1, 5) -----
  { id: 'install', group: '설치와 시작', device: 'pc', title: '설치 스크립트가 오류 없이 끝남', how: ['INSTALL_WINDOWS.bat(또는 오프라인 꾸러미의 설치)을 실행합니다.', '나온 오류 메시지를 메모에 적습니다.'], pass: '마지막에 "설치 완료"가 나오고 빨간 오류가 없습니다.' },
  { id: 'stt-engine', group: '설치와 시작', device: 'pc', title: '음성 인식 엔진(whisper)이 켜지고 빠르게 답함', how: ['아래 "자동 측정"을 누릅니다.'], pass: '응답 시간이 5초 안입니다.', auto: 'stt' },
  { id: 'ai-engine', group: '설치와 시작', device: 'pc', title: 'AI(Ollama) 연결', how: ['Ollama를 켠 상태에서 "자동 측정"을 누릅니다.'], pass: 'AI 모델 이름이 보이고 연결됨으로 나옵니다.', auto: 'ai' },
  { id: 'autostart', group: '설치와 시작', device: 'pc', title: '로그인하면 자동으로 켜지고 오른쪽 아래 작은 로고', how: ['제어판에서 자동 실행을 켭니다 (승인 필요).', 'Windows에서 로그아웃했다 다시 로그인합니다.'], pass: '오른쪽 아래에 자비스 로고가 나타납니다.' },
  { id: 'firewall', group: '설치와 시작', device: 'pc', title: '방화벽: 개인 네트워크에서만 허용', how: ['"자동 측정"을 누릅니다.'], pass: 'ASTRA_JARVIS 규칙이 있고 "개인(Private)" 프로필입니다. 공용 네트워크는 허용하지 않습니다.', auto: 'firewall' },
  { id: 'setup-wizard', group: '설치와 시작', device: 'pc', title: '시작 마법사를 처음부터 끝까지', how: ['설치 후 처음 켜면 시작 마법사가 열립니다 (제어판 위쪽 "🧭 시작 마법사"로도 열 수 있음).', '① 마이크부터 ⑤ iPhone까지 따라 하며 시계로 걸린 시간을 잽니다.'], pass: '도움 없이 끝까지 갈 수 있습니다. 걸린 시간(분)과 막힌 단계·이유를 메모에 적습니다.' },

  // ----- 음성 대화 (프롬프트 1, 5) -----
  { id: 'mic-level', group: '음성 대화', device: 'pc', title: '마이크 소리 크기', how: ['마이크를 켜고 "자동 측정"을 누른 뒤 3초 동안 평소 목소리로 말합니다.'], pass: '최대 크기가 10% 이상입니다. (녹음은 저장하지 않고 숫자만 기록)', auto: 'mic' },
  { id: 'wake', group: '음성 대화', device: 'pc', title: '"자비스" 호출 → 중앙 홀로그램 → 인사', how: ['2m 떨어져 "자비스"라고 부릅니다. 5번 해 봅니다.'], pass: '5번 중 4번 이상 홀로그램이 나타나고 인사합니다. 몇 번 됐는지 메모하세요.' },
  { id: 'pause', group: '음성 대화', device: 'pc', title: '문장 중간 5초 멈춤 / 10초 멈춤', how: ['"내일 일정을…" 하고 5초 쉰 뒤 "알려줘"라고 이어 말합니다.', '다음에는 말하다 10초 동안 가만히 있습니다.'], pass: '5초는 끊기지 않고 한 문장으로, 10초면 그때까지 말한 것을 처리합니다.' },
  { id: 'barge', group: '음성 대화', device: 'pc', title: '말하는 중 끼어들기 (이어폰 10번, 스피커 10번)', how: ['이어폰을 끼고 긴 답을 요청한 뒤, 말하는 중에 "자비스, 그만"을 10번 해 봅니다 (기본 설정 "이어폰일 때만").', '스피커로 바꾸고 음성 설정 "말하는 중 끼어들기"를 "항상"으로 한 뒤 10번 해 봅니다.', '스피커로 긴 답을 끝까지 듣고, 혼자 멈추거나 다시 깨는지 봅니다.'], pass: '이어폰·스피커 각각 멈춘 횟수/10과 잘못 멈춘 횟수를 메모에 적습니다. 잘못 멈춘 말은 "📣 호출어" 기록에 "말하는 중 멈춤"으로 남습니다.' },
  { id: 'reminder', group: '음성 대화', device: 'pc', title: '알림과 프로그램 열기', how: ['"1분 뒤에 알려줘"라고 말합니다. 울리면 호출어 없이 "5분 뒤에 다시"라고 말해 봅니다.', '"매일 아침 7시에 깨워줘" → "내일 알람 뭐야?"', '"메모장 열어줘" → 확인 질문에 "응".'], pass: '1분 뒤 소리와 Windows 알림, "5분 뒤에 다시 알려 드리겠습니다", 내일 알람에 "기상(매일)", 메모장은 "응" 뒤에만 열립니다.' },
  { id: 'weather', group: '음성 대화', device: 'pc', title: '날씨 (켰을 때만)', how: ['먼저 꺼진 채로 "오늘 날씨 어때?"라고 묻습니다.', '제어판 "🌤 날씨"에서 지역을 고르고 "날씨 켜기" → 안내를 읽고 "동의하고 켜기".', '다시 "오늘 날씨 어때?", "내일 비 와?"라고 묻습니다.'], pass: '꺼져 있을 때는 "날씨 기능이 꺼져 있습니다", 켠 뒤에는 실제 날씨(기상청·날씨 앱과 비슷한 기온)로 답합니다.' },
  { id: 'estop', group: '음성 대화', device: 'pc', title: '긴급 정지와 볼륨', how: ['말하는 중에 Ctrl+Alt+Q를 누릅니다.', '"소리 줄여"라고 말합니다.'], pass: '마이크와 소리가 즉시 멈추고, "소리 줄여"는 자비스 소리만 줄입니다 (Windows 전체 볼륨은 그대로).' },
  { id: 'wallpaper', group: '음성 대화', device: 'pc', title: '배경화면 적용과 복원', how: ['제어판에서 배경화면 적용 (승인 필요) → 복원을 누릅니다.'], pass: '원래 배경화면으로 정확히 돌아옵니다.' },

  // ----- 목소리 (프롬프트 7, 15) -----
  { id: 'voices', group: '목소리', device: 'pc', title: 'Windows 한국어 음성 목록', how: ['"자동 측정"을 누릅니다.'], pass: '한국어 음성이 1개 이상 있습니다. 남성 음성 유무를 메모하세요.', auto: 'voices' },
  { id: 'voice-pick', group: '목소리', device: 'pc', title: '방식 비교 듣기로 기본 목소리 고르기', how: ['제어판 → 방식 비교 듣기에서 "원래 / 굵게 / 또렷하게"를 들어 봅니다.', '음색 "남성 중저음 / 조금 낮게"도 바꿔 들어 봅니다.'], pass: '고른 방식·음색과 잡음·끊김이 들린 문장을 메모에 적습니다. (docs/VOICE_CHECK_WINDOWS_KR.md)' },
  { id: 'voice-speed', group: '목소리', device: 'pc', title: '답변 시작 속도', how: ['"오늘 기분 어때?"처럼 짧게 묻습니다.'], pass: '말을 마치고 3초 안에 답을 말하기 시작합니다.' },

  // ----- 오래 켜 두기 (프롬프트 19) -----
  { id: 'day', group: '오래 켜 두기', device: 'pc', title: '하루 종일 켜 두기', how: ['아침에 켜 두고 평소처럼 몇 번 씁니다.', '저녁에 "자동 측정"을 누릅니다.'], pass: '켜진 시간 8시간 이상, 메모리 300MB 미만, 갑자기 멈춤 0~1번이고 호출이 잘 됩니다.', auto: 'uptime' },
  { id: 'sleep', group: '오래 켜 두기', device: 'pc', title: '절전에서 돌아온 뒤', how: ['PC를 절전 모드로 했다가 깨웁니다.', '10초 뒤 "자비스"라고 부릅니다.'], pass: '따로 아무것도 하지 않아도 호출이 됩니다.' },
  { id: 'lock', group: '오래 켜 두기', device: 'pc', title: '화면 잠금을 푼 뒤', how: ['Win+L로 잠갔다가 풉니다.', '"자비스"라고 부릅니다.'], pass: '바로 호출이 됩니다.' },

  // ----- iPhone 연결 (프롬프트 5, 20) -----
  { id: 'ip-cert', group: 'iPhone 연결', device: 'iphone', title: '인증서 설치와 QR 등록', how: ['IPHONE_SETUP_KR.md 1장대로 인증서를 설치·신뢰하고 QR로 등록합니다.'], pass: '경고 없이 자비스 화면이 열리고 "탭하여 자비스 시작"이 보입니다.' },
  { id: 'ip-connected', group: 'iPhone 연결', device: 'pc', title: 'PC에서 iPhone 연결 확인', how: ['iPhone에서 자비스를 연 채로 PC에서 "자동 측정"을 누릅니다.'], pass: '연결된 iPhone 이름이 보입니다.', auto: 'iphone' },
  { id: 'ip-home', group: 'iPhone 연결', device: 'iphone', title: '홈 화면 앱: 아이콘과 시작 화면', how: ['Safari 공유 → 홈 화면에 추가 → 아이콘으로 엽니다.', '가로로도 열어 봅니다.'], pass: '아이콘이 잘리지 않고, 흰 화면 대신 어두운 자비스 시작 화면이 나옵니다.' },
  { id: 'ip-talk', group: 'iPhone 연결', device: 'iphone', title: 'iPhone으로 대화', how: ['"탭하여 자비스 시작" → "자비스, 오늘 날짜 알려줘".'], pass: '답을 소리로 듣고, PC 대화 기록에도 나옵니다.' },
  { id: 'ip-shortcut', group: 'iPhone 연결', device: 'iphone', title: '단축어 "자비스"와 "자비스에게 물어보기"', how: ['"📲 단축어로 부르기" 안내대로 두 단축어를 만듭니다.', 'Siri로 각각 불러 봅니다.'], pass: '질문은 칸에 채워지기만 하고 "보내기"를 눌러야 전송됩니다.' },
  { id: 'ip-reasons', group: 'iPhone 연결', device: 'iphone', title: '끊긴 이유 안내', how: ['PC 자비스를 끕니다 → 화면 확인.', 'PC를 절전 → 화면 확인.', '비행기 모드 → 화면 확인.'], pass: '각각 "자비스가 꺼져 있습니다 / PC에 닿지 않습니다 / Wi-Fi에 연결되어 있지 않습니다"가 나오고, 되돌리면 자동으로 다시 연결됩니다.' },
  { id: 'ip-lock', group: 'iPhone 연결', device: 'iphone', title: 'iPhone 화면 잠금 후', how: ['자비스를 켠 채 iPhone을 30초 잠갔다가 풉니다.'], pass: '다시 연결되고 마이크가 켜집니다 (또는 "탭하여 다시 듣기"가 나옵니다).' },
  { id: 'ip-revoke', group: 'iPhone 연결', device: 'iphone', title: 'PC에서 연결 해제', how: ['PC 제어판에서 이 iPhone을 연결 해제합니다.'], pass: 'iPhone에 "등록이 해제되었습니다"가 큰 글씨로 나옵니다. (이 항목은 마지막에 하세요)' },
];

export const CHECK_GROUPS = [...new Set(CHECK_ITEMS.map((i) => i.group))];

/** 점검 결과 정리: 알 수 없는 항목·상태는 버리고 메모·측정값 길이를 제한 */
export function sanitizeResult(id: string, r: any, by: string): CheckResult | null {
  if (!CHECK_ITEMS.some((i) => i.id === id)) return null;
  if (!r || !['pass', 'partial', 'fail', 'skip'].includes(r.status)) return null;
  const clip = (s: unknown, n: number) => String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, n);
  return { status: r.status, note: clip(r.note, 500), measured: r.measured ? clip(r.measured, 300) : undefined, at: Date.now(), by: clip(by, 40) };
}

/** 보고서에 넣기 전에 IP 주소·Tailscale 주소·사용자 폴더 이름을 가림 */
export function redact(s: string): string {
  return s
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, 'x.x.x.x')
    .replace(/\b[\w-]+(?:\.[\w-]+)*\.ts\.net\b/gi, '*.ts.net')
    .replace(/([A-Za-z]:\\Users\\)[^\\\s]+/g, '$1***')
    .replace(/(\/(?:home|Users)\/)[^/\s]+/g, '$1***');
}

const cell = (s: string) => redact(s).replace(/\|/g, '/').replace(/\s*\n\s*/g, ' ');

/** 결과 → 마크다운 표 (PC 데이터 폴더에 저장, 개인 정보는 가림) */
export function checkReport(results: Record<string, CheckResult>, info: { version: string; date: Date; device?: string }): string {
  const done = CHECK_ITEMS.filter((i) => results[i.id]);
  const count = (s: CheckStatus) => done.filter((i) => results[i.id].status === s).length;
  const d = info.date;
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const lines = [
    `# 자비스 실기 점검 결과 (${day})`,
    '',
    `- 버전: ${info.version}${info.device ? ` · ${cell(info.device)}` : ''}`,
    `- 점검: ${done.length}/${CHECK_ITEMS.length} · 됨 ${count('pass')} · 일부 ${count('partial')} · 안 됨 ${count('fail')} · 건너뜀 ${count('skip')}`,
    '- IP 주소와 사용자 폴더 이름은 가렸습니다. 음성 녹음은 저장하지 않았습니다.',
  ];
  for (const g of CHECK_GROUPS) {
    lines.push('', `## ${g}`, '', '| 항목 | 기기 | 결과 | 측정 | 메모 |', '|---|---|---|---|---|');
    for (const i of CHECK_ITEMS.filter((x) => x.group === g)) {
      const r = results[i.id];
      lines.push(`| ${i.title} | ${i.device === 'pc' ? 'PC' : 'iPhone'} | ${r ? STATUS_LABEL[r.status] : '아직'} | ${r?.measured ? cell(r.measured) : ''} | ${r?.note ? cell(r.note) : ''} |`);
    }
  }
  const fails = CHECK_ITEMS.filter((i) => results[i.id]?.status === 'fail' || results[i.id]?.status === 'partial');
  if (fails.length) {
    lines.push('', '## 고쳐야 할 것', '');
    for (const i of fails) lines.push(`- **${i.title}** (${STATUS_LABEL[results[i.id].status]}): ${results[i.id].note ? cell(results[i.id].note) : '메모 없음'}`);
  }
  return lines.join('\n') + '\n';
}

export function reportFileName(d: Date): string {
  return `JARVIS_CHECK_${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.md`;
}

/** 방화벽 규칙(PowerShell ConvertTo-Json 결과) → 측정값과 추천 결과. 공용 네트워크 허용은 권장하지 않음 */
export function firewallVerdict(json: string): { measured: string; suggest: CheckStatus } {
  let rules: Array<{ n: string; p: string; a: string; e: string }> = [];
  try { const v = JSON.parse(json || '[]'); rules = (Array.isArray(v) ? v : [v]).filter((r) => r && typeof r === 'object'); } catch { return { measured: '방화벽 규칙을 읽지 못했습니다', suggest: 'skip' }; }
  const allow = rules.filter((r) => String(r.a) === 'Allow' && String(r.e) === 'True');
  if (!rules.length) return { measured: '자비스 방화벽 규칙 없음 (첫 실행 때 "개인 네트워크"만 허용하세요)', suggest: 'fail' };
  const text = rules.map((r) => `${r.n} / ${r.p} / ${r.a} / 사용=${r.e}`).join(' ; ').slice(0, 280);
  const isPublic = (p: string) => /Public|Any/i.test(p);
  if (allow.some((r) => isPublic(String(r.p)))) return { measured: text + ' → 공용 네트워크 허용은 권장하지 않습니다', suggest: 'partial' };
  if (allow.some((r) => /Private/i.test(String(r.p)))) return { measured: text, suggest: 'pass' };
  return { measured: text + ' → 개인 네트워크 허용 규칙이 없습니다', suggest: 'fail' };
}
