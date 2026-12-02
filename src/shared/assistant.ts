// 비서 기능 해석: 날짜/시간, 타이머/알람, 메모, 허용된 PC 프로그램 실행
// AI 없이 즉시 처리되며, 한국어 숫자(일곱 시, 삼십 분)와 오전/오후 표현을 이해한다.
import { nextOccurrence, normalizeRepeat, unsupportedRepeat, type RepeatRule } from './reminders';
import { compact, normalizeSpaces } from './korean';

// ---------------- 허용된 프로그램 (이 목록 밖의 프로그램/명령은 절대 실행하지 않음) ----------------
export interface AppInfo { id: string; label: string; names: string[]; win: { cmd: string; args: string[] } }
export const ALLOWED_APPS: AppInfo[] = [
  { id: 'notepad', label: '메모장', names: ['메모장', '노트패드'], win: { cmd: 'notepad.exe', args: [] } },
  { id: 'calc', label: '계산기', names: ['계산기'], win: { cmd: 'calc.exe', args: [] } },
  { id: 'paint', label: '그림판', names: ['그림판'], win: { cmd: 'mspaint.exe', args: [] } },
  { id: 'explorer', label: '파일 탐색기', names: ['파일 탐색기', '탐색기', '내 파일', '내 컴퓨터', '내 pc'], win: { cmd: 'explorer.exe', args: [] } },
  { id: 'snip', label: '캡처 도구', names: ['캡처 도구', '캡쳐 도구', '캡처', '캡쳐', '화면 캡처'], win: { cmd: 'explorer.exe', args: ['ms-screenclip:'] } },
  { id: 'settings', label: 'Windows 설정', names: ['윈도우 설정', 'windows 설정', '윈도 설정', '컴퓨터 설정', 'pc 설정'], win: { cmd: 'explorer.exe', args: ['ms-settings:'] } },
];

// ---------------- 한국어 숫자 ----------------
const NATIVE: Record<string, number> = {
  한: 1, 하나: 1, 두: 2, 둘: 2, 세: 3, 셋: 3, 석: 3, 네: 4, 넷: 4, 넉: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9,
  열: 10, 열한: 11, 열하나: 11, 열두: 12, 열둘: 12, 스무: 20, 스물: 20, 서른: 30, 마흔: 40, 쉰: 50,
};
const SINO: Record<string, number> = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };

/** 한국어/아라비아 숫자 단어 → 수 (예: 일곱 7, 열두 12, 삼십오 35, 스물다섯 25). 숫자가 아니면 null */
export function koNumber(w: string): number | null {
  if (/^\d+$/.test(w)) return Number(w);
  if (w in NATIVE) return NATIVE[w];
  // 고유어 조합: 스물다섯, 서른한
  for (const tens of ['스물', '서른', '마흔', '쉰', '열']) {
    if (w.startsWith(tens) && w.length > tens.length) {
      const rest = koNumber(w.slice(tens.length));
      if (rest !== null && rest < 10) return NATIVE[tens] + rest;
    }
  }
  // 한자어: 삼십오, 십오, 이십
  if (/^[일이삼사오육칠팔구십]+$/.test(w) && w.includes('십')) {
    const [a, b] = w.split('십');
    const tens = a ? SINO[a] : 1;
    const ones = b ? SINO[b] : 0;
    if (tens !== undefined && ones !== undefined && a.length <= 1 && b.length <= 1) return tens * 10 + ones;
  }
  if (w.length === 1 && w in SINO) return SINO[w];
  return null;
}

const UNIT_RE = /^(시간|시|분|초|반)/;

/** 단위(시/분/초/시간) 앞의 한국어 숫자를 아라비아 숫자로 바꾼다: "일곱 시 삼십 분" → "7시 30분" */
export function normalizeNumbers(text: string): string {
  const words = normalizeSpaces(text).split(' ');
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    let replaced = false;
    for (let len = Math.min(5, w.length); len >= 1; len--) {
      const head = w.slice(0, len);
      const rest = w.slice(len);
      const n = koNumber(head);
      if (n === null) continue;
      const nextIsUnit = !rest && i + 1 < words.length && UNIT_RE.test(words[i + 1]) && !/^반/.test(words[i + 1]);
      if ((rest && UNIT_RE.test(rest) && !rest.startsWith('반')) || nextIsUnit) {
        out.push(String(n) + rest);
        replaced = true;
        break;
      }
    }
    if (!replaced) out.push(w);
  }
  return out.join(' ').replace(/(\d+)\s+(시간|시|분|초)/g, '$1$2');
}

// ---------------- 해석 결과 ----------------
export type AssistantIntent =
  | { kind: 'time' }
  | { kind: 'date'; dayOffset: number }
  | { kind: 'weekday'; dayOffset: number }
  | { kind: 'timer'; ms: number; label: string }
  | { kind: 'alarm'; at: number; label: string; repeat?: RepeatRule }
  | { kind: 'memo_add'; text: string }
  | { kind: 'memo_read' }
  | { kind: 'memo_clear' }
  | { kind: 'reminder_list'; dayOffset?: number }
  | { kind: 'unsupported'; message: string }
  | { kind: 'reminder_clear' }
  | { kind: 'open_app'; app: string }
  | { kind: 'calc'; value: number; won: boolean };

const WEEKDAY: Record<string, number> = { 일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6 };

/** 반복·요일: "매일", "평일", "주말", "매주 월요일", "월요일마다", "월수금", "월요일과 목요일", "다음 주 금요일" */
function parseDays(n: string): { rule: RepeatRule; oneDay: number | null; nextWeek: boolean; run?: string } | null {
  const c = n.replace(/\s/g, '');
  if (/매일|날마다|하루도빠짐없이/.test(c)) return { rule: 'daily', oneDay: null, nextWeek: false };
  if (/평일|주중|평일마다/.test(c)) return { rule: 'weekdays', oneDay: null, nextWeek: false };
  if (/주말/.test(c)) return { rule: 'weekends', oneDay: null, nextWeek: false };
  const days = new Set<number>();
  for (const m of c.matchAll(/([월화수목금토일])요일/g)) days.add(WEEKDAY[m[1]]);
  // 붙여 쓴 요일: "월수금", "화목" (뒤에 시각·에·마다가 옴)
  const run = c.match(/(?:^|매주|주)([월화수목금토일]{2,7})(?=마다|에|\d|오전|오후|아침|저녁|밤|새벽|낮)/);
  if (run && new Set(run[1]).size === run[1].length) for (const ch of run[1]) days.add(WEEKDAY[ch]);
  if (!days.size) return null;
  const every = /매주|마다|매[월화수목금토일]요일/.test(c) || days.size > 1;
  const nextWeek = /다음주/.test(c);
  if (every) return { rule: normalizeRepeat(`days:${[...days].join(',')}`), oneDay: null, nextWeek: false, run: run?.[1] };
  return { rule: '', oneDay: [...days][0], nextWeek };
}

const REMIND_WORDS = /(알려\s*줘|알려\s*줄래|알려\s*주세요|알려\s*줘요|깨워\s*줘|깨워\s*주세요|깨워\s*줄래|알람\s*(맞춰|설정|해)\s*(줘|주세요)?|알림\s*(해|맞춰|설정)\s*(줘|주세요)?|말해\s*줘|불러\s*줘)/;

export function parseAssistantIntent(text: string, now: Date = new Date()): AssistantIntent | null {
  const raw = normalizeSpaces(text.replace(/[.!?~]+$/g, ''));
  const c = compact(raw);
  if (!c) return null;

  // ----- 프로그램 열기 -----
  const open = raw.match(/^(.+?)\s*(?:좀\s*)?(열어|켜|실행해|띄워)\s*(줘|주세요|줄래|봐)?$/);
  if (open) {
    const name = compact(open[1]).toLowerCase();
    const app = ALLOWED_APPS.find((a) => a.names.some((n) => compact(n).toLowerCase() === name));
    if (app) return { kind: 'open_app', app: app.id };
  }

  // ----- 메모 -----
  if (/^메모(를)?\s*(다\s*|전부\s*|모두\s*)(지워|삭제)/.test(raw)) return { kind: 'memo_clear' };
  if (/^(메모|내\s*메모)\s*(뭐\s*있어|목록|읽어|알려|보여|들려)/.test(raw) || c === '메모') return { kind: 'memo_read' };
  let m = raw.match(/^메모(해\s*줘|해줘|해|추가|하기)?\s*[:,]?\s+(.+)$/);
  if (m && m[2]) return { kind: 'memo_add', text: m[2].trim() };
  m = raw.match(/^(.+?)\s*(?:이?라고|을|를)?\s*메모\s*(해\s*줘|해줘|해\s*둬|해둬|해|좀\s*해\s*줘|해\s*주세요|해주세요)$/);
  if (m && m[1]) return { kind: 'memo_add', text: m[1].replace(/(이?라고)$/, '').trim() };

  // ----- 알람 목록/취소, 그날 일정 -----
  const sched = c.match(/^(오늘|내일|모레)(?:의)?(일정|알람|알림|스케줄|예약|할일)(?:은|이|는)?(뭐|뭐야|뭐있어|있어|있나|알려|알려줘|말해줘|확인|몇개|어때)?/);
  if (sched) return { kind: 'reminder_list', dayOffset: sched[1] === '내일' ? 1 : sched[1] === '모레' ? 2 : 0 };
  if (/^(알람|알림|타이머|예약|일정)\s*(뭐\s*있어|목록|확인|알려)/.test(raw)) return { kind: 'reminder_list' };
  if (/^(알람|알림|타이머|예약)(을|를)?\s*(다\s*|전부\s*|모두\s*)?(취소|꺼|지워|삭제)/.test(raw)) return { kind: 'reminder_clear' };

  const n = normalizeNumbers(raw);

  // ----- 타이머: "10분 뒤에 알려줘", "5분 타이머", "1시간 반 후에 빨래 알려줘" -----
  const durRe = /(?:(\d+)\s*시간\s*(반)?)?\s*(?:(\d+)\s*분\s*(반)?)?\s*(?:(\d+)\s*초)?\s*(?:뒤|후|있다가|지나면|타이머)/;
  const d = n.match(durRe);
  if (d && (d[1] || d[3] || d[5])) {
    const ms = ((Number(d[1] ?? 0) * 60 + (d[2] ? 30 : 0) + Number(d[3] ?? 0)) * 60 + (d[4] ? 30 : 0) + Number(d[5] ?? 0)) * 1000;
    if (ms > 0 && ms <= 7 * 24 * 3600 * 1000 && (REMIND_WORDS.test(n) || /타이머/.test(n))) {
      const label = cleanLabel(n.replace(d[0], ' ')) || '타이머';
      return { kind: 'timer', ms, label };
    }
  }

  // ----- 지원하지 않는 반복·예외 ("공휴일 빼고", "격주", "매달"): 지어내지 않고 못 한다고 안내 -----
  if (REMIND_WORDS.test(n) || /알람|알림/.test(n)) {
    const un = unsupportedRepeat(n);
    if (un) return { kind: 'unsupported', message: un };
  }

  // ----- 알람: "내일 아침 7시에 깨워줘", "오후 3시 반에 회의 알려줘", "매일 아침 7시", "평일 6시 반", "매주 월요일 9시" -----
  const t = n.match(/(오늘|내일|모레)?\s*(오전|오후|아침|저녁|밤|새벽|낮)?\s*(\d{1,2})시\s*(?:(\d{1,2})분|(반))?\s*(?:에|쯤|까지)?/);
  if (t && REMIND_WORDS.test(n)) {
    let hour = Number(t[3]);
    const minute = t[5] ? 30 : Number(t[4] ?? 0);
    if (hour > 24 || minute > 59) return null;
    const day = t[1] === '내일' ? 1 : t[1] === '모레' ? 2 : 0;
    // 오전/오후가 시각 앞이 아니라 요일 뒤에 올 수도 있음 ("월요일 아침 9시")
    const ampm = t[2] ?? n.match(/(오전|오후|아침|저녁|밤|새벽|낮)\s*\d{1,2}시/)?.[1];
    if ((ampm === '오후' || ampm === '저녁' || ampm === '밤' || ampm === '낮') && hour < 12) hour += 12;
    if ((ampm === '오전' || ampm === '아침' || ampm === '새벽') && hour === 12) hour = 0;
    // "밤 12시"는 자정 (낮 12시가 아님)
    if (ampm === '밤' && (hour === 24 || hour === 12)) hour = 0;
    const days = parseDays(n);
    // 요일로 쓴 붙여 쓴 요일("월수금")만 이름에서 뺌 ("금일 정산"의 "금일"은 그대로)
    const labelOf = () => cleanLabel(n.replace(t[0], ' ').replace(days?.run ? new RegExp(`(^|\\s)(매주)?${days.run}(마다|에)?(?=\\s|$)`) : /$^/, ' ')) || (/깨워/.test(n) ? '기상' : '알람');
    if (days?.rule) {
      // 반복 알람: 오전/오후를 안 말했으면 1~4시는 오후로 (새벽 3시 반복 알람은 드묾), 나머지는 말한 그대로
      if (!ampm && hour >= 1 && hour <= 4) hour += 12;
      return { kind: 'alarm', at: nextOccurrence(days.rule, hour % 24, minute, now.getTime()), label: labelOf(), repeat: days.rule };
    }
    if (days && days.oneDay !== null) {
      // 한 번짜리 요일 알람: 이번 주(또는 다음 주) 그 요일
      if (!ampm && hour >= 1 && hour <= 6) hour += 12;
      const base = new Date(now);
      // 이번 주에서 가장 가까운 그 요일, "다음 주"면 다음 주(월~일)의 그 요일
      const add = days.nextWeek
        ? (((8 - base.getDay()) % 7) || 7) + ((days.oneDay + 6) % 7)
        : (days.oneDay - base.getDay() + 7) % 7;
      const at = new Date(base.getFullYear(), base.getMonth(), base.getDate() + add, hour % 24, minute, 0, 0);
      if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 7);
      return { kind: 'alarm', at: at.getTime(), label: labelOf() };
    }
    const at = new Date(now);
    at.setSeconds(0, 0);
    at.setDate(at.getDate() + day);
    at.setHours(hour % 24, minute);
    if (!ampm && day === 0 && at.getTime() <= now.getTime() && hour < 12) {
      // "7시에"만 말했고 이미 지났으면 같은 날 오후 7시
      at.setHours(hour + 12);
    }
    if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
    const label = cleanLabel(n.replace(t[0], ' ')) || (/깨워/.test(n) ? '기상' : '알람');
    return { kind: 'alarm', at: at.getTime(), label };
  }

  // ----- 간단한 계산 (작은 AI 모델은 곱셈·퍼센트를 자주 틀려서 직접 계산: 12×8을 112라고 답함) -----
  const calc = parseCalc(raw);
  if (calc) return calc;

  // ----- 날짜/시간 (짧은 질문만: "지금 몇 시야", "내일 무슨 요일이야") -----
  if (c.length <= 12) {
    const dayOffset = /내일/.test(c) ? 1 : /모레/.test(c) ? 2 : /어제/.test(c) ? -1 : 0;
    if (/몇시|시간알려|지금시간|현재시간|시간이몇/.test(c)) return { kind: 'time' };
    if (/무슨요일|몇요일|요일이/.test(c)) return { kind: 'weekday', dayOffset };
    // "일주일은 며칠이야"는 날짜가 아니라 기간을 묻는 말
    if (/며칠|몇일|날짜|몇월/.test(c) && !/일주일|한달|일년|1년|한해|이번달은|이달은/.test(c)) return { kind: 'date', dayOffset };
  }
  return null;
}

/** 알람/타이머 이름만 남기기: "회의 알려줘" → "회의" */
function cleanLabel(s: string): string {
  return normalizeSpaces(
    s.replace(REMIND_WORDS, ' ')
      .replace(/(매일|날마다|평일|주중|주말|매주|다음\s*주|이번\s*주|[월화수목금토일]요일(마다|에|과|와|이랑|하고)?|[월화수목금토일]{2,7}(마다|에)|마다)(?=\s|$)/g, ' ')
      // "약 먹으라고" → "약 먹기"
      .replace(/(\S+?)으라고(?=\s|$)/g, '$1기')
      .replace(/(오늘|내일|모레|오전|오후|아침|저녁|밤|새벽|낮|타이머|알람|알림|좀|에|후에|뒤에)(?=\s|$)/g, ' ')
      .replace(/(이?라고|을|를|하라고|하는\s*거)(?=\s|$)/g, ' '),
  ).replace(/^(에|을|를)\s*/, '').trim();
}

// ---------------- 계산 ----------------
const SINO_DIGIT: Record<string, number> = { 영: 0, 공: 0, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
const SMALL_UNIT: Record<string, number> = { 십: 10, 백: 100, 천: 1000 };
const BIG_UNIT: Record<string, number> = { 만: 10_000, 억: 100_000_000 };

/** 한국어·아라비아 숫자 → 수: "96", "15,000", "1만 5천", "만 오천", "이만", "삼십칠", "오천", "일곱". 숫자가 아니면 null */
export function parseKoNumber(text: string): number | null {
  const t = text.replace(/[\s,]/g, '').replace(/원$/, '');
  if (!t) return null;
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  const native = koNumber(t);
  if (native !== null) return native;
  if (!/^[\d영공일이삼사오육칠팔구십백천만억.]+$/.test(t)) return null;
  let total = 0, section = 0, cur: number | null = null;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (/\d/.test(ch)) { const m = t.slice(i).match(/^\d+(\.\d+)?/)!; cur = Number(m[0]); i += m[0].length - 1; continue; }
    if (ch in SINO_DIGIT) { cur = SINO_DIGIT[ch]; continue; }
    if (ch in SMALL_UNIT) { section += (cur ?? 1) * SMALL_UNIT[ch]; cur = null; continue; }
    if (ch in BIG_UNIT) { total += (section + (cur ?? 0) || 1) * BIG_UNIT[ch]; section = 0; cur = null; continue; }
    return null;
  }
  return total + section + (cur ?? 0);
}

const OPS: Array<[RegExp, (a: number, b: number) => number]> = [
  [/곱하기|곱해|×|\*/, (a, b) => a * b],
  [/나누기|나눠|나누면|÷|\//, (a, b) => a / b],
  [/더하기|더해|더하면|플러스|\+/, (a, b) => a + b],
  [/빼기|마이너스/, (a, b) => a - b],
];

/** "십이 곱하기 팔은 얼마야", "백에서 삼십칠을 빼면", "이만 원의 십 퍼센트는", "오천 원짜리 세 개 사면 얼마야" */
export function parseCalc(raw: string): AssistantIntent | null {
  const q = normalizeSpaces(raw.replace(/[?？!.]/g, ' '));
  if (!/(얼마|몇|빼면|더하면|곱하면|나누면|이야|야$|는\?*$)/.test(q) && !/(곱하기|나누기|더하기|빼기|퍼센트|%)/.test(q)) return null;
  const won = /원/.test(q);
  // 조사는 숫자로 읽히지 않을 때만 뗀다 ("십이"의 "이"는 숫자)
  const num = (s: string) => { const t = s.replace(/원/g, '').trim(); return parseKoNumber(t) ?? parseKoNumber(t.replace(/(은|는|을|를|이|가|에|의)$/, '')); };
  const done = (value: number) => (Number.isFinite(value) ? ({ kind: 'calc', value: Math.round(value * 100) / 100, won } as AssistantIntent) : null);
  let m = q.match(/^(.+?)\s*(?:원\s*)?짜리\s*(.+?)\s*개/);
  if (m) { const a = num(m[1]), b = koNumber(m[2].replace(/\s/g, '')) ?? num(m[2]); if (a !== null && b !== null) return done(a * b); }
  m = q.match(/^(.+?)\s*(?:원)?\s*의\s*(.+?)\s*(?:퍼센트|프로|%)/);
  if (m) { const a = num(m[1]), b = num(m[2]); if (a !== null && b !== null) return done((a * b) / 100); }
  m = q.match(/^(.+?)에서\s*(.+?)(?:을|를)?\s*빼/);
  if (m) { const a = num(m[1]), b = num(m[2]); if (a !== null && b !== null) return done(a - b); }
  for (const [re, fn] of OPS) {
    const parts = q.split(re);
    if (parts.length !== 2) continue;
    const a = num(parts[0].trim());
    const b = num(parts[1].trim().replace(/\s*(은|는|이|가|면)?\s*(얼마|몇).*$/, '').replace(/(은|는|이|가|면)$/, '').trim());
    if (a !== null && b !== null) return done(fn(a, b));
  }
  return null;
}

export function answerCalc(i: Extract<AssistantIntent, { kind: 'calc' }>): string {
  const n = i.value.toLocaleString('ko-KR', { maximumFractionDigits: 2 });
  return `${n}${i.won ? '원' : ''}입니다.`;
}

// ---------------- 한국어 답변 ----------------
const WEEK = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
const DAY_WORD: Record<number, string> = { [-1]: '어제는', 0: '오늘은', 1: '내일은', 2: '모레는' };

export function formatTimeKo(d: Date): string {
  const h = d.getHours();
  const m = d.getMinutes();
  const ampm = h < 12 ? '오전' : '오후';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${ampm} ${h12}시${m ? ` ${m}분` : ''}`;
}

export function formatDateKo(d: Date): string {
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEK[d.getDay()]}`;
}

/** 다음 알림까지 남은 시간을 말로: "10분", "1시간 30분" */
export function formatDurationKo(ms: number): string {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return [h && `${h}시간`, m && `${m}분`, !h && sec && `${sec}초`].filter(Boolean).join(' ') || '0초';
}

export function answerTimeIntent(i: AssistantIntent, now: Date = new Date()): string | null {
  if (i.kind === 'time') return `지금은 ${formatTimeKo(now)}입니다.`;
  if (i.kind === 'date' || i.kind === 'weekday') {
    const d = new Date(now);
    d.setDate(d.getDate() + i.dayOffset);
    const word = DAY_WORD[i.dayOffset] ?? '그날은';
    return i.kind === 'weekday' ? `${word} ${WEEK[d.getDay()]}입니다.` : `${word} ${formatDateKo(d)}입니다.`;
  }
  return null;
}

/** 받침에 따라 조사 선택: josa('계산기', '을', '를') → '계산기를' */
export function josa(word: string, withBatchim: string, without: string): string {
  const last = word.trim().slice(-1);
  const code = last.charCodeAt(0) - 0xac00;
  const has = code >= 0 && code < 11172 ? code % 28 !== 0 : /[136780lmnLMN]$/.test(last);
  return word + (has ? withBatchim : without);
}
