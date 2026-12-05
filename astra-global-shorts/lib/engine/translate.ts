// 한국어 번역: 1순위 Ollama(로컬 LLM, 자연스러운 구어체) → 2순위 ONNX Runtime m2m100(오프라인) → 없으면 번역 안 함
// 번역기는 원문에 없는 내용을 덧붙이지 않도록 지시하고, 결과 개수가 다르면 버린다.
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { OLLAMA_URL, modelsDir } from './config.ts';
import type { TranslationSource } from './types.ts';

export interface TranslateResult { texts: string[]; source: TranslationSource; engine: string; note?: string }

const LANG_NAMES: Record<string, string> = { en: '영어', ja: '일본어', zh: '중국어', es: '스페인어', fr: '프랑스어', de: '독일어', it: '이탈리아어', pt: '포르투갈어', ru: '러시아어', ko: '한국어', th: '태국어', vi: '베트남어', id: '인도네시아어', ar: '아랍어', hi: '힌디어', tr: '터키어', nl: '네덜란드어', pl: '폴란드어', sv: '스웨덴어' };
export const langName = (c: string | null) => (c ? LANG_NAMES[c] ?? c : '알 수 없음');

// ---------- Ollama ----------
export async function ollamaModels(timeoutMs = 1500): Promise<string[] | null> {
  try {
    const r = await fetch(`${OLLAMA_URL()}/api/tags`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return null;
    const j = (await r.json()) as { models?: Array<{ name: string }> };
    return (j.models ?? []).map((m) => m.name);
  } catch { return null; }
}

const PREFERRED = ['qwen2.5:14b', 'qwen2.5:7b', 'qwen3:8b', 'gemma3:12b', 'gemma2:9b', 'exaone3.5:7.8b', 'llama3.1:8b', 'qwen2.5', 'gemma3', 'llama3.1'];
export function pickOllamaModel(available: string[], preferred?: string | null): string | null {
  if (preferred && available.includes(preferred)) return preferred;
  for (const p of PREFERRED) { const m = available.find((a) => a === p || a.startsWith(p + ':') || a.startsWith(p)); if (m) return m; }
  return available.find((a) => !/embed/i.test(a)) ?? null;
}

export async function ollamaJson<T>(model: string, system: string, user: string, timeoutMs = 120000): Promise<T> {
  const r = await fetch(`${OLLAMA_URL()}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ model, stream: false, format: 'json', options: { temperature: 0.2 }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
  });
  if (!r.ok) throw new Error(`Ollama 오류 ${r.status}`);
  const j = (await r.json()) as { message?: { content?: string } };
  return JSON.parse(j.message?.content ?? '{}') as T;
}

async function translateOllama(model: string, lines: string[], lang: string | null): Promise<string[]> {
  const out: string[] = [];
  const batch = 15;
  for (let i = 0; i < lines.length; i += batch) {
    const part = lines.slice(i, i + batch);
    const ctx = lines.slice(Math.max(0, i - 3), i);
    const system = '너는 해외 영상 대사를 한국어 쇼츠 말풍선으로 옮기는 전문 번역가다. 규칙: 1) 원문의 뜻만 자연스러운 한국어 구어체로 옮긴다. 2) 원문에 없는 정보, 감탄, 설명을 절대 추가하지 않는다. 3) 각 줄은 짧고 읽기 쉽게. 4) 고유명사는 한국어 표기. 5) 입력 줄 수와 출력 줄 수를 똑같이. JSON {"ko": ["...", ...]} 로만 답한다.';
    const user = `원문 언어: ${langName(lang)}\n${ctx.length ? `앞 대사(참고만): ${ctx.join(' / ')}\n` : ''}번역할 대사 ${part.length}줄:\n${JSON.stringify(part)}`;
    const j = await ollamaJson<{ ko?: unknown }>(model, system, user);
    const ko = Array.isArray(j.ko) ? j.ko.map((x) => String(x ?? '').trim()) : [];
    if (ko.length !== part.length || ko.some((k) => !k)) throw new Error(`Ollama 번역 결과 줄 수가 맞지 않음 (${ko.length}/${part.length})`);
    out.push(...ko);
  }
  return out;
}

// ---------- ONNX (transformers.js + onnxruntime-node) ----------
export const ONNX_MT_MODEL = 'Xenova/m2m100_418M';
type Translator = (text: string | string[], opts: Record<string, unknown>) => Promise<Array<{ translation_text: string }>>;
let translator: Translator | null = null;

export function onnxCacheDir(): string { return join(modelsDir(), 'hf'); }
export function onnxModelInstalled(): boolean { return existsSync(join(onnxCacheDir(), ...ONNX_MT_MODEL.split('/'), 'onnx')); }

export async function loadOnnxTranslator(allowDownload: boolean): Promise<Translator> {
  if (translator) return translator;
  const tf = await import('@huggingface/transformers');
  tf.env.cacheDir = onnxCacheDir();
  tf.env.localModelPath = onnxCacheDir();
  tf.env.allowRemoteModels = allowDownload;
  const p = await tf.pipeline('translation', ONNX_MT_MODEL, { dtype: 'q8', device: 'cpu' } as never);
  translator = p as unknown as Translator;
  return translator;
}

const M2M_LANGS = new Set(['af', 'am', 'ar', 'ast', 'az', 'ba', 'be', 'bg', 'bn', 'br', 'bs', 'ca', 'ceb', 'cs', 'cy', 'da', 'de', 'el', 'en', 'es', 'et', 'fa', 'ff', 'fi', 'fr', 'fy', 'ga', 'gd', 'gl', 'gu', 'ha', 'he', 'hi', 'hr', 'ht', 'hu', 'hy', 'id', 'ig', 'ilo', 'is', 'it', 'ja', 'jv', 'ka', 'kk', 'km', 'kn', 'ko', 'lb', 'lg', 'ln', 'lo', 'lt', 'lv', 'mg', 'mk', 'ml', 'mn', 'mr', 'ms', 'my', 'ne', 'nl', 'no', 'ns', 'oc', 'or', 'pa', 'pl', 'ps', 'pt', 'ro', 'ru', 'sd', 'si', 'sk', 'sl', 'so', 'sq', 'sr', 'ss', 'su', 'sv', 'sw', 'ta', 'th', 'tl', 'tn', 'tr', 'uk', 'ur', 'uz', 'vi', 'wo', 'xh', 'yi', 'yo', 'zh', 'zu']);

async function translateOnnx(lines: string[], lang: string, allowDownload: boolean, onProgress?: (done: number, total: number) => void): Promise<string[]> {
  const t = await loadOnnxTranslator(allowDownload);
  const out: string[] = [];
  for (const l of lines) {
    onProgress?.(out.length, lines.length);
    const r = await t(l, { src_lang: lang, tgt_lang: 'ko', max_new_tokens: 256, num_beams: 2 });
    out.push(cleanMt(r[0]?.translation_text ?? ''));
  }
  return out;
}

/** 기계번역 반복 환각 정리 */
export function cleanMt(s: string): string {
  let t = s.replace(/\s+/g, ' ').trim();
  t = t.replace(/(.{2,12}?)(\s*\1){2,}/g, '$1');
  return t;
}

/** 한 문장 번역을 화면에 나뉘어 나오는 조각 수만큼 원문 길이 비율로 나눔 (단어 중간은 자르지 않음) */
export function distribute(ko: string, weights: number[]): string[] {
  const words = ko.trim().split(/\s+/).filter(Boolean);
  if (weights.length <= 1) return [words.join(' ')];
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const totalChars = words.reduce((a, w) => a + w.length, 0) || 1;
  const out: string[][] = weights.map(() => []);
  let acc = 0; let part = 0; let cum = weights[0] / total;
  for (const w of words) {
    const mid = (acc + w.length / 2) / totalChars;
    while (part < weights.length - 1 && mid > cum) { part++; cum += weights[part] / total; }
    out[part].push(w); acc += w.length;
  }
  // 빈 조각이 생기면 이웃에서 한 단어 빌려 옴
  for (let i = 0; i < out.length; i++) if (!out[i].length) {
    if (i > 0 && out[i - 1].length > 1) out[i].unshift(out[i - 1].pop()!);
    else if (i + 1 < out.length && out[i + 1].length > 1) out[i].push(out[i + 1].shift()!);
  }
  return out.map((p) => p.join(' '));
}

/** 같은 인식 문장(segId)에서 나온 줄들은 합쳐서 한 번에 번역한 뒤 나눔 → 조각 번역보다 문맥이 자연스러움 */
export async function translateBySegment(lines: Array<{ segId: string; text: string }>, lang: string | null, pref: 'auto' | 'ollama' | 'onnx' | 'none', opts: { ollamaModel?: string | null; allowDownload?: boolean; onProgress?: (done: number, total: number) => void } = {}): Promise<TranslateResult> {
  const groups: number[][] = [];
  lines.forEach((l, i) => { const g = groups[groups.length - 1]; if (g && lines[g[0]].segId === l.segId) g.push(i); else groups.push([i]); });
  const cjk = lang === 'ja' || lang === 'zh';
  const joined = groups.map((g) => g.map((i) => lines[i].text.trim()).join(cjk ? '' : ' '));
  const r = await translateLines(joined, lang, pref, opts);
  const texts: string[] = new Array(lines.length).fill('');
  groups.forEach((g, k) => {
    const ko = r.texts[k] ?? '';
    const parts = g.length === 1 || !ko ? [ko] : distribute(ko, g.map((i) => lines[i].text.length));
    g.forEach((i, j) => { texts[i] = parts[j] ?? ''; });
  });
  return { ...r, texts };
}

export async function translateLines(lines: string[], lang: string | null, pref: 'auto' | 'ollama' | 'onnx' | 'none', opts: { ollamaModel?: string | null; allowDownload?: boolean; onProgress?: (done: number, total: number) => void } = {}): Promise<TranslateResult> {
  if (!lines.length) return { texts: [], source: 'none', engine: '-' };
  if (lang === 'ko') return { texts: lines.slice(), source: 'same-language', engine: '원문이 한국어' };
  if (pref === 'none') return { texts: lines.map(() => ''), source: 'none', engine: '번역 안 함' };
  const errors: string[] = [];
  if (pref === 'auto' || pref === 'ollama') {
    const models = await ollamaModels();
    const model = models ? pickOllamaModel(models, opts.ollamaModel) : null;
    if (model) {
      try { return { texts: await translateOllama(model, lines, lang), source: 'ollama', engine: `Ollama ${model}` }; } catch (e) { errors.push(`Ollama: ${(e as Error).message}`); }
    } else errors.push(models ? 'Ollama 에 설치된 모델 없음' : 'Ollama 가 실행 중이 아님');
  }
  if ((pref === 'auto' || pref === 'onnx') && lang && M2M_LANGS.has(lang)) {
    try { return { texts: await translateOnnx(lines, lang, opts.allowDownload ?? false, opts.onProgress), source: 'onnx', engine: `ONNX ${ONNX_MT_MODEL}`, note: errors.join(' / ') || undefined }; } catch (e) { errors.push(`ONNX: ${(e as Error).message.split('\n')[0]}`); }
  }
  return { texts: lines.map(() => ''), source: 'none', engine: '번역기 없음', note: `자동 번역을 하지 못했습니다 (${errors.join(' / ')}). 편집 화면에서 직접 입력할 수 있습니다.` };
}
