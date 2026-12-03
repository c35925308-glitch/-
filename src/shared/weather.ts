// 날씨 (사용자가 동의하고 켰을 때만). 무료·키 없는 Open-Meteo를 쓰고, 보내는 것은 고른 지역의 위도·경도(소수 둘째 자리)뿐.
// 날씨 질문은 AI에 보내지 않고 여기서 답한다 → 꺼져 있으면 "꺼져 있습니다", 실제 자료가 없으면 지어내지 않음.

import { josa } from './assistant';

export interface Place { id: string; name: string; lat: number; lon: number }

/** 고를 수 있는 지역 (시 단위, 시청 근처 좌표를 소수 둘째 자리로) */
export const PLACES: Place[] = [
  { id: 'seoul', name: '서울', lat: 37.57, lon: 126.98 },
  { id: 'busan', name: '부산', lat: 35.18, lon: 129.08 },
  { id: 'daegu', name: '대구', lat: 35.87, lon: 128.6 },
  { id: 'incheon', name: '인천', lat: 37.46, lon: 126.71 },
  { id: 'gwangju', name: '광주', lat: 35.16, lon: 126.85 },
  { id: 'daejeon', name: '대전', lat: 36.35, lon: 127.38 },
  { id: 'ulsan', name: '울산', lat: 35.54, lon: 129.31 },
  { id: 'sejong', name: '세종', lat: 36.48, lon: 127.29 },
  { id: 'suwon', name: '수원', lat: 37.26, lon: 127.03 },
  { id: 'seongnam', name: '성남', lat: 37.42, lon: 127.13 },
  { id: 'goyang', name: '고양', lat: 37.66, lon: 126.83 },
  { id: 'yongin', name: '용인', lat: 37.24, lon: 127.18 },
  { id: 'changwon', name: '창원', lat: 35.23, lon: 128.68 },
  { id: 'cheongju', name: '청주', lat: 36.64, lon: 127.49 },
  { id: 'jeonju', name: '전주', lat: 35.82, lon: 127.15 },
  { id: 'cheonan', name: '천안', lat: 36.82, lon: 127.11 },
  { id: 'pohang', name: '포항', lat: 36.02, lon: 129.34 },
  { id: 'gimhae', name: '김해', lat: 35.23, lon: 128.89 },
  { id: 'chuncheon', name: '춘천', lat: 37.88, lon: 127.73 },
  { id: 'wonju', name: '원주', lat: 37.34, lon: 127.92 },
  { id: 'gangneung', name: '강릉', lat: 37.75, lon: 128.88 },
  { id: 'andong', name: '안동', lat: 36.57, lon: 128.73 },
  { id: 'mokpo', name: '목포', lat: 34.81, lon: 126.39 },
  { id: 'yeosu', name: '여수', lat: 34.76, lon: 127.66 },
  { id: 'jeju', name: '제주', lat: 33.5, lon: 126.53 },
  { id: 'seogwipo', name: '서귀포', lat: 33.25, lon: 126.56 },
];

/** 위도·경도는 소수 둘째 자리까지만 (약 1km: 시·구 수준) */
export const round2 = (x: number) => Math.round(x * 100) / 100;

/** 켜기 전에 보여 주는 안내 (그대로 화면에) */
export const WEATHER_CONSENT_TEXT = '날씨를 가져오려고 고른 지역(시·구 수준)의 위도·경도(소수 둘째 자리)를 날씨 서비스 Open-Meteo(open-meteo.com, 무료)로 보냅니다. 음성, 대화 내용, 기기 정보는 보내지 않습니다. 결과는 30분 동안 이 PC에 저장해 같은 질문에는 다시 보내지 않습니다.';
export const WEATHER_OFF = '날씨 기능이 꺼져 있습니다. 제어판에서 켤 수 있습니다.';
export const WEATHER_FAIL = '날씨를 가져올 수 없습니다. 인터넷 연결을 확인해 주세요.';
export const WEATHER_TTL_MS = 30 * 60000;

export type WeatherFocus = 'general' | 'rain' | 'temp';
export interface WeatherQuestion { dayOffset: number; focus: WeatherFocus }

/** 날씨 질문인지: "오늘 날씨 어때", "내일 비 와?", "우산 필요해?", "지금 몇 도야", "모레 추워?" */
export function parseWeatherQuestion(text: string): WeatherQuestion | 'range' | null {
  const c = text.replace(/[\s.!?~]/g, '');
  if (!c || c.length > 40) return null;
  if (/기억|사전|로고쳐|라고들|라고알아/.test(c)) return null; // 발음 사전 명령 ("날시를 날씨로 기억해")
  const rain = /비(가)?(와|오|올|내리|내릴|온대|소식)|우산|눈(이)?(와|오|올|내리)|강수/.test(c);
  const temp = /기온|온도|몇도|춥|추워|추울|더워|덥|더울|쌀쌀/.test(c);
  const weather = /날씨|일기예보|예보/.test(c);
  if (!weather && !rain && !temp) return null;
  // 기온 표현은 날씨 질문일 때만 (예: "방 온도 몇 도야"는 알 수 없으니 제외하지 않고 날씨로 답하지 않음)
  if (!weather && !rain && temp && !/(오늘|내일|모레|지금|밖|바깥|아침|저녁|낮|밤)/.test(c)) return null;
  if (/이번주|다음주|주말|글피|일주일/.test(c)) return 'range';
  const dayOffset = /모레/.test(c) ? 2 : /내일/.test(c) ? 1 : 0;
  return { dayOffset, focus: rain ? 'rain' : temp && !weather ? 'temp' : 'general' };
}

/** WMO 날씨 코드 → 한국어 */
export function wmoText(code: number): string {
  if (code === 0) return '맑음';
  if (code === 1) return '대체로 맑음';
  if (code === 2) return '구름 조금';
  if (code === 3) return '흐림';
  if (code === 45 || code === 48) return '안개';
  if (code >= 51 && code <= 57) return '이슬비';
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return code === 65 || code === 82 ? '강한 비' : '비';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return '눈';
  if (code === 95 || code === 96 || code === 99) return '뇌우';
  return '알 수 없음';
}

export interface WeatherData {
  current?: { temperature_2m: number; apparent_temperature?: number; weather_code: number };
  daily: { time: string[]; weather_code: number[]; temperature_2m_max: number[]; temperature_2m_min: number[]; precipitation_probability_max?: Array<number | null> };
}

/** 기온 말하기: -2 → "영하 2도" */
export function deg(x: number): string {
  const r = Math.round(x);
  return r < 0 ? `영하 ${-r}도` : `${r === 0 ? 0 : r}도`;
}

/** 실제 자료로만 답을 만든다 (자료에 없는 날·값은 말하지 않음) */
export function composeWeather(d: WeatherData, q: WeatherQuestion, place: string): string {
  const i = q.dayOffset;
  const day = i === 0 ? '오늘' : i === 1 ? '내일' : '모레';
  if (!d?.daily?.time || i >= d.daily.time.length) return WEATHER_FAIL;
  const p = josa(place, '은', '는');
  const hi = d.daily.temperature_2m_max[i], lo = d.daily.temperature_2m_min[i];
  const pop = d.daily.precipitation_probability_max?.[i];
  const sky = wmoText(d.daily.weather_code[i]);
  if (q.focus === 'rain') {
    if (typeof pop !== 'number') return `${day} ${place}의 비 소식은 알 수 없습니다. 하늘은 ${sky}입니다.`;
    const advice = pop >= 50 ? '우산을 챙기세요.' : pop >= 20 ? '작은 우산이 있으면 좋겠습니다.' : '우산은 필요 없겠습니다.';
    return `${day} ${place}에 비 올 확률은 ${pop}%입니다. ${advice}`;
  }
  const c = i === 0 ? d.current : undefined;
  const feel = c && typeof c.apparent_temperature === 'number' && Math.abs(c.apparent_temperature - c.temperature_2m) >= 2 ? `(체감 ${deg(c.apparent_temperature)})` : '';
  const range = `최고 ${deg(hi)}, 최저 ${deg(lo)}`;
  if (q.focus === 'temp') {
    return c ? `${p} 지금 기온 ${deg(c.temperature_2m)}${feel}입니다. 오늘 ${range}입니다.` : `${day} ${p} ${range}입니다.`;
  }
  const popText = typeof pop === 'number' ? `, 비 올 확률 ${pop}%` : '';
  return c
    ? `${p} 지금 ${wmoText(c.weather_code)}, 기온 ${deg(c.temperature_2m)}${feel}입니다. 오늘은 ${sky}, ${range}${popText}입니다.`
    : `${day} ${p} ${sky}, ${range}${popText}입니다.`;
}

/** Open-Meteo 요청 주소: 위도·경도(소수 둘째 자리)와 고정된 항목만 */
export function weatherUrl(base: string, lat: number, lon: number): string {
  const q = new URLSearchParams({
    latitude: round2(lat).toFixed(2), longitude: round2(lon).toFixed(2),
    current: 'temperature_2m,apparent_temperature,weather_code',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    timezone: 'auto', forecast_days: '3',
  });
  return `${base.replace(/\/+$/, '')}/v1/forecast?${q}`;
}
