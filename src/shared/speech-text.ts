// AI 답변을 소리 내어 읽기 좋게 정리 (말할 때 이상한 기호·이모지·이름 없는 "님" 제거)
// 측정: 작은 모델(EXAONE 3.5 2.4B)은 지시해도 답변 대부분에 이모지와 굵게(**) 표시를 넣었다.

const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}\u{1F3FB}-\u{1F3FF}]/gu;

export function cleanForSpeech(sentence: string): string {
  let s = sentence;
  s = s.replace(EMOJI, '');
  s = s.replace(/\*\*|__|`+/g, '').replace(/^\s*#{1,6}\s*/, '');
  // 줄 앞 목록 기호 "1. " "- " "• "
  s = s.replace(/^\s*(?:[-*•·]|\d{1,2}[.)])\s+/, '');
  // 이름 없이 "님"만 쓴 호칭 제거 ("안녕하세요, 님." "님, 가스가…" "님께서 잠 못…"). "민준님"처럼 이름 뒤의 님은 그대로
  s = s.replace(/(^|[\s,])님(께서|께|의|이|을|은)?(?=[\s,.!?~]|$)/g, '$1');
  // 목록을 시작하다 문장 수 제한에서 끊긴 경우: "…드리겠습니다: 1." → "…드리겠습니다.", 번호만 남은 문장은 버림
  s = s.replace(/\s*[:：]\s*(?:\d{1,2}[.)])?\s*$/, '.');
  if (/^\d{1,2}[.)]?$/.test(s.trim())) return '';
  s = s.replace(/\s+,/g, ',').replace(/,\s*(?=[.!?]|$)/g, '').replace(/^[\s,]+/, '').replace(/\s{2,}/g, ' ').trim();
  // 남은 글이 문장 부호뿐이면 버림
  return /[\p{L}\p{N}]/u.test(s) ? s : '';
}
