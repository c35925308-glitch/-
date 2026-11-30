// 접근성: 음성으로 화면·음성 설정 바꾸기, 처음 사용 안내
import { compact, normalizeSpaces } from './korean';
import { normalizeNumbers } from './assistant';
import type { AllSettings } from './settings';

export type SettingVoiceCommand =
  | { kind: 'setting'; section: 'theme' | 'voice'; patch: Record<string, unknown>; say: string }
  | { kind: 'guide' };

/** 처음 사용 안내 (짧고 쉬운 말) */
export const GUIDE_TEXT =
  '자비스 사용법을 알려드리겠습니다. 저를 부를 때는 자비스라고 말씀하세요. ' +
  '말씀하시다가 잠깐 멈추셔도 끝까지 기다립니다. ' +
  '십 분 뒤에 알려줘, 우유 사기 메모해줘, 내 이름은 누구야 기억해, 처럼 편하게 말씀하시면 됩니다. ' +
  '글씨를 크게 하려면 글씨 크게, 제 말을 멈추려면 그만, 이 안내를 다시 들으시려면 사용법 알려줘 라고 말씀하세요.';

/**
 * 음성 설정 명령: "글씨 크게", "고대비 켜", "목소리 낮게", "대기 시간 15초로", "마이크 감도 높게", "사용법 알려줘"
 * 짧은 명령만 해석한다 (긴 질문 속 단어를 명령으로 오해하지 않도록).
 */
export function parseSettingCommand(text: string): SettingVoiceCommand | null {
  const raw = normalizeSpaces(text.replace(/[.!?~]+$/g, ''));
  const c = compact(raw);
  if (!c || c.length > 18) return null;

  if (/^(사용법|도움말|사용\s*방법)(\s*(알려|들려|말해|좀).*)?$/.test(raw) || /^(뭐|무엇을)\s*할\s*수\s*있어/.test(raw) || /^어떻게\s*(써|사용해)/.test(raw)) return { kind: 'guide' };

  if (/^(글씨|글자|화면\s*글씨)\s*(크게|키워|더\s*크게|확대)/.test(raw) || /^큰\s*글씨\s*(모드)?\s*(켜|켜줘|해|해줘)?$/.test(raw)) return { kind: 'setting', section: 'theme', patch: { largeText: true }, say: '글씨를 크게 했습니다.' };
  if (/^(글씨|글자)\s*(작게|줄여|원래대로|보통으로)/.test(raw) || /^큰\s*글씨\s*(모드)?\s*(꺼|꺼줘|끄기)/.test(raw)) return { kind: 'setting', section: 'theme', patch: { largeText: false }, say: '글씨를 원래 크기로 했습니다.' };
  if (/^고대비\s*(모드)?\s*(꺼|꺼줘|끄기|해제)/.test(raw) || /^대비\s*원래대로/.test(raw)) return { kind: 'setting', section: 'theme', patch: { highContrast: false }, say: '고대비 화면을 껐습니다.' };
  if (/^고대비\s*(모드)?\s*(켜|켜줘|해|해줘|시작)?$/.test(raw) || /^(화면\s*)?(선명하게|대비\s*높게)/.test(raw)) return { kind: 'setting', section: 'theme', patch: { highContrast: true }, say: '고대비 화면으로 바꿨습니다.' };

  if (/^(목소리|음성)\s*조금\s*(낮게|굵게)/.test(raw)) return { kind: 'setting', section: 'voice', patch: { pitchPreset: 'low' }, say: '목소리를 조금 낮게 했습니다.' };
  if (/^(목소리|음성)\s*(더\s*)?(낮게|굵게|중저음)/.test(raw)) return { kind: 'setting', section: 'voice', patch: { pitchPreset: 'deep' }, say: '목소리를 낮게 했습니다.' };
  if (/^(목소리|음성)\s*(원래대로|원래\s*목소리|높게)/.test(raw)) return { kind: 'setting', section: 'voice', patch: { pitchPreset: 'natural' }, say: '원래 목소리로 바꿨습니다.' };

  const n = normalizeNumbers(raw);
  const wait = n.match(/^(문장\s*)?(대기\s*시간|기다리는\s*시간)(을|를)?\s*(\d{1,2})\s*초\s*(로|으로)?/);
  if (wait) {
    const sec = Math.max(1, Math.min(30, Number(wait[4])));
    return { kind: 'setting', section: 'voice', patch: { pauseSeconds: sec }, say: `말씀이 끝날 때까지 최대 ${sec}초 기다리겠습니다.` };
  }

  const mic = raw.match(/^마이크\s*감도(를)?\s*(높게|올려|보통으로|보통|낮게|내려)/);
  if (mic) {
    const v = /높게|올려/.test(mic[2]) ? 'high' : /낮게|내려/.test(mic[2]) ? 'low' : 'normal';
    return { kind: 'setting', section: 'voice', patch: { micSensitivity: v }, say: `마이크 감도를 ${v === 'high' ? '높게' : v === 'low' ? '낮게' : '보통으로'} 맞췄습니다.` };
  }
  return null;
}

/** 화면에 적용할 class 이름 */
export function a11yClasses(theme: AllSettings['theme']): string[] {
  return [theme.largeText ? 'large-text' : '', theme.highContrast ? 'high-contrast' : ''].filter(Boolean);
}
