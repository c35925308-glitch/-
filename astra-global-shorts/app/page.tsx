'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, fmtSize, fmtTime, STATUS_KO, statusClass, uploadFile } from '@/lib/client/api';
import type { OutputFile, ProjectOptions, SourceRights } from '@/lib/engine/types';

interface Src { id: string; name: string; info: { duration: number; width: number; height: number; size: number }; rights: SourceRights }
interface Meta { modes: Record<string, string>; narration: Record<string, string>; outputs: OutputFile[]; bgm: Array<{ key: string; label: string }>; defaults: ProjectOptions; last: ProjectOptions | null }
interface PItem { id: string; name: string; status: string; error: string | null; updatedAt: string; deletedAt: string | null; outputs: string[]; thumb: string | null; title: string | null; job: { id: string; status: string; stage: string; percent: number; message: string } | null }

const OUT_LABEL: Record<string, string> = {
  'shorts_9x16.mp4': '쇼츠 9:16 MP4', 'youtube_16x9.mp4': '유튜브 16:9 MP4', 'square_1x1.mp4': '정사각형 1:1 MP4', 'original_subtitles.srt': '원문 자막 SRT', 'korean_subtitles.srt': '한국어 자막 SRT',
  'subtitles.ass': 'ASS 자막', 'speech_bubbles.json': '말풍선 JSON', 'speaker_tracking.json': '화자 추적 JSON', 'timeline.json': '타임라인 JSON', 'sources.json': '출처 JSON', 'thumbnail.jpg': '썸네일',
  'youtube_titles.txt': '제목', 'description.txt': '설명글', 'hashtags.txt': '해시태그', 'search_tags.txt': '검색 태그', 'pinned_comments.txt': '고정 댓글', 'capcut_guide.txt': 'CapCut 가이드',
  'CAPCUT_PACK.zip': 'CapCut 자료 ZIP', 'ASTRA_PROJECT.zip': '전체 ZIP',
};
const DURS = [15, 20, 25, 30, 40, 45, 50, 60, 90, 120];

export default function Home() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [opts, setOpts] = useState<ProjectOptions | null>(null);
  const [srcs, setSrcs] = useState<Array<Src & { duplicate?: boolean; confirmed: boolean }>>([]);
  const [uploading, setUploading] = useState<Array<{ name: string; p: number; err?: string }>>([]);
  const [drag, setDrag] = useState(false);
  const [custom, setCustom] = useState('');
  const [name, setName] = useState('');
  const [list, setList] = useState<PItem[]>([]);
  const [trash, setTrash] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const voiceRef = useRef<HTMLInputElement>(null);
  const [voiceName, setVoiceName] = useState('');

  const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 4500); };
  useEffect(() => { api<Meta>('meta').then((m) => { setMeta(m); setOpts(m.defaults); }).catch((e) => say(e.message)); }, []);
  const load = useCallback(() => api<PItem[]>(`projects${trash ? '?trash=1' : ''}`).then(setList).catch(() => {}), [trash]);
  useEffect(() => { load(); const t = setInterval(load, 2000); return () => clearInterval(t); }, [load]);

  async function addFiles(files: FileList | File[]) {
    for (const f of Array.from(files)) {
      const idx = uploading.length;
      setUploading((u) => [...u, { name: f.name, p: 0 }]);
      try {
        const r = await uploadFile<{ source: Src; duplicate: boolean }>('upload', f, {}, (p) => setUploading((u) => u.map((x, i) => (x.name === f.name ? { ...x, p } : x))));
        setSrcs((s) => (s.some((x) => x.id === r.source.id) ? s : [...s, { ...r.source, duplicate: r.duplicate, confirmed: r.source.rights.status !== 'unknown' }]));
        if (r.duplicate) say(`"${f.name}" 은(는) 이미 올린 영상과 같습니다 → 기존 분석을 재사용합니다 (중복 감지).`);
        setUploading((u) => u.filter((x) => x.name !== f.name));
      } catch (e) { setUploading((u) => u.map((x) => (x.name === f.name ? { ...x, err: (e as Error).message } : x))); }
      void idx;
    }
  }

  async function uploadVoice(f: File) {
    try { const r = await uploadFile<{ file: string; name: string }>('upload-audio', f, {}, () => {}); setOpts((o) => o && { ...o, typecastFile: r.file, narration: 'typecast' }); setVoiceName(r.name); say('음성 파일을 가져왔습니다.'); }
    catch (e) { say((e as Error).message); }
  }

  async function start() {
    if (!opts || !srcs.length) return;
    const notOk = srcs.filter((s) => !s.confirmed);
    if (notOk.length) { say('각 영상의 "사용 권한이 있습니다" 를 확인해 주세요.'); return; }
    setBusy(true);
    try {
      for (const s of srcs) if (s.rights.status === 'unknown') await api(`sources/${s.id}`, { method: 'PATCH', body: { rights: { ...s.rights, status: 'user-confirmed' } } });
      const duration = custom ? Number(custom) : opts.duration;
      if (custom && !(Number(custom) >= 5 && Number(custom) <= 600)) { say('사용자 지정 길이는 5~600초 사이로 입력하세요.'); setBusy(false); return; }
      await api('projects', { body: { name, sourceIds: srcs.map((s) => s.id), options: { ...opts, duration }, auto: true } });
      say('자동 제작을 시작했습니다. 아래 목록에서 진행률을 볼 수 있습니다.');
      setSrcs([]); setName(''); load();
    } catch (e) { say((e as Error).message); }
    setBusy(false);
  }

  async function act(action: 'trash' | 'restore' | 'purge') {
    if (!sel.size) return;
    if (action === 'purge' && !confirm(`${sel.size}개 프로젝트를 영구 삭제할까요? 되돌릴 수 없습니다.`)) return;
    await api('projects/actions', { body: { action, ids: [...sel] } }); setSel(new Set()); load();
  }
  async function backup() { const r = await api<{ job: { id: string } }>('backup', { body: { projectIds: [...sel] } }); void r; say('ZIP 백업을 만드는 중입니다. 설정 화면의 백업 목록에서 받을 수 있습니다.'); }

  if (!meta || !opts) return <div className="card">불러오는 중…</div>;
  const set = <K extends keyof ProjectOptions>(k: K, v: ProjectOptions[K]) => setOpts({ ...opts, [k]: v });
  const fmtOn = (f: OutputFile) => opts.outputs.includes(f);
  const toggleOut = (f: OutputFile) => set('outputs', fmtOn(f) ? opts.outputs.filter((x) => x !== f) : [...opts.outputs, f]);

  return (
    <>
      <h1>🎬 해외 영상 → 한국어 쇼츠 자동 제작</h1>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>1. 영상 올리기</h2>
        <div className={`drop ${drag ? 'on' : ''}`} onClick={() => fileRef.current?.click()} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); addFiles(e.dataTransfer.files); }}>
          <div style={{ fontSize: 40 }}>📂</div>
          <div style={{ fontSize: 20, fontWeight: 700 }}>여기를 눌러 영상 선택 (또는 끌어다 놓기)</div>
          <div className="muted">여러 개를 올리면 자연스럽게 이어 붙인 짜집기 쇼츠를 만듭니다 · mp4, mov, webm, mkv</div>
          <input ref={fileRef} type="file" accept="video/*" multiple hidden onChange={(e) => e.target.files && addFiles(e.target.files)} />
        </div>
        {uploading.map((u) => <div key={u.name} style={{ marginTop: 10 }}><div className="row"><span className="grow">{u.name}</span><span className={u.err ? 'err' : 'muted'}>{u.err ?? `${Math.round(u.p * 100)}%`}</span></div><div className="bar"><i style={{ width: `${u.p * 100}%` }} /></div></div>)}
        {srcs.map((s, i) => (
          <div key={s.id} className="card" style={{ marginTop: 12, background: '#141722' }}>
            <div className="row"><b className="grow">{i + 1}. {s.name}</b><span className="pill">{fmtTime(s.info.duration)} · {s.info.width}×{s.info.height} · {fmtSize(s.info.size)}</span>{s.duplicate && <span className="pill warn">중복 영상 - 기존 것 사용</span>}
              <button className="btn sm" onClick={() => setSrcs(srcs.filter((x) => x.id !== s.id))}>빼기</button></div>
            <div className="grid" style={{ marginTop: 10 }}>
              <label className="f"><span>원본 주소 (출처)</span><input type="url" placeholder="https://…" value={s.rights.url ?? ''} onChange={(e) => setSrcs(srcs.map((x) => x.id === s.id ? { ...x, rights: { ...x.rights, url: e.target.value } } : x))} /></label>
              <label className="f"><span>원작자</span><input type="text" value={s.rights.author ?? ''} onChange={(e) => setSrcs(srcs.map((x) => x.id === s.id ? { ...x, rights: { ...x.rights, author: e.target.value } } : x))} /></label>
              <label className="f"><span>라이선스 / 허락 내용</span><input type="text" placeholder="예: CC BY 4.0, 원작자 허락 받음" value={s.rights.license ?? ''} onChange={(e) => setSrcs(srcs.map((x) => x.id === s.id ? { ...x, rights: { ...x.rights, license: e.target.value } } : x))} /></label>
            </div>
            <label className="chk" style={{ marginTop: 10 }}><input type="checkbox" checked={s.confirmed} onChange={(e) => setSrcs(srcs.map((x) => x.id === s.id ? { ...x, confirmed: e.target.checked } : x))} />이 영상을 편집·업로드할 사용 권한이 있습니다 {s.rights.status === 'verified' && <span className="pill ok">라이선스 확인됨</span>}</label>
          </div>
        ))}
      </div>

      <div className="card">
        <div className="row"><h2 className="grow" style={{ marginTop: 0 }}>2. 제작 설정</h2>{meta.last && <button className="btn sm" onClick={() => { setOpts({ ...meta.defaults, ...meta.last! }); say('이전 편집 설정을 불러왔습니다.'); }}>↩ 이전 편집 설정 불러오기</button>}</div>
        <div className="grid">
          <label className="f"><span>제작 모드</span><select value={opts.mode} onChange={(e) => set('mode', e.target.value as ProjectOptions['mode'])}><option value="auto">🤖 AI 자동 선택 (영상 분석)</option>{Object.entries(meta.modes).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="f"><span>영상 길이</span><select value={custom ? 'custom' : String(opts.duration)} onChange={(e) => { if (e.target.value === 'custom') setCustom('35'); else { setCustom(''); set('duration', e.target.value === 'auto' ? 'auto' : Number(e.target.value)); } }}>
            <option value="auto">🤖 AI 자동 판단</option>{DURS.map((d) => <option key={d} value={d}>{d}초</option>)}<option value="custom">사용자 지정</option></select></label>
          {custom && <label className="f"><span>사용자 지정 (초)</span><input type="number" min={5} max={600} value={custom} onChange={(e) => setCustom(e.target.value)} /></label>}
          <label className="f"><span>AI 내레이션</span><select value={opts.narration} onChange={(e) => { set('narration', e.target.value as ProjectOptions['narration']); if (e.target.value === 'typecast') voiceRef.current?.click(); }}>{Object.entries(meta.narration).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <input ref={voiceRef} type="file" accept="audio/*" hidden onChange={(e) => e.target.files?.[0] && uploadVoice(e.target.files[0])} />{opts.narration === 'typecast' && <span className="muted">{voiceName ? `가져온 파일: ${voiceName}` : '음성 파일을 선택하세요'} <button className="btn sm" onClick={() => voiceRef.current?.click()}>파일 선택</button></span>}</label>
          <label className="f"><span>배경음악</span><select value={opts.bgm} onChange={(e) => set('bgm', e.target.value as ProjectOptions['bgm'])}>{meta.bgm.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}</select></label>
          <label className="f"><span>번역</span><select value={opts.translate} onChange={(e) => set('translate', e.target.value as ProjectOptions['translate'])}><option value="auto">자동 (Ollama → 오프라인 ONNX)</option><option value="ollama">Ollama 만</option><option value="onnx">오프라인 ONNX 만</option><option value="none">번역 안 함 (직접 입력)</option></select></label>
          <label className="f"><span>원문 언어</span><select value={opts.language} onChange={(e) => set('language', e.target.value)}><option value="auto">자동 인식</option><option value="en">영어</option><option value="ja">일본어</option><option value="zh">중국어</option><option value="es">스페인어</option><option value="fr">프랑스어</option><option value="de">독일어</option></select></label>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <label className="chk"><input type="checkbox" checked={opts.bubble.enabled} onChange={(e) => set('bubble', { ...opts.bubble, enabled: e.target.checked })} />💬 실제 대사 투명 말풍선</label>
          <label className="chk"><input type="checkbox" checked={opts.hook} onChange={(e) => set('hook', e.target.checked)} />⚡ 첫 1~3초 후킹</label>
          <label className="chk"><input type="checkbox" checked={opts.titleEnabled} onChange={(e) => set('titleEnabled', e.target.checked)} />🔤 상단 후킹 제목</label>
          <label className="chk"><input type="checkbox" checked={opts.sfx} onChange={(e) => set('sfx', e.target.checked)} />🔔 효과음 (어울리는 순간만)</label>
          <label className="chk"><input type="checkbox" checked={opts.encoder === 'cpu'} onChange={(e) => set('encoder', e.target.checked ? 'cpu' : 'auto')} />CPU 로만 렌더링</label>
        </div>
        <div className="grid" style={{ marginTop: 12 }}>
          <label className="f"><span>말풍선 배경 불투명도: {opts.bubble.bgOpacity}% (0 = 완전 투명)</span><input type="range" min={0} max={100} value={opts.bubble.bgOpacity} onChange={(e) => set('bubble', { ...opts.bubble, bgOpacity: Number(e.target.value) })} /></label>
          <label className="f"><span>말풍선 글자 크기: {opts.bubble.fontSize}</span><input type="range" min={36} max={80} value={opts.bubble.fontSize} onChange={(e) => set('bubble', { ...opts.bubble, fontSize: Number(e.target.value) })} /></label>
        </div>
        <h3>만들 결과물 (선택한 것만 만듭니다)</h3>
        <div className="row">{meta.outputs.map((o) => <label key={o} className="chk"><input type="checkbox" checked={fmtOn(o)} onChange={() => toggleOut(o)} />{OUT_LABEL[o] ?? o}</label>)}</div>
        <div className="row" style={{ marginTop: 16 }}>
          <input type="text" placeholder="프로젝트 이름 (비워 두면 파일 이름)" value={name} onChange={(e) => setName(e.target.value)} style={{ maxWidth: 420 }} />
          <button className="btn primary big" disabled={!srcs.length || busy || uploading.some((u) => !u.err)} onClick={start}>🚀 원클릭 자동 제작</button>
        </div>
        <p className="muted">영상 분석 → 실제 대사 인식 → 한국어 번역 → 화자 추적 → 하이라이트 → 후킹 → 편집 → 투명 말풍선 → 음성·효과음 → 썸네일 → 유튜브 자료 → MP4 → 저장</p>
      </div>

      <div className="row"><h2 className="grow">📁 {trash ? '휴지통' : '내 프로젝트'}</h2>
        <button className="btn sm" onClick={() => { setTrash(!trash); setSel(new Set()); }}>{trash ? '← 프로젝트 목록' : '🗑 휴지통 보기'}</button>
        {!trash && <button className="btn sm" disabled={!sel.size} onClick={() => act('trash')}>선택 {sel.size}개 휴지통으로</button>}
        {!trash && <button className="btn sm" onClick={backup}>💾 {sel.size ? `선택 ${sel.size}개` : '전체'} ZIP 백업</button>}
        {trash && <button className="btn sm" disabled={!sel.size} onClick={() => act('restore')}>복원</button>}
        {trash && <button className="btn sm red" disabled={!sel.size} onClick={() => act('purge')}>영구 삭제</button>}
      </div>
      {!list.length && <div className="card muted">{trash ? '휴지통이 비어 있습니다.' : '아직 프로젝트가 없습니다. 위에서 영상을 올려 시작하세요.'}</div>}
      <div className="grid">
        {list.map((p) => (
          <div key={p.id} className="card" style={{ marginBottom: 0 }}>
            {p.thumb ? <img className="thumb" src={`${p.thumb}?v=${p.updatedAt}`} alt="" /> : <div className="thumb" style={{ display: 'grid', placeItems: 'center', fontSize: 36 }}>🎞</div>}
            <div className="row" style={{ marginTop: 8 }}><input type="checkbox" checked={sel.has(p.id)} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(p.id); else n.delete(p.id); setSel(n); }} /><b className="grow">{p.name}</b><span className={`pill ${statusClass(p.status)}`}>{STATUS_KO[p.status] ?? p.status}</span></div>
            {p.title && <div className="muted">{p.title}</div>}
            {p.job && (p.job.status === 'running' || p.job.status === 'queued') && <div style={{ marginTop: 8 }}><div className="muted">{p.job.stage || '대기 중'} · {p.job.message}</div><div className="bar"><i style={{ width: `${p.job.percent}%` }} /></div></div>}
            {p.status === 'failed' && p.error && <div className="err" style={{ fontSize: 14, marginTop: 6 }}>{p.error.split('\n')[0]}</div>}
            {!trash && <div className="row" style={{ marginTop: 10 }}><Link className="btn sm" href={`/project/${p.id}`}>📄 결과·자료</Link><Link className="btn sm primary" href={`/editor/${p.id}`}>✂️ 편집</Link>
              {p.status === 'failed' && p.job && <button className="btn sm" onClick={() => api(`jobs/${p.job!.id}`, { body: { action: 'retry' } }).then(load)}>🔁 다시 시도</button>}</div>}
          </div>
        ))}
      </div>
      {toast && <div className="toast">{toast}</div>}
    </>
  );
}
