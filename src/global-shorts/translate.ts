// 실제 대사를 자연스러운 한국어로 번역 (Ollama). 번역 결과를 검사하고 이상하면 다시 번역한다.
import type { Utterance } from './types';
import { chatJson, type Llm } from './llm';

const HANGUL = /[가-힣]/;
// 한국어 자막에 섞이면 안 되는 문자: 한자, 가나, 키릴, 태국 문자 등 (모델이 가끔 섞어 냄)
const FOREIGN = /[一-鿿぀-ヿЀ-ӿ฀-๿؀-ۿ]/;

export function checkKorean(src: string, ko: string): string | null {
  const s = ko.trim();
  if (!s) return '빈 번역';
  if (!HANGUL.test(s)) return '한글이 없음';
  if (FOREIGN.test(s)) return '다른 나라 글자가 섞임';
  const srcLen = src.replace(/\s/g, '').length;
  const koLen = s.replace(/\s/g, '').length;
  // 원문보다 지나치게 길면 없는 내용을 덧붙였을 가능성 (영어→한국어는 보통 글자 수가 0.3~0.8배)
  if (srcLen >= 8 && koLen > srcLen * 1.6 + 10) return '원문보다 지나치게 김 (내용 추가 의심)';
  if (srcLen >= 20 && koLen < srcLen * 0.12) return '원문보다 지나치게 짧음 (내용 누락 의심)';
  // 번역하지 않고 남긴 영어 단어 (이름처럼 대문자로 시작하는 것은 허용)
  const left = (s.match(/\b[a-z][a-z']{2,}\b/g) ?? []).filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(src));
  if (left.length) return `번역하지 않은 영어 단어: ${left.join(', ')}`;
  if (/번역|translation|자막:/i.test(s) && !/번역|translat/i.test(src)) return '설명문이 섞임';
  return null;
}

/** 자막에 맞게 다듬기: 따옴표·마침표 정리 */
export function tidyKo(s: string): string {
  return s.replace(/^["'“”‘’「]+|["'“”‘’」]+$/g, '').replace(/\s+/g, ' ').replace(/\.$/, '').trim();
}

const SYSTEM = `당신은 해외 쇼츠 영상의 실제 대사를 한국어 자막으로 옮기는 전문 번역가입니다.
규칙:
- 원문의 뜻을 그대로, 짧고 자연스러운 한국어 구어체로 번역합니다.
- 원문에 없는 내용, 설명, 감탄사, 이모지를 절대 추가하지 않습니다.
- 사람 이름, 고유명사는 한국어 발음으로 씁니다.
- 한자, 일본어, 영어 문장을 섞지 않습니다.
- 반드시 JSON {"items":[{"i":번호,"ko":"번역"}]} 형식으로, 입력한 모든 번호에 대해 답합니다.`;

export async function translateUtterances(llm: Llm | null, utterances: Utterance[], opts: { summary?: string; signal?: AbortSignal; onProgress?: (p: number) => void } = {}): Promise<{ translated: number; failed: number; method: string }> {
  const todo = utterances.filter((u) => !/^ko/i.test(u.lang));
  for (const u of utterances) if (/^ko/i.test(u.lang)) { u.ko = u.text; u.translationOk = true; }
  if (!todo.length) return { translated: 0, failed: 0, method: 'none-needed' };
  if (!llm) {
    for (const u of todo) { u.ko = u.text; u.translationOk = false; }
    return { translated: 0, failed: todo.length, method: 'unavailable' };
  }
  let failed = 0;
  const B = 8;
  for (let i = 0; i < todo.length; i += B) {
    const batch = todo.slice(i, i + B);
    // 앞 문장 두 개를 맥락으로 준다 (대화 흐름 유지)
    const ctx = todo.slice(Math.max(0, i - 2), i).map((u) => u.text);
    const user = (opts.summary ? `영상 내용: ${opts.summary}\n` : '') + (ctx.length ? `앞 대사(번역하지 말 것): ${JSON.stringify(ctx)}\n` : '') + 'JSON으로 번역할 대사:\n' + JSON.stringify(batch.map((u, k) => ({ i: k, en: u.text })));
    const r = await chatJson<{ items?: Array<{ i: number; ko: string }> }>(llm, SYSTEM, user, { signal: opts.signal, numPredict: 900 });
    for (let k = 0; k < batch.length; k++) {
      const u = batch[k];
      let ko = r?.items?.find((x) => Number(x.i) === k)?.ko;
      let bad = typeof ko === 'string' ? checkKorean(u.text, ko) : '응답 없음';
      // 한 문장씩 최대 두 번 다시 번역
      for (let attempt = 0; bad && attempt < 2; attempt++) {
        const one = await chatJson<{ ko?: string }>(llm, SYSTEM.replace('{"items":[{"i":번호,"ko":"번역"}]}', '{"ko":"번역"}'), `대사: ${JSON.stringify(u.text)}`, { signal: opts.signal, numPredict: 200, temperature: 0.1 + attempt * 0.2 });
        ko = one?.ko; bad = typeof ko === 'string' ? checkKorean(u.text, ko) : '응답 없음';
      }
      if (bad || typeof ko !== 'string') { u.ko = u.text; u.translationOk = false; failed++; }
      else { u.ko = tidyKo(ko); u.translationOk = true; }
    }
    opts.onProgress?.(Math.min(1, (i + B) / todo.length));
  }
  return { translated: todo.length - failed, failed, method: 'ollama:' + llm.model };
}
