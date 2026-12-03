// AI 답변 스트리밍: 문장 나누기(소수점), 말하기 좋게 정리, 최대 문장 수에서 멈추기
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { chatStream } from '../src/server/ollama';
import { cleanForSpeech } from '../src/shared/speech-text';
import { DEFAULT_SETTINGS } from '../src/shared/settings';

let srv: http.Server;
let chunks: string[] = [];
let closedEarly = false;
beforeAll(async () => {
  srv = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    closedEarly = false;
    res.on('close', () => { if (!res.writableEnded) closedEarly = true; });
    let i = 0;
    const tick = () => {
      if (res.destroyed) return;
      if (i < chunks.length) { res.write(JSON.stringify({ message: { content: chunks[i++] }, done: false }) + '\n'); setTimeout(tick, 15); }
      else res.end(JSON.stringify({ message: { content: '' }, done: true }) + '\n');
    };
    tick();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
});
afterAll(() => srv?.close());
const ai = (o: Partial<typeof DEFAULT_SETTINGS.ai> = {}) => ({ ...DEFAULT_SETTINGS.ai, ollamaUrl: `http://127.0.0.1:${(srv.address() as any).port}`, ...o });
const run = async (parts: string[], o = {}) => { chunks = parts; const out: string[] = []; const reply = await chatStream(ai(o), 'm', [{ role: 'user', content: 'q' }], (s) => out.push(s)); return { out, reply }; };

describe('AI 답변 스트리밍', () => {
  it('조각이 "1."에서 끊겨도 소수점에서 문장을 나누지 않음', async () => {
    const { out } = await run(['하루에 약 1.', '5리터를 권장합니다. ', '체중에 따라 다릅니다.']);
    expect(out).toEqual(['하루에 약 1.5리터를 권장합니다.', '체중에 따라 다릅니다.']);
  });
  it('최대 문장 수에서 멈추고 AI 생성도 중단 (남은 문장을 만드느라 CPU를 쓰지 않음)', async () => {
    const { out, reply } = await run(['첫째입니다. ', '둘째입니다. ', '셋째입니다. ', '넷째입니다. ', '다섯째입니다. ', '여섯째입니다. ', '일곱째입니다.'], { maxSentences: 3 });
    expect(out).toEqual(['첫째입니다.', '둘째입니다.', '셋째입니다.']);
    expect(reply).toBe('첫째입니다. 둘째입니다. 셋째입니다.');
    await new Promise((r) => setTimeout(r, 50));
    expect(closedEarly).toBe(true);
  });
  it('이모지·굵게·목록 기호·이름 없는 "님"을 지우고 말함, 기록에도 정리된 답', async () => {
    const { out, reply } = await run(['님, 한글은 **세종대왕**이 만드셨어요. 🎉 ', '- 1446년에 반포했습니다.']);
    expect(out).toEqual(['한글은 세종대왕이 만드셨어요.', '1446년에 반포했습니다.']);
    expect(reply).not.toMatch(/\*|🎉|님/);
  });
});

describe('말하기 좋게 정리', () => {
  it.each([
    ['안녕하세요, 님.', '안녕하세요.'],
    ['님께서 잠 못 이루시는군요.', '잠 못 이루시는군요.'],
    ['오늘은 화요일입니다, 님. 🌞', '오늘은 화요일입니다.'],
    ['물론이죠, 민준님!', '물론이죠, 민준님!'],
    ['1. **목표 설정**: 구체적으로 정하세요.', '목표 설정: 구체적으로 정하세요.'],
    ['😊', ''],
    ['## 정리', '정리'],
    ['청소 순서를 제안해 드리겠습니다: 1.', '청소 순서를 제안해 드리겠습니다.'],
    ['1.', ''],
    ['약 1.5리터입니다.', '약 1.5리터입니다.'],
  ])('%s → %s', (a, b) => expect(cleanForSpeech(a)).toBe(b));
});
