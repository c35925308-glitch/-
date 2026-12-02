// 한국어 음성 명령 해석. 버튼 없이 음성으로 대부분의 기능을 쓸 수 있게 한다.
import { compact, similarity } from './korean';

export type CommandIntent =
  | 'false_wake'
  | 'emergency_stop'
  | 'stop_speaking'
  | 'standby'
  | 'repeat'
  | 'explain_easier'
  | 'hologram_show'
  | 'hologram_hide'
  | 'fullscreen'
  | 'small'
  | 'volume_up'
  | 'volume_down'
  | 'speed_up'
  | 'speed_down'
  | 'mic_off'
  | 'remember_pronunciation';

export interface ParsedCommand {
  intent: CommandIntent;
  /** 발음 기억 명령에서: "A를 B로 기억해" */
  heard?: string;
  intended?: string;
}

const RULES: Array<{ intent: CommandIntent; phrases: string[] }> = [
  // 잘못 깨었을 때: 기록해 두고 다시 대기 (제어판 "호출어"에서 발음을 고칠 수 있음)
  { intent: 'false_wake', phrases: ['방금은 부른 게 아니야', '부른 게 아니야', '부른 거 아니야', '안 불렀어', '너 부른 거 아니야', '호출 아니야', '잘못 불렀어'] },
  { intent: 'emergency_stop', phrases: ['긴급정지', '긴급 정지', '비상정지', '전부 멈춰', '모두 정지'] },
  { intent: 'stop_speaking', phrases: ['그만', '멈춰', '조용히', '그만해', '말 그만', '스톱', '정지'] },
  { intent: 'standby', phrases: ['대기모드', '대기 모드', '대화 종료', '대화 끝', '이제 됐어', '잘 자', '쉬어', '이만 끝', '수고했어'] },
  { intent: 'repeat', phrases: ['다시 말해', '다시 말해줘', '다시 한번', '뭐라고', '못 들었어', '한 번 더'] },
  { intent: 'explain_easier', phrases: ['다시 설명해', '쉽게 설명', '쉽게 말해', '이해가 안 돼', '무슨 말이야'] },
  { intent: 'hologram_show', phrases: ['홀로그램 보여', '홀로그램 켜', '홀로그램 표시', '화면 보여줘'] },
  { intent: 'hologram_hide', phrases: ['홀로그램 숨겨', '홀로그램 꺼', '홀로그램 닫아', '화면 숨겨'] },
  { intent: 'fullscreen', phrases: ['전체 화면', '전체화면', '크게 보여', '화면 크게'] },
  { intent: 'small', phrases: ['작은 화면', '작게', '작게 해', '화면 작게', '위젯 모드'] },
  { intent: 'volume_up', phrases: ['소리 키워', '볼륨 올려', '크게 말해', '소리 크게'] },
  { intent: 'volume_down', phrases: ['소리 줄여', '볼륨 내려', '작게 말해', '소리 작게'] },
  { intent: 'speed_up', phrases: ['빨리 말해', '빠르게 말해', '말 빠르게', '속도 올려'] },
  { intent: 'speed_down', phrases: ['천천히 말해', '느리게 말해', '말 천천히', '속도 내려', '속도 줄여'] },
  { intent: 'mic_off', phrases: ['마이크 꺼', '마이크 끄기', '듣지 마'] },
];

/**
 * 짧은 발화만 명령으로 해석한다(긴 질문 속 단어를 명령으로 오해하지 않도록).
 */
export function parseCommand(text: string): ParsedCommand | null {
  const raw = text.trim();
  const t = compact(raw);
  if (!t) return null;

  // "자빗스를 자비스로 기억해" / "A는 B라는 뜻이야"
  // 발음 교정만 해당: "A를 B로 기억해", "A는 B라는 뜻이야" (개인 기억 "내 이름은 B라고 기억해"와 구분)
  const m =
    raw.match(/^["']?(.+?)["']?\s*(?:을|를)\s*["']?(.+?)["']?\s*(?:으로|로|라고|이라고)\s*(?:기억해|기억해줘|알아들어|알아줘|저장해)/) ??
    raw.match(/^["']?(.+?)["']?\s*(?:은|는)\s*["']?(.+?)["']?\s*라는\s*뜻(?:이야|야|이에요|입니다)/);
  if (m && m[1] && m[2] && m[1] !== m[2]) {
    return { intent: 'remember_pronunciation', heard: m[1].trim(), intended: m[2].trim() };
  }

  if (t.length > 16) return null;
  const tn = normalizeCommand(raw);
  let best: { intent: CommandIntent; s: number } | null = null;
  for (const rule of RULES) {
    for (const p of rule.phrases) {
      const cp = normalizeCommand(p);
      let s = 0;
      if (tn === cp) s = 1;
      // 긴 문장 속에 명령어가 들어 있는 경우("양자역학을 쉽게 설명해줘")는 새 질문이므로 명령으로 보지 않는다
      else if (tn.includes(cp) && cp.length >= 2 && tn.length - cp.length <= 3) s = 0.9 + cp.length / 100;
      else s = similarity(tn, cp);
      if (!best || s > best.s) best = { intent: rule.intent, s };
    }
  }
  if (best && best.s >= 0.82) return { intent: best.intent };
  return null;
}

const FILLERS = ['좀', '조금', '더', '한번', '제발', '빨리'];

/** 명령 비교용 정규화: "좀", "조금" 같은 군더더기와 "줘/주세요/요" 어미 제거 */
function normalizeCommand(text: string): string {
  const all = text.trim().split(/\s+/);
  const words = all.length > 1 ? all.filter((w) => !FILLERS.includes(w)) : all;
  return compact(words.join(' ')).replace(/(해주세요|주세요|해줘|줘|요)$/, (m) => (m === '해주세요' || m === '해줘' ? '해' : ''));
}
