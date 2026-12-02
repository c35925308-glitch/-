// iPhone ↔ PC 연결: 끊긴 이유 추정, 다시 시도 간격, 주소로 받은 질문(?ask=) 정리
// 브라우저는 "다른 Wi-Fi"와 "PC 꺼짐"을 직접 구분할 수 없다 → 응답이 오기까지 걸린 시간으로 가능성이 큰 이유를 고른다.
//  - 바로 거절됨(짧은 시간): PC에는 닿았지만 자비스 서버가 꺼져 있음
//  - 한참 기다려도 답 없음: PC가 꺼졌거나 절전 중이거나, iPhone이 다른 Wi-Fi·모바일 데이터에 있음

export type DownReason = 'offline' | 'not-running' | 'unreachable' | 'server-error' | 'revoked';

export interface ProbeResult { ok: boolean; status?: number; elapsedMs: number; timedOut: boolean; online: boolean }

/** 이 시간보다 빨리 실패하면 "연결 거절"(PC는 있음)으로 본다 */
export const REFUSED_FAST_MS = 2500;
/** 연결 확인을 기다리는 최대 시간 */
export const PROBE_TIMEOUT_MS = 6000;

export function diagnoseDown(p: ProbeResult): DownReason | null {
  if (p.ok) return null;
  if (p.status === 401) return 'revoked';
  if (!p.online) return 'offline';
  if (p.status) return 'server-error';
  if (p.timedOut || p.elapsedMs >= REFUSED_FAST_MS) return 'unreachable';
  return 'not-running';
}

export const DOWN_TEXT: Record<DownReason, { title: string; tips: string[] }> = {
  offline: {
    title: 'iPhone이 Wi-Fi에 연결되어 있지 않습니다',
    tips: ['iPhone 설정에서 Wi-Fi를 켜고 PC와 같은 Wi-Fi에 연결하세요.', '비행기 모드가 켜져 있으면 끄세요.'],
  },
  'not-running': {
    title: 'PC는 찾았지만 자비스가 꺼져 있습니다',
    tips: ['PC에서 자비스(ASTRA_JARVIS)를 실행하세요.', '방금 PC를 켰다면 자비스가 준비될 때까지 잠시 기다리세요.'],
  },
  unreachable: {
    title: 'PC에 닿지 않습니다',
    tips: [
      'iPhone과 PC가 같은 Wi-Fi에 있는지 확인하세요. (모바일 데이터나 다른 Wi-Fi에서는 연결되지 않습니다. 밖에서는 Tailscale을 켜세요.)',
      'PC가 꺼져 있거나 절전 모드이면 켜거나 깨워 주세요.',
      'PC 방화벽이 자비스를 막고 있지 않은지 확인하세요. (REPAIR_JARVIS.bat)',
    ],
  },
  'server-error': {
    title: 'PC 자비스가 응답하지만 오류가 났습니다',
    tips: ['PC에서 자비스를 다시 시작해 보세요.'],
  },
  revoked: {
    title: '이 iPhone의 등록이 해제되었습니다',
    tips: ['PC 제어판에서 이 iPhone의 연결을 해제했습니다.', '다시 쓰려면 PC 제어판에서 "QR코드 표시"를 누르고 다시 등록하세요.'],
  },
};

/** 끊긴 뒤 다시 시도 간격: 2초에서 시작해 15초까지 늘림 */
export function retryDelayMs(attempt: number): number {
  return Math.min(15000, Math.round(2000 * 1.6 ** Math.max(0, attempt)));
}

/** 마지막 연결 시각 → "3분 전" */
export function agoText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}

export const ASK_MAX = 300;

/**
 * 주소의 질문(?ask=) 정리: 제어 문자 제거, 공백 정리, 길이 제한.
 * 이 질문은 화면에 채워 넣기만 하고, 사용자가 "보내기"를 눌러야 전송한다 (링크만으로 자동 실행 금지).
 */
export function cleanAskParam(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw.replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, ASK_MAX);
}

/** 단축어에 넣을 주소 */
export function shortcutUrls(origin: string) {
  const base = origin.replace(/\/+$/, '');
  return { talk: `${base}/?listen=1`, ask: `${base}/?ask=` };
}
