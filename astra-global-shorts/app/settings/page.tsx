'use client';
import { useEffect, useState } from 'react';
import { api, fmtSize } from '@/lib/client/api';

interface Tool { key: string; label: string; ok: boolean; detail: string; required: boolean }
interface Status { tools: Tool[]; lan: string[]; qr: string | null; capcut: string }
const KEYS: Array<[string, string, string]> = [
  ['youtube', 'YouTube Data API v3 키', 'console.cloud.google.com → API 및 서비스 → YouTube Data API v3 사용 설정 → 사용자 인증 정보 (무료 할당량)'],
  ['redditId', 'Reddit client id', 'reddit.com/prefs/apps → “script” 앱 만들기'], ['redditSecret', 'Reddit client secret', ''],
  ['pexels', 'Pexels API 키', 'pexels.com/api (무료)'], ['pixabay', 'Pixabay API 키', 'pixabay.com/api/docs (무료)'],
  ['instagramToken', 'Instagram oEmbed 토큰 (선택)', 'Meta 개발자 앱 토큰. 없으면 링크만 저장'],
];

export default function Settings() {
  const [st, setSt] = useState<Status | null>(null);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [ollama, setOllama] = useState('');
  const [dl, setDl] = useState(true);
  const [backups, setBackups] = useState<Array<{ name: string; size: number }>>([]);
  const [msg, setMsg] = useState('');
  const loadStatus = () => { setSt(null); api<Status>('status').then(setSt).catch((e) => setMsg(e.message)); };
  useEffect(() => {
    loadStatus();
    api<{ apiKeys: Record<string, string>; ollamaModel: string | null; allowModelDownload: boolean }>('settings').then((s) => { setKeys(s.apiKeys); setOllama(s.ollamaModel ?? ''); setDl(s.allowModelDownload); });
    const lb = () => api<Array<{ name: string; size: number }>>('backup').then(setBackups).catch(() => {}); lb(); const t = setInterval(lb, 4000); return () => clearInterval(t);
  }, []);
  async function save() { await api('settings', { body: { apiKeys: keys, ollamaModel: ollama, allowModelDownload: dl } }); setMsg('저장했습니다.'); setTimeout(() => setMsg(''), 3000); }
  return (
    <>
      <h1>⚙️ 설정</h1>
      <div className="card"><div className="row"><h2 className="grow" style={{ marginTop: 0 }}>🔧 프로그램 점검</h2><button className="btn sm" onClick={loadStatus}>다시 점검</button></div>
        {!st ? <p className="muted">점검 중… (GPU 인코더 시험에 몇 초 걸립니다)</p> : <div className="list">{st.tools.map((t) => <div key={t.key} className="row"><span style={{ fontSize: 22 }}>{t.ok ? '✅' : t.required ? '❌' : '⚠️'}</span><b style={{ minWidth: 200 }}>{t.label}</b><span className="muted grow">{t.detail}</span></div>)}</div>}
      </div>
      <div className="card"><h2 style={{ marginTop: 0 }}>📱 휴대폰에서 쓰기 (iPhone · Android)</h2>
        <p>컴퓨터와 휴대폰을 <b>같은 와이파이</b>에 연결한 뒤 아래 주소를 휴대폰 브라우저에서 여세요. Safari 공유 버튼 → “홈 화면에 추가”, Chrome 메뉴 → “앱 설치/홈 화면에 추가” 하면 앱처럼 쓸 수 있습니다.</p>
        {st && <div className="row" style={{ alignItems: 'flex-start' }}>{st.qr && <img src={st.qr} alt="QR" width={200} height={200} style={{ background: '#fff', borderRadius: 10 }} />}<div className="col">{st.lan.length ? st.lan.map((u) => <code key={u} style={{ fontSize: 20 }}>{u}</code>) : <span className="muted">네트워크 주소를 찾지 못했습니다.</span>}
          <span className="muted">Windows 방화벽이 물어보면 “개인 네트워크 허용” 을 눌러 주세요. 오프라인 캐시(서비스 워커)는 https 또는 이 컴퓨터(localhost)에서만 켜집니다.</span></div></div>}
      </div>
      <div className="card"><h2 style={{ marginTop: 0 }}>🔑 영상 발굴 API 키 (모두 무료 · 선택)</h2><p className="muted">유료 API 는 사용하지 않습니다. 키는 이 컴퓨터의 데이터베이스에만 저장됩니다.</p>
        <div className="grid">{KEYS.map(([k, label, help]) => <label key={k} className="f"><span>{label}</span><input type="text" autoComplete="off" value={keys[k] ?? ''} onChange={(e) => setKeys({ ...keys, [k]: e.target.value })} placeholder="비워 두면 사용 안 함" />{help && <span className="muted">{help}</span>}</label>)}</div>
      </div>
      <div className="card"><h2 style={{ marginTop: 0 }}>🤖 번역·제목 AI</h2>
        <div className="grid"><label className="f"><span>Ollama 모델 이름 (비우면 자동 선택)</span><input type="text" value={ollama} onChange={(e) => setOllama(e.target.value)} placeholder="예: qwen2.5:7b" /></label></div>
        <label className="chk" style={{ marginTop: 10 }}><input type="checkbox" checked={dl} onChange={(e) => setDl(e.target.checked)} />오프라인 번역 모델(m2m100, 약 600MB)이 없으면 처음 한 번 자동으로 내려받기</label>
      </div>
      <div className="row"><button className="btn primary big" onClick={save}>💾 설정 저장</button>{msg && <span className="okc">{msg}</span>}</div>
      <div className="card" style={{ marginTop: 14 }}><div className="row"><h2 className="grow" style={{ marginTop: 0 }}>💾 백업</h2><button className="btn sm" onClick={() => api('backup', { body: {} }).then(() => setMsg('전체 백업을 만드는 중입니다.'))}>지금 전체 백업 (ZIP)</button></div>
        <p className="muted">데이터베이스는 매일 자동으로 백업됩니다 (data/backups/db, 최근 10개). 여기서는 프로젝트 결과물과 편집 내용을 ZIP 으로 묶습니다.</p>
        <div className="list">{backups.map((b) => <div key={b.name} className="row"><span className="grow">{b.name}</span><span className="muted">{fmtSize(b.size)}</span><a className="btn sm" href={`/api/backup/file?name=${encodeURIComponent(b.name)}`}>⬇ 받기</a></div>)}{!backups.length && <div className="muted">아직 백업이 없습니다.</div>}</div>
      </div>
      {st && <div className="card"><h2 style={{ marginTop: 0 }}>🎬 CapCut</h2><p className="muted">{st.capcut}</p></div>}
    </>
  );
}
