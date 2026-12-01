// 내 데이터 관리: 요약, 백업 목록·보관 개수, 백업에서 대화 지우기, 내보내기·가져오기, 전체 초기화
// 원칙: 지우는 일은 모두 사용자가 화면에서 확인(confirm)한 요청만 처리한다.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync, copyFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import initSqlJs from 'sql.js';
import type { JarvisDB } from './db';
import { DEFAULT_SETTINGS, type SettingsSection } from '../shared/settings';

export const EXPORT_FORMAT = 'astra-jarvis-data';
export const EXPORT_VERSION = 1;
/** 하루 1개 자동 백업 파일 이름 (보관 개수 정리 대상은 이것뿐, 초기화 직전 백업 등은 건드리지 않음) */
const DAILY = /^jarvis-\d{4}-\d{2}-\d{2}\.db$/;
const LIMITS = { dictionary: 5000, memories: 2000, memos: 5000, recordings: 500, text: 2000 };

export interface BackupInfo { file: string; sizeKB: number; date: string; daily: boolean }

export class DataManager {
  constructor(private db: JarvisDB, private dataDir: string, private wasmPath: string) {}
  get backupDir() { return join(this.dataDir, 'backup'); }
  get recordingsDir() { return join(this.dataDir, 'recordings'); }

  listBackups(): BackupInfo[] {
    if (!existsSync(this.backupDir)) return [];
    return readdirSync(this.backupDir)
      .filter((f) => f.endsWith('.db'))
      .map((f) => { const st = statSync(join(this.backupDir, f)); return { file: f, sizeKB: Math.ceil(st.size / 1024), date: new Date(st.mtimeMs).toISOString(), daily: DAILY.test(f) }; })
      .sort((a, b) => b.file.localeCompare(a.file));
  }

  recordings(): { count: number; sizeKB: number; files: string[] } {
    if (!existsSync(this.recordingsDir)) return { count: 0, sizeKB: 0, files: [] };
    const files = readdirSync(this.recordingsDir).filter((f) => f.endsWith('.wav'));
    const size = files.reduce((a, f) => a + statSync(join(this.recordingsDir, f)).size, 0);
    return { count: files.length, sizeKB: Math.ceil(size / 1024), files };
  }

  /** 보관 개수 (0 = 모두 보관, 기본) */
  get backupKeep(): number { return Math.max(0, Number(this.db.getMeta('backupKeep') ?? 0) || 0); }

  summary() {
    const c = this.db.counts();
    const backups = this.listBackups();
    return {
      dataDir: this.dataDir, backupDir: this.backupDir, recordingsDir: this.recordingsDir,
      counts: c,
      recordings: (({ count, sizeKB }) => ({ count, sizeKB }))(this.recordings()),
      backups, backupKeep: this.backupKeep,
      backupSizeKB: backups.reduce((a, b) => a + b.sizeKB, 0),
      dbSizeKB: existsSync(this.db.file) ? Math.ceil(statSync(this.db.file).size / 1024) : 0,
    };
  }

  /** 보관 개수를 줄이면 지워질 자동 백업 (오래된 것부터) */
  pruneCandidates(keep: number): string[] {
    if (!keep) return [];
    return this.listBackups().filter((b) => b.daily).slice(keep).map((b) => b.file);
  }

  /** 보관 개수 저장 + (확인된 경우) 넘치는 자동 백업 삭제 */
  setBackupKeep(keep: number, confirm: boolean): { keep: number; deleted: string[] } {
    keep = Math.max(0, Math.min(365, Math.floor(Number(keep) || 0)));
    const victims = this.pruneCandidates(keep);
    if (victims.length && confirm !== true) throw new ConfirmRequired(`${victims.length}개의 백업 파일이 지워집니다. 확인이 필요합니다.`, victims);
    for (const f of victims) unlinkSync(join(this.backupDir, f));
    this.db.setMeta('backupKeep', String(keep));
    return { keep, deleted: victims };
  }

  /** 시작할 때: 사용자가 정한 보관 개수가 있으면 그만큼만 남김 (정한 적 없으면 아무것도 지우지 않음) */
  applyBackupKeep(): string[] {
    const keep = this.backupKeep;
    if (!keep) return [];
    const victims = this.pruneCandidates(keep);
    for (const f of victims) { try { unlinkSync(join(this.backupDir, f)); } catch { /* */ } }
    return victims;
  }

  /** 이전 백업 파일들에서도 대화 기록·들은 말 원문·대화 요약을 지운다 (파일은 남기고 내용만) */
  async scrubBackups(): Promise<{ files: number; removed: number }> {
    const SQL = await initSqlJs({ wasmBinary: readFileSync(this.wasmPath) as unknown as ArrayBuffer });
    let files = 0, removed = 0;
    for (const b of this.listBackups()) {
      const path = join(this.backupDir, b.file);
      const d = new SQL.Database(readFileSync(path));
      try {
        const n = (t: string) => { try { return Number(d.exec(`SELECT COUNT(*) FROM ${t}`)[0]?.values[0][0] ?? 0); } catch { return 0; } };
        removed += n('history');
        for (const sql of ['DELETE FROM history', 'DELETE FROM recognition_log', "DELETE FROM meta WHERE key = 'historySummary'"]) { try { d.run(sql); } catch { /* 옛 백업에 표가 없을 수 있음 */ } }
        d.run('VACUUM');
        const tmp = path + '.tmp';
        writeFileSync(tmp, d.export());
        renameSync(tmp, path);
        files++;
      } finally { d.close(); }
    }
    return { files, removed };
  }

  /** 내보내기: 설정·발음 사전·기억·메모·목소리 정보 (+ 고른 경우 음성 녹음). 대화 기록·연결 기기 토큰은 넣지 않음 */
  exportData(includeRecordings: boolean, version: string) {
    const settings: any = { ...this.db.getSettings() };
    delete settings.mobile; // 이 PC의 연결 주소·포트
    const out: any = {
      format: EXPORT_FORMAT, version: EXPORT_VERSION, app: version, exportedAt: new Date().toISOString(),
      settings,
      dictionary: this.db.listDictionary().map((d) => ({ heard: d.heard, intended: d.intended, confirmed: d.confirmed })),
      memories: this.db.listMemories().map((m) => ({ text: m.text, importance: m.importance, created: m.created })),
      memos: this.db.listMemos().map((m) => ({ text: m.text, created: m.created })),
      profile: this.db.getProfile(),
    };
    if (includeRecordings) {
      out.recordings = this.recordings().files.slice(0, LIMITS.recordings).map((f) => ({ name: f, data: readFileSync(join(this.recordingsDir, f)).toString('base64') }));
    }
    return out;
  }

  /** 가져올 파일 검사: 형식이 틀리거나 너무 크면 오류. 통과하면 정리된 내용 */
  validate(raw: any) {
    const fail = (m: string) => { throw new Error('가져올 수 없는 파일입니다: ' + m); };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('형식이 올바르지 않음');
    if (raw.format !== EXPORT_FORMAT) fail('자비스 데이터 파일이 아님');
    if (raw.version !== EXPORT_VERSION) fail(`지원하지 않는 버전(${String(raw.version).slice(0, 10)})`);
    const arr = (k: string, max: number) => { const v = raw[k] ?? []; if (!Array.isArray(v)) fail(k + ' 형식'); if (v.length > max) fail(k + ' 항목이 너무 많음'); return v as any[]; };
    const okTime = (t: any) => (Number.isFinite(Number(t)) && Number(t) > 0 && Number(t) < Date.now() + 86400000 ? Number(t) : Date.now());
    const str = (v: any, max = LIMITS.text) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);
    const dictionary = arr('dictionary', LIMITS.dictionary).map((d) => ({ heard: str(d?.heard, 100), intended: str(d?.intended, 100), confirmed: d?.confirmed !== false })).filter((d) => d.heard && d.intended) as Array<{ heard: string; intended: string; confirmed: boolean }>;
    const memories = arr('memories', LIMITS.memories).map((m) => ({ text: str(m?.text, 300), importance: Math.max(1, Math.min(3, Number(m?.importance) || 2)), created: okTime(m?.created) })).filter((m) => m.text) as Array<{ text: string; importance: number; created: number }>;
    const memos = arr('memos', LIMITS.memos).map((m) => ({ text: str(m?.text, 500), created: okTime(m?.created) })).filter((m) => m.text) as Array<{ text: string; created: number }>;
    const recordings = arr('recordings', LIMITS.recordings).map((r) => ({ name: typeof r?.name === 'string' && /^[\w.-]{1,80}\.wav$/.test(r.name) && !r.name.startsWith('.') ? r.name : null, data: typeof r?.data === 'string' ? r.data : null })).filter((r) => r.name && r.data) as Array<{ name: string; data: string }>;
    const settings: any = raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings) ? raw.settings : {};
    if (settings.desktop && typeof settings.desktop === 'object') settings.desktop = { ...settings.desktop, displayId: null, widgetPosition: null }; // 다른 PC의 화면 위치는 쓰지 않음
    const sections = (Object.keys(settings) as SettingsSection[]).filter((s) => s in DEFAULT_SETTINGS && s !== 'mobile' && settings[s] && typeof settings[s] === 'object');
    const profile = raw.profile && typeof raw.profile === 'object' && !Array.isArray(raw.profile) ? raw.profile : {};
    return { exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt.slice(0, 40) : '', app: typeof raw.app === 'string' ? raw.app.slice(0, 20) : '', dictionary, memories, memos, recordings, settings, sections, profile };
  }

  /** 가져오기 미리 보기: 무엇이 들어오고 무엇이 바뀌는지 */
  preview(raw: any) {
    const v = this.validate(raw);
    const cur = this.db.counts();
    const curDict = new Map(this.db.listDictionary().map((d) => [d.heard, d.intended]));
    const curMem = new Set(this.db.listMemories().map((m) => m.text));
    return {
      exportedAt: v.exportedAt, app: v.app,
      incoming: { dictionary: v.dictionary.length, memories: v.memories.length, memos: v.memos.length, recordings: v.recordings.length, settings: v.sections },
      current: { dictionary: cur.dictionary, memories: cur.memories, memos: cur.memos },
      merge: {
        newDictionary: v.dictionary.filter((d) => !curDict.has(d.heard)).length,
        changedDictionary: v.dictionary.filter((d) => curDict.has(d.heard) && curDict.get(d.heard) !== d.intended).length,
        newMemories: v.memories.filter((m) => !curMem.has(m.text)).length,
      },
    };
  }

  /** 가져오기. merge = 지금 것에 더하기(설정은 그대로), replace = 사전·기억·메모·설정을 파일 내용으로 바꾸기 */
  importData(raw: any, mode: 'merge' | 'replace', confirm: boolean, includeRecordings: boolean) {
    if (confirm !== true) throw new ConfirmRequired('가져오기 전에 확인이 필요합니다.', []);
    if (mode !== 'merge' && mode !== 'replace') throw new Error('가져오기 방식은 합치기 또는 바꾸기입니다');
    const v = this.validate(raw);
    // 바꾸기 전 현재 상태를 백업 (되돌릴 수 있게)
    const before = this.backupNow('before-import');
    this.db.transaction(() => {
      if (mode === 'replace') { this.db.clearDictionary(); this.db.clearMemories(); this.db.clearMemos(); }
      for (const d of v.dictionary) this.db.addDictionary(d.heard, d.intended, d.confirmed);
      for (const m of v.memories) this.db.addMemory(m.text, m.importance, m.created);
      const existing = new Set(this.db.listMemos().map((m) => m.text));
      for (const m of v.memos) if (!existing.has(m.text)) { this.db.addMemo(m.text, m.created); existing.add(m.text); }
      if (mode === 'replace') {
        for (const s of v.sections) this.db.updateSection(s, v.settings[s]);
        for (const [k, val] of Object.entries(v.profile)) if (/^[\w.-]{1,60}$/.test(k)) this.db.setProfile(k, val);
      }
    });
    let recordings = 0;
    if (includeRecordings && v.recordings.length) {
      mkdirSync(this.recordingsDir, { recursive: true });
      for (const r of v.recordings) {
        const target = join(this.recordingsDir, r.name);
        if (existsSync(target)) continue; // 기존 파일은 덮어쓰지 않음
        writeFileSync(target, Buffer.from(r.data, 'base64'));
        recordings++;
      }
    }
    return { mode, backup: before, dictionary: v.dictionary.length, memories: v.memories.length, memos: v.memos.length, recordings, settings: mode === 'replace' ? v.sections : [] };
  }

  /** 지금 데이터베이스를 백업 폴더에 따로 저장 (자동 정리 대상 아님) */
  backupNow(tag: string): string {
    this.db.flush();
    mkdirSync(this.backupDir, { recursive: true });
    const name = `jarvis-${tag}-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
    copyFileSync(this.db.file, join(this.backupDir, name));
    return name;
  }

  /** 모든 데이터 초기화: 직전 상태를 백업해 두고 대화·기억·메모·사전·기기·알림·설정을 처음 상태로. 녹음 파일은 고른 경우에만 지움 */
  resetAll(confirm: string, deleteRecordings: boolean) {
    if (confirm !== RESET_CONFIRM) throw new ConfirmRequired('초기화 확인 문구가 맞지 않습니다.', []);
    const backup = this.backupNow('before-reset');
    this.db.wipeAll();
    let recordings = 0;
    if (deleteRecordings) for (const f of this.recordings().files) { unlinkSync(join(this.recordingsDir, f)); recordings++; }
    return { backup, recordings };
  }
}

export const RESET_CONFIRM = '모든 데이터 초기화';

export class ConfirmRequired extends Error {
  constructor(message: string, public files: string[]) { super(message); }
}
