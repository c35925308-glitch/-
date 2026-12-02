// 설정 이전: 예전에 저장된 설정에 새 항목 채우기, 고치지 않은 예전 기본 프롬프트·온도만 새 기본값으로
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { JarvisDB } from '../src/server/db';
import { DEFAULT_SETTINGS, OLD_SYSTEM_PROMPTS } from '../src/shared/settings';

const WASM = join(resolve(__dirname, '..'), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
const open = (dir: string) => JarvisDB.open(join(dir, 'jarvis.db'), WASM, null, null);
/** 예전 버전처럼 AI 설정을 저장 (새 항목 없음) */
function storeOld(db: JarvisDB, ai: Record<string, unknown>) { (db as any).run('UPDATE settings SET value = ? WHERE section = ?', [JSON.stringify(ai), 'ai']); }

describe('설정 이전', () => {
  it('고치지 않은 예전 기본 프롬프트와 온도 0.6은 새 기본값으로, 새 항목은 기본값으로 채움', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-mig-'));
    const db = await open(dir);
    storeOld(db, { ollamaUrl: 'http://127.0.0.1:11434', model: 'exaone3.5:7.8b', systemPrompt: OLD_SYSTEM_PROMPTS[0], historyTurns: 12, temperature: 0.6 });
    const ai = db.getSettings().ai;
    expect(ai.systemPrompt).toBe(DEFAULT_SETTINGS.ai.systemPrompt);
    expect(ai.temperature).toBe(0.2);
    expect(ai.maxSentences).toBe(3);
    expect(ai.waitPhraseMs).toBe(0);
    db.close(); rmSync(dir, { recursive: true, force: true });
  });
  it('사용자가 고친 프롬프트와 온도는 그대로', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-mig-'));
    const db = await open(dir);
    storeOld(db, { ollamaUrl: 'http://127.0.0.1:11434', model: 'qwen', systemPrompt: '내가 쓴 프롬프트', historyTurns: 5, temperature: 0.6 });
    const ai = db.getSettings().ai;
    expect(ai.systemPrompt).toBe('내가 쓴 프롬프트');
    expect(ai.temperature).toBe(0.6);
    expect(ai.historyTurns).toBe(5);
    expect(ai.maxSentences).toBe(3);
    db.close(); rmSync(dir, { recursive: true, force: true });
  });
  it('최대 문장 수와 "잠시만요" 시간은 안전한 범위로', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jarvis-mig-'));
    const db = await open(dir);
    expect(db.updateSection('ai', { maxSentences: 99, waitPhraseMs: -5 })).toMatchObject({ maxSentences: 10, waitPhraseMs: 0 });
    expect(db.updateSection('ai', { maxSentences: 0 }).maxSentences).toBe(1);
    db.close(); rmSync(dir, { recursive: true, force: true });
  });
});
