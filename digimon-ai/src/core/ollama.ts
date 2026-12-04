// Ollama 로컬 AI 연결 (무료, 로컬 실행). 실패하면 규칙 기반 판단만 사용
import type { Decision, ExpStats, GameSnapshot, GroundRecommendation } from '../shared/types';

export async function ollamaAvailable(url: string, timeoutMs = 1500): Promise<{ ok: boolean; models: string[] }> {
  try {
    const r = await fetch(url.replace(/\/$/, '') + '/api/tags', { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return { ok: false, models: [] };
    const j = (await r.json()) as { models?: { name: string }[] };
    return { ok: true, models: (j.models ?? []).map((m) => m.name) };
  } catch { return { ok: false, models: [] }; }
}

export function buildPrompt(s: GameSnapshot, stats: ExpStats | undefined, recs: GroundRecommendation[], targetLevel: number, ruleDecisions: Decision[]): string {
  const state = {
    디지몬레벨: s.digimonLevel, 테이머레벨: s.tamerLevel, 목표레벨: targetLevel,
    HP: s.hp ? Math.round(s.hp.ratio * 100) + '%' : '알 수 없음', DS: s.ds ? Math.round(s.ds.ratio * 100) + '%' : '알 수 없음',
    경험치: s.expPercent, 맵: s.mapName, 대상: s.target, 물약: s.potions,
    시간당경험치퍼센트: stats?.perHourPct, 효율추세: stats?.efficiencyTrend, 예상시간분: stats?.etaMinutes,
    추천사냥터: recs.slice(0, 3).map((r) => ({ 이름: r.ground.name, 몬스터: r.bestMonster?.name, 위험도: r.risk, 예시데이터: r.ground.source === 'SAMPLE' })),
    규칙판단: ruleDecisions.slice(0, 5).map((d) => d.message),
  };
  return [
    '너는 디지몬 마스터즈 레벨업 코치다. 아래 상태를 보고 레벨업 전략을 한국어로 조언하라.',
    '우선순위: 1 계정 안전, 2 디지몬 생존, 3 레벨업, 4 경험치 효율, 5 퀘스트, 6 아이템, 7 물약 절약, 8 인벤토리.',
    '게임 조작 방법(매크로, 메모리 변조, 우회)은 절대 제안하지 말고 사용자가 직접 할 일만 조언하라.',
    '반드시 JSON 한 개만 출력: {"advice": "한두 문장 조언", "priority": 1~8 숫자, "category": "safety|survival|levelup|efficiency|quest|loot|potion|inventory"}',
    '상태: ' + JSON.stringify(state),
  ].join('\n');
}

export function parseOllamaAdvice(text: string): Decision | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as { advice?: string; priority?: number; category?: string };
    if (!j.advice || typeof j.advice !== 'string') return null;
    const cats = ['safety', 'survival', 'levelup', 'efficiency', 'quest', 'loot', 'potion', 'inventory'];
    const category = (cats.includes(j.category ?? '') ? j.category : 'info') as Decision['category'];
    // 로컬 AI 조언은 항상 '추천'으로만 취급 (정지·조작 권한 없음)
    return { at: Date.now(), priority: Math.min(8, Math.max(3, Number(j.priority) || 4)), category, action: 'recommend', message: j.advice.slice(0, 300), by: 'ollama' };
  } catch { return null; }
}

export async function askOllama(url: string, model: string, prompt: string, timeoutMs: number): Promise<Decision | null> {
  const r = await fetch(url.replace(/\/$/, '') + '/api/generate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, prompt, stream: false, format: 'json', options: { temperature: 0.2, num_predict: 200 } }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`Ollama 응답 오류 ${r.status}`);
  const j = (await r.json()) as { response?: string };
  return parseOllamaAdvice(j.response ?? '');
}
