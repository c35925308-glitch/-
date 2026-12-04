// SQLite 저장소 (sql.js: WebAssembly SQLite, Windows에서 별도 빌드 도구 불필요)
import initSqlJs, { type Database } from 'sql.js';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { DEFAULT_SETTINGS, OLD_SYSTEM_PROMPTS, mergeSection, type AllSettings, type SettingsSection, SETTINGS_FILES } from '../shared/settings';
import type { DictEntry } from '../shared/korean';

export interface HistoryRow { id: number; role: 'user' | 'assistant'; text: string; ts: number; source: string }
export interface ReminderRow { id: number; kind: 'timer' | 'alarm'; label: string; due: number; created: number; fired: number; source: string; repeat: string }
export interface MemoRow { id: number; text: string; created: number }
export interface DeviceRow { id: string; name: string; created: number; lastSeen: number }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (section TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pron_dict (id INTEGER PRIMARY KEY AUTOINCREMENT, heard TEXT NOT NULL, intended TEXT NOT NULL,
  confirmed INTEGER NOT NULL DEFAULT 1, count INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, UNIQUE(heard));
CREATE TABLE IF NOT EXISTS phrases (text TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 1, last_used INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'desktop');
CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL, created INTEGER NOT NULL, last_seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS voice_profile (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS recognition_log (id INTEGER PRIMARY KEY AUTOINCREMENT, raw TEXT NOT NULL, corrected TEXT NOT NULL, ts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reminders (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, label TEXT NOT NULL, due INTEGER NOT NULL, created INTEGER NOT NULL, fired INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'desktop');
CREATE TABLE IF NOT EXISTS memories (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, importance INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL, last_used INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS memos (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS wake_log (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, heard TEXT NOT NULL, score REAL NOT NULL DEFAULT 0, ts INTEGER NOT NULL);
`;

export class JarvisDB {
  private db!: Database;
  private saveTimer: NodeJS.Timeout | null = null;
  constructor(public file: string, private configDir: string | null) {}

  static async open(file: string, wasmPath: string, configDir: string | null, backupDir: string | null): Promise<JarvisDB> {
    const SQL = await initSqlJs({ wasmBinary: readFileSync(wasmPath) as unknown as ArrayBuffer });
    const j = new JarvisDB(file, configDir);
    mkdirSync(dirname(file), { recursive: true });
    if (existsSync(file)) {
      // 데이터베이스 백업 (하루 1개, 기존 백업은 지우지 않음)
      if (backupDir) {
        mkdirSync(backupDir, { recursive: true });
        const day = new Date().toISOString().slice(0, 10);
        const target = join(backupDir, `jarvis-${day}.db`);
        if (!existsSync(target)) copyFileSync(file, target);
      }
      j.db = new SQL.Database(readFileSync(file));
    } else {
      j.db = new SQL.Database();
    }
    j.db.run(SCHEMA);
    j.migrate();
    j.seedSettings();
    j.flush();
    return j;
  }

  /** 예전 데이터베이스에 새 칸 추가 (기존 데이터는 그대로) */
  private migrate() {
    const cols = this.all<{ name: string }>("PRAGMA table_info('reminders')").map((c) => c.name);
    if (!cols.includes('repeat')) this.run("ALTER TABLE reminders ADD COLUMN repeat TEXT NOT NULL DEFAULT ''");
  }

  private seedSettings() {
    for (const section of Object.keys(DEFAULT_SETTINGS) as SettingsSection[]) {
      const row = this.get<{ value: string }>('SELECT value FROM settings WHERE section = ?', [section]);
      let value: any = DEFAULT_SETTINGS[section];
      if (!row && this.configDir) {
        // 최초 실행: config/*.json 파일이 있으면 그 값을 사용
        const f = join(this.configDir, SETTINGS_FILES[section]);
        if (existsSync(f)) {
          try { value = mergeSection(section, DEFAULT_SETTINGS[section], JSON.parse(readFileSync(f, 'utf8'))); } catch { /* 기본값 */ }
        }
      }
      if (!row) this.run('INSERT INTO settings(section, value, updated) VALUES (?,?,?)', [section, JSON.stringify(value), Date.now()]);
      else {
        // 새 버전에서 추가된 설정 키를 채워 넣는다
        const merged = mergeSection(section, DEFAULT_SETTINGS[section], JSON.parse(row.value));
        this.run('UPDATE settings SET value = ? WHERE section = ?', [JSON.stringify(merged), section]);
      }
    }
  }

  private run(sql: string, params: any[] = []) {
    this.db.run(sql, params);
    this.scheduleSave();
  }
  private get<T>(sql: string, params: any[] = []): T | undefined {
    const st = this.db.prepare(sql);
    try {
      st.bind(params);
      return st.step() ? (st.getAsObject() as T) : undefined;
    } finally { st.free(); }
  }
  private all<T>(sql: string, params: any[] = []): T[] {
    const st = this.db.prepare(sql);
    const out: T[] = [];
    try {
      st.bind(params);
      while (st.step()) out.push(st.getAsObject() as T);
    } finally { st.free(); }
    return out;
  }

  private scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.flush(); }, 250);
  }

  /** 원자적 저장: 임시 파일에 쓰고 이름 변경 */
  flush() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    const data = this.db.export();
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, data);
    renameSync(tmp, this.file);
  }

  close() { this.flush(); this.db.close(); }

  /** 여러 변경을 한 번에 (중간에 실패하면 모두 취소) */
  transaction(fn: () => void) {
    this.db.run('BEGIN');
    try { fn(); this.db.run('COMMIT'); } catch (e) { this.db.run('ROLLBACK'); throw e; }
    this.scheduleSave();
  }

  /** 내 데이터 화면용 개수 */
  counts() {
    const n = (t: string, where = '') => this.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t} ${where}`)!.n;
    return { history: n('history'), recognitions: n('recognition_log'), memories: n('memories'), memos: n('memos'), dictionary: n('pron_dict'), reminders: n('reminders', 'WHERE fired = 0'), devices: n('devices'), hasSummary: !!this.getMeta('historySummary') };
  }

  /** 모든 데이터 초기화 (설정 포함, 백업 보관 개수 설정만 유지) */
  wipeAll() {
    const keep = this.getMeta('backupKeep');
    this.transaction(() => {
      for (const t of ['history', 'recognition_log', 'wake_log', 'memories', 'memos', 'pron_dict', 'phrases', 'reminders', 'devices', 'voice_profile', 'meta']) this.db.run(`DELETE FROM ${t}`);
      if (keep) this.db.run('INSERT INTO meta(key, value) VALUES (?, ?)', ['backupKeep', keep]);
    });
    this.resetSettings([]);
    this.flush();
  }

  // ---------- 설정 ----------
  getSettings(): AllSettings {
    const out: any = {};
    for (const r of this.all<{ section: string; value: string }>('SELECT section, value FROM settings')) out[r.section] = JSON.parse(r.value);
    // 새로 생긴 설정 항목은 기본값으로 채운다 (예전에 저장된 설정에는 없음)
    const all: any = {};
    for (const k of Object.keys(DEFAULT_SETTINGS) as SettingsSection[]) all[k] = { ...(DEFAULT_SETTINGS as any)[k], ...(out[k] ?? {}) };
    // 사용자가 고치지 않은 예전 기본 프롬프트는 새 기본값으로
    // (AI 설정을 한 번도 바꾸지 않은 경우 예전 기본 온도 0.6도 새 기본값으로)
    if (OLD_SYSTEM_PROMPTS.includes(all.ai.systemPrompt)) {
      all.ai.systemPrompt = DEFAULT_SETTINGS.ai.systemPrompt;
      if (all.ai.temperature === 0.6) all.ai.temperature = DEFAULT_SETTINGS.ai.temperature;
    }
    return all;
  }
  updateSection<K extends SettingsSection>(section: K, patch: Partial<AllSettings[K]>): AllSettings[K] {
    if (!(section in DEFAULT_SETTINGS)) throw new Error('알 수 없는 설정 구역: ' + section);
    const cur = this.getSettings()[section];
    const merged = mergeSection(section, cur, patch);
    this.run('UPDATE settings SET value = ?, updated = ? WHERE section = ?', [JSON.stringify(merged), Date.now(), section]);
    this.exportSettingsFiles();
    return merged;
  }
  resetSettings(keep: SettingsSection[] = ['mobile']): AllSettings {
    for (const section of Object.keys(DEFAULT_SETTINGS) as SettingsSection[]) {
      if (keep.includes(section)) continue;
      this.run('UPDATE settings SET value = ?, updated = ? WHERE section = ?', [JSON.stringify(DEFAULT_SETTINGS[section]), Date.now(), section]);
    }
    this.exportSettingsFiles();
    return this.getSettings();
  }
  /** VOICE_SETTINGS.json 등으로 내보내기 (자동 설정 저장) */
  exportSettingsFiles() {
    if (!this.configDir) return;
    const s = this.getSettings();
    if (!s.voice.autoSave) return;
    mkdirSync(this.configDir, { recursive: true });
    for (const section of Object.keys(SETTINGS_FILES) as SettingsSection[]) {
      writeFileSync(join(this.configDir, SETTINGS_FILES[section]), JSON.stringify(s[section], null, 2), 'utf8');
    }
  }

  // ---------- 발음 사전 ----------
  listDictionary(): DictEntry[] {
    return this.all<any>('SELECT id, heard, intended, confirmed, count FROM pron_dict ORDER BY id DESC').map((r) => ({ ...r, confirmed: !!r.confirmed }));
  }
  addDictionary(heard: string, intended: string, confirmed = true): DictEntry {
    heard = heard.trim(); intended = intended.trim();
    if (!heard || !intended) throw new Error('들린 말과 원래 뜻을 모두 입력하세요');
    if (heard.length > 100 || intended.length > 100) throw new Error('너무 깁니다');
    this.run(`INSERT INTO pron_dict(heard, intended, confirmed, count, created) VALUES (?,?,?,0,?)
      ON CONFLICT(heard) DO UPDATE SET intended = excluded.intended, confirmed = excluded.confirmed`, [heard, intended, confirmed ? 1 : 0, Date.now()]);
    return this.listDictionary().find((d) => d.heard === heard)!;
  }
  clearDictionary() { this.run('DELETE FROM pron_dict'); }
  deleteDictionary(id: number) { this.run('DELETE FROM pron_dict WHERE id = ?', [id]); }
  bumpDictionary(heard: string) { this.run('UPDATE pron_dict SET count = count + 1 WHERE heard = ?', [heard]); }

  // ---------- 자주 쓰는 표현 ----------
  rememberPhrase(text: string) {
    const t = text.trim();
    if (t.length < 2 || t.length > 40) return;
    this.run(`INSERT INTO phrases(text, count, last_used) VALUES (?,1,?) ON CONFLICT(text) DO UPDATE SET count = count + 1, last_used = excluded.last_used`, [t, Date.now()]);
  }
  /** 2번 이상 사용한 표현만 보정 후보로 쓴다 */
  frequentPhrases(limit = 200): string[] {
    return this.all<{ text: string }>('SELECT text FROM phrases WHERE count >= 2 ORDER BY count DESC, last_used DESC LIMIT ?', [limit]).map((r) => r.text);
  }

  // ---------- 대화 기록 ----------
  addHistory(role: 'user' | 'assistant', text: string, source: string): HistoryRow {
    const ts = Date.now();
    this.run('INSERT INTO history(role, text, ts, source) VALUES (?,?,?,?)', [role, text, ts, source]);
    const id = this.get<{ id: number }>('SELECT last_insert_rowid() AS id')!.id;
    return { id, role, text, ts, source };
  }
  recentHistory(limit: number): HistoryRow[] {
    return this.all<HistoryRow>('SELECT id, role, text, ts, source FROM history ORDER BY id DESC LIMIT ?', [limit]).reverse();
  }
  /** 대화 기록을 지우면 들은 말 원문과 대화 요약도 함께 지운다 */
  clearHistory() { this.run('DELETE FROM history'); this.run('DELETE FROM recognition_log'); this.run('DELETE FROM wake_log'); this.run("DELETE FROM meta WHERE key = 'historySummary'"); }
  historyCount(): number { return this.get<{ n: number }>('SELECT COUNT(*) AS n FROM history')!.n; }
  /** 최근 keep개를 뺀 오래된 기록 */
  olderHistory(keep: number): HistoryRow[] { return this.all<HistoryRow>('SELECT id, role, text, ts, source FROM history WHERE id NOT IN (SELECT id FROM history ORDER BY id DESC LIMIT ?) ORDER BY id', [keep]); }
  deleteHistoryUpTo(id: number) { this.run('DELETE FROM history WHERE id <= ?', [id]); }

  // ---------- 호출어 기록 (잘못 깬 경우 / 거의 호출어였지만 인정하지 않은 경우) ----------
  logWake(kind: 'false' | 'near' | 'barge', heard: string, score: number) {
    this.run('INSERT INTO wake_log(kind, heard, score, ts) VALUES (?,?,?,?)', [kind, heard.slice(0, 100), score, Date.now()]);
    this.run('DELETE FROM wake_log WHERE id <= (SELECT MAX(id) FROM wake_log) - 200');
  }
  listWakeLog(): Array<{ id: number; kind: 'false' | 'near' | 'barge'; heard: string; score: number; ts: number }> {
    return this.all<any>('SELECT * FROM wake_log ORDER BY id DESC LIMIT 200');
  }
  deleteWakeLog(id?: number) { if (id) this.run('DELETE FROM wake_log WHERE id = ?', [id]); else this.run('DELETE FROM wake_log'); }

  // ---------- 기기 ----------
  addDevice(id: string, name: string, tokenHash: string) {
    this.run('INSERT INTO devices(id, name, token_hash, created, last_seen) VALUES (?,?,?,?,?)', [id, name, tokenHash, Date.now(), Date.now()]);
  }
  findDeviceByHash(hash: string): DeviceRow | undefined {
    const r = this.get<any>('SELECT id, name, created, last_seen FROM devices WHERE token_hash = ?', [hash]);
    return r ? { id: r.id, name: r.name, created: r.created, lastSeen: r.last_seen } : undefined;
  }
  touchDevice(id: string) { this.db.run('UPDATE devices SET last_seen = ? WHERE id = ?', [Date.now(), id]); }
  listDevices(): DeviceRow[] {
    return this.all<any>('SELECT id, name, created, last_seen FROM devices ORDER BY created').map((r) => ({ id: r.id, name: r.name, created: r.created, lastSeen: r.last_seen }));
  }
  removeDevice(id: string) { this.run('DELETE FROM devices WHERE id = ?', [id]); }

  // ---------- 음성 프로필 / 인식 기록 ----------
  getProfile(): Record<string, any> {
    const out: Record<string, any> = {};
    for (const r of this.all<{ key: string; value: string }>('SELECT key, value FROM voice_profile')) out[r.key] = JSON.parse(r.value);
    return out;
  }
  setProfile(key: string, value: any) {
    this.run('INSERT INTO voice_profile(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, JSON.stringify(value)]);
  }
  logRecognition(raw: string, corrected: string) {
    this.run('INSERT INTO recognition_log(raw, corrected, ts) VALUES (?,?,?)', [raw, corrected, Date.now()]);
    // 발음 학습에 필요한 최근 500개만 보관 (들은 말 원문이 끝없이 쌓이지 않게)
    this.run('DELETE FROM recognition_log WHERE id <= (SELECT MAX(id) FROM recognition_log) - 500');
  }
  recentRecognitions(limit = 30) {
    return this.all<{ id: number; raw: string; corrected: string; ts: number }>('SELECT * FROM recognition_log ORDER BY id DESC LIMIT ?', [limit]);
  }
  getMeta(key: string): string | undefined { return this.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', [key])?.value; }
  setMeta(key: string, value: string) { this.run('INSERT INTO meta(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]); }

  // ---------- 알람 / 타이머 ----------
  addReminder(kind: 'timer' | 'alarm', label: string, due: number, source: string, repeat = ''): ReminderRow {
    label = label.trim().slice(0, 100) || (kind === 'timer' ? '타이머' : '알람');
    if (!Number.isFinite(due)) throw new Error('시간이 올바르지 않습니다');
    this.run('INSERT INTO reminders(kind, label, due, created, fired, source, repeat) VALUES (?,?,?,?,0,?,?)', [kind, label, Math.round(due), Date.now(), source, kind === 'alarm' ? repeat : '']);
    const id = this.get<{ id: number }>('SELECT last_insert_rowid() AS id')!.id;
    return this.get<ReminderRow>('SELECT * FROM reminders WHERE id = ?', [id])!;
  }
  pendingReminders(): ReminderRow[] { return this.all<ReminderRow>('SELECT * FROM reminders WHERE fired = 0 ORDER BY due'); }
  dueReminders(now: number): ReminderRow[] { return this.all<ReminderRow>('SELECT * FROM reminders WHERE fired = 0 AND due <= ? ORDER BY due', [now]); }
  markReminderFired(id: number) { this.run('UPDATE reminders SET fired = ? WHERE id = ?', [Date.now(), id]); }
  getReminder(id: number): ReminderRow | undefined { return this.get<ReminderRow>('SELECT * FROM reminders WHERE id = ?', [id]); }
  /** 반복 알람: 다음 시각으로 옮김 (울린 기록을 쌓지 않음) */
  moveReminder(id: number, due: number) { this.run('UPDATE reminders SET due = ? WHERE id = ?', [Math.round(due), id]); }
  updateReminder(id: number, p: { label?: string; due?: number; repeat?: string }) {
    if (p.label !== undefined) this.run('UPDATE reminders SET label = ? WHERE id = ? AND fired = 0', [p.label.trim().slice(0, 100) || '알람', id]);
    if (p.due !== undefined) this.run('UPDATE reminders SET due = ? WHERE id = ? AND fired = 0', [Math.round(p.due), id]);
    if (p.repeat !== undefined) this.run("UPDATE reminders SET repeat = ? WHERE id = ? AND fired = 0 AND kind = 'alarm'", [p.repeat, id]);
  }
  deleteReminder(id: number) { this.run('DELETE FROM reminders WHERE id = ? AND fired = 0', [id]); }
  clearReminders() { this.run('DELETE FROM reminders WHERE fired = 0'); }

  // ---------- 메모 ----------
  addMemo(text: string, created = Date.now()): MemoRow {
    text = text.trim().slice(0, 500);
    if (!text) throw new Error('메모 내용이 없습니다');
    this.run('INSERT INTO memos(text, created) VALUES (?,?)', [text, created]);
    const id = this.get<{ id: number }>('SELECT last_insert_rowid() AS id')!.id;
    return { id, text, created };
  }
  listMemos(): MemoRow[] { return this.all<MemoRow>('SELECT * FROM memos ORDER BY id'); }
  deleteMemo(id: number) { this.run('DELETE FROM memos WHERE id = ?', [id]); }
  clearMemos() { this.run('DELETE FROM memos'); }

  // ---------- 개인 기억 ----------
  listMemories(): Array<{ id: number; text: string; importance: number; created: number; lastUsed: number }> {
    return this.all<any>('SELECT id, text, importance, created, last_used FROM memories ORDER BY id').map((r) => ({ id: r.id, text: r.text, importance: r.importance, created: r.created, lastUsed: r.last_used }));
  }
  addMemory(text: string, importance = 2, created = Date.now()) {
    text = text.trim().slice(0, 300);
    if (text.length < 2) throw new Error('기억할 내용이 없습니다');
    const dup = this.get<{ id: number }>('SELECT id FROM memories WHERE text = ?', [text]);
    if (dup) { this.run('UPDATE memories SET last_used = ?, importance = MAX(importance, ?) WHERE id = ?', [Date.now(), importance, dup.id]); return this.listMemories().find((m) => m.id === dup.id)!; }
    this.run('INSERT INTO memories(text, importance, created, last_used) VALUES (?,?,?,?)', [text, importance, created, Date.now()]);
    const id = this.get<{ id: number }>('SELECT last_insert_rowid() AS id')!.id;
    return this.listMemories().find((m) => m.id === id)!;
  }
  updateMemory(id: number, text: string) {
    text = text.trim().slice(0, 300);
    if (text.length < 2) throw new Error('기억할 내용이 없습니다');
    this.run('UPDATE memories SET text = ?, last_used = ? WHERE id = ?', [text, Date.now(), id]);
  }
  deleteMemory(id: number) { this.run('DELETE FROM memories WHERE id = ?', [id]); }
  clearMemories() { this.run('DELETE FROM memories'); }
}
