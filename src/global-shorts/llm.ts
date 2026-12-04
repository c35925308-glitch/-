// Ollama(무료 로컬 AI) — 번역, 내용 분석, 업로드 자료 생성. 유료 API는 쓰지 않는다.
import { resolveModel } from '../server/ollama';
import type { ShortsTools } from './tools';

export interface Llm { model: string; url: string }

export async function connectLlm(t: ShortsTools): Promise<Llm | null> {
  try {
    const r = await fetch(t.ollamaUrl + '/api/tags', { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return null;
    const j = (await r.json()) as { models?: Array<{ name: string }> };
    const names = (j.models ?? []).map((m) => m.name);
    // 한국어에 강한 모델을 먼저 찾는다
    const family = t.ollamaModel.split(':')[0];
    const model = names.includes(t.ollamaModel) ? t.ollamaModel
      : names.find((n) => n.startsWith(family + ':')) ?? names.find((n) => /exaone/i.test(n)) ?? resolveModel(t.ollamaModel, names);
    return model ? { model, url: t.ollamaUrl } : null;
  } catch { return null; }
}

/** JSON 형식으로 답을 받는다. 실패하면 null */
export async function chatJson<T>(llm: Llm, system: string, user: string, opts: { temperature?: number; numPredict?: number; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T | null> {
  const ctl = AbortSignal.timeout(opts.timeoutMs ?? 180000);
  const signal = opts.signal ? AbortSignal.any([ctl, opts.signal]) : ctl;
  try {
    const r = await fetch(llm.url + '/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal,
      body: JSON.stringify({ model: llm.model, stream: false, format: 'json', keep_alive: '10m', messages: [{ role: 'system', content: system }, { role: 'user', content: user }], options: { temperature: opts.temperature ?? 0.2, num_predict: opts.numPredict ?? 1200, num_ctx: 8192 } }),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { message?: { content?: string } };
    const s = (j.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    return JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)) as T;
  } catch (e) {
    if (opts.signal?.aborted) throw new Error('취소되었습니다');
    return null;
  }
}
