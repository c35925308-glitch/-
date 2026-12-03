// 알람·일정: 한국어 시간 표현 50개 이상(반복·요일·일정 묻기·못 하는 표현), 다음 회차 계산(서머타임 포함), 다시 알림·그만,
// 서버: 반복 알람 저장·고치기·다시 알림, PC가 꺼져 있던 동안 여러 번 놓쳐도 한 번만 알림, 예전 데이터베이스 이어 쓰기
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import initSqlJs from 'sql.js';
import WebSocket from 'ws';
import { build } from 'esbuild';
import { parseAssistantIntent } from '../src/shared/assistant';
import { nextOccurrence, normalizeRepeat, describeRepeat, parseAlarmResponse, remindersOnDay, answerSchedule, ruleDays } from '../src/shared/reminders';
import { createJarvisServer, type JarvisServer } from '../src/server/server';
import { JarvisDB } from '../src/server/db';

const ROOT = resolve(__dirname, '..');
const WASM = join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
// 기준 시각: 2026년 12월 2일 수요일 오전 10시 (이 PC의 지역 시간)
const NOW = new Date(2026, 11, 2, 10, 0);
const W = ['일', '월', '화', '수', '목', '금', '토'];
const fmt = (ms: number) => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()}(${W[d.getDay()]}) ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const show = (t: string) => {
  const i = parseAssistantIntent(t, NOW);
  if (!i) return 'null';
  if (i.kind === 'alarm') return `알람 ${fmt(i.at)}${i.repeat ? ' ' + i.repeat : ''} "${i.label}"`;
  if (i.kind === 'timer') return `타이머 ${i.ms / 60000}분 "${i.label}"`;
  if (i.kind === 'reminder_list') return `일정 ${i.dayOffset ?? '전체'}`;
  if (i.kind === 'unsupported') return '못함';
  return i.kind;
};

describe('한국어 시간 표현 (기준: 12/2 수요일 오전 10시)', () => {
  it('기준 날짜가 수요일', () => expect(NOW.getDay()).toBe(3));
  const cases: Array<[string, string]> = [
    // 반복 알람
    ['매일 아침 7시에 깨워줘', '알람 12/3(목) 07:00 daily "기상"'],
    ['매일 밤 10시에 약 먹으라고 알려줘', '알람 12/2(수) 22:00 daily "약 먹기"'],
    ['날마다 7시 반에 강아지 산책 알려줘', '알람 12/3(목) 07:30 daily "강아지 산책"'],
    ['매일 3시에 간식 알려줘', '알람 12/2(수) 15:00 daily "간식"'],
    ['평일 6시 반에 깨워줘', '알람 12/3(목) 06:30 weekdays "기상"'],
    ['주중 오전 9시에 출근 알려줘', '알람 12/3(목) 09:00 weekdays "출근"'],
    ['평일 아침 여섯 시 반에 깨워줘', '알람 12/3(목) 06:30 weekdays "기상"'],
    ['주말 10시에 운동 알려줘', '알람 12/5(토) 10:00 weekends "운동"'],
    ['토일 9시에 깨워줘', '알람 12/5(토) 09:00 weekends "기상"'],
    ['매주 월요일 9시에 회의 알려줘', '알람 12/7(월) 09:00 days:1 "회의"'],
    ['월요일마다 아침 8시에 분리수거 알려줘', '알람 12/7(월) 08:00 days:1 "분리수거"'],
    ['매주 수요일 오후 2시에 알려줘', '알람 12/2(수) 14:00 days:3 "알람"'],
    ['매주 수요일 아침 9시에 알려줘', '알람 12/9(수) 09:00 days:3 "알람"'],
    ['월수금 7시에 약 먹으라고 알려줘', '알람 12/4(금) 07:00 days:1,3,5 "약 먹기"'],
    ['월수금마다 7시에 운동 알려줘', '알람 12/4(금) 07:00 days:1,3,5 "운동"'],
    ['매주 화목 오후 6시에 학원 알려줘', '알람 12/3(목) 18:00 days:2,4 "학원"'],
    ['화요일과 목요일 저녁 7시에 요가 알려줘', '알람 12/3(목) 19:00 days:2,4 "요가"'],
    ['매주 일요일 오전 11시에 화분 물 주기 알려줘', '알람 12/6(일) 11:00 days:0 "화분 물 주기"'],
    ['매주 토요일 밤 9시에 알려줘', '알람 12/5(토) 21:00 days:6 "알람"'],
    ['월화수목금 7시에 깨워줘', '알람 12/3(목) 07:00 weekdays "기상"'],
    // 한 번짜리 요일
    ['금요일 3시에 회의 알려줘', '알람 12/4(금) 15:00 "회의"'],
    ['금요일 저녁 8시에 금일 정산 알려줘', '알람 12/4(금) 20:00 "금일 정산"'],
    ['다음 주 월요일 9시에 병원 알려줘', '알람 12/7(월) 09:00 "병원"'],
    ['다음 주 수요일 오후 2시에 알려줘', '알람 12/9(수) 14:00 "알람"'],
    ['수요일 오후 2시에 알려줘', '알람 12/2(수) 14:00 "알람"'],
    ['수요일 아침 9시에 알려줘', '알람 12/9(수) 09:00 "알람"'],
    ['토요일 아침 10시에 깨워줘', '알람 12/5(토) 10:00 "기상"'],
    ['일요일 오후 1시에 엄마 생신 알려줘', '알람 12/6(일) 13:00 "엄마 생신"'],
    // 기존 한 번짜리 알람·타이머
    ['내일 아침 7시에 깨워줘', '알람 12/3(목) 07:00 "기상"'],
    ['모레 오후 4시에 택배 알려줘', '알람 12/4(금) 16:00 "택배"'],
    ['오후 3시 반에 회의 알려줘', '알람 12/2(수) 15:30 "회의"'],
    ['7시에 알려줘', '알람 12/2(수) 19:00 "알람"'],
    ['일곱 시 삼십 분에 알려줘', '알람 12/2(수) 19:30 "알람"'],
    ['오전 11시 15분에 알려줘', '알람 12/2(수) 11:15 "알람"'],
    ['밤 12시에 알려줘', '알람 12/3(목) 00:00 "알람"'],
    ['새벽 5시에 깨워줘', '알람 12/3(목) 05:00 "기상"'],
    ['10분 뒤에 알려줘', '타이머 10분 "타이머"'],
    ['1시간 반 후에 빨래 알려줘', '타이머 90분 "빨래"'],
    ['30초 타이머', '타이머 0.5분 "타이머"'],
    ['5분 타이머', '타이머 5분 "타이머"'],
    // 일정 묻기
    ['오늘 일정 뭐 있어', '일정 0'],
    ['오늘 일정 뭐 있어?', '일정 0'],
    ['내일 알람 뭐야', '일정 1'],
    ['내일 일정 알려줘', '일정 1'],
    ['모레 일정 알려줘', '일정 2'],
    ['오늘 알람 있어', '일정 0'],
    ['내일 알람 몇 개야', '일정 1'],
    ['알람 뭐 있어', '일정 전체'],
    ['일정 목록', '일정 전체'],
    // 못 하는 것은 못 한다고
    ['공휴일 빼고 매일 7시에 깨워줘', '못함'],
    ['매일 7시에 깨워줘 모레 빼고', '못함'],
    ['휴일 제외하고 평일 7시에 알려줘', '못함'],
    ['격주 월요일 9시에 알려줘', '못함'],
    ['매달 1일에 알려줘', '못함'],
    ['매년 생일에 알려줘', '못함'],
    // 알람이 아닌 말
    ['월요일 좋아', 'null'],
    ['매일 운동하는 게 좋을까', 'null'],
  ];
  it(`표현 ${cases.length}개`, () => expect(cases.length).toBeGreaterThanOrEqual(50));
  for (const [t, want] of cases) it(t, () => expect(show(t)).toBe(want));
  it('못 하는 표현은 이유와 대신 할 방법을 말함 (지어내지 않음)', () => {
    const i = parseAssistantIntent('공휴일 빼고 매일 7시에 깨워줘', NOW) as any;
    expect(i.message).toMatch(/공휴일은 아직 구분하지 못합니다/);
    expect((parseAssistantIntent('격주 월요일 9시에 알려줘', NOW) as any).message).toMatch(/매주 반복으로/);
  });
});

describe('알람이 울린 뒤의 대답', () => {
  const cases: Array<[string, string]> = [
    ['5분 뒤에 다시', 'snooze 5'], ['10분 있다가 다시 알려줘', 'snooze 10'], ['오 분 뒤에 다시 깨워줘', 'snooze 5'],
    ['십 분 후에 다시', 'snooze 10'], ['다시 알려줘', 'snooze 5'], ['조금 있다가 다시 깨워줘', 'snooze 5'], ['5분만', 'snooze 5'],
    ['그만', 'stop'], ['알았어', 'stop'], ['일어났어', 'stop'], ['알람 꺼', 'stop'], ['꺼 줘', 'stop'],
    ['오늘 날씨 어때', 'null'], ['90분 뒤에 다시', 'null'],
  ];
  for (const [t, want] of cases) it(t, () => { const r = parseAlarmResponse(t); expect(r ? (r.kind === 'snooze' ? `snooze ${r.minutes}` : 'stop') : 'null').toBe(want); });
});

describe('반복 규칙과 다음 회차', () => {
  it('정리와 설명', () => {
    expect(normalizeRepeat('days:5,1,3,1')).toBe('days:1,3,5');
    expect(normalizeRepeat('days:1,2,3,4,5')).toBe('weekdays');
    expect(normalizeRepeat('days:0,6')).toBe('weekends');
    expect(normalizeRepeat('days:0,1,2,3,4,5,6')).toBe('daily');
    for (const bad of ['days:', 'days:9', 'hourly', 5, null]) expect(normalizeRepeat(bad), String(bad)).toBe('');
    expect(describeRepeat('days:0,1,3')).toBe('매주 월·수·일');
    expect(describeRepeat('weekdays')).toBe('평일');
    expect(ruleDays('')).toBeNull();
  });
  it('평일 알람: 금요일 다음은 월요일', () => {
    expect(fmt(nextOccurrence('weekdays', 7, 0, new Date(2026, 11, 4, 8, 0).getTime()))).toBe('12/7(월) 07:00');
    expect(fmt(nextOccurrence('weekends', 9, 0, new Date(2026, 11, 6, 10, 0).getTime()))).toBe('12/12(토) 09:00');
    // 정확히 그 시각이면 다음 회차
    expect(fmt(nextOccurrence('daily', 7, 0, new Date(2026, 11, 2, 7, 0).getTime()))).toBe('12/3(목) 07:00');
  });
  it('서머타임: 시간이 바뀌는 날에도 지역 시각 7시 그대로 (미국 동부 2026-03-08)', async () => {
    const lib = join(ROOT, 'node_modules', '.cache', 'reminders-tz.cjs');
    await build({ entryPoints: [join(ROOT, 'src/shared/reminders.ts')], outfile: lib, bundle: true, format: 'cjs', platform: 'node', logLevel: 'error' });
    const out = execFileSync(process.execPath, ['-e', `const r=require(${JSON.stringify(lib)});const from=new Date(2026,2,7,12,0).getTime();const a=r.nextOccurrence('daily',7,0,from);const d=new Date(a);console.log(JSON.stringify({h:d.getHours(),m:d.getMinutes(),day:d.getDate(),gap:(a-new Date(2026,2,7,7,0).getTime())/3600000,tz:Intl.DateTimeFormat().resolvedOptions().timeZone}))`], { env: { ...process.env, TZ: 'America/New_York' } }).toString();
    const r = JSON.parse(out);
    expect(r.tz).toBe('America/New_York');
    expect(r).toMatchObject({ h: 7, m: 0, day: 8 });
    expect(r.gap).toBe(23); // 24시간을 더했다면 8시가 됐을 것
  });
});

describe('그날 일정', () => {
  const now = NOW.getTime();
  const rs = [
    { id: 1, kind: 'alarm', label: '기상', due: new Date(2026, 11, 3, 7, 0).getTime(), repeat: 'daily' },
    { id: 2, kind: 'alarm', label: '회의', due: new Date(2026, 11, 2, 15, 0).getTime(), repeat: '' },
    { id: 3, kind: 'alarm', label: '요가', due: new Date(2026, 11, 3, 19, 0).getTime(), repeat: 'days:2,4' },
    { id: 4, kind: 'timer', label: '빨래', due: now + 30 * 60000, repeat: '' },
  ];
  it('오늘: 지난 반복 알람(7시)은 빼고, 한 번짜리와 타이머', () => {
    expect(remindersOnDay(rs, 0, now).map((x) => x.r.label)).toEqual(['빨래', '회의']);
    expect(answerSchedule(rs, 0, now)).toBe('오늘 알람이 2개 있습니다. 오전 10시 30분 빨래, 오후 3시 회의.');
  });
  it('내일(목): 매일 기상 + 화·목 요가', () => {
    expect(answerSchedule(rs, 1, now)).toBe('내일 알람이 2개 있습니다. 오전 7시 기상(매일), 오후 7시 요가(매주 화·목).');
  });
  it('모레(금): 매일 기상만, 없으면 없다고', () => {
    expect(remindersOnDay(rs, 2, now).map((x) => x.r.label)).toEqual(['기상']);
    expect(answerSchedule([], 1, now)).toBe('내일은 예약된 알람이나 일정이 없습니다.');
    expect(answerSchedule([], 0, now)).toBe('오늘은 남은 알람이나 일정이 없습니다.');
  });
});

describe('서버: 반복 알람', () => {
  let srv: JarvisServer;
  let dir: string;
  const api = (path: string, init: RequestInit = {}) => fetch(srv.desktopUrl + path, { ...init, headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' } });
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-repeat-'));
    srv = await createJarvisServer({ dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null, wasmPath: WASM, desktopPort: 0, enableMobile: false, whisperUrl: 'http://127.0.0.1:1', log: () => {}, updateSchedule: false });
  });
  afterAll(async () => { await srv?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('저장하면 다음 회차로, 반복 규칙·시각을 화면에서 고침, 끄기', async () => {
    const past = new Date(); past.setHours(0, 1, 0, 0); // 오늘 0시 1분 (이미 지남)
    const r = await (await api('/api/reminders', { method: 'POST', body: JSON.stringify({ kind: 'alarm', label: '기상', due: past.getTime() + 60000, repeat: 'days:0,1,2,3,4,5,6' }) })).json();
    expect(r.repeat).toBe('daily');
    expect(r.due).toBeGreaterThan(Date.now());
    expect(new Date(r.due).getHours()).toBe(0);
    const u = await (await api(`/api/reminders/${r.id}`, { method: 'PUT', body: JSON.stringify({ repeat: 'weekdays', time: '06:30' }) })).json();
    expect(u.repeat).toBe('weekdays');
    expect([new Date(u.due).getHours(), new Date(u.due).getMinutes()]).toEqual([6, 30]);
    expect([1, 2, 3, 4, 5]).toContain(new Date(u.due).getDay());
    expect((await api(`/api/reminders/${r.id}`, { method: 'PUT', body: JSON.stringify({ time: '25:00' }) })).status).toBe(400);
    // 타이머에는 반복이 붙지 않음
    const t = await (await api('/api/reminders', { method: 'POST', body: JSON.stringify({ kind: 'timer', label: 't', ms: 60000, repeat: 'daily' }) })).json();
    expect(t.repeat).toBe('');
    await api(`/api/reminders/${r.id}`, { method: 'DELETE' });
    await api(`/api/reminders/${t.id}`, { method: 'DELETE' });
    expect(await (await api('/api/reminders')).json()).toEqual([]);
  });

  it('다시 알림: 5분 뒤 한 번 더 (반복 알람 자체는 그대로), 1~60분만', async () => {
    const r = await (await api('/api/reminders', { method: 'POST', body: JSON.stringify({ kind: 'alarm', label: '기상', due: Date.now() + 3600000, repeat: 'daily' }) })).json();
    const s = await (await api(`/api/reminders/${r.id}/snooze`, { method: 'POST', body: JSON.stringify({ minutes: 5 }) })).json();
    expect(s).toMatchObject({ kind: 'timer', label: '기상 (다시 알림)', repeat: '' });
    expect(Math.abs(s.due - (Date.now() + 5 * 60000))).toBeLessThan(3000);
    const s2 = await (await api(`/api/reminders/${s.id}/snooze`, { method: 'POST', body: '{}' })).json();
    expect(s2.label).toBe('기상 (다시 알림)'); // "(다시 알림)"이 겹쳐 붙지 않음
    expect((await api(`/api/reminders/${r.id}/snooze`, { method: 'POST', body: JSON.stringify({ minutes: 600 }) })).status).toBe(400);
    expect((await api('/api/reminders/99999/snooze', { method: 'POST', body: '{}' })).status).toBe(404);
    await api('/api/reminders', { method: 'DELETE' });
  });
});

describe('PC가 꺼져 있던 동안 놓친 반복 알람', () => {
  it('3번 놓쳤어도 "놓친 알림" 한 번만, 다음 회차로 옮기고 기록은 쌓지 않음 / 12시간 넘게 지난 것은 조용히 다음 회차로', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-missed-'));
    try {
      const db = await JarvisDB.open(join(dir, 'jarvis.db'), WASM, null, null);
      // 매일 알람: 마지막으로 울린 뒤 PC가 꺼져 그저께·어제·오늘(30분 전) 세 번 지남
      const h = new Date(); h.setMinutes(h.getMinutes() - 30, 0, 0);
      const before = new Date(h); before.setDate(before.getDate() - 2);
      db.addReminder('alarm', '약', before.getTime(), 'desktop', 'daily');
      // 가장 최근 회차도 20시간 전인 반복 알람 (매일 같은 시각) → 조용히 다음 회차로
      const old = new Date(); old.setHours(old.getHours() - 20, 0, 0, 0);
      const oldBefore = new Date(old); oldBefore.setDate(oldBefore.getDate() - 3);
      db.addReminder('alarm', '오래된 반복', oldBefore.getTime(), 'desktop', 'daily');
      db.flush();
      const srv = await createJarvisServer({ dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null, wasmPath: WASM, desktopPort: 0, enableMobile: false, whisperUrl: 'http://127.0.0.1:1', log: () => {}, updateSchedule: false });
      try {
        const got: any[] = [];
        const ws = new WebSocket(srv.desktopUrl.replace('http', 'ws') + '/ws?token=' + srv.desktopToken);
        ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.type === 'reminder') got.push(m); });
        await new Promise((r) => ws.once('open', r));
        await expect.poll(() => got.length, { timeout: 5000 }).toBe(1);
        await new Promise((r) => setTimeout(r, 2500)); // 더 오지 않는지
        expect(got).toHaveLength(1);
        expect(got[0]).toMatchObject({ missed: true, reminder: { label: '약', repeat: 'daily' } });
        const pending = srv.db.pendingReminders();
        expect(pending.map((r) => r.label).sort()).toEqual(['약', '오래된 반복']);
        for (const r of pending) expect(r.due).toBeGreaterThan(Date.now());
        expect(new Date(pending.find((r) => r.label === '약')!.due).getMinutes()).toBe(h.getMinutes());
        ws.close();
      } finally { await srv.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 20000);
});

describe('예전 데이터베이스 이어 쓰기', () => {
  it('repeat 칸이 없던 알람 표에 칸을 추가하고 기존 알람은 그대로', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-migrate-'));
    try {
      const SQL = await initSqlJs({ locateFile: () => WASM });
      const old = new SQL.Database();
      old.run("CREATE TABLE reminders (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, label TEXT NOT NULL, due INTEGER NOT NULL, created INTEGER NOT NULL, fired INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'desktop')");
      old.run('INSERT INTO reminders(kind,label,due,created) VALUES (?,?,?,?)', ['alarm', '예전 알람', Date.now() + 3600000, Date.now()]);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'jarvis.db'), Buffer.from(old.export()));
      const db = await JarvisDB.open(join(dir, 'jarvis.db'), WASM, null, null);
      expect(db.pendingReminders()).toMatchObject([{ label: '예전 알람', repeat: '' }]);
      expect(db.addReminder('alarm', '새 알람', Date.now() + 7200000, 'desktop', 'daily').repeat).toBe('daily');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
