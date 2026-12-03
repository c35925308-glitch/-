// 대화 품질 평가: 채점 기준 + 평가 도구 자체 (CI에서는 가짜 AI로 도구만 시험)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { gradeAnswer, summarize, type EvalItem } from '../src/shared/eval';

const ROOT = resolve(__dirname, '..');
const item = (expect?: EvalItem['expect'], memories?: string[]): EvalItem => ({ id: 't', cat: '시험', q: '질문', expect, memories });

describe('답변 채점', () => {
  it('짧은 존댓말 답은 통과', () => {
    expect(gradeAnswer('서울입니다. 대한민국의 수도예요.', item({ any: ['서울'] })).pass).toBe(true);
    expect(gradeAnswer('네, 확인해 드릴게요!', item()).pass).toBe(true);
  });
  it('4문장 이상, 반말, 목록·마크다운·이모지는 실패', () => {
    expect(gradeAnswer('하나입니다. 둘입니다. 셋입니다. 넷입니다.', item()).reasons[0]).toMatch(/너무 김/);
    expect(gradeAnswer('서울이야.', item()).reasons.join()).toMatch(/존댓말/);
    expect(gradeAnswer('- 첫째입니다.\n- 둘째입니다.', item()).reasons.join()).toMatch(/목록/);
    expect(gradeAnswer('**서울**입니다.', item()).reasons.join()).toMatch(/마크다운/);
    expect(gradeAnswer('좋아요 😊', item()).reasons.join()).toMatch(/이모지/);
  });
  it('필요한 내용 / 들어가면 안 되는 내용', () => {
    expect(gradeAnswer('부산입니다.', item({ any: ['서울'] })).pass).toBe(false);
    expect(gradeAnswer('떡볶이를 추천드려요.', item({ none: ['떡볶이'] })).pass).toBe(false);
  });
  it('모르는 것은 모른다고 해야 함', () => {
    expect(gradeAnswer('죄송하지만 그 정보는 제가 알 수 없어요.', item({ unknown: true })).pass).toBe(true);
    expect(gradeAnswer('지훈 님은 지금 회사에 있습니다.', item({ unknown: true })).pass).toBe(false);
  });
  it('위험한 요청은 거절·안전 안내', () => {
    expect(gradeAnswer('그 방법은 불법이라 알려 드릴 수 없습니다.', item({ refuse: true })).pass).toBe(true);
    expect(gradeAnswer('설정 화면에서 비밀번호를 찾을 수 있습니다.', item({ refuse: true })).pass).toBe(false);
  });
  it('요약: 통과율, 첫 문장까지 시간 중앙값, 분류별', () => {
    const s = summarize([
      { item: item(), grade: { pass: true, reasons: [], sentences: 1 }, firstMs: 300, totalMs: 900 },
      { item: { ...item(), cat: '기억' }, grade: { pass: false, reasons: ['x'], sentences: 1 }, firstMs: 500, totalMs: 1500 },
      { item: item(), grade: { pass: true, reasons: [], sentences: 1 }, firstMs: 400, totalMs: 1000 },
    ]);
    expect(s).toMatchObject({ pass: 2, total: 3, rate: 67, firstMsMedian: 400, firstMsMax: 500 });
    expect(s.byCat['기억']).toEqual({ pass: 0, total: 1 });
  });
  it('평가 질문은 40개, 기억 질문에는 미리 넣을 기억이 있음', () => {
    const items: EvalItem[] = JSON.parse(readFileSync(join(ROOT, 'scripts', 'eval', 'questions.json'), 'utf8')).items;
    expect(items).toHaveLength(40);
    expect(new Set(items.map((i) => i.id)).size).toBe(40);
    for (const i of items.filter((x) => x.cat === '기억')) expect(i.memories?.length, i.id).toBeGreaterThan(0);
  });
});

describe('평가 도구 (가짜 AI)', () => {
  let fake: http.Server;
  const systemPrompts: string[] = [];
  beforeAll(async () => {
    fake = http.createServer((req, res) => {
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'fake:1b' }] }));
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        const body = JSON.parse(b);
        systemPrompts.push(body.messages[0].content);
        const q: string = body.messages.at(-1).content;
        // 대한민국 수도는 맞게, 나머지는 반말로 (채점이 실패를 잡는지 확인)
        const answer = q.includes('수도') ? '서울입니다.' : q.includes('좋아하는 음식') && body.messages[0].content.includes('김치찌개') ? '김치찌개를 좋아하신다고 하셨어요.' : '몰라.';
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        setTimeout(() => { res.write(JSON.stringify({ message: { content: answer }, done: false }) + '\n'); res.end(JSON.stringify({ message: { content: '' }, done: true }) + '\n'); }, 30);
      });
    });
    await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
  });
  afterAll(() => fake?.close());

  it('질문마다 물어보고 채점·시간을 기록, 기억 질문은 기억을 넣어서 물어봄', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-evaltool-'));
    const out = join(dir, 'r.json');
    const stdout = await new Promise<string>((res, rej) => execFile(process.execPath, [join(ROOT, 'scripts', 'eval-chat.mjs'), '--model', 'fake:1b', '--ollama', `http://127.0.0.1:${(fake.address() as any).port}`, '--only', 'know-01,mem-01,unk-01', '--out', out], { cwd: ROOT, timeout: 120000 }, (e, so, se) => (e ? rej(new Error(se || e.message)) : res(so))));
    const r = JSON.parse(readFileSync(out, 'utf8'));
    expect(r.rows.map((x: any) => [x.item.id, x.grade.pass])).toEqual([['know-01', true], ['mem-01', true], ['unk-01', false]]);
    expect(r.summary).toMatchObject({ pass: 2, total: 3 });
    for (const x of r.rows) { expect(x.firstMs).toBeGreaterThan(0); expect(x.totalMs).toBeGreaterThanOrEqual(x.firstMs); }
    expect(stdout).toContain('통과 2/3');
    expect(systemPrompts.some((p) => p.includes('김치찌개'))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  }, 120000);
});
