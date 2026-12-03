// 🩺 점검 도우미: 남은 실기 점검을 한 항목씩 큰 글씨로. PC와 iPhone 결과가 PC 결과 파일 하나에 합쳐진다.
import React, { useEffect, useMemo, useState } from 'react';
import type { JarvisApi } from '../engine/api';
import { STATUS_LABEL, type CheckItem, type CheckResult, type CheckStatus } from '../../shared/checklist';

/** 마이크 소리 크기 측정: 3초 동안 가장 큰 소리와 평균 (녹음은 저장하지 않음) */
export async function measureMicLevel(levels: () => number, ms = 3000): Promise<{ peak: number; avg: number }> {
  let peak = 0, sum = 0, n = 0;
  const end = Date.now() + ms;
  while (Date.now() < end) { const l = levels(); peak = Math.max(peak, l); sum += l; n++; await new Promise((r) => setTimeout(r, 50)); }
  return { peak, avg: n ? sum / n : 0 };
}

export function CheckHelper({ api, device, toast, measureMic }: {
  api: JarvisApi; device: 'pc' | 'iphone'; toast: (m: string) => void;
  /** 3초 동안 마이크 소리 크기 재기 (화면마다 마이크를 다루는 방법이 달라 밖에서 받음) */
  measureMic: () => Promise<{ peak: number; avg: number }>;
}) {
  const [items, setItems] = useState<CheckItem[]>([]);
  const [results, setResults] = useState<Record<string, CheckResult>>({});
  const [idx, setIdx] = useState(0);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [view, setView] = useState<'item' | 'list' | 'report'>('item');
  const [report, setReport] = useState<{ file: string; content: string } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  // iPhone 화면은 iPhone 항목만
  const mine = useMemo(() => items.filter((i) => device === 'pc' || i.device === 'iphone'), [items, device]);
  const item = mine[Math.min(idx, mine.length - 1)];
  const r = item ? results[item.id] : undefined;

  const load = () => api.check().then((d) => { setItems(d.items); setResults(d.results); }).catch(() => {});
  // 다른 기기(iPhone ↔ PC)에서 고른 결과도 보이도록 몇 초마다 새로 고침
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [api]); // eslint-disable-line
  // 처음 열면 아직 안 한 첫 항목부터
  useEffect(() => { if (mine.length && idx === 0) { const k = mine.findIndex((i) => !results[i.id]); if (k > 0) setIdx(k); } }, [mine.length]); // eslint-disable-line
  useEffect(() => { setNote(r?.note ?? ''); }, [item?.id]); // eslint-disable-line

  const save = async (status: CheckStatus, measured = r?.measured) => {
    if (!item) return;
    try { setResults(await api.saveCheck(item.id, { status, note, measured })); } catch (e: any) { toast(e.message); }
  };
  const measure = async () => {
    if (!item?.auto) return;
    setBusy(item.auto === 'mic' ? '3초 동안 평소 목소리로 말하세요…' : '측정 중…');
    try {
      if (item.auto === 'mic') {
        const m = await measureMic();
        const measured = `최대 ${Math.round(m.peak * 100)}% · 평균 ${Math.round(m.avg * 100)}%`;
        await save(m.peak >= 0.1 ? 'pass' : 'fail', measured);
      } else {
        const m = await api.autoCheck(item.auto);
        await save(m.suggest, m.measured);
      }
    } catch (e: any) { toast(e.message); } finally { setBusy(''); }
  };
  const saveReport = async () => {
    try { setReport(await api.checkReport()); setView('report'); } catch (e: any) { toast(e.message); }
  };

  if (!item) return <div>점검 항목을 불러오는 중…</div>;
  const done = mine.filter((i) => results[i.id]).length;

  if (view === 'report' && report) return (
    <div className="check-helper">
      <p>결과를 이 PC에 저장했습니다 (외부로 보내지 않음):<br /><code className="url">{report.file}</code></p>
      <pre className="check-report" tabIndex={0} aria-label="점검 결과">{report.content}</pre>
      <div className="row">
        <button className="big" onClick={() => navigator.clipboard?.writeText(report.content).then(() => toast('결과를 복사했습니다'), () => toast('복사하지 못했습니다'))}>📋 결과 복사</button>
        <button className="big" onClick={() => setView('item')}>점검으로 돌아가기</button>
      </div>
    </div>
  );

  if (view === 'list') return (
    <div className="check-helper">
      <p className="subtitle">{done}/{mine.length} 점검함 · 항목을 누르면 그 항목으로 갑니다</p>
      <ul className="check-list">
        {mine.map((i, k) => (
          <li key={i.id}><button className="small" onClick={() => { setIdx(k); setView('item'); }}>
            <span className="check-st">{results[i.id] ? STATUS_LABEL[results[i.id].status] : '아직'}</span> {i.group} · {i.title}{i.device === 'iphone' && device === 'pc' ? ' (iPhone)' : ''}
          </button></li>
        ))}
      </ul>
      <div className="row"><button className="big" onClick={() => setView('item')}>돌아가기</button></div>
    </div>
  );

  const canSet = device === 'pc' || item.device === 'iphone';
  return (
    <div className="check-helper">
      <div className="subtitle" aria-live="polite">{idx + 1}/{mine.length} · {item.group} · 점검함 {done}개</div>
      <h3 className="check-title">{item.title}{item.device === 'iphone' && device === 'pc' ? ' (iPhone에서)' : ''}</h3>
      <ol className="check-how">{item.how.map((h) => <li key={h}>{h}</li>)}</ol>
      <div className="notice"><b>통과 기준</b> · {item.pass}</div>
      {item.auto && canSet && <button className="big wide" disabled={!!busy} onClick={measure}>📏 자동 측정</button>}
      {busy && <div className="notice" role="status">{busy}</div>}
      {r?.measured && <div className="check-measured" role="status">측정: {r.measured}</div>}
      {canSet ? (
        <>
          <label className="row"><span>메모</span><textarea aria-label="메모" value={note} maxLength={500} rows={2} onChange={(e) => setNote(e.target.value)} onBlur={() => { if (r && note !== r.note) save(r.status); }} style={{ flex: 1 }} /></label>
          <div className="grid check-status" role="group" aria-label="결과">
            {(['pass', 'partial', 'fail', 'skip'] as CheckStatus[]).map((s) => (
              <button key={s} className={'big ' + (r?.status === s ? 'on' : '')} aria-pressed={r?.status === s} onClick={() => save(s)}>{STATUS_LABEL[s]}</button>
            ))}
          </div>
        </>
      ) : <p className="subtitle">이 항목은 PC에서 기록합니다.</p>}
      {r && <p className="subtitle">기록: {STATUS_LABEL[r.status]} · {r.by} · {new Date(r.at).toLocaleString()}</p>}
      <div className="row check-nav">
        <button className="big" disabled={idx === 0} onClick={() => setIdx(idx - 1)}>◀ 이전</button>
        <button className="big" onClick={() => setView('list')}>📋 목록</button>
        <button className="big" disabled={idx >= mine.length - 1} onClick={() => setIdx(idx + 1)}>다음 ▶</button>
      </div>
      {device === 'pc' && (
        <div className="row">
          <button className="big" onClick={saveReport}>📄 결과 저장 · 열기</button>
          {!confirmReset
            ? <button className="small" onClick={() => setConfirmReset(true)}>처음부터 다시</button>
            : <button className="small danger" onClick={() => api.resetCheck().then(() => { setResults({}); setIdx(0); setConfirmReset(false); toast('점검 결과를 지웠습니다'); }, (e) => toast(e.message))}>정말 모든 결과 지우기</button>}
        </div>
      )}
    </div>
  );
}
