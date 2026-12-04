// 프로젝트 관리: 프로젝트마다 폴더 하나 (원본 영상, 설정, 결과, 기록)
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, basename, extname } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { ShortsSettings } from './types';
import { DEFAULT_SETTINGS } from './types';

export type ProjectStatus = 'new' | 'running' | 'done' | 'failed' | 'cancelled';

export interface Project {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  inputs: Array<{ file: string; originalName: string; size: number; source?: string }>;
  settings: ShortsSettings;
  sourceNote: string;
  /** 사용자가 영상 사용 권한을 확인했는지 */
  rightsConfirmed: boolean;
  status: ProjectStatus;
  progress: { step: string; pct: number; detail?: string };
  log: string[];
  error?: string;
  result?: { video: string; duration: number; mood: string; qaOk: boolean; files: string[] };
}

const ID_RE = /^[a-z0-9-]{6,40}$/;
const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4v', '.avi']);

export class ProjectStore {
  constructor(public root: string) { mkdirSync(root, { recursive: true }); }

  dir(id: string): string {
    if (!ID_RE.test(id)) throw new Error('잘못된 프로젝트 번호');
    return join(this.root, id);
  }

  list(): Project[] {
    return readdirSync(this.root).filter((d) => ID_RE.test(d) && existsSync(join(this.root, d, 'project.json')))
      .map((d) => this.get(d)).filter((p): p is Project => !!p)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  get(id: string): Project | null {
    try { return JSON.parse(readFileSync(join(this.dir(id), 'project.json'), 'utf8')) as Project; } catch { return null; }
  }

  create(name: string): Project {
    const now = new Date().toISOString();
    const id = now.slice(0, 10).replace(/-/g, '') + '-' + randomBytes(4).toString('hex');
    const p: Project = { id, name: (name || '새 쇼츠').slice(0, 80), createdAt: now, updatedAt: now, inputs: [], settings: { ...DEFAULT_SETTINGS }, sourceNote: '', rightsConfirmed: false, status: 'new', progress: { step: '', pct: 0 }, log: [] };
    mkdirSync(join(this.dir(id), 'inputs'), { recursive: true });
    this.save(p);
    return p;
  }

  save(p: Project): void {
    p.updatedAt = new Date().toISOString();
    const f = join(this.dir(p.id), 'project.json');
    writeFileSync(f + '.tmp', JSON.stringify(p, null, 2));
    renameSync(f + '.tmp', f);
  }

  update(id: string, fn: (p: Project) => void): Project {
    const p = this.get(id);
    if (!p) throw new Error('프로젝트가 없습니다');
    fn(p); this.save(p);
    return p;
  }

  /** 올린 파일 이름을 안전한 이름으로 */
  inputPath(id: string, originalName: string): { file: string; path: string } {
    const ext = extname(originalName).toLowerCase();
    if (!VIDEO_EXT.has(ext)) throw new Error('영상 파일(mp4, mov, mkv, webm, m4v, avi)만 올릴 수 있습니다');
    const n = (this.get(id)?.inputs.length ?? 0) + 1;
    const file = `input_${String(n).padStart(2, '0')}${ext}`;
    return { file, path: join(this.dir(id), 'inputs', file) };
  }

  addInput(id: string, file: string, originalName: string, source = ''): Project {
    const size = statSync(join(this.dir(id), 'inputs', file)).size;
    return this.update(id, (p) => { p.inputs.push({ file, originalName: basename(originalName).slice(0, 120), size, source: source.slice(0, 300) }); if (p.status !== 'running') p.status = 'new'; });
  }

  removeInput(id: string, file: string): Project {
    return this.update(id, (p) => {
      const i = p.inputs.findIndex((x) => x.file === file);
      if (i >= 0) { rmSync(join(this.dir(id), 'inputs', p.inputs[i].file), { force: true }); p.inputs.splice(i, 1); }
    });
  }

  /** 순서 바꾸기 (짜집기 순서) */
  reorder(id: string, files: string[]): Project {
    return this.update(id, (p) => { const m = new Map(p.inputs.map((x) => [x.file, x])); const next = files.map((f) => m.get(f)).filter((x): x is Project['inputs'][number] => !!x); if (next.length === p.inputs.length) p.inputs = next; });
  }

  remove(id: string): void { rmSync(this.dir(id), { recursive: true, force: true }); }

  outDir(id: string): string { return join(this.dir(id), 'output'); }

  /** 결과 폴더 안의 파일만 (경로 조작 방지) */
  outputFile(id: string, name: string): string | null {
    if (!/^[\w.-]+(\/[\w.-]+)?$/.test(name) || name.includes('..')) return null;
    const p = join(this.outDir(id), name);
    return existsSync(p) && statSync(p).isFile() ? p : null;
  }
}
