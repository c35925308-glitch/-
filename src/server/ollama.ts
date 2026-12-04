// Ollama 무료 로컬 AI 대화 엔진 연결
import type { AiSettings } from '../shared/settings';
import { cleanForSpeech } from '../shared/speech-text';

export interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }

export async function ollamaStatus(ai: AiSettings): Promise<{ ok: boolean; models: string[]; model: string | null; detail: string }> {
  try {
    const r = await fetch(ai.ollamaUrl + '/api/tags', { signal: AbortSignal.timeout(2500) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = (await r.json()) as { models?: Array<{ name: string }> };
    const models = (j.models ?? []).map((m) => m.name);
    const model = resolveModel(ai.model, models);
    if (!model) return { ok: false, models, model: null, detail: `Ollama는 실행 중이지만 모델이 없습니다. 명령 프롬프트에서 "ollama pull ${ai.model}"을 실행하세요.` };
    return { ok: true, models, model, detail: model === ai.model || model.startsWith(ai.model) ? `AI 모델 ${model} 준비됨` : `설정한 모델(${ai.model})이 없어 ${model}을 사용합니다` };
  } catch {
    return { ok: false, models: [], model: null, detail: 'Ollama가 실행되고 있지 않습니다. Ollama를 설치하고 실행하세요 (https://ollama.com, 무료).' };
  }
}

export function resolveModel(wanted: string, available: string[]): string | null {
  if (!available.length) return null;
  if (available.includes(wanted)) return wanted;
  const pref = available.find((m) => m === wanted + ':latest' || m.startsWith(wanted.split(':')[0] + ':'));
  if (pref) return pref;
  // 임베딩 전용 모델은 제외
  return available.find((m) => !/embed|bge|minilm/i.test(m)) ?? null;
}

/**
 * 스트리밍 대화. 문장이 완성될 때마다 onSentence를 호출하여 음성 합성을 바로 시작할 수 있게 한다.
 * 문장은 말하기 좋게 정리(이모지·마크다운 제거)하고, ai.maxSentences 문장을 넘으면 생성을 멈춘다
 * (음성으로 듣기 좋은 길이 + 남은 문장을 만드느라 CPU를 쓰지 않음). 돌려주는 답변도 정리된 문장들.
 */
export async function chatStream(
  ai: AiSettings,
  model: string,
  messages: ChatMessage[],
  onSentence: (s: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  const max = Math.max(1, ai.maxSentences ?? 3);
  const said: string[] = [];
  const stop = new AbortController();
  const emit = (raw: string) => {
    if (said.length >= max) return;
    const s = cleanForSpeech(raw);
    if (!s) return;
    said.push(s);
    onSentence(s);
    if (said.length >= max) stop.abort();
  };
  const r = await fetch(ai.ollamaUrl + '/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages, stream: true, keep_alive: '30m', options: { temperature: ai.temperature, num_predict: 400 } }),
    signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal,
  });
  if (!r.ok || !r.body) throw new Error(`AI 응답 실패 (HTTP ${r.status}) ${await r.text().catch(() => '')}`.trim());
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let full = '';
  let pending = '';
  const flushSentences = (final: boolean) => {
    // 문장 끝(. ! ? 줄바꿈)마다 내보낸다. 숫자 소수점(3.14)은 문장 끝이 아님
    // 스트리밍 중에는 마침표 뒤에 실제로 공백이 와야 문장 끝 (조각이 "1."에서 끊기면 "1.5리터"가 "1." / "5리터"로 나뉘던 문제)
    const re = final ? /([\s\S]*?(?:[.!?。](?=\s|$)|\n))/ : /([\s\S]*?(?:[.!?。](?=\s)|\n))/;
    let m: RegExpMatchArray | null;
    while ((m = pending.match(re)) && m[1]) {
      const s = m[1].trim();
      pending = pending.slice(m[1].length);
      if (s) emit(s);
    }
    if (final && pending.trim()) { emit(pending.trim()); pending = ''; }
  };
  for (;;) {
    let value: Uint8Array | undefined, done = false;
    try { ({ value, done } = await reader.read()); } catch (err) {
      if (stop.signal.aborted && !signal?.aborted) break; // 정한 문장 수만큼 말했으므로 멈춘 것
      throw err;
    }
    if (done || stop.signal.aborted) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const j = JSON.parse(line) as { message?: { content?: string }; error?: string; done?: boolean };
      if (j.error) throw new Error('AI 오류: ' + j.error);
      const piece = j.message?.content ?? '';
      // 일부 모델의 생각(think) 태그 제거
      full += piece;
      pending += piece;
      if (/<think>/.test(pending) && !/<\/think>/.test(pending)) continue;
      pending = pending.replace(/<think>[\s\S]*?<\/think>/g, '');
      flushSentences(false);
    }
  }
  if (!stop.signal.aborted) {
    pending = pending.replace(/<think>[\s\S]*?<\/think>/g, '');
    flushSentences(true);
  } else { try { await reader.cancel(); } catch { /* */ } }
  void full;
  return said.join(' ');
}
