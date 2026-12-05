'use client';
export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(`/api/${path}`, { method: opts.method ?? (opts.body ? 'POST' : 'GET'), headers: opts.body ? { 'content-type': 'application/json' } : undefined, body: opts.body ? JSON.stringify(opts.body) : undefined, cache: 'no-store' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error || `오류 ${r.status}`);
  return j as T;
}

/** 큰 영상 파일 업로드 (진행률 표시) */
export function uploadFile<T>(path: string, file: File, headers: Record<string, string>, onProgress: (p: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/api/${path}`);
    x.setRequestHeader('x-file-name', encodeURIComponent(file.name));
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => { let j: unknown = {}; try { j = JSON.parse(x.responseText); } catch { /* 무시 */ } if (x.status >= 200 && x.status < 300) resolve(j as T); else reject(new Error((j as { error?: string }).error || `업로드 실패 ${x.status}`)); };
    x.onerror = () => reject(new Error('네트워크 오류로 업로드하지 못했습니다.'));
    x.send(file);
  });
}

export const fmtTime = (t: number) => { const m = Math.floor(t / 60); const s = t - m * 60; return `${m}:${s.toFixed(1).padStart(4, '0')}`; };
export const fmtSize = (b: number) => (b > 1e9 ? `${(b / 1e9).toFixed(2)}GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)}MB` : `${Math.round(b / 1e3)}KB`);
export const STATUS_KO: Record<string, string> = { new: '대기', queued: '대기열', working: '제작 중', done: '완료', failed: '실패', running: '진행 중', canceled: '취소됨' };
export const statusClass = (s: string) => (s === 'done' ? 'ok' : s === 'failed' ? 'bad' : s === 'working' || s === 'running' ? 'run' : s === 'canceled' ? 'warn' : '');
