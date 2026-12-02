// 시작 마법사: 처음 설치한 뒤 차례대로 따라 하는 5단계. 단계마다 큰 글씨 설명 한 줄.
export const SETUP_STEPS = ['mic', 'wake', 'voice', 'ai', 'iphone'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

export const SETUP_TEXT: Record<SetupStep, { title: string; line: string }> = {
  mic: { title: '① 마이크', line: '쓸 마이크를 고르고 평소 목소리로 말해 보세요. 막대가 움직이면 됩니다.' },
  wake: { title: '② "자비스" 불러 보기', line: '"말하기"를 누르고 "자비스"라고 불러 보세요. 세 번 해 봅니다.' },
  voice: { title: '③ 목소리', line: '자비스 목소리를 고르고 들어 보세요.' },
  ai: { title: '④ AI 연결', line: '대화를 맡는 AI(Ollama)가 켜져 있는지 확인합니다.' },
  iphone: { title: '⑤ iPhone 연결', line: 'iPhone에서도 쓰려면 QR코드로 연결하세요. 안 써도 되면 건너뛰세요.' },
};

/** "자비스"를 세 번 불러 몇 번 알아들었는지 → 안내 */
export function wakeTestVerdict(results: boolean[]): { done: boolean; message: string } {
  const ok = results.filter(Boolean).length;
  if (results.length < 3) return { done: false, message: `${results.length}/3번 불렀습니다.` };
  if (ok === 3) return { done: true, message: '세 번 모두 알아들었습니다.' };
  if (ok >= 2) return { done: true, message: `세 번 중 ${ok}번 알아들었습니다. 나중에 "📣 호출어 → 호출어 등록"을 하면 더 잘 알아듣습니다.` };
  return { done: false, message: `세 번 중 ${ok}번만 알아들었습니다. 마이크에 조금 더 가까이에서 또렷하게 불러 보세요. 계속 안 되면 "📣 호출어 → 호출어 등록"을 해 주세요.` };
}
