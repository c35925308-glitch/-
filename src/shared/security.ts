// 보안 검사 함수 (Electron 메인 프로세스와 테스트에서 함께 사용)

/** 자비스 자체 화면 주소인지: 출처(프로토콜+호스트+포트)가 정확히 같아야 함.
 *  (startsWith로 비교하면 포트 1234인 자비스와 포트 12345인 다른 로컬 페이지를 구분하지 못함) */
export function isOwnUrl(url: string | undefined, base: string) {
  try { return !!url && new URL(url).origin === new URL(base).origin; } catch { return false; }
}
