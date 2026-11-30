// 개인 기억 서버 테스트: 저장/수정/삭제, AI 시스템 프롬프트 반영, 오래된 대화 요약
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createJarvisServer, type JarvisServer } from '../src/server/server';

const ROOT = resolve(__dirname, '..');
let dir: string;
let srv: JarvisServer;
let ollama: http.Server;
const bodies: any[] = [];
const api = (path: string, init: RequestInit = {}) => fetch(srv.desktopUrl + path, { ...init, headers: { 'x-jarvis-token': srv.desktopToken, 'content-type': 'application/json' } });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jarvis-mem-'));
  ollama = http.createServer((req, res) => {
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'exaone3.5:7.8b' }] }));
    let b = ''; req.on('data', (c) => (b += c));
    req.on('end', () => {
      const body = JSON.parse(b);
      bodies.push(body);
      const isSummary = body.messages[0].content.includes('요약하세요');
      res.end(JSON.stringify({ message: { content: isSummary ? '사용자는 이사를 준비 중이다. 강아지 초코를 키운다.' : '네.' }, done: true }) + '\n');
    });
  });
  await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', () => r()));
  srv = await createJarvisServer({
    dataDir: dir, staticDir: join(ROOT, 'src', 'renderer'), assetsDir: join(ROOT, 'assets'), configDir: null,
    wasmPath: join(ROOT, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), desktopPort: 0, enableMobile: false,
    whisperUrl: 'http://127.0.0.1:1', log: () => {},
  });
  srv.db.updateSection('ai', { ollamaUrl: `http://127.0.0.1:${(ollama.address() as any).port}` });
});
afterAll(async () => { await srv?.close(); ollama?.close(); rmSync(dir, { recursive: true, force: true }); });

describe('개인 기억', () => {
  it('저장·중복 방지·수정·삭제', async () => {
    const a = await (await api('/api/memories', { method: 'POST', body: JSON.stringify({ text: '내 이름은 동준이야' }) })).json();
    await api('/api/memories', { method: 'POST', body: JSON.stringify({ text: '내 이름은 동준이야' }) });
    await api('/api/memories', { method: 'POST', body: JSON.stringify({ text: '나는 매운 음식을 못 먹어', importance: 1 }) });
    let list = await (await api('/api/memories')).json();
    expect(list.map((m: any) => [m.text, m.importance])).toEqual([['내 이름은 동준이야', 2], ['나는 매운 음식을 못 먹어', 1]]);
    await api('/api/memories/' + a.id, { method: 'PUT', body: JSON.stringify({ text: '내 이름은 김동준이야' }) });
    list = await (await api('/api/memories')).json();
    expect(list[0].text).toBe('내 이름은 김동준이야');
    expect((await api('/api/memories', { method: 'POST', body: JSON.stringify({ text: ' ' }) })).status).toBe(400);
  });

  it('AI 대화의 시스템 프롬프트에 반영', async () => {
    await (await api('/api/chat', { method: 'POST', body: JSON.stringify({ text: '안녕' }) })).text();
    const sys = bodies.at(-1).messages[0].content;
    expect(sys).toContain('사용자에 대해 기억하고 있는 사실');
    expect(sys).toContain('- 사용자의 이름은 김동준이야');
    expect(sys).toContain('- 사용자는 매운 음식을 못 먹어');
  });

  it('삭제 후에는 반영되지 않음', async () => {
    const list = await (await api('/api/memories')).json();
    await api('/api/memories/' + list[1].id, { method: 'DELETE' });
    await (await api('/api/chat', { method: 'POST', body: JSON.stringify({ text: '안녕' }) })).text();
    expect(bodies.at(-1).messages[0].content).not.toContain('매운 음식');
    await api('/api/memories', { method: 'DELETE' });
    expect(await (await api('/api/memories')).json()).toEqual([]);
  });
});

describe('오래된 대화 요약', () => {
  it('기록이 적으면 거부', async () => {
    expect((await api('/api/history/summarize', { method: 'POST', body: JSON.stringify({}) })).status).toBe(400);
  });
  it('요약 → 시스템 프롬프트 반영, 원문은 선택해서 삭제', async () => {
    srv.db.clearHistory();
    for (let i = 0; i < 60; i++) srv.db.addHistory(i % 2 ? 'assistant' : 'user', `대화 ${i}`, 'desktop');
    const r1 = await (await api('/api/history/summarize', { method: 'POST', body: JSON.stringify({ deleteOriginal: false }) })).json();
    expect(r1).toMatchObject({ summarized: 20, deleted: 0 });
    expect(srv.db.historyCount()).toBe(60);
    const sumReq = bodies.at(-1);
    expect(sumReq.messages[1].content).toContain('사용자: 대화 0');
    expect(sumReq.messages[1].content).not.toContain('대화 59');
    const r2 = await (await api('/api/history/summarize', { method: 'POST', body: JSON.stringify({ deleteOriginal: true }) })).json();
    expect(r2.deleted).toBe(20);
    expect(srv.db.historyCount()).toBe(40);
    // 두 번째 요약에는 기존 요약이 들어간다
    expect(bodies.at(-1).messages[1].content).toContain('기존 요약:');
    await (await api('/api/chat', { method: 'POST', body: JSON.stringify({ text: '예전에 무슨 얘기 했지' }) })).text();
    expect(bodies.at(-1).messages[0].content).toContain('이전 대화 요약:\n사용자는 이사를 준비 중이다');
  });
});
