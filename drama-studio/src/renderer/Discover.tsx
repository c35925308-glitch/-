import { useEffect, useState } from 'react';
import { call, num, type Discovery } from './api';

const RIGHTS: Record<string, string> = { unchecked: '확인 안 됨', official_clip: '공식 클립 (시청만)', licensed: '사용 허가 받음', own: '내 권리', not_allowed: '사용 불가' };

/** 인기 드라마 발굴: YouTube Data API(무료 할당량)로 실제 조회수·댓글만 표시. 내려받기는 하지 않는다. */
export function DiscoverView({ say, onImported }: { say: (s: string, e?: boolean) => void; onImported: (id: number) => void }) {
  const [list, setList] = useState<Discovery[]>([]);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<'all' | 'KR' | 'foreign' | 'official'>('all');
  const [sort, setSort] = useState<'fit' | 'views' | 'date' | 'growth'>('fit');
  const reload = async () => setList(await call<Discovery[]>('discover:list'));
  useEffect(() => { void reload(); }, []);

  const run = async () => {
    setBusy(true);
    try { const r = await call<{ message: string }>('discover:run'); say(r.message); await reload(); } catch (e) { say((e as Error).message, true); }
    setBusy(false);
  };
  const shown = list
    .filter((d) => filter === 'all' || (filter === 'KR' ? d.region === 'KR' : filter === 'foreign' ? d.region !== 'KR' : !!d.official))
    .sort((a, b) => sort === 'views' ? (b.views ?? -1) - (a.views ?? -1) : sort === 'date' ? b.published_at.localeCompare(a.published_at) : sort === 'growth' ? (b.growth ?? -1) - (a.growth ?? -1) : b.fit_score - a.fit_score);

  return (
    <div className="panel-page">
      <h2>🔎 인기 드라마 발굴</h2>
      <p className="hint">YouTube Data API 무료 할당량으로 한국·해외·최신·명작 드라마의 공식 클립을 찾아 실제 조회수·댓글 반응·조회수 증가 속도를 분석합니다. 하루 최대 20개, 이미 찾은 영상은 제외합니다.
        조회수가 비공개인 영상은 “비공개”로 표시하며 숫자를 만들어 넣지 않습니다. <b>유튜브 영상은 내려받지 않습니다.</b> 사용 권리를 확보한 원본 파일만 [영상 가져오기]로 넣어 주세요.</p>
      <div className="row">
        <button className="btn big" disabled={busy} onClick={run}>{busy ? '찾는 중…' : '🔎 인기 드라마 발굴 실행'}</button>
        <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}><option value="all">전체</option><option value="KR">한국 드라마</option><option value="foreign">해외 드라마</option><option value="official">공식 채널 클립</option></select>
        <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}><option value="fit">쇼츠 적합도순</option><option value="views">조회수순</option><option value="date">최신순</option><option value="growth">조회수 증가 속도순</option></select>
        <span className="hint">총 {list.length}개</span>
      </div>
      <div className="disc-grid">
        {shown.map((d) => (
          <div key={d.video_id} className="disc">
            <img src={d.thumbnail} alt="" onClick={() => call('shell:url', d.url)} />
            <div className="dbody">
              <a onClick={() => call('shell:url', d.url)}><b>{d.title}</b></a>
              <div className="meta">{d.channel}{d.official ? ' ✔공식' : ''} · {d.published_at.slice(0, 10)} · {d.region === 'KR' ? '한국' : '해외'}</div>
              <div className="stats">
                <span>조회수 <b>{num(d.views)}</b></span><span>좋아요 {num(d.likes)}</span><span>댓글 {num(d.comments)}</span>
                <span>증가 {d.growth === null ? '측정 전 (다음 발굴 때 계산)' : `시간당 ${num(Math.round(d.growth))}회`}</span>
              </div>
              <div className="fit"><div style={{ width: `${d.fit_score}%` }} /><span>쇼츠 적합도 {Math.round(d.fit_score)}점</span></div>
              <div className="hint">{d.comment_summary}</div>
              <div className="row">
                <span>사용 권리: </span>
                <select value={d.rights_status} onChange={async (e) => { await call('discover:setRights', d.video_id, e.target.value); await reload(); }}>
                  {Object.entries(RIGHTS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
                <span className="lic">{d.license === 'creativeCommon' ? 'CC 라이선스 표시됨' : '표준 유튜브 라이선스'}</span>
                <button className="btn small" disabled={!['licensed', 'own'].includes(d.rights_status)} title="권리를 확보한 원본 파일을 가져옵니다"
                  onClick={async () => { const f = await call<string[]>('dialog:pick', 'video'); if (!f.length) return; const ids = await call<number[]>('project:import', f, { rights: d.rights_status, url: d.url }); onImported(ids[0]); }}>원본 파일 연결</button>
              </div>
            </div>
          </div>
        ))}
        {!list.length && <div className="empty"><p>아직 발굴 결과가 없습니다. 설정에서 YouTube Data API 키(무료)를 넣고 [인기 드라마 발굴 실행]을 누르세요.</p></div>}
      </div>
    </div>
  );
}
