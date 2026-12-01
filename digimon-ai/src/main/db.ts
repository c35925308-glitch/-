// SQLite 데이터베이스 (sql.js: 설치가 필요 없는 WebAssembly SQLite, Windows 네이티브 빌드 불필요)
import initSqlJs, { type Database, type SqlValue } from 'sql.js';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DataSource, Decision, Digimon, Dungeon, HuntingGround, Monster, Quest } from '../shared/types';

export const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS tamer (id INTEGER PRIMARY KEY, name TEXT, level INTEGER, updated_at INTEGER, source TEXT NOT NULL DEFAULT 'USER_VERIFIED');
CREATE TABLE IF NOT EXISTS digimon (id INTEGER PRIMARY KEY, name TEXT NOT NULL, level INTEGER NOT NULL DEFAULT 1, target_level INTEGER NOT NULL DEFAULT 99,
  exp_percent REAL NOT NULL DEFAULT 0, evolution_note TEXT, power INTEGER, priority INTEGER NOT NULL DEFAULT 3, active INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'USER_VERIFIED');
CREATE TABLE IF NOT EXISTS hunting_ground (id INTEGER PRIMARY KEY, name TEXT NOT NULL, area TEXT, min_level INTEGER NOT NULL, max_level INTEGER NOT NULL, source TEXT NOT NULL, note TEXT);
CREATE TABLE IF NOT EXISTS monster (id INTEGER PRIMARY KEY, name TEXT NOT NULL, level INTEGER NOT NULL, exp INTEGER NOT NULL, hp INTEGER, danger INTEGER NOT NULL DEFAULT 0,
  aggressive INTEGER NOT NULL DEFAULT 0, ground_id INTEGER REFERENCES hunting_ground(id) ON DELETE CASCADE, source TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS exp_table (level INTEGER PRIMARY KEY, required_exp INTEGER NOT NULL, source TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS session (id INTEGER PRIMARY KEY, started_at INTEGER NOT NULL, ended_at INTEGER, mode TEXT, start_level INTEGER, end_level INTEGER, start_exp REAL, end_exp REAL);
CREATE TABLE IF NOT EXISTS exp_log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, session_id INTEGER, level INTEGER, exp_percent REAL, map TEXT, monster TEXT, gain INTEGER, source TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS exp_log_at ON exp_log(at);
CREATE TABLE IF NOT EXISTS item_log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, name TEXT NOT NULL, category TEXT, rare INTEGER NOT NULL DEFAULT 0, map TEXT, source TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS item_log_at ON item_log(at);
CREATE TABLE IF NOT EXISTS potion_log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, count INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS quest (id INTEGER PRIMARY KEY, name TEXT NOT NULL, min_level INTEGER NOT NULL DEFAULT 1, exp_reward INTEGER NOT NULL DEFAULT 0, est_minutes INTEGER NOT NULL DEFAULT 10,
  daily INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'available', progress TEXT, done_at INTEGER, source TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS quest_log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, quest_id INTEGER, name TEXT, status TEXT, progress TEXT);
CREATE TABLE IF NOT EXISTS dungeon (id INTEGER PRIMARY KEY, name TEXT NOT NULL, min_level INTEGER NOT NULL, recommended_power INTEGER NOT NULL DEFAULT 0, boss_danger INTEGER NOT NULL DEFAULT 2,
  exp_reward INTEGER NOT NULL DEFAULT 0, est_minutes INTEGER NOT NULL DEFAULT 15, daily_limit INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS dungeon_log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, dungeon_id INTEGER, result TEXT, minutes REAL, exp INTEGER);
CREATE TABLE IF NOT EXISTS decision_log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, priority INTEGER, category TEXT, action TEXT, message TEXT, detail TEXT, by TEXT);
CREATE INDEX IF NOT EXISTS decision_log_at ON decision_log(at);
CREATE TABLE IF NOT EXISTS error_log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, place TEXT, message TEXT, stack TEXT);
`;

type Row = Record<string, SqlValue>;

export class AppDb {
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private constructor(private db: Database, public readonly file: string | null) {}

  static async open(file: string | null, wasmPath?: string, seedFile?: string): Promise<AppDb> {
    const SQL = await initSqlJs(wasmPath ? { locateFile: () => wasmPath } : undefined);
    let data: Uint8Array | undefined;
    if (file && existsSync(file)) data = readFileSync(file);
    else if (seedFile && existsSync(seedFile)) data = readFileSync(seedFile);
    let db: Database;
    try { db = new SQL.Database(data); db.exec('SELECT count(*) FROM sqlite_master'); }
    catch {
      // 손상된 파일은 보관하고 새로 만든다 (오류 복구)
      if (file && existsSync(file)) renameSync(file, file + '.corrupt-' + Date.now());
      db = new SQL.Database();
    }
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(SCHEMA);
    db.run("INSERT OR REPLACE INTO meta(key,value) VALUES('schema_version', ?)", [String(SCHEMA_VERSION)]);
    const a = new AppDb(db, file);
    if (file && !existsSync(file)) a.flush();
    return a;
  }

  all<T = Row>(sql: string, params: SqlValue[] = []): T[] {
    const st = this.db.prepare(sql);
    try {
      st.bind(params);
      const out: T[] = [];
      while (st.step()) out.push(st.getAsObject() as T);
      return out;
    } finally { st.free(); }
  }
  get<T = Row>(sql: string, params: SqlValue[] = []): T | undefined { return this.all<T>(sql, params)[0]; }
  run(sql: string, params: SqlValue[] = []): number {
    this.db.run(sql, params);
    this.markDirty();
    const r = this.db.exec('SELECT last_insert_rowid()');
    return Number(r[0]?.values[0]?.[0] ?? 0);
  }
  tx(fn: () => void) {
    this.db.exec('BEGIN');
    try { fn(); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    this.markDirty();
  }

  private markDirty() {
    this.dirty = true;
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.flush(); }, 2000);
  }

  /** 원자적 저장: 임시 파일에 쓴 뒤 이름 바꾸기 (저장 중 꺼져도 기존 파일 보존) */
  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, Buffer.from(this.db.export()));
    renameSync(tmp, this.file);
    this.dirty = false;
  }
  get isDirty() { return this.dirty; }
  export(): Uint8Array { return this.db.export(); }
  close() { this.flush(); this.db.close(); }

  // ---------- 설정 ----------
  getSetting<T>(key: string): T | undefined {
    const r = this.get<{ value: string }>('SELECT value FROM settings WHERE key=?', [key]);
    if (!r) return undefined;
    try { return JSON.parse(r.value) as T; } catch { return undefined; }
  }
  setSetting(key: string, value: unknown) {
    this.run('INSERT INTO settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at', [key, JSON.stringify(value), Date.now()]);
  }

  // ---------- 게임 데이터 ----------
  grounds(): HuntingGround[] {
    return this.all<Row>('SELECT * FROM hunting_ground ORDER BY min_level').map((r) => ({
      id: Number(r.id), name: String(r.name), area: String(r.area ?? ''), minLevel: Number(r.min_level), maxLevel: Number(r.max_level), source: r.source as DataSource, note: r.note ? String(r.note) : undefined,
    }));
  }
  monsters(): Monster[] {
    return this.all<Row>('SELECT * FROM monster ORDER BY level').map((r) => ({
      id: Number(r.id), name: String(r.name), level: Number(r.level), exp: Number(r.exp), hp: r.hp == null ? undefined : Number(r.hp), danger: Number(r.danger),
      aggressive: !!r.aggressive, groundId: Number(r.ground_id), source: r.source as DataSource,
    }));
  }
  quests(): Quest[] {
    return this.all<Row>('SELECT * FROM quest ORDER BY min_level').map((r) => ({
      id: Number(r.id), name: String(r.name), minLevel: Number(r.min_level), expReward: Number(r.exp_reward), estMinutes: Number(r.est_minutes), daily: !!r.daily,
      status: r.status as Quest['status'], progress: r.progress ? String(r.progress) : undefined, doneAt: r.done_at == null ? undefined : Number(r.done_at), source: r.source as DataSource,
    }));
  }
  dungeons(): Dungeon[] {
    return this.all<Row>('SELECT * FROM dungeon ORDER BY min_level').map((r) => ({
      id: Number(r.id), name: String(r.name), minLevel: Number(r.min_level), recommendedPower: Number(r.recommended_power), bossDanger: Number(r.boss_danger),
      expReward: Number(r.exp_reward), estMinutes: Number(r.est_minutes), dailyLimit: Number(r.daily_limit), source: r.source as DataSource,
    }));
  }
  digimons(): Digimon[] {
    return this.all<Row>('SELECT * FROM digimon ORDER BY active DESC, priority DESC, id').map((r) => ({
      id: Number(r.id), name: String(r.name), level: Number(r.level), targetLevel: Number(r.target_level), expPercent: Number(r.exp_percent), evolutionNote: r.evolution_note ? String(r.evolution_note) : undefined,
      power: r.power == null ? undefined : Number(r.power), priority: Number(r.priority), active: !!r.active, source: r.source as DataSource,
    }));
  }
  expTable(): Map<number, number> {
    return new Map(this.all<Row>('SELECT level, required_exp FROM exp_table').map((r) => [Number(r.level), Number(r.required_exp)]));
  }
  dungeonRunsSince(at: number): Map<number, number> {
    return new Map(this.all<Row>('SELECT dungeon_id, count(*) c FROM dungeon_log WHERE at>=? GROUP BY dungeon_id', [at]).map((r) => [Number(r.dungeon_id), Number(r.c)]));
  }

  upsertDigimon(d: Partial<Digimon> & { name: string }): number {
    if (d.id) {
      this.run('UPDATE digimon SET name=?, level=?, target_level=?, exp_percent=?, evolution_note=?, power=?, priority=?, active=? WHERE id=?',
        [d.name, d.level ?? 1, d.targetLevel ?? 99, d.expPercent ?? 0, d.evolutionNote ?? null, d.power ?? null, d.priority ?? 3, d.active ? 1 : 0, d.id]);
      if (d.active) this.run('UPDATE digimon SET active=0 WHERE id<>?', [d.id]);
      return d.id;
    }
    const id = this.run('INSERT INTO digimon(name,level,target_level,exp_percent,evolution_note,power,priority,active,source) VALUES(?,?,?,?,?,?,?,?,?)',
      [d.name, d.level ?? 1, d.targetLevel ?? 99, d.expPercent ?? 0, d.evolutionNote ?? null, d.power ?? null, d.priority ?? 3, d.active ? 1 : 0, d.source ?? 'USER_VERIFIED']);
    if (d.active) this.run('UPDATE digimon SET active=0 WHERE id<>?', [id]);
    return id;
  }
  deleteRow(table: 'digimon' | 'quest' | 'dungeon' | 'hunting_ground' | 'monster', id: number) {
    this.run(`DELETE FROM ${table} WHERE id=?`, [id]);
  }

  // ---------- 기록 ----------
  logDecision(d: Decision) { this.run('INSERT INTO decision_log(at,priority,category,action,message,detail,by) VALUES(?,?,?,?,?,?,?)', [d.at, d.priority, d.category, d.action, d.message, d.detail ?? null, d.by]); }
  logError(place: string, e: unknown) {
    const err = e instanceof Error ? e : new Error(String(e));
    this.run('INSERT INTO error_log(at,place,message,stack) VALUES(?,?,?,?)', [Date.now(), place, err.message, err.stack ?? null]);
  }
  logExp(at: number, sessionId: number | null, level: number, expPercent: number, map: string | null, monster: string | null, source: DataSource, gain: number | null = null) {
    this.run('INSERT INTO exp_log(at,session_id,level,exp_percent,map,monster,gain,source) VALUES(?,?,?,?,?,?,?,?)', [at, sessionId, level, expPercent, map, monster, gain, source]);
  }
  logItem(at: number, name: string, category: string, rare: boolean, map: string | null, source: DataSource) {
    this.run('INSERT INTO item_log(at,name,category,rare,map,source) VALUES(?,?,?,?,?,?)', [at, name, category, rare ? 1 : 0, map, source]);
  }
  logPotion(at: number, count: number) { this.run('INSERT INTO potion_log(at,count) VALUES(?,?)', [at, count]); }
  startSession(mode: string, level: number | null, exp: number | null): number {
    return this.run('INSERT INTO session(started_at,mode,start_level,start_exp) VALUES(?,?,?,?)', [Date.now(), mode, level, exp]);
  }
  endSession(id: number, level: number | null, exp: number | null) { this.run('UPDATE session SET ended_at=?, end_level=?, end_exp=? WHERE id=?', [Date.now(), level, exp, id]); }

  recentDecisions(limit = 100) { return this.all('SELECT * FROM decision_log ORDER BY id DESC LIMIT ?', [limit]); }
  recentItems(limit = 100) { return this.all('SELECT * FROM item_log ORDER BY id DESC LIMIT ?', [limit]); }
  recentErrors(limit = 50) { return this.all('SELECT * FROM error_log ORDER BY id DESC LIMIT ?', [limit]); }
  expLogSince(at: number) { return this.all<{ at: number; level: number; exp_percent: number; map: string | null; monster: string | null; source: string }>('SELECT at, level, exp_percent, map, monster, source FROM exp_log WHERE at>=? ORDER BY at', [at]); }

  /** 사용한 물약 수: 연속 기록에서 감소량만 합산 (보충은 제외) */
  potionsUsedSince(at: number): number {
    const rows = this.all<{ count: number }>('SELECT count FROM potion_log WHERE at>=? ORDER BY at', [at]);
    let used = 0;
    for (let i = 1; i < rows.length; i++) { const d = Number(rows[i - 1].count) - Number(rows[i].count); if (d > 0) used += d; }
    return used;
  }
}

// ---------- 예시 데이터 (SAMPLE) ----------
/**
 * 실제 게임 자료가 아닌 예시 데이터. 화면과 보고서에 "예시"로 표시되며,
 * 사용자가 확인된 자료(CSV/JSON)를 가져오면 대체된다.
 */
export function seedSample(db: AppDb) {
  if (Number(db.get<{ c: number }>('SELECT count(*) c FROM hunting_ground')?.c ?? 0) > 0) return false;
  db.tx(() => {
    const bands: [number, number][] = [[1, 10], [10, 20], [20, 30], [30, 40], [40, 50], [50, 60], [60, 70], [70, 80], [80, 90], [90, 99], [99, 120]];
    bands.forEach(([lo, hi], i) => {
      const gid = db.run('INSERT INTO hunting_ground(name,area,min_level,max_level,source,note) VALUES(?,?,?,?,?,?)',
        [`[예시] 사냥터 ${String.fromCharCode(65 + i)} (Lv.${lo}~${hi})`, '[예시] 지역', lo, hi, 'SAMPLE', '예시 데이터 - 실제 사냥터 자료로 교체하세요']);
      for (let k = 0; k < 3; k++) {
        const lv = Math.min(hi + 2, lo + Math.round(((hi - lo) * (k + 0.5)) / 3));
        db.run('INSERT INTO monster(name,level,exp,hp,danger,aggressive,ground_id,source) VALUES(?,?,?,?,?,?,?,?)',
          [`[예시] 몬스터 ${String.fromCharCode(65 + i)}${k + 1}`, lv, Math.round(30 * Math.pow(lv, 1.6)), Math.round(200 * Math.pow(lv, 1.4)), k === 2 ? 2 : 1, k === 2 ? 1 : 0, gid, 'SAMPLE']);
      }
    });
    const qs: [string, number, number, number, number][] = [
      ['[예시] 일일 처치 퀘스트', 10, 20000, 15, 1], ['[예시] 일일 수집 퀘스트', 20, 45000, 20, 1], ['[예시] 메인 퀘스트 1', 5, 8000, 10, 0], ['[예시] 메인 퀘스트 2', 30, 120000, 25, 0],
    ];
    for (const [n, lv, exp, min, daily] of qs) db.run('INSERT INTO quest(name,min_level,exp_reward,est_minutes,daily,status,source) VALUES(?,?,?,?,?,?,?)', [n, lv, exp, min, daily, 'available', 'SAMPLE']);
    const ds: [string, number, number, number, number, number, number][] = [
      ['[예시] 초급 던전', 25, 5000, 2, 150000, 15, 3], ['[예시] 중급 던전', 50, 20000, 3, 600000, 20, 2], ['[예시] 상급 던전', 80, 60000, 4, 2000000, 30, 1],
    ];
    for (const [n, lv, pw, dg, exp, min, lim] of ds) db.run('INSERT INTO dungeon(name,min_level,recommended_power,boss_danger,exp_reward,est_minutes,daily_limit,source) VALUES(?,?,?,?,?,?,?,?)', [n, lv, pw, dg, exp, min, lim, 'SAMPLE']);
  });
  return true;
}

/** 사용자가 확인한 게임 자료 가져오기(JSON). 가져온 데이터는 USER_VERIFIED로 표시하고 같은 종류의 예시 데이터를 지운다 */
export interface ImportBundle {
  huntingGrounds?: { name: string; area?: string; minLevel: number; maxLevel: number; note?: string; monsters?: { name: string; level: number; exp: number; hp?: number; danger?: number; aggressive?: boolean }[] }[];
  quests?: { name: string; minLevel: number; expReward: number; estMinutes: number; daily?: boolean }[];
  dungeons?: { name: string; minLevel: number; recommendedPower?: number; bossDanger?: number; expReward: number; estMinutes: number; dailyLimit?: number }[];
  expTable?: { level: number; requiredExp: number }[];
}
export function importBundle(db: AppDb, b: ImportBundle): { grounds: number; monsters: number; quests: number; dungeons: number; expLevels: number } {
  const n = { grounds: 0, monsters: 0, quests: 0, dungeons: 0, expLevels: 0 };
  const num = (v: unknown, name: string) => { const x = Number(v); if (!Number.isFinite(x)) throw new Error(`${name} 값이 숫자가 아닙니다: ${String(v)}`); return x; };
  db.tx(() => {
    if (b.huntingGrounds?.length) {
      db.run("DELETE FROM hunting_ground WHERE source='SAMPLE'");
      for (const g of b.huntingGrounds) {
        if (!g.name) throw new Error('사냥터 이름이 없습니다');
        const gid = db.run('INSERT INTO hunting_ground(name,area,min_level,max_level,source,note) VALUES(?,?,?,?,?,?)', [g.name, g.area ?? '', num(g.minLevel, 'minLevel'), num(g.maxLevel, 'maxLevel'), 'USER_VERIFIED', g.note ?? null]);
        n.grounds++;
        for (const m of g.monsters ?? []) {
          db.run('INSERT INTO monster(name,level,exp,hp,danger,aggressive,ground_id,source) VALUES(?,?,?,?,?,?,?,?)', [m.name, num(m.level, 'level'), num(m.exp, 'exp'), m.hp ?? null, m.danger ?? 1, m.aggressive ? 1 : 0, gid, 'USER_VERIFIED']);
          n.monsters++;
        }
      }
    }
    if (b.quests?.length) {
      db.run("DELETE FROM quest WHERE source='SAMPLE'");
      for (const q of b.quests) { db.run('INSERT INTO quest(name,min_level,exp_reward,est_minutes,daily,status,source) VALUES(?,?,?,?,?,?,?)', [q.name, num(q.minLevel, 'minLevel'), num(q.expReward, 'expReward'), num(q.estMinutes, 'estMinutes'), q.daily ? 1 : 0, 'available', 'USER_VERIFIED']); n.quests++; }
    }
    if (b.dungeons?.length) {
      db.run("DELETE FROM dungeon WHERE source='SAMPLE'");
      for (const d of b.dungeons) { db.run('INSERT INTO dungeon(name,min_level,recommended_power,boss_danger,exp_reward,est_minutes,daily_limit,source) VALUES(?,?,?,?,?,?,?,?)', [d.name, num(d.minLevel, 'minLevel'), d.recommendedPower ?? 0, d.bossDanger ?? 2, num(d.expReward, 'expReward'), num(d.estMinutes, 'estMinutes'), d.dailyLimit ?? 0, 'USER_VERIFIED']); n.dungeons++; }
    }
    for (const e of b.expTable ?? []) { db.run('INSERT OR REPLACE INTO exp_table(level,required_exp,source) VALUES(?,?,?)', [num(e.level, 'level'), num(e.requiredExp, 'requiredExp'), 'USER_VERIFIED']); n.expLevels++; }
  });
  return n;
}
