// 반복 알람·다시 알림·일정 묻기 (AI 없이 정확하게). 시간 계산은 모두 이 PC(Windows)의 지역 시간대·서머타임을 따른다:
// 다음 알람은 "24시간 더하기"가 아니라 날짜를 하루씩 넘기고 같은 시·분으로 맞춰서 구한다.
import { formatTimeKo } from './assistant';

/** 반복 규칙: ''(한 번), 'daily', 'weekdays'(월~금), 'weekends'(토·일), 'days:1,3,5'(0=일요일) */
export type RepeatRule = '' | 'daily' | 'weekdays' | 'weekends' | `days:${string}`;
const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];

/** 규칙이 쓰는 요일 목록 (0=일요일). 한 번짜리는 null */
export function ruleDays(rule: string): number[] | null {
  if (rule === 'daily') return [0, 1, 2, 3, 4, 5, 6];
  if (rule === 'weekdays') return [1, 2, 3, 4, 5];
  if (rule === 'weekends') return [0, 6];
  const m = /^days:([0-6](?:,[0-6])*)$/.exec(rule);
  if (m) return [...new Set(m[1].split(',').map(Number))].sort((a, b) => a - b);
  return null;
}

/** 잘못된 값은 '' (반복 없음). 요일 목록은 정리해서 같은 모양으로 */
export function normalizeRepeat(rule: unknown): RepeatRule {
  if (typeof rule !== 'string') return '';
  if (rule === 'daily' || rule === 'weekdays' || rule === 'weekends') return rule;
  const d = ruleDays(rule);
  if (!d || !d.length) return '';
  if (d.length === 7) return 'daily';
  if (d.join() === '1,2,3,4,5') return 'weekdays';
  if (d.join() === '0,6') return 'weekends';
  return `days:${d.join(',')}`;
}

/** 화면·음성용 설명: "매일", "평일", "주말", "매주 월·수·금" */
export function describeRepeat(rule: string): string {
  if (rule === 'daily') return '매일';
  if (rule === 'weekdays') return '평일';
  if (rule === 'weekends') return '주말';
  const d = ruleDays(rule);
  if (!d) return '';
  // 월요일부터 보여 줌
  return '매주 ' + [...d].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((x) => DAY_NAMES[x]).join('·');
}

/** from 이후(초과)에 처음 오는 알람 시각. 반복 규칙의 요일 중 hour:minute */
export function nextOccurrence(rule: string, hour: number, minute: number, from: number): number {
  const days = ruleDays(rule) ?? [0, 1, 2, 3, 4, 5, 6];
  const d = new Date(from);
  for (let i = 0; i < 8; i++) {
    const c = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i, hour, minute, 0, 0);
    if (c.getTime() > from && days.includes(c.getDay())) return c.getTime();
  }
  throw new Error('다음 알람 시각을 찾지 못했습니다');
}

/** at 이전(이하)에 마지막으로 울렸어야 할 시각 (놓친 반복 알람이 언제였는지) */
export function lastOccurrence(rule: string, hour: number, minute: number, at: number): number | null {
  const days = ruleDays(rule) ?? [0, 1, 2, 3, 4, 5, 6];
  const d = new Date(at);
  for (let i = 0; i < 8; i++) {
    const c = new Date(d.getFullYear(), d.getMonth(), d.getDate() - i, hour, minute, 0, 0);
    if (c.getTime() <= at && days.includes(c.getDay())) return c.getTime();
  }
  return null;
}

export interface ReminderLike { id?: number; kind: string; label: string; due: number; repeat?: string }

/** 그날(오늘+dayOffset) 울릴 알람·타이머: 반복 알람은 그 요일에 해당하면 포함 */
export function remindersOnDay(rs: ReminderLike[], dayOffset: number, now: number = Date.now()): Array<{ at: number; r: ReminderLike }> {
  const n = new Date(now);
  const start = new Date(n.getFullYear(), n.getMonth(), n.getDate() + dayOffset).getTime();
  const end = new Date(n.getFullYear(), n.getMonth(), n.getDate() + dayOffset + 1).getTime();
  const out: Array<{ at: number; r: ReminderLike }> = [];
  for (const r of rs) {
    if (r.repeat && ruleDays(r.repeat)) {
      const due = new Date(r.due);
      const at = new Date(n.getFullYear(), n.getMonth(), n.getDate() + dayOffset, due.getHours(), due.getMinutes()).getTime();
      // 오늘이면 아직 안 지난 것만
      if (ruleDays(r.repeat)!.includes(new Date(at).getDay()) && at >= Math.max(start, dayOffset === 0 ? now : start) && at < end) out.push({ at, r });
    } else if (r.due >= Math.max(start, dayOffset === 0 ? now : start) && r.due < end) out.push({ at: r.due, r });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** "오늘 일정 뭐 있어?" → 답 (AI 없이) */
export function answerSchedule(rs: ReminderLike[], dayOffset: number, now: number = Date.now()): string {
  const day = dayOffset === 0 ? '오늘' : dayOffset === 1 ? '내일' : dayOffset === 2 ? '모레' : `${dayOffset}일 뒤`;
  const list = remindersOnDay(rs, dayOffset, now);
  if (!list.length) return dayOffset === 0 ? '오늘은 남은 알람이나 일정이 없습니다.' : `${day}은 예약된 알람이나 일정이 없습니다.`;
  const items = list.slice(0, 8).map(({ at, r }) => `${formatTimeKo(new Date(at))} ${r.label}${r.repeat ? `(${describeRepeat(r.repeat)})` : ''}`);
  return `${day} 알람이 ${list.length}개 있습니다. ${items.join(', ')}.${list.length > 8 ? ' 나머지는 화면에서 확인하세요.' : ''}`;
}

/** 알람이 울린 직후의 대답: "5분 뒤에 다시", "10분 있다가 다시 알려줘", "다시 알려줘", "그만", "알았어" */
export function parseAlarmResponse(text: string): { kind: 'snooze'; minutes: number } | { kind: 'stop' } | null {
  const t = text.replace(/\s+/g, ' ').trim().replace(/[.!?~]+$/, '');
  const nums: Record<string, number> = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9, 십: 10, 십오: 15, 이십: 20, 삼십: 30, 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 열: 10 };
  const m = t.match(/(\d{1,2}|십오|이십|삼십|다섯|열|[일이삼사오육칠팔구십한두세네])\s*분\s*(?:뒤|후|있다가|이따가)?\s*(?:에)?\s*(?:다시|또)/);
  if (m) {
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : nums[m[1]];
    if (n >= 1 && n <= 60) return { kind: 'snooze', minutes: n };
  }
  if (/^(조금|좀|이따가?|잠깐|조금만)?\s*(있다가|이따가|뒤에|후에)?\s*(다시|또)\s*(알려|깨워|울려)/.test(t) || /^(조금만|잠깐만|5분만|오분만)\s*(더)?$/.test(t)) return { kind: 'snooze', minutes: 5 };
  if (/^(그만|그만해|그만해\s*줘|됐어|알았어|알겠어|일어났어|꺼|꺼\s*줘|끄기|멈춰|알람\s*(꺼|그만))/.test(t)) return { kind: 'stop' };
  return null;
}

/** 지원하지 않는 반복·예외 표현: 지어내지 않고 못 한다고 안내 */
export function unsupportedRepeat(text: string): string | null {
  const c = text.replace(/\s/g, '');
  if (/공휴일|휴일빼고|휴일제외|빨간날/.test(c)) return '공휴일은 아직 구분하지 못합니다. 평일이나 요일을 골라 알람을 맞춰 주세요.';
  if (/(빼고|제외하고|말고)/.test(c) && /(매일|평일|주말|요일|마다|오늘|내일|모레)/.test(c) && /(알려|깨워|알람|알림)/.test(c)) return '특정 날짜를 빼는 반복 알람은 아직 못 합니다. 알람 목록에서 그날만 직접 꺼 주세요.';
  if (/격주|2주마다|이주마다|두주마다/.test(c)) return '2주마다 울리는 알람은 아직 못 합니다. 매주 반복으로 맞춘 뒤 필요 없는 주에 꺼 주세요.';
  if (/(매달|매월|달마다|매년|해마다)/.test(c) && /(알려|깨워|알람|알림)/.test(c)) return '매달·매년 반복하는 알람은 아직 못 합니다. 날짜를 정해 한 번짜리 알람으로 맞춰 주세요.';
  return null;
}
