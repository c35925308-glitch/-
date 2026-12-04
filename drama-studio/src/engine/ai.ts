// Ollama 로컬 AI 연결 (무료, 인터넷/유료 API 사용 안 함): 문장 작성, 번역, 화면(표정) 설명
export interface OllamaInfo { ok: boolean; url: string; model: string | null; vision: string | null; models: string[]; detail: string }

const VISION_RE = /llava|bakllava|moondream|vision|-vl|vl:|qwen2\.5vl|minicpm-v|gemma3|llama3\.2-vision/i;

export async function ollamaInfo(url: string, wanted: string, wantedVision = ''): Promise<OllamaInfo> {
  try {
    const r = await fetch(url + '/api/tags', { signal: AbortSignal.timeout(2500) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = (await r.json()) as { models?: Array<{ name: string }> };
    const models = (j.models ?? []).map((m) => m.name).filter((m) => !/embed|bge|minilm/i.test(m));
    const pick = (w: string, pool: string[]) => pool.find((m) => m === w) ?? pool.find((m) => w && m.startsWith(w.split(':')[0] + ':')) ?? null;
    const text = pick(wanted, models) ?? models.find((m) => !VISION_RE.test(m)) ?? models[0] ?? null;
    const visionPool = models.filter((m) => VISION_RE.test(m));
    const vision = pick(wantedVision, visionPool) ?? visionPool[0] ?? null;
    return {
      ok: !!text, url, model: text, vision, models,
      detail: text ? `Ollama 모델 ${text} 사용${vision ? `, 화면 분석 ${vision}` : ' (화면 분석용 비전 모델 없음: ollama pull llava 로 설치 가능)'}` : `Ollama는 실행 중이지만 모델이 없습니다. "ollama pull ${wanted}"를 실행하세요.`,
    };
  } catch {
    return { ok: false, url, model: null, vision: null, models: [], detail: 'Ollama가 실행되고 있지 않습니다 (https://ollama.com 무료 설치 후 실행하면 해설·제목·번역·표정 분석을 AI로 합니다).' };
  }
}

export async function generateJson<T>(url: string, model: string, prompt: string, opts: { images?: string[]; timeoutMs?: number; temperature?: number; maxTokens?: number } = {}): Promise<T> {
  const r = await fetch(url + '/api/generate', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, prompt, images: opts.images, stream: false, format: 'json', options: { temperature: opts.temperature ?? 0.4, num_predict: opts.maxTokens ?? 1500 } }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 180000),
  });
  if (!r.ok) throw new Error('Ollama HTTP ' + r.status);
  const j = (await r.json()) as { response: string };
  return JSON.parse(j.response.replace(/<think>[\s\S]*?<\/think>/g, '')) as T;
}

/** 대사 번역 (한 번에 30줄씩). 번역하지 못한 줄은 원문을 그대로 둔다 */
export async function translateLines(url: string, model: string, lines: string[], from: string): Promise<{ out: string[]; translated: number }> {
  const out = [...lines];
  let translated = 0;
  for (let i = 0; i < lines.length; i += 30) {
    const chunk = lines.slice(i, i + 30);
    const prompt = `다음은 드라마 대사(${from})다. 각 줄을 자연스러운 한국어 구어체 자막으로 번역하라. 뜻을 더하거나 빼지 마라. 줄 수와 순서를 그대로 지켜라.
입력:
${chunk.map((l, k) => `${k}: ${l}`).join('\n')}
JSON 하나만 출력: {"lines":["번역0","번역1",...]}`;
    try {
      const j = await generateJson<{ lines?: unknown[] }>(url, model, prompt, { temperature: 0.2, maxTokens: 2500 });
      if (Array.isArray(j.lines) && j.lines.length === chunk.length) {
        j.lines.forEach((t, k) => { if (typeof t === 'string' && t.trim()) { out[i + k] = t.trim(); translated++; } });
      }
    } catch { /* 이 묶음은 원문 유지 */ }
  }
  return { out, translated };
}

/** 표정·분위기 분석 (비전 모델이 있을 때만). 화면에 실제로 보이는 것만 답하게 한다 */
export async function describeFrames(url: string, model: string, framesB64: Array<{ t: number; jpg: string }>): Promise<Array<{ t: number; emotion: string; expression: string; people: number }>> {
  const out: Array<{ t: number; emotion: string; expression: string; people: number }> = [];
  for (const f of framesB64) {
    try {
      const j = await generateJson<{ people?: number; expression?: string; emotion?: string }>(url, model,
        '이 드라마 장면 사진에서 실제로 보이는 것만 답하라. 사람이 몇 명 보이는지, 가장 크게 보이는 사람의 표정, 장면의 감정(분노/슬픔/기쁨/놀람/공포/긴장/평온 중 하나). 확실하지 않으면 "확인 불가". JSON: {"people":0,"expression":"","emotion":""}',
        { images: [f.jpg], temperature: 0.1, maxTokens: 200, timeoutMs: 120000 });
      out.push({ t: f.t, people: Number(j.people ?? 0) || 0, expression: String(j.expression ?? '확인 불가').slice(0, 40), emotion: String(j.emotion ?? '확인 불가').slice(0, 10) });
    } catch { /* 건너뜀 */ }
  }
  return out;
}
