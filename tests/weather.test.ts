// 날씨: 동의 전에는 외부 요청 0건, 꺼져 있으면 "꺼져 있습니다"(AI가 지어내지 않음), 켜면 위도·경도(소수 둘째 자리)만 보냄,
// 30분 동안 다시 보내지 않음, 인터넷이 없으면 "가져올 수 없습니다", 날씨 질문 해석과 한국어 답
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseWeatherQuestion, composeWeather, wmoText, deg, weatherUrl, PLACES, WEATHER_OFF, WEATHER_FAIL, type WeatherData } from '../src/shared/weather';
import { createJarvisServer, type JarvisServer } from '../src/server/server';

const ROOT = resolve(__dirname, '..');
const SAMPLE: WeatherData = {
  current: { temperature_2m: 3.4, apparent_temperature: 0.2, weather_code: 0 },
  daily: { time: ['2026-12-03', '2026-12-04', '2026-12-05'], weather_code: [1, 61, 3], temperature_2m_max: [8.2, 6, 4.4], temperature_2m_min: [-2.4, 1, -0.4], precipitation_probability_max: [10, 70, 30] },
};

describe('날씨 질문 해석', () => {
  const cases: Array<[string, string]> = [
    ['오늘 날씨 어때', '0 general'], ['오늘 날씨 어때?', '0 general'], ['날씨 알려줘', '0 general'], ['내일 날씨는?', '1 general'],
    ['모레 날씨 어때', '2 general'], ['내일 비 와?', '1 rain'], ['오늘 비 올까', '0 rain'], ['우산 필요해?', '0 rain'],
    ['내일 눈 와?', '1 rain'], ['지금 밖에 몇 도야', '0 temp'], ['오늘 추워?', '0 temp'], ['내일 더워?', '1 temp'],
    ['주말 날씨 어때', 'range'], ['다음 주 날씨 알려줘', 'range'],
    ['날시를 날씨로 기억해', 'null'], ['점심 메뉴 추천해 줘', 'null'], ['방 온도 몇 도야', 'null'], ['비밀번호 알려줘', 'null'],
  ];
  for (const [t, want] of cases) it(t, () => { const q = parseWeatherQuestion(t); expect(q === null ? 'null' : q === 'range' ? 'range' : `${q.dayOffset} ${q.focus}`).toBe(want); });
});

describe('한국어 답 (실제 자료로만)', () => {
  it('날씨 코드와 기온', () => {
    expect(wmoText(0)).toBe('맑음'); expect(wmoText(61)).toBe('비'); expect(wmoText(82)).toBe('강한 비'); expect(wmoText(73)).toBe('눈'); expect(wmoText(999)).toBe('알 수 없음');
    expect(deg(-2.4)).toBe('영하 2도'); expect(deg(-0.4)).toBe('0도'); expect(deg(8.6)).toBe('9도');
  });
  it('오늘 / 내일 / 비 / 기온', () => {
    expect(composeWeather(SAMPLE, { dayOffset: 0, focus: 'general' }, '서울')).toBe('서울은 지금 맑음, 기온 3도(체감 0도)입니다. 오늘은 대체로 맑음, 최고 8도, 최저 영하 2도, 비 올 확률 10%입니다.');
    expect(composeWeather(SAMPLE, { dayOffset: 1, focus: 'general' }, '대구')).toBe('내일 대구는 비, 최고 6도, 최저 1도, 비 올 확률 70%입니다.');
    expect(composeWeather(SAMPLE, { dayOffset: 1, focus: 'rain' }, '부산')).toBe('내일 부산에 비 올 확률은 70%입니다. 우산을 챙기세요.');
    expect(composeWeather(SAMPLE, { dayOffset: 2, focus: 'rain' }, '부산')).toMatch(/30%입니다\. 작은 우산이/);
    expect(composeWeather(SAMPLE, { dayOffset: 0, focus: 'temp' }, '서울')).toBe('서울은 지금 기온 3도(체감 0도)입니다. 오늘 최고 8도, 최저 영하 2도입니다.');
  });
  it('자료가 없는 날은 지어내지 않음', () => {
    expect(composeWeather({ daily: { ...SAMPLE.daily, time: ['2026-12-03'] } }, { dayOffset: 2, focus: 'general' }, '서울')).toBe(WEATHER_FAIL);
  });
  it('보내는 주소: 위도·경도 소수 둘째 자리와 고정 항목뿐', () => {
    const u = new URL(weatherUrl('https://api.open-meteo.com', 37.56789, 126.97812));
    expect(u.origin + u.pathname).toBe('https://api.open-meteo.com/v1/forecast');
    expect([...u.searchParams.keys()].sort()).toEqual(['current', 'daily', 'forecast_days', 'latitude', 'longitude', 'timezone']);
    expect(u.searchParams.get('latitude')).toBe('37.57');
    expect(u.searchParams.get('longitude')).toBe('126.98');
    for (const p of PLACES) { expect(Math.round(p.lat * 100) / 100).toBe(p.lat); expect(Math.round(p.lon * 100) / 100).toBe(p.lon); }
  });
});

describe('서버: 동의 전 외부 요청 없음, 켜면 위치만, 30분 저장', () => {
  let srv: JarvisServer;
  let dir: string;
  let weather: http.Server, ai: http.Server;
  const wreqs: Array<{ url: string; headers: http.IncomingHttpHeaders }> = [];
  const aiAsked: string[] = [];
  let aiSystem = '';
  let weatherUp = true;
  const api = (path: string, init: RequestInit = {}) => fetch(srv.desktopUrl + path, { ...init, headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' } });
  const chat = async (text: string) => {
    const lines = (await (await api('/api/chat', { method: 'POST', body: JSON.stringify({ text }) })).text()).trim().split('\n').map((l) => JSON.parse(l));
    return lines.find((l) => l.type === 'done') ?? lines.at(-1);
  };
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'jarvis-weather-'));
    weather = http.createServer((req, res) => {
      wreqs.push({ url: req.url!, headers: req.headers });
      if (!weatherUp) { res.statusCode = 503; return res.end('down'); }
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(SAMPLE));
    });
    ai = http.createServer((req, res) => {
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] }));
      let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
        const body = JSON.parse(b); aiAsked.push(body.messages.at(-1).content); aiSystem = body.messages[0].content;
        res.end(JSON.stringify({ message: { content: '맛있는 비빔밥 어떠세요.' }, done: true }) + '\n');
      });
    });
    await Promise.all([weather, ai].map((x) => new Promise<void>((r) => x.listen(0, '127.0.0.1', () => r()))));
    srv = await createJarvisServer({
      dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
      wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, mobilePortOverride: 0, certPortOverride: 0,
      whisperUrl: 'http://127.0.0.1:1', log: () => {}, updateSchedule: false, weatherApiBase: `http://127.0.0.1:${(weather.address() as any).port}`,
    });
    srv.db.updateSection('ai', { ollamaUrl: `http://127.0.0.1:${(ai.address() as any).port}` });
  });
  afterAll(async () => { await srv?.close(); weather?.close(); ai?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('기본은 꺼짐: 날씨를 물어도 외부 요청 0건, AI에도 보내지 않고 "꺼져 있습니다"', async () => {
    const s = await (await api('/api/weather/settings')).json();
    expect(s).toMatchObject({ enabled: false, consentAt: null });
    expect(s.consentText).toMatch(/위도·경도\(소수 둘째 자리\)/);
    for (const q of ['오늘 날씨 어때?', '내일 비 와?', '우산 필요해?']) expect((await chat(q)).reply).toBe(WEATHER_OFF);
    expect((await (await api('/api/weather')).json()).text).toBe(WEATHER_OFF);
    expect(wreqs).toHaveLength(0);
    expect(aiAsked).toEqual([]);
    // 다른 질문은 AI로, AI에는 날씨를 짐작하지 말라고 알려 둠
    expect((await chat('점심 메뉴 추천해 줘')).reply).toBe('맛있는 비빔밥 어떠세요.');
    expect(aiSystem).toMatch(/날씨·기온·비 소식은 따로 알려 주지 않으면 모릅니다/);
    expect(wreqs).toHaveLength(0);
  });

  it('동의 없이 켤 수 없음, iPhone은 켤 수 없음', async () => {
    expect((await api('/api/weather/settings', { method: 'PUT', body: JSON.stringify({ enabled: true, placeId: 'seoul' }) })).status).toBe(400);
    expect((await api('/api/weather/settings', { method: 'PUT', body: JSON.stringify({ enabled: true, consent: true }) })).status).toBe(400); // 지역 없음
    const start = await (await api('/api/pair/start', { method: 'POST' })).json();
    const https = await import('node:https');
    const dev = await new Promise<any>((ok) => { const r = https.request({ host: '127.0.0.1', port: srv.mobileInfo.httpsPort, path: '/api/pair', method: 'POST', rejectUnauthorized: false, headers: { 'content-type': 'application/json' } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => ok(JSON.parse(b))); }); r.end(JSON.stringify({ code: start.code, name: 'p' })); });
    const put = await fetch(srv.desktopUrl + '/api/weather/settings', { method: 'PUT', headers: { 'x-jarvis-token': dev.token, 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true, consent: true, placeId: 'seoul' }) });
    expect(put.status).toBe(403);
    expect(wreqs).toHaveLength(0);
  });

  it('동의하고 켜면 실제 자료로 답함: 위도·경도만 보내고, 30분 동안 다시 보내지 않음', async () => {
    const on = await (await api('/api/weather/settings', { method: 'PUT', body: JSON.stringify({ enabled: true, consent: true, placeId: 'daegu' }) })).json();
    expect(on).toMatchObject({ enabled: true, name: '대구', lat: 35.87, lon: 128.6 });
    expect((await chat('오늘 날씨 어때?')).reply).toBe('대구는 지금 맑음, 기온 3도(체감 0도)입니다. 오늘은 대체로 맑음, 최고 8도, 최저 영하 2도, 비 올 확률 10%입니다.');
    expect((await chat('내일 비 와?')).reply).toBe('내일 대구에 비 올 확률은 70%입니다. 우산을 챙기세요.');
    expect((await chat('주말 날씨 어때')).reply).toMatch(/오늘, 내일, 모레까지만/);
    expect(wreqs).toHaveLength(1); // 세 질문에 한 번만
    const u = new URL(wreqs[0].url, 'http://x');
    expect([...u.searchParams.keys()].sort()).toEqual(['current', 'daily', 'forecast_days', 'latitude', 'longitude', 'timezone']);
    expect([u.searchParams.get('latitude'), u.searchParams.get('longitude')]).toEqual(['35.87', '128.60']);
    // 기기·사용자 정보·토큰은 보내지 않음
    const h = wreqs[0].headers;
    expect(h['x-jarvis-token']).toBeUndefined(); expect(h.cookie).toBeUndefined(); expect(JSON.stringify(h)).not.toMatch(/iphone|jarvis|desktop/i);
    expect(aiAsked).toEqual(['점심 메뉴 추천해 줘']); // 날씨 질문은 AI로 가지 않음
    const hist = srv.db.recentHistory(20).map((r) => r.text);
    expect(hist).toContain('내일 비 와?');
  });

  it('지역을 바꾸면 새로 가져옴, 끄면 다시 외부 요청 없음', async () => {
    await api('/api/weather/settings', { method: 'PUT', body: JSON.stringify({ placeId: 'busan' }) });
    expect((await chat('오늘 날씨')).reply).toMatch(/^부산은 지금/);
    expect(wreqs).toHaveLength(2);
    await api('/api/weather/settings', { method: 'PUT', body: JSON.stringify({ enabled: false }) });
    expect((await chat('오늘 날씨 어때')).reply).toBe(WEATHER_OFF);
    expect(wreqs).toHaveLength(2);
    // 다시 켤 때는 이미 동의했으므로 동의 없이 켜짐
    expect((await api('/api/weather/settings', { method: 'PUT', body: JSON.stringify({ enabled: true }) })).status).toBe(200);
  });

  it('날씨 서비스에 닿지 않으면 "가져올 수 없습니다" (지어내지 않음)', async () => {
    weatherUp = false;
    await api('/api/weather/settings', { method: 'PUT', body: JSON.stringify({ placeId: 'jeju' }) }); // 저장된 결과를 비움
    expect((await chat('오늘 날씨 어때')).reply).toBe(WEATHER_FAIL);
    expect((await (await api('/api/weather')).json())).toMatchObject({ ok: false, text: WEATHER_FAIL });
    weatherUp = true;
  });
});
