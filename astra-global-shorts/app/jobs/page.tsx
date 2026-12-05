'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, STATUS_KO, statusClass } from '@/lib/client/api';

interface Job { id: string; kind: string; projectId: string | null; status: string; stage: string; percent: number; message: string; error: string | null; attempts: number; createdAt: string; startedAt: string | null; finishedAt: string | null }
interface Log { id: number; level: string; message: string; createdAt: string; projectId: string | null }
const KIND: Record<string, string> = { auto: '원클릭 자동 제작', analyze: '분석', render: '렌더링', discover: '영상 발굴', download: '영상 받기', backup: 'ZIP 백업' };

export default function Jobs() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [logs, setLogs] = useState<Log[]>([]);
  const [onlyErr, setOnlyErr] = useState(false);
  const load = useCallback(() => { api<{ jobs: Job[] }>('jobs').then((r) => setJobs(r.jobs)).catch(() => {}); api<Log[]>('logs').then(setLogs).catch(() => {}); }, []);
  useEffect(() => { load(); const t = setInterval(load, 2000); return () => clearInterval(t); }, [load]);
  const act = (id: string, action: 'cancel' | 'retry') => api(`jobs/${id}`, { body: { action } }).then(load).catch((e) => alert(e.message));
  const failed = jobs.filter((j) => j.status === 'failed');
  return (
    <>
      <div className="row"><h1 className="grow">⏳ 작업 대기열</h1>{failed.length > 0 && <button className="btn" onClick={async () => { for (const j of failed) await act(j.id, 'retry'); }}>🔁 실패한 작업 {failed.length}개 모두 다시 시도</button>}</div>
      <p className="muted">작업은 한 번에 하나씩 순서대로 실행됩니다. 프로그램을 껐다 켜도 중단된 작업은 자동으로 다시 대기열에 들어갑니다.</p>
      {!jobs.length && <div className="card muted">작업이 없습니다.</div>}
      {jobs.map((j) => (
        <div key={j.id} className="card">
          <div className="row"><span className={`pill ${statusClass(j.status)}`}>{STATUS_KO[j.status] ?? j.status}</span><b className="grow">{KIND[j.kind] ?? j.kind}</b>
            <span className="muted">{new Date(j.createdAt).toLocaleString('ko-KR')}{j.attempts > 1 ? ` · ${j.attempts}번째 시도` : ''}</span>
            {j.projectId && <Link className="btn sm" href={`/project/${j.projectId}`}>프로젝트</Link>}
            {(j.status === 'running' || j.status === 'queued') && <button className="btn sm" onClick={() => act(j.id, 'cancel')}>취소</button>}
            {(j.status === 'failed' || j.status === 'canceled') && <button className="btn sm" onClick={() => act(j.id, 'retry')}>다시 시도</button>}</div>
          {(j.status === 'running' || j.status === 'queued') && <><div className="muted" style={{ marginTop: 8 }}>{j.stage} · {j.message}</div><div className="bar"><i style={{ width: `${j.percent}%` }} /></div></>}
          {j.error && <div className="err" style={{ marginTop: 8, whiteSpace: 'pre-wrap', fontSize: 14 }}>{j.error}</div>}
        </div>))}
      <div className="row"><h2 className="grow">🧾 오류·작업 로그</h2><label className="chk"><input type="checkbox" checked={onlyErr} onChange={(e) => setOnlyErr(e.target.checked)} />오류만 보기</label></div>
      <div className="log" style={{ maxHeight: 480 }}>{logs.filter((l) => !onlyErr || l.level === 'error').map((l) => `[${new Date(l.createdAt).toLocaleString('ko-KR')}] ${l.level === 'error' ? '❌ ' : l.level === 'warn' ? '⚠ ' : ''}${l.message}`).join('\n') || '로그 없음'}</div>
    </>
  );
}
