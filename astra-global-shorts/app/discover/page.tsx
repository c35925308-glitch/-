'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/client/api';

interface Cand { id: string; platform: string; externalId: string; url: string; title: string; author: string; country: string; views: number | null; comments: number | null; likes: number | null; publishedAt: string | null; duration: number | null; license: string | null; permission: 'verified' | 'needs-permission' | 'unknown'; downloadUrl: string | null; thumbnail: string | null; discoveredOn: string; status: string }
interface Data { candidates: Cand[]; today: number; limit: number; platforms: Record<string, { auto: boolean; needsKey: string | null; note: string; label: string }> }
const PERM: Record<string, [string, string]> = { verified: ['사용 가능 라이선스 확인됨', 'ok'], 'needs-permission': ['원작자 허락 필요', 'warn'], unknown: ['권리 확인 안 됨', 'bad'] };
const n = (x: number | null) => (x == null ? '확인 불가' : x.toLocaleString('ko-KR'));
const TOPICS: Record<string, string> = { funny: '웃긴 영상', animals: '동물', fails: '실패 영상', touching: '감동', sports: '스포츠', satisfying: '만족감', pranks: '몰래카메라', kids: '아이들' };

export default function Discover() {
  const [d, setD] = useState<Data | null>(null);
  const [topic, setTopic] = useState('funny');
  const [plat, setPlat] = useState<string[]>(['youtube', 'reddit', 'pexels', 'pixabay', 'wikimedia']);
  const [link, setLink] = useState('');
  const [msg, setMsg] = useState('');
  const [filter, setFilter] = useState('new');
  const load = useCallback(() => api<Data>('discover').then(setD).catch((e) => setMsg(e.message)), []);
  useEffect(() => { load(); const t = setInterval(load, 3000); return () => clearInterval(t); }, [load]);
  const post = async (body: Record<string, unknown>, ok: string) => { try { await api('discover', { body }); setMsg(ok); load(); } catch (e) { setMsg((e as Error).message); } };
  if (!d) return <div className="card">불러오는 중…</div>;
  const list = d.candidates.filter((c) => filter === 'all' || c.status === filter);
  return (
    <>
      <h1>🌍 해외 인기 영상 발굴</h1>
      <div className="card">
        <p>공식 API 또는 허용된 방법으로만 찾습니다. 하루 최대 <b>{d.limit}개</b> · 오늘 {d.today}개 발굴됨. 확인할 수 없는 정보(조회수 등)는 <b>“확인 불가”</b> 로 표시하며 만들어 넣지 않습니다. 같은 영상은 자동으로 제외됩니다.</p>
        <div className="grid">
          <label className="f"><span>주제</span><select value={topic} onChange={(e) => setTopic(e.target.value)}>{Object.entries(TOPICS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        </div>
        <div className="row" style={{ marginTop: 10 }}>{Object.entries(d.platforms).filter(([, p]) => p.auto).map(([k, p]) => <label key={k} className="chk"><input type="checkbox" checked={plat.includes(k)} onChange={(e) => setPlat(e.target.checked ? [...plat, k] : plat.filter((x) => x !== k))} />{p.label}</label>)}</div>
        <div className="row" style={{ marginTop: 12 }}><button className="btn primary big" disabled={d.today >= d.limit || !plat.length} onClick={() => post({ action: 'run', topic, platforms: plat }, '발굴을 시작했습니다. 작업 탭에서 진행을 볼 수 있습니다.')}>🔎 오늘의 후보 찾기</button></div>
        <h3>TikTok · Instagram 등 링크 직접 등록</h3>
        <div className="row"><input type="url" className="grow" placeholder="https://www.tiktok.com/@…/video/…" value={link} onChange={(e) => setLink(e.target.value)} style={{ maxWidth: 560 }} /><button className="btn" disabled={!link} onClick={() => { post({ action: 'register', url: link }, '등록했습니다.'); setLink(''); }}>＋ 등록</button></div>
        {msg && <p className="warnc">{msg}</p>}
        <details style={{ marginTop: 10 }}><summary className="muted">플랫폼별 지원 범위 (정직한 안내)</summary><div className="list">{Object.entries(d.platforms).map(([k, p]) => <div key={k}><b>{p.label}</b> {p.auto ? <span className="pill ok">자동 검색</span> : <span className="pill warn">링크 등록만</span>} {p.needsKey && <span className="pill">{p.needsKey}</span>}<div className="muted">{p.note}</div></div>)}</div></details>
      </div>
      <div className="tabs">{[['new', '새 후보'], ['downloaded', '받은 영상'], ['used', '사용함'], ['rejected', '제외함'], ['all', '전체']].map(([k, v]) => <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{v}</button>)}</div>
      {!list.length && <div className="card muted">후보가 없습니다. 설정에서 API 키를 넣고 “오늘의 후보 찾기” 를 눌러 보세요. (Wikimedia Commons 는 키 없이 됩니다)</div>}
      <div className="grid">{list.map((c) => (
        <div key={c.id} className="card" style={{ marginBottom: 0 }}>
          {c.thumbnail ? <img className="thumb" src={c.thumbnail} alt="" referrerPolicy="no-referrer" /> : <div className="thumb" />}
          <div style={{ marginTop: 8 }}><span className="pill">{d.platforms[c.platform]?.label ?? c.platform}</span> <span className={`pill ${PERM[c.permission][1]}`}>{PERM[c.permission][0]}</span></div>
          <b style={{ display: 'block', marginTop: 6 }}>{c.title || '(제목 없음)'}</b>
          <div className="kv muted" style={{ marginTop: 6, gridTemplateColumns: '80px 1fr' }}>
            <span>작성자</span><span>{c.author || '확인 불가'}</span><span>조회수</span><span>{n(c.views)}</span><span>댓글</span><span>{n(c.comments)}</span>
            <span>게시일</span><span>{c.publishedAt ? new Date(c.publishedAt).toLocaleDateString('ko-KR') : '확인 불가'}</span><span>길이</span><span>{c.duration == null ? '확인 불가' : `${Math.round(c.duration)}초`}</span>
            <span>라이선스</span><span>{c.license || '확인 불가'}</span><span>국가</span><span>{c.country || '확인 불가'}</span>
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <a className="btn sm" href={c.url} target="_blank" rel="noreferrer">원본 보기</a>
            {c.permission === 'verified' && c.downloadUrl && c.status === 'new' && <button className="btn sm primary" onClick={() => post({ action: 'download', id: c.id }, '내려받는 중입니다. 끝나면 홈 화면 업로드 목록에 쓸 수 있도록 원본으로 저장됩니다.')}>⬇ 받기</button>}
            {c.status === 'new' && <button className="btn sm" onClick={() => post({ action: 'reject', id: c.id }, '제외했습니다.')}>제외</button>}
          </div>
          {c.permission !== 'verified' && <div className="muted" style={{ marginTop: 6 }}>자동으로 받지 않습니다. 원작자 허락을 받은 뒤 직접 내려받아 홈에서 올려 주세요.</div>}
        </div>))}</div>
    </>
  );
}
