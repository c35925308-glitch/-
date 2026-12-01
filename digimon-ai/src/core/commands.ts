// 음성/텍스트 명령 해석 (게임 관리용 명령만)
export type CommandId =
  | 'level' | 'exp' | 'ground' | 'potion' | 'quest' | 'start' | 'pause' | 'resume' | 'exit' | 'emergency' | 'stats' | 'daily';

interface Rule { id: CommandId; patterns: RegExp[] }

const RULES: Rule[] = [
  { id: 'emergency', patterns: [/긴급\s*정지/, /비상\s*정지/, /당장\s*멈춰/] },
  { id: 'exit', patterns: [/전체\s*종료/, /프로그램\s*종료/, /다\s*꺼/, /모두\s*종료/] },
  { id: 'pause', patterns: [/일시\s*정지/, /잠깐\s*멈춰/, /멈춰/, /정지/] },
  { id: 'resume', patterns: [/다시\s*시작/, /재개/, /계속\s*해/] },
  { id: 'start', patterns: [/레벨\s*업\s*분석\s*시작/, /분석\s*시작/, /전체\s*시작/, /시작해/] },
  { id: 'level', patterns: [/현재\s*레벨/, /레벨\s*(?:알려|몇|확인)/, /몇\s*레벨/] },
  { id: 'exp', patterns: [/경험치\s*(?:확인|알려|얼마)/, /경험치/] },
  { id: 'ground', patterns: [/사냥터\s*(?:추천|어디)/, /어디서\s*사냥/, /사냥터/] },
  { id: 'potion', patterns: [/물약/, /포션/] },
  { id: 'daily', patterns: [/일일\s*퀘스트/, /일퀘/] },
  { id: 'quest', patterns: [/퀘스트/] },
  { id: 'stats', patterns: [/통계/, /보고서/] },
];

/** 음성 인식 결과는 띄어쓰기·문장부호가 불규칙하므로 정규화 후 매칭 */
export function parseCommand(text: string): CommandId | null {
  const t = text.replace(/[.,!?~"'“”]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  for (const r of RULES) if (r.patterns.some((p) => p.test(t))) return r.id;
  return null;
}

export const COMMAND_HELP: { say: string; id: CommandId }[] = [
  { say: '현재 레벨 알려줘', id: 'level' },
  { say: '경험치 확인해줘', id: 'exp' },
  { say: '사냥터 추천해줘', id: 'ground' },
  { say: '물약 확인해줘', id: 'potion' },
  { say: '퀘스트 확인해줘', id: 'quest' },
  { say: '레벨업 분석 시작', id: 'start' },
  { say: '일시정지', id: 'pause' },
  { say: '전체 종료', id: 'exit' },
];
