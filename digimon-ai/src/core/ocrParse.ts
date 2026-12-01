// OCR 결과 문자열에서 게임 수치를 읽는 해석기 (순수 함수, 테스트 가능)

/** OCR에서 자주 틀리는 글자를 숫자로 교정 */
export function fixDigits(s: string): string {
  return s
    .replace(/[Oo○]/g, '0')
    .replace(/[Il|!]/g, '1')
    .replace(/[Ss]/g, (m, i, str) => (/\d/.test(str[i - 1] ?? '') || /\d/.test(str[i + 1] ?? '') ? '5' : m))
    .replace(/[Bb]/g, (m, i, str) => (/\d/.test(str[i - 1] ?? '') && /\d/.test(str[i + 1] ?? '') ? '8' : m))
    .replace(/[，]/g, ',')
    .replace(/[．。]/g, '.');
}

function normalize(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** "Lv. 45", "LV45", "레벨 45", "Lv 1O5" → 45 / 105 */
export function parseLevel(text: string, max = 150): number | undefined {
  const t = normalize(text);
  const m = t.match(/(?:l\s*v|레\s*벨|lev(?:el)?)\s*[.:]?\s*([0-9OoIl|]{1,3})/i);
  const raw = m ? m[1] : t.match(/^\s*([0-9]{1,3})\s*$/)?.[1];
  if (!raw) return undefined;
  const n = Number(fixDigits(raw));
  return Number.isInteger(n) && n >= 1 && n <= max ? n : undefined;
}

/** "1,234 / 5,678" → {cur, max, ratio} */
export function parseFraction(text: string): { cur: number; max: number; ratio: number } | undefined {
  const t = fixDigits(normalize(text)).replace(/\s/g, '');
  const m = t.match(/([0-9][0-9,]*)\/([0-9][0-9,]*)/);
  if (!m) return undefined;
  const cur = Number(m[1].replace(/,/g, ''));
  const max = Number(m[2].replace(/,/g, ''));
  if (!Number.isFinite(cur) || !Number.isFinite(max) || max <= 0 || cur > max * 1.05) return undefined;
  return { cur, max, ratio: Math.min(1, cur / max) };
}

/** "EXP 45.32%" "45.3 %" → 45.32 */
export function parseExpPercent(text: string): number | undefined {
  const t = fixDigits(normalize(text));
  const m = t.match(/([0-9]{1,3}(?:[.,][0-9]{1,4})?)\s*%/);
  if (!m) return undefined;
  const n = Number(m[1].replace(',', '.'));
  return n >= 0 && n <= 100 ? n : undefined;
}

/** 대상 몬스터: "Lv.32 고츠몬" / "고츠몬 Lv 32" */
export function parseTarget(text: string): { name: string; level?: number } | undefined {
  const t = normalize(text);
  if (!t) return undefined;
  const lv = parseLevel(t);
  const name = t
    .replace(/(?:l\s*v|레\s*벨|lev(?:el)?)\s*[.:]?\s*[0-9OoIl|]{1,3}/i, '')
    .replace(/[^\p{L}\p{N}\s\-]/gu, '')
    .trim();
  if (name.length < 2) return undefined;
  return { name, level: lv };
}

/** 물약 수량: 아이콘 옆 숫자들 중 가장 큰 값 (예: "x125", "125") */
export function parsePotionCount(text: string): number | undefined {
  const nums = [...fixDigits(text).matchAll(/[x×]?\s*([0-9]{1,4})/gi)].map((m) => Number(m[1]));
  if (!nums.length) return undefined;
  return Math.max(...nums);
}

// "획득"은 OCR에서 "획톡", "획둑", "회득", "휙득" 등으로 자주 잘못 읽히므로 비슷한 글자도 허용
const GET = '(?:[획휙확회]\\s*[득톡둑특륵득]|얻었|습\\s*[득톡둑])';
const ITEM_PATTERNS = [
  new RegExp('\\[?([^\\]\\n]{2,30})\\]?\\s*(?:을|를|올|률)?\\s*' + GET),
  new RegExp(GET + '\\s*[:：]\\s*\\[?([^\\]\\n]{2,30})\\]?'),
  /(?:obtained|acquired|you got)\s*:?\s*\[?([^\]\n]{2,30})\]?/i,
];

/** 채팅/시스템 로그에서 아이템 획득 문구 추출 */
export function parseItemLines(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    for (const re of ITEM_PATTERNS) {
      const m = line.match(re);
      if (m) {
        const name = m[1].replace(/\s*[x×]\s*\d+$/, '').trim();
        if (name.length >= 2 && !/경험치|EXP|비트|Bit/i.test(name)) out.push(name);
        break;
      }
    }
  }
  return out;
}

/** 채팅 로그의 경험치 획득 문구 "경험치 1,234 획득" → 1234 */
export function parseExpGainLines(text: string): number[] {
  const out: number[] = [];
  for (const m of fixDigits(text).matchAll(/(?:경험치|EXP)\s*\+?\s*([0-9][0-9,]*)/gi)) {
    const n = Number(m[1].replace(/,/g, ''));
    if (n > 0) out.push(n);
  }
  return out;
}

/** 사망·접속 끊김 화면 문구 감지 */
export function detectDeath(text: string): boolean {
  return /사망|부활|쓰러졌|죽었|You (?:have )?died|Revive|Resurrect/i.test(text);
}
export function detectDisconnect(text: string): boolean {
  return /연결이?\s*(?:끊|종료)|서버와의|접속\s*(?:종료|끊)|disconnect|connection (?:lost|closed)|네트워크\s*오류/i.test(text);
}

/** 퀘스트 창 줄 단위: "고츠몬 처치 (7/10)" */
export function parseQuestLines(text: string): { name: string; cur?: number; max?: number; done: boolean }[] {
  const out: { name: string; cur?: number; max?: number; done: boolean }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = normalize(raw);
    if (line.length < 3) continue;
    const f = fixDigits(line).match(/\(?\s*([0-9]{1,4})\s*\/\s*([0-9]{1,4})\s*\)?/);
    const done = /완료|complete/i.test(line) || (f ? Number(f[1]) >= Number(f[2]) : false);
    const name = line.replace(/\(?\s*[0-9OoIl]{1,4}\s*\/\s*[0-9OoIl]{1,4}\s*\)?/, '').replace(/완료|complete/gi, '').trim();
    if (name.length < 2) continue;
    out.push({ name, cur: f ? Number(f[1]) : undefined, max: f ? Number(f[2]) : undefined, done });
  }
  return out;
}

/** OCR 엔진의 단어별 신뢰도(0~100)를 0~1로 */
export function confidenceOf(text: string, ocrConfidence: number, parsedOk: boolean): number {
  if (!text.trim()) return 0;
  const base = Math.max(0, Math.min(1, ocrConfidence / 100));
  return parsedOk ? base : base * 0.3;
}
