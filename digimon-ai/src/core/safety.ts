// 실행 상태 관리: 시작/일시정지/다시 시작/긴급 정지/오류 안전 정지
import type { EngineState } from '../shared/types';

export type SafetyEvent = 'start' | 'pause' | 'resume' | 'emergency' | 'error' | 'recovered' | 'stop' | 'reset';

const TRANSITIONS: Record<EngineState, Partial<Record<SafetyEvent, EngineState>>> = {
  idle: { start: 'running', emergency: 'emergency', error: 'error' },
  running: { pause: 'paused', emergency: 'emergency', error: 'error', stop: 'idle' },
  paused: { resume: 'running', start: 'running', emergency: 'emergency', stop: 'idle', error: 'error' },
  // 긴급 정지 후에는 사용자가 명시적으로 해제(reset)해야만 다시 시작 가능
  emergency: { reset: 'idle', stop: 'emergency' },
  error: { recovered: 'paused', reset: 'idle', emergency: 'emergency', stop: 'idle' },
};

export class SafetyController {
  state: EngineState = 'idle';
  consecutiveErrors = 0;
  history: { at: number; from: EngineState; to: EngineState; event: SafetyEvent; reason: string }[] = [];
  constructor(private maxErrors = 5, private onChange?: (s: EngineState, reason: string) => void) {}

  can(ev: SafetyEvent): boolean { return TRANSITIONS[this.state][ev] !== undefined; }

  fire(ev: SafetyEvent, reason = ''): boolean {
    const to = TRANSITIONS[this.state][ev];
    if (!to) return false;
    const from = this.state;
    this.state = to;
    if (ev === 'start' || ev === 'resume' || ev === 'reset') this.consecutiveErrors = 0;
    this.history.push({ at: Date.now(), from, to, event: ev, reason });
    if (this.history.length > 200) this.history.shift();
    this.onChange?.(to, reason);
    return true;
  }

  /** 분석 루프의 오류 보고. 연속 오류가 한도를 넘으면 오류 상태로 안전 정지 */
  reportError(reason: string): 'retry' | 'stopped' {
    this.consecutiveErrors++;
    if (this.consecutiveErrors >= this.maxErrors) { this.fire('error', reason); return 'stopped'; }
    return 'retry';
  }
  reportOk() { this.consecutiveErrors = 0; }

  get running() { return this.state === 'running'; }
}
