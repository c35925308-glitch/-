// AI 도구 설치 창, 결과 자세히 보기(업로드 문구 복사·썸네일 고르기·검사 결과 표·CapCut 내보내기)
import { useEffect, useState } from 'react';

const api = window.studio;

interface Item { id: string; name: string; detail: string; sizeMB: number; supported: boolean; installed: boolean; running: boolean }

export function Installer({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [prog, setProg] = useState<Record<string, { done: number; total: number; text: string }>>({});
  const [msg, setMsg] = useState<Record<string, string>>({});
  const load = async () => setItems(await api.invoke<Item[]>('install:items'));
  useEffect(() => {
    void load();
    return api.on('install:progress', (p: { id: string; done: number; total: number; text: string }) => setProg((x) => ({ ...x, [p.id]: p })));
  }, []);
  const go = async (id: string) => {
    setMsg((m) => ({ ...m, [id]: '' }));
    void load();
    try { const r = await api.invoke<string>('install:run', id); setMsg((m) => ({ ...m, [id]: '✓ ' + r })); }
    catch (e) { setMsg((m) => ({ ...m, [id]: '✗ ' + String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })); }
    void load();
  };
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" role="dialog" aria-label="AI 도구 설치" onClick={(e) => e.stopPropagation()}>
        <h3>AI 도구 설치 (무료·로컬)</h3>
        <p className="meta">공식 배포처(GitHub whisper.cpp 릴리스, Hugging Face ggerganov/whisper.cpp, 내 컴퓨터의 Ollama)에서만 받습니다. 배포처가 SHA-256을 알려 주면 받은 파일과 대조합니다. 유료 결제는 없습니다.</p>
        {items.map((it) => {
          const p = prog[it.id];
          const pct = p && p.total ? Math.round((p.done / p.total) * 100) : null;
          return (
            <div key={it.id} className="job" style={{ margin: '8px 0' }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>{it.name}</strong>
                <span className="meta">{it.installed ? '설치됨' : it.supported ? `약 ${it.sizeMB >= 1000 ? (it.sizeMB / 1000).toFixed(1) + 'GB' : it.sizeMB + 'MB'}` : '이 운영체제 미지원'}</span>
              </div>
              <div className="meta">{it.detail}</div>
              {it.running && <><div className="bar"><i style={{ width: `${pct ?? 5}%` }} /></div><div className="meta">{p?.text ?? '연결 중…'}{pct !== null ? ` (${pct}%)` : ''}</div></>}
              {msg[it.id] && <div className={msg[it.id].startsWith('✓') ? 'meta' : 'err'}>{msg[it.id]}</div>}
              <div className="row" style={{ marginTop: 6 }}>
                {!it.running && <button disabled={!it.supported || (it.installed && it.id !== 'ollama-model')} onClick={() => void go(it.id)}>{it.installed ? '설치됨' : '받기'}</button>}
                {it.running && <button className="danger" onClick={() => void api.invoke('install:cancel', it.id)}>멈추기</button>}
                {it.id === 'ollama-model' && <button onClick={() => void api.invoke('install:ollama-site')}>Ollama 공식 사이트 열기</button>}
              </div>
            </div>
          );
        })}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}><button onClick={onClose}>닫기</button></div>
      </div>
    </div>
  );
}

interface Details {
  bestTitle: string; titles: string[]; description: string; hashtags: string; searchTags: string; pinned: string; thumbs: Array<string | null>;
  qa: Array<{ group: string; name: string; status: 'pass' | 'fail' | 'unknown'; detail: string; help: string }>;
}

function Copy({ text, label }: { text: string; label: string }) {
  const [ok, setOk] = useState(false);
  return <button disabled={!text} onClick={async () => { await api.invoke('clip:write', text); setOk(true); setTimeout(() => setOk(false), 1500); }}>{ok ? '복사됨 ✓' : label}</button>;
}

export function ResultDetails({ jobId, say }: { jobId: number; say: (s: string) => void }) {
  const [d, setD] = useState<Details | null>(null);
  const [thumbSel, setThumbSel] = useState(1);
  const [showPass, setShowPass] = useState(false);
  useEffect(() => { void api.invoke<Details>('jobs:details', jobId).then(setD).catch(() => setD(null)); }, [jobId]);
  if (!d) return null;
  const fails = d.qa.filter((r) => r.status !== 'pass');
  return (
    <div className="details">
      <h4>업로드 자료</h4>
      <div className="row"><b style={{ flex: 1 }}>{d.bestTitle || '(제목 없음)'}</b><Copy text={d.bestTitle} label="제목 복사" /></div>
      {d.titles.length > 1 && <details><summary className="meta">다른 제목 후보 {d.titles.length}개</summary>{d.titles.map((t) => <div key={t} className="row"><span style={{ flex: 1 }}>{t}</span><Copy text={t} label="복사" /></div>)}</details>}
      <div className="row" style={{ marginTop: 6 }}>
        <Copy text={d.description} label="설명 복사" /><Copy text={d.hashtags} label="해시태그 복사" /><Copy text={d.searchTags} label="검색 태그 복사" /><Copy text={d.pinned.split('\n')[0]?.replace(/^\d+\.\s*/, '') ?? ''} label="고정 댓글 복사" />
      </div>
      <h4>썸네일 고르기 <span className="meta">고른 것이 thumbnail.jpg가 됩니다</span></h4>
      <div className="row">
        {d.thumbs.map((t, i) => t && (
          <button key={i} className={'thumbpick' + (thumbSel === i + 1 ? ' on' : '')} aria-label={`썸네일 ${i + 1} 선택`}
            onClick={async () => { await api.invoke('jobs:set-thumbnail', jobId, i + 1); setThumbSel(i + 1); say(`썸네일 ${i + 1}번을 대표 썸네일로 정했습니다.`); }}>
            <img src={t} alt={`썸네일 후보 ${i + 1}`} />
          </button>
        ))}
      </div>
      <h4>검사 결과 <span className="meta">통과 {d.qa.filter((r) => r.status === 'pass').length} · 확인 필요 {d.qa.filter((r) => r.status === 'fail').length} · 검사 못 함 {d.qa.filter((r) => r.status === 'unknown').length}</span></h4>
      <table className="qa">
        <tbody>
          {(showPass ? d.qa : fails).map((r, i) => (
            <tr key={i} className={r.status}>
              <td>{r.status === 'pass' ? '✓' : r.status === 'fail' ? '!' : '?'}</td>
              <td><b>{r.name}</b> <span className="meta">({r.group})</span><div className="meta">{r.detail}</div>{r.help && <div className="help">→ {r.help}</div>}</td>
            </tr>
          ))}
          {!showPass && !fails.length && <tr><td>✓</td><td>모든 항목 통과</td></tr>}
        </tbody>
      </table>
      <button style={{ marginTop: 6 }} onClick={() => setShowPass((x) => !x)}>{showPass ? '확인 필요 항목만 보기' : `전체 ${d.qa.length}개 항목 보기`}</button>
      <h4>CapCut PC</h4>
      <button onClick={async () => { const dir = await api.invoke<string>('jobs:capcut', jobId); say('CapCut용 폴더를 만들었습니다: ' + dir); }}>CapCut용 폴더 내보내기</button>
      <span className="meta"> 클립(번호순)·자막·내레이션·안내서를 한 폴더에 모읍니다</span>
    </div>
  );
}
