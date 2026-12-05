'use client';
import Link from 'next/link';
import { use, useCallback, useEffect, useState } from 'react';
import { api, fmtSize, fmtTime, STATUS_KO, statusClass } from '@/lib/client/api';
import type { Metadata, ProjectOptions, SourceRights, Timeline } from '@/lib/engine/types';

interface Job { id: string; kind: string; status: string; stage: string; percent: number; message: string; error: string | null; createdAt: string }
interface Data {
  project: { id: string; name: string; status: string; error: string | null; options: ProjectOptions; timeline: Timeline | null; metadata: Metadata | null; outputs: Record<string, string>; updatedAt: string };
  jobs: Job[]; logs: Array<{ id: number; level: string; message: string; createdAt: string }>; versions: Array<{ id: number; note: string; createdAt: string }>;
  sources: Array<{ id: string; name: string; info: { duration: number; size: number; width: number; height: number }; rights: SourceRights }>;
}

const VIDEO = ['shorts_9x16.mp4', 'youtube_16x9.mp4', 'square_1x1.mp4'];
const RIGHTS_KO: Record<string, string> = { verified: '라이선스 확인됨', 'user-confirmed': '사용자가 권한 확인', unknown: '확인 안 됨' };

function Copy({ text, label = '복사' }: { text: string; label?: string }) {
  const [ok, setOk] = useState(false);
  return <button className="btn sm" onClick={async () => { try { await navigator.clipboard.writeText(text); } catch { const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); } setOk(true); setTimeout(() => setOk(false), 1500); }}>{ok ? '✔ 복사됨' : label}</button>;
}

export default function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  const [meta, setMeta] = useState<Metadata | null>(null);
  const [dirty, setDirty] = useState(false);
  const [showLog, setShowLog] = useState(false);

  const load = useCallback(() => api<Data>(`projects/${id}`).then((x) => { setD(x); setMeta((m) => (dirty && m ? m : x.project.metadata)); }).catch((e) => setErr(e.message)), [id, dirty]);
  useEffect(() => { load(); const t = setInterval(load, 2000); return () => clearInterval(t); }, [load]);

  if (err) return <div className="card err">{err} <Link href="/">← 처음으로</Link></div>;
  if (!d) return <div className="card">불러오는 중…</div>;
  const p = d.project;
  const job = d.jobs[0];
  const running = job && (job.status === 'running' || job.status === 'queued');
  const file = (n: string) => `/api/files/${p.id}/${encodeURIComponent(n)}`;
  const outs = Object.keys(p.outputs);
  const videos = VIDEO.filter((v) => outs.includes(v));
  const others = outs.filter((o) => !VIDEO.includes(o) && !/^thumbnail_\d/.test(o));
  const thumbs = outs.filter((o) => /^thumbnail_\d/.test(o)).sort();

  async function run(kind: 'auto' | 'render') {
    if (kind === 'auto' && p.timeline && !confirm('처음부터 다시 분석하고 편집합니다. 편집기에서 고친 내용은 버전 기록에 남습니다. 계속할까요?')) return;
    await api(`projects/${p.id}/run`, { body: { kind } }); load();
  }
  async function saveMeta() { if (!meta) return; await api(`projects/${p.id}`, { method: 'PATCH', body: { metadata: meta, note: '유튜브 자료 수정' } }); setDirty(false); load(); }
  async function restoreVersion(v: number) {
    if (!confirm('이 버전의 편집 내용으로 되돌릴까요? (현재 내용도 버전 기록에 남습니다)')) return;
    const tl = await api<Timeline>(`projects/${p.id}/versions/${v}`);
    await api(`projects/${p.id}`, { method: 'PATCH', body: { timeline: tl, note: `버전 ${v} 복원` } }); load();
  }
  const upd = (k: keyof Metadata, v: unknown) => { setMeta(meta && { ...meta, [k]: v }); setDirty(true); };
  const listBox = (k: 'shortsTitles' | 'hookTitles' | 'hashtags' | 'searchTags' | 'pinnedComments', label: string, sep: string) => meta && (
    <div className="card" style={{ background: '#141722' }}>
      <div className="row"><b className="grow">{label} ({meta[k].length}개)</b><Copy text={meta[k].join(sep === 'line' ? '\n' : sep)} /></div>
      <textarea rows={Math.min(8, Math.max(3, meta[k].length + (sep === 'line' ? 0 : -meta[k].length + 3)))} value={meta[k].join(sep === 'line' ? '\n' : sep)} onChange={(e) => upd(k, e.target.value.split(sep === 'line' ? '\n' : sep.trim() || ' ').map((x) => x.trim()).filter(Boolean))} />
    </div>
  );

  return (
    <>
      <div className="row"><Link className="btn sm" href="/">← 목록</Link><h1 className="grow" style={{ margin: 0 }}>{p.name}</h1><span className={`pill ${statusClass(p.status)}`}>{STATUS_KO[p.status] ?? p.status}</span></div>
      <div className="row" style={{ margin: '14px 0' }}>
        <Link className="btn primary big" href={`/editor/${p.id}`}>✂️ 편집기 열기</Link>
        <button className="btn" disabled={!!running || !p.timeline} onClick={() => run('render')}>🎞 현재 편집으로 다시 렌더링</button>
        <button className="btn" disabled={!!running} onClick={() => run('auto')}>🤖 처음부터 자동 제작</button>
        {outs.includes('ASTRA_PROJECT.zip') && <a className="btn green" href={`${file('ASTRA_PROJECT.zip')}?download`}>📦 전체 ZIP 받기</a>}
      </div>

      {running && <div className="card"><div className="row"><b className="grow">{job.stage || '대기 중'}</b><span>{Math.round(job.percent)}%</span><button className="btn sm" onClick={() => api(`jobs/${job.id}`, { body: { action: 'cancel' } }).then(load)}>취소</button></div><div className="bar" style={{ marginTop: 8 }}><i style={{ width: `${job.percent}%` }} /></div><div className="muted" style={{ marginTop: 6 }}>{job.message}</div></div>}
      {p.status === 'failed' && <div className="card"><b className="err">실패: </b><span className="err">{p.error}</span>{job && <div style={{ marginTop: 10 }}><button className="btn" onClick={() => api(`jobs/${job.id}`, { body: { action: 'retry' } }).then(load)}>🔁 실패한 작업 다시 시도</button></div>}</div>}

      {videos.length > 0 && <div className="grid">{videos.map((v) => (
        <div key={v} className="card"><b>{v}</b><video controls playsInline preload="metadata" src={`${file(v)}?v=${p.updatedAt}`} style={{ width: '100%', maxHeight: 640, background: '#000', borderRadius: 10, marginTop: 8 }} />
          <div className="row" style={{ marginTop: 8 }}><a className="btn green" href={`${file(v)}?download`}>⬇ 받기</a></div></div>))}</div>}

      {thumbs.length > 0 && <div className="card"><h2 style={{ marginTop: 0 }}>🖼 썸네일 후보 {thumbs.length}개</h2><div className="grid">{thumbs.map((t) => <div key={t}><img className="thumb" src={`${file(t)}?v=${p.updatedAt}`} alt="" /><a className="btn sm" href={`${file(t)}?download`} style={{ marginTop: 6 }}>⬇ {t}</a></div>)}</div></div>}

      {meta && <div className="card">
        <div className="row"><h2 className="grow" style={{ marginTop: 0 }}>📝 유튜브 업로드 자료</h2><span className="pill">{meta.source === 'ollama' ? 'Ollama 가 다듬음' : '실제 대사 기반 템플릿'}</span>{dirty && <button className="btn sm primary" onClick={saveMeta}>💾 수정 저장</button>}</div>
        <p className="muted">조회수를 보장하지 않으며, 영상에서 확인되지 않은 내용은 넣지 않았습니다. 올리기 전에 한 번 읽어 보세요.</p>
        <div className="card" style={{ background: '#141722' }}><div className="row"><b className="grow">⭐ 추천 제목</b><Copy text={meta.recommended} /></div><input type="text" value={meta.recommended} onChange={(e) => upd('recommended', e.target.value)} /></div>
        <div className="grid">{listBox('shortsTitles', '쇼츠 제목', 'line')}{listBox('hookTitles', '후킹 제목', 'line')}</div>
        <div className="card" style={{ background: '#141722' }}><div className="row"><b className="grow">설명글</b><Copy text={meta.description} /></div><textarea rows={8} value={meta.description} onChange={(e) => upd('description', e.target.value)} /></div>
        <div className="grid">{listBox('hashtags', '해시태그', ' ')}{listBox('searchTags', '검색 태그', ', ')}</div>
        {listBox('pinnedComments', '고정 댓글', 'line')}
      </div>}

      <div className="card"><h2 style={{ marginTop: 0 }}>📜 출처·권리 정보</h2>
        {d.sources.map((s) => <div key={s.id} className="list"><div><b>{s.name}</b> <span className={`pill ${s.rights.status === 'verified' ? 'ok' : s.rights.status === 'unknown' ? 'bad' : 'warn'}`}>{RIGHTS_KO[s.rights.status]}</span>
          <div className="muted">길이 {fmtTime(s.info.duration)} · {s.info.width}×{s.info.height} · {fmtSize(s.info.size)}</div>
          <div className="muted">출처: {s.rights.url ? <a href={s.rights.url} target="_blank" rel="noreferrer">{s.rights.url}</a> : '입력 안 됨'} · 원작자: {s.rights.author || '입력 안 됨'} · 라이선스: {s.rights.license || '입력 안 됨'}</div></div></div>)}
      </div>

      {others.length > 0 && <div className="card"><h2 style={{ marginTop: 0 }}>📁 결과 파일</h2><div className="row">{others.map((o) => <a key={o} className="btn sm" href={`${file(o)}?download`}>⬇ {o}</a>)}</div></div>}

      <div className="grid">
        <div className="card"><h2 style={{ marginTop: 0 }}>🕘 편집 버전 기록</h2><p className="muted">편집기에서 저장할 때마다 자동으로 남습니다 (최근 50개).</p>
          <div className="list" style={{ maxHeight: 300, overflow: 'auto' }}>{d.versions.map((v) => <div key={v.id} className="row"><span className="grow">#{v.id} {v.note || '자동 저장'} <span className="muted">{new Date(v.createdAt).toLocaleString('ko-KR')}</span></span><button className="btn sm" onClick={() => restoreVersion(v.id)}>되돌리기</button></div>)}</div></div>
        <div className="card"><div className="row"><h2 className="grow" style={{ marginTop: 0 }}>🧾 작업 기록</h2><button className="btn sm" onClick={() => setShowLog(!showLog)}>{showLog ? '접기' : '자세히'}</button></div>
          {d.jobs.slice(0, 5).map((j) => <div key={j.id} className="row" style={{ marginBottom: 6 }}><span className={`pill ${statusClass(j.status)}`}>{STATUS_KO[j.status] ?? j.status}</span><span className="grow">{j.kind} · {new Date(j.createdAt).toLocaleString('ko-KR')}</span>{j.error && <span className="err" style={{ fontSize: 13 }}>{j.error.slice(0, 80)}</span>}</div>)}
          {showLog && <div className="log">{d.logs.map((l) => `[${new Date(l.createdAt).toLocaleTimeString('ko-KR')}] ${l.level === 'error' ? '❌ ' : l.level === 'warn' ? '⚠ ' : ''}${l.message}`).join('\n')}</div>}</div>
      </div>
    </>
  );
}
