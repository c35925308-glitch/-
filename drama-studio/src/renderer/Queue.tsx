import { Fragment, useState } from 'react';
import { call, type Job } from './api';

const ST: Record<string, string> = { queued: '대기', running: '진행 중', paused: '일시정지', done: '완료', failed: '실패', cancelled: '취소', interrupted: '중단됨(재시작 필요)' };

export function QueueView({ jobs, reload }: { jobs: Job[]; reload: () => Promise<void> }) {
  const [open, setOpen] = useState<number | null>(null);
  const [log, setLog] = useState('');
  const act = async (ch: string, id: number) => { await call(ch, id); await reload(); };
  return (
    <div className="panel-page">
      <h2>📋 작업 대기열</h2>
      <p className="hint">작업은 순서대로 하나씩 진행됩니다. 프로그램을 껐다 켜면 중단된 작업이 표시되고 [다시 시작]으로 이어서 할 수 있습니다 (분석 결과는 저장되어 다시 하지 않습니다).</p>
      <table className="tbl jobs">
        <thead><tr><th>#</th><th>프로젝트</th><th>작업</th><th>상태</th><th>진행</th><th>단계</th><th></th></tr></thead>
        <tbody>
          {jobs.map((j) => (
            <Fragment key={j.id}>
              <tr className={'j-' + j.status}>
                <td>{j.id}</td><td>{j.project}</td><td>{j.label}</td><td>{ST[j.status] ?? j.status}</td>
                <td><div className="bar small"><div style={{ width: Math.round(j.progress * 100) + '%' }} /></div>{Math.round(j.progress * 100)}%</td>
                <td className="step">{j.error ? <span className="qbad">{j.error}</span> : j.step}</td>
                <td className="acts">
                  {j.status === 'running' && <button className="btn small warn" onClick={() => act('job:pause', j.id)}>일시정지</button>}
                  {j.status === 'paused' && <button className="btn small" onClick={() => act('job:resume', j.id)}>계속</button>}
                  {['running', 'paused', 'queued'].includes(j.status) && <button className="btn small danger" onClick={() => act('job:cancel', j.id)}>취소</button>}
                  {['failed', 'cancelled', 'interrupted'].includes(j.status) && <button className="btn small" onClick={() => act('job:retry', j.id)}>다시 시작</button>}
                  <button className="btn small" onClick={async () => { if (open === j.id) { setOpen(null); return; } setLog(await call<string>('job:log', j.id)); setOpen(j.id); }}>기록</button>
                </td>
              </tr>
              {open === j.id && <tr><td colSpan={7}><pre className="log">{log}</pre></td></tr>}
            </Fragment>
          ))}
          {!jobs.length && <tr><td colSpan={7}>작업이 없습니다.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
