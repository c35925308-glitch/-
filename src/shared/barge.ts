// 말하는 중 끼어들기: "자비스, 그만" / "자비스, (새 질문)"으로 자비스의 말을 끊는다.
// 소리 크기만 보고 끊지 않는다 → 먼저 알아듣고, 자비스 자신의 목소리(스피커 메아리)면 무시, 호출어가 있을 때만 끊는다.
import { compact, isSelfEcho, similarity } from './korean';

/**
 * 말하는 중 들린 메아리 판단 (보통 메아리 검사보다 느슨하게): 스피커로 나간 자기 목소리는 인식이 뭉개져
 * ("네 자비스가 오늘 일정을…" → "내 자비스까지 일어누어 아요") 같은 문장으로 잘 안 잡힌다.
 * - 들린 말 전체가 자비스 문장과 절반 이상 비슷하면 메아리 (실측: 뭉개진 메아리 0.58, "자비스 내일 일정 알려줘" 같은 명령 0.44 이하)
 * - 길게(14자 이상) 들렸고 문장 일부와 0.55 이상 비슷하면 메아리 (끼어드는 말은 짧음)
 */
export function looseEcho(text: string, spoken: string[]): boolean {
  const t = compact(text);
  if (t.length < 4) return false;
  for (const sp of spoken) {
    const s = compact(sp);
    if (!s) continue;
    if (similarity(t, s) >= 0.5) return true;
    if (t.length >= 14) {
      for (let i = 0; i + t.length <= s.length + 2; i++) if (similarity(t, s.slice(i, i + t.length)) >= 0.55) return true;
    }
  }
  return false;
}

/** 'earphones': 이어폰·헤드셋일 때만 (스피커는 메아리 때문에 끔), 'always': 항상, 'off': 끔 (버튼·단축키로만 멈춤) */
export type BargeMode = 'earphones' | 'always' | 'off';
export const BARGE_MODES: Array<[BargeMode, string]> = [['earphones', '이어폰일 때만'], ['always', '항상'], ['off', '끔']];

/** 출력 장치 이름으로 이어폰·헤드셋인지 (Windows·브라우저가 알려 주는 이름. 모르면 스피커로 봄) */
export function isHeadphoneLabel(label: string | undefined | null): boolean {
  if (!label) return false;
  return /헤드폰|헤드셋|이어폰|이어버드|핸즈프리|headphone|headset|earphone|earbud|ear ?pods|airpods|buds|hands-?free|bluetooth|블루투스/i.test(label)
    && !/speaker|스피커/i.test(label.replace(/headset|헤드셋/gi, ''));
}

/** 지금 끼어들기를 받을지 */
export function bargeActive(mode: BargeMode, headphones: boolean): boolean {
  return mode === 'always' || (mode === 'earphones' && headphones);
}

const STOP = /^(그만|그만해|그만해\s*줘|멈춰|멈춰\s*줘|잠깐|잠깐만|됐어|됐어요|조용히|조용히\s*해|스톱|stop)\s*[.!?~]*$/i;

/**
 * 말하는 중 들린 말 → 할 일
 * - echo: 자비스가 지금(또는 방금) 말한 문장과 비슷함 → 무시
 * - interrupt: 호출어가 있음 → 끊고, rest가 있으면 새 질문으로 처리 ("그만"·"잠깐"이면 rest 없음)
 * - ignore: 호출어 없음 (옆 사람·TV 소리) → 계속 말함
 */
export function decideBarge(heard: { text: string; raw?: string; wake?: { found: boolean; rest: string } }, spoken: string[]): { action: 'echo' | 'interrupt' | 'ignore'; rest: string } {
  const text = (heard.text || heard.raw || '').trim();
  if (!text) return { action: 'ignore', rest: '' };
  if (isSelfEcho(heard.raw || text, spoken) || isSelfEcho(text, spoken) || looseEcho(text, spoken) || looseEcho(heard.raw || '', spoken)) return { action: 'echo', rest: '' };
  if (!heard.wake?.found) return { action: 'ignore', rest: '' };
  const rest = (heard.wake.rest ?? '').trim();
  return { action: 'interrupt', rest: !rest || STOP.test(rest) ? '' : rest };
}
