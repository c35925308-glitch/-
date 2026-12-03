// ASTRA DRAMA STUDIO 화면 (React)
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Editor } from './editor';
import { Installer, ResultDetails } from './panels';
import { JOB_STATUS_LABEL, RIGHTS_LABEL, type ImportResult, type JobEvent, type JobRow, type Rights, type StudioSettings, type ToolStatus, type VideoRow } from '../types';

declare global {
  interface Window {
    studio: {
      invoke: <T = unknown>(ch: string, ...a: unknown[]) => Promise<T>;
      on: (ch: string, cb: (p: any) => void) => () => void;
      pathOf: (f: File) => string;
    };
  }
}
const api = window.studio;

const STEPS = ['원본 영상 정밀 분석', '하이라이트 선정', '후킹 문구와 이야기 구성', '한국어 내레이션', '자동 자막', '장면 렌더링·전환', '배경음악·효과음 믹싱',
  '최종 렌더링 (9:16·16:9)', '하이라이트 클립·썸네일', '유튜브 업로드 자료', '완성 영상 자동 검사', '프로젝트 압축 (ZIP)', 'CapCut 편집 자료'];

const fmtDur = (s: number | null) => { if (s == null) return '?'; const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = Math.floor(s % 60); return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
const fmtSize = (b: number) => (b > 1 << 30 ? (b / (1 << 30)).toFixed(2) + 'GB' : (b / (1 << 20)).toFixed(1) + 'MB');
const STATUS_TEXT: Record<string, string> = { pending: '검사 중…', ok: '정상', warn: '주의', broken: '손상' };

function App() {
  const [videos, setVideos] = useState<VideoRow[]>([]);
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [tools, setTools] = useState<ToolStatus[]>([]);
  const [sel, setSel] = useState<number | null>(null);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [toast, setToast] = useState<string>('');
  const [over, setOver] = useState(false);
  const [jobSel, setJobSel] = useState<number | null>(null);
  const [logs, setLogs] = useState<Record<number, string[]>>({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editJob, setEditJob] = useState<JobRow | null>(null);
  const [installOpen, setInstallOpen] = useState(false);

  const say = useCallback((s: string) => { setToast(s); setTimeout(() => setToast((t) => (t === s ? '' : t)), 6000); }, []);
  const reload = useCallback(async () => { setVideos(await api.invoke<VideoRow[]>('videos:list')); setJobs(await api.invoke<JobRow[]>('jobs:list')); }, []);
  const refreshTools = useCallback(async () => setTools(await api.invoke<ToolStatus[]>('tools:status')), []);

  useEffect(() => {
    void reload(); void refreshTools();
    const offs = [
      api.on('video:updated', (v: VideoRow | undefined) => { if (v) setVideos((xs) => (xs.some((x) => x.id === v.id) ? xs.map((x) => (x.id === v.id ? v : x)) : [v, ...xs])); }),
      api.on('video:thumb', (p: { id: number; url: string }) => setThumbs((t) => ({ ...t, [p.id]: p.url }))),
      api.on('job:update', (e: JobEvent) => {
        setJobs((xs) => (xs.some((x) => x.id === e.job.id) ? xs.map((x) => (x.id === e.job.id ? e.job : x)) : [e.job, ...xs]));
        if (e.log) setLogs((l) => ({ ...l, [e.job.id]: [...(l[e.job.id] ?? []), e.log!].slice(-800) }));
      }),
    ];
    return () => offs.forEach((f) => f());
  }, [reload, refreshTools]);

  useEffect(() => { for (const v of videos) if (!thumbs[v.id] && v.duration) void api.invoke<string | null>('videos:thumb', v.id).then((u) => u && setThumbs((t) => ({ ...t, [v.id]: u }))); }, [videos]); // eslint-disable-line

  const afterImport = (r: ImportResult) => {
    void reload();
    const msg = [`${r.added.length}개 영상 등록`];
    if (r.skipped.length) msg.push(`제외 ${r.skipped.length}개: ` + r.skipped.slice(0, 4).map((s) => `${s.path.split(/[\\/]/).pop()} (${s.reason})`).join(', '));
    say(msg.join('\n'));
    if (r.added[0]) setSel(r.added[0].id);
  };

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault(); setOver(false);
    const paths = Array.from(e.dataTransfer.files).map((f) => api.pathOf(f)).filter(Boolean);
    if (paths.length) afterImport(await api.invoke<ImportResult>('videos:import', paths));
  };

  const [startIds, setStartIds] = useState<number[] | null>(null);
  const start = async (ids: number[]) => setStartIds(ids);
  const doStart = async (ids: number[], count: number, duration: number) => {
    setStartIds(null);
    const r = await api.invoke<{ started: JobRow[]; errors: string[] }>('jobs:start', ids, { count, duration });
    if (r.errors.length) say(r.errors.join('\n') + (r.started.length ? `\n(나머지 ${r.started.length}개 작업은 시작함)` : ''));
    else say(`작업 ${r.started.length}개를 대기열에 넣었습니다 (${count > 1 ? `영상마다 ${count}편, ` : ''}${duration}초).`);
    if (r.started[0]) setJobSel(r.started[0].id);
    void reload();
  };

  const missingRequired = tools.some((t) => t.required && !t.ok);
  const video = videos.find((v) => v.id === sel) ?? null;

  return (
    <div className="app" onDragOver={(e) => e.preventDefault()} onDrop={(e) => e.preventDefault()}>
      <header>
        <h1><b>ASTRA</b> DRAMA STUDIO</h1>
        <div className="chips" aria-label="도구 상태">
          {tools.map((t) => <span key={t.name} className={'chip ' + (t.ok ? 'ok' : t.required ? 'bad' : 'no')} title={t.detail}>{t.ok ? '●' : '○'} {t.name}</span>)}
        </div>
        <button onClick={() => void refreshTools()}>도구 다시 확인</button>
        <button onClick={() => setInstallOpen(true)}>AI 도구 설치</button>
        <button onClick={() => void api.invoke('tools:open-dir')}>도구 폴더</button>
        <button onClick={() => setSettingsOpen(true)}>설정</button>
      </header>
      {missingRequired && <div className="err" style={{ padding: '8px 16px' }}>FFmpeg/FFprobe가 없어 영상을 분석·제작할 수 없습니다. {tools.find((t) => t.required && !t.ok)?.detail}</div>}
      <main>
        <section aria-label="원본 영상">
          <h2>원본 영상 ({videos.length})
            <span className="row">
              <button disabled={!checked.size} onClick={() => void start([...checked])}>선택 {checked.size}개 제작</button>
            </span>
          </h2>
          <div className={'drop' + (over ? ' over' : '')} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
            영상 파일이나 폴더를 여기에 끌어다 놓으세요<br /><small>MP4 · MOV · MKV · AVI, 여러 개 동시 가능 — 원본은 읽기만 하고 절대 수정·삭제하지 않습니다</small>
            <div className="btns">
              <button onClick={async () => afterImport(await api.invoke<ImportResult>('videos:pick-files'))}>영상 파일 선택</button>
              <button onClick={async () => afterImport(await api.invoke<ImportResult>('videos:pick-folder'))}>폴더 등록</button>
            </div>
          </div>
          <div className="list">
            {!videos.length && <div className="empty">등록된 영상이 없습니다.</div>}
            {videos.map((v) => (
              <div key={v.id} className={'vid' + (v.id === sel ? ' sel' : '')} onClick={() => setSel(v.id)}>
                <input type="checkbox" aria-label={v.name + ' 선택'} checked={checked.has(v.id)} onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setChecked((c) => { const n = new Set(c); if (e.target.checked) n.add(v.id); else n.delete(v.id); return n; })} />
                {thumbs[v.id] ? <img src={thumbs[v.id]} alt="" /> : <div className="ph" />}
                <div>
                  <div className="name">{v.name}</div>
                  <div className="meta">{v.width ? `${v.width}×${v.height} · ${fmtDur(v.duration)} · ` : ''}{fmtSize(v.size)}</div>
                  <div className="meta"><span className={'st ' + v.check_status}>{STATUS_TEXT[v.check_status]}</span> · 권한: <span style={{ color: v.rights === 'unknown' ? 'var(--warn)' : 'var(--ok)' }}>{RIGHTS_LABEL[v.rights]}</span></div>
                </div>
              </div>
            ))}
          </div>
        </section>
        <section aria-label="미리보기">
          <h2>미리보기와 영상 정보</h2>
          <div className="center">{video ? <VideoDetail key={video.id} v={video} onStart={() => void start([video.id])} say={say} reload={reload} onRemoved={() => setSel(null)} /> : <div className="empty">왼쪽 목록에서 영상을 고르세요.</div>}</div>
        </section>
        <section aria-label="제작 작업">
          <h2>제작 작업 ({jobs.length})</h2>
          <div className="list" style={{ padding: '0 0 10px' }}>
            {!jobs.length && <div className="empty">아직 제작한 영상이 없습니다.</div>}
            {jobs.map((j) => <JobCard key={j.id} j={j} name={videos.find((v) => v.id === j.video_id)?.name ?? `영상 #${j.video_id}`} sel={j.id === jobSel}
              onSel={async () => { setJobSel(j.id); if (!logs[j.id]) { const ls = await api.invoke<Array<{ line: string }>>('jobs:logs', j.id); setLogs((l) => ({ ...l, [j.id]: ls.map((x) => x.line) })); } }}
              logs={j.id === jobSel ? logs[j.id] ?? [] : null} onEdit={() => setEditJob(j)} say={say} />)}
          </div>
        </section>
      </main>
      {startIds && <StartDialog ids={startIds} videos={videos} onCancel={() => setStartIds(null)} onStart={(c, d) => void doStart(startIds, c, d)} />}
      {installOpen && <Installer onClose={() => { setInstallOpen(false); void refreshTools(); }} />}
      {editJob && <Editor job={editJob} onClose={() => setEditJob(null)} onStarted={(j) => { setEditJob(null); setJobSel(j.id); say('편집한 내용으로 새 버전 제작을 시작했습니다.'); void reload(); }} />}
      {settingsOpen && <Settings onClose={() => { setSettingsOpen(false); void refreshTools(); }} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function VideoDetail({ v, onStart, say, reload, onRemoved }: { v: VideoRow; onStart: () => void; say: (s: string) => void; reload: () => Promise<void>; onRemoved: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [rights, setRights] = useState<Rights>(v.rights);
  const [credit, setCredit] = useState(v.credit);
  const [agree, setAgree] = useState(v.rights !== 'unknown');
  const load = async (proxy = false) => {
    setBusy(proxy ? '미리보기용 사본을 만드는 중… (원본은 그대로)' : '');
    try { const r = await api.invoke<{ url: string; proxy: boolean }>(proxy ? 'videos:preview-proxy' : 'videos:preview', v.id); setSrc(r.url); setBusy(r.proxy ? '미리보기용 사본으로 재생 중 (원본 형식은 바로 재생되지 않음)' : ''); }
    catch (e) { setBusy('미리보기 실패: ' + String((e as Error).message)); }
  };
  useEffect(() => { if (v.check_status !== 'broken' && v.duration) void load(); }, [v.id, v.duration]); // eslint-disable-line
  const saveRights = async () => {
    if (rights !== 'unknown' && !agree) { say('사용 권한 확인란에 체크해 주세요.'); return; }
    await api.invoke('videos:set-rights', v.id, rights, credit); await reload(); say('사용 권한을 저장했습니다.');
  };
  return (
    <div>
      {src ? <video className="player" src={src} controls preload="metadata" onError={() => { if (!busy.startsWith('미리보기용')) void load(true); }} />
        : <div className="player" style={{ aspectRatio: '16/9', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--dim)' }}>{v.check_status === 'pending' ? '검사 중…' : '미리보기 없음'}</div>}
      {busy && <div className="meta">{busy}</div>}
      <dl className="kv">
        <dt>파일</dt><dd>{v.path}</dd>
        <dt>길이</dt><dd>{fmtDur(v.duration)}</dd>
        <dt>해상도</dt><dd>{v.width ? `${v.width}×${v.height}, ${v.fps?.toFixed(2)}fps` : '?'}</dd>
        <dt>코덱</dt><dd>{v.video_codec ?? '?'} / {v.has_audio ? v.audio_codec : '소리 없음'}</dd>
        <dt>크기</dt><dd>{fmtSize(v.size)}</dd>
        <dt>손상 검사</dt><dd><span className={'st ' + v.check_status}>{STATUS_TEXT[v.check_status]}</span> {v.check_detail}</dd>
      </dl>
      <div className="row">
        <button onClick={() => { void api.invoke('videos:check', v.id, 'full'); say('전체 디코딩 검사를 시작했습니다. 긴 영상은 몇 분 걸립니다.'); void reload(); }}>전체 손상 검사</button>
        <button onClick={() => void api.invoke('videos:reveal', v.id)}>원본 위치 열기</button>
        <button className="danger" onClick={async () => { await api.invoke('videos:remove', v.id); onRemoved(); await reload(); say('목록에서 뺐습니다. 원본 파일은 지우지 않았습니다.'); }}>목록에서 빼기</button>
      </div>
      <div className="rights">
        <strong>사용 권한 확인</strong>
        <p>방송사·제작사 드라마를 허가 없이 편집해 올리면 저작권 침해 신고, 수익 제한, 채널 경고를 받을 수 있습니다. 프로그램은 권리 관계를 자동으로 확인할 수 없으므로 직접 확인한 내용을 기록합니다. 권한이 확인된 영상만 제작할 수 있습니다.</p>
        <div className="row">
          <select value={rights} onChange={(e) => setRights(e.target.value as Rights)} aria-label="사용 권한">
            {(Object.keys(RIGHTS_LABEL) as Rights[]).map((r) => <option key={r} value={r}>{RIGHTS_LABEL[r]}</option>)}
          </select>
          <input type="text" placeholder="원작 표기 (예: 작품명 3화 / 방송사)" value={credit} onChange={(e) => setCredit(e.target.value)} style={{ flex: 1 }} />
        </div>
        {rights !== 'unknown' && <label className="row" style={{ marginTop: 8, fontSize: 12 }}><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> 이 영상을 편집·게시할 권한이 있음을 확인했고, 증빙을 보관하겠습니다.</label>}
        <div className="row" style={{ marginTop: 8 }}><button onClick={() => void saveRights()}>권한 저장</button></div>
      </div>
      <ol className="steps">{STEPS.map((s, i) => <li key={s}>{i + 1}. {s}</li>)}</ol>
      <button className="primary" disabled={v.rights === 'unknown' || v.check_status === 'broken' || v.check_status === 'pending'} onClick={onStart}>
        이 영상으로 자동 제작 시작
      </button>
      {v.rights === 'unknown' && <div className="meta">사용 권한을 저장해야 제작할 수 있습니다.</div>}
    </div>
  );
}

function JobCard({ j, name, sel, onSel, logs, onEdit, say }: { j: JobRow; name: string; sel: boolean; onSel: () => void; logs: string[] | null; onEdit: () => void; say: (s: string) => void }) {
  const series = useMemo(() => { try { return (JSON.parse(j.options) as { series?: { index: number; total: number }; duration?: number }); } catch { return {}; } }, [j.options]);
  const editFrom = useMemo(() => { try { return (JSON.parse(j.options) as { edit?: { from: number } }).edit?.from ?? null; } catch { return null; } }, [j.options]);
  const [res, setRes] = useState<{ shorts: string | null; youtube: string | null; thumbnail: string | null } | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (sel && j.status === 'done') void api.invoke<typeof res>('jobs:result', j.id).then(setRes); }, [sel, j.status, j.id]);
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [logs?.length]);
  const elapsed = j.started ? Math.round(((j.finished ?? Date.now()) - j.started) / 1000) : 0;
  return (
    <>
      <div className={`job ${j.status}${sel ? ' sel' : ''}`} onClick={onSel}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <strong style={{ fontSize: 13, wordBreak: 'break-all' }}>#{j.id} {name}{editFrom ? <span className="meta"> · 편집본(#{editFrom}에서)</span> : null}{series.series ? <span className="meta"> · {series.series.index}/{series.series.total}편</span> : null}{series.duration ? <span className="meta"> · {series.duration}초</span> : null}</strong>
          <span className="meta">{JOB_STATUS_LABEL[j.status]}{j.started ? ` · ${elapsed}초` : ''}</span>
        </div>
        <div className="bar" role="progressbar" aria-valuenow={Math.round(j.progress * 100)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${Math.round(j.progress * 100)}%` }} /></div>
        <div className="meta">{j.status === 'running' ? `[${j.step}/12] ${j.step_label} · ${Math.round(j.progress * 100)}%` : j.status === 'done' ? (j.failed_checks ? `완료 — 확인 필요 항목 ${j.failed_checks}개 (qa_report.txt)` : '완료 — 모든 검사 통과') : ''}</div>
        {j.error && <div className="err">{j.error.split('\n').slice(0, 6).join('\n')}</div>}
        <div className="row" style={{ marginTop: 6 }}>
          {(j.status === 'running' || j.status === 'queued') && <button className="danger" onClick={(e) => { e.stopPropagation(); void api.invoke('jobs:cancel', j.id); }}>중단</button>}
          {j.status === 'done' && <button onClick={(e) => { e.stopPropagation(); onEdit(); }}>편집</button>}
          <button onClick={(e) => { e.stopPropagation(); void api.invoke('jobs:open', j.id); }}>결과 폴더</button>
        </div>
      </div>
      {sel && res && <div className="results">{res.shorts && <video src={res.shorts} controls />}{res.thumbnail && <img src={res.thumbnail} alt="썸네일" style={{ width: 120, borderRadius: 6 }} />}</div>}
      {sel && j.status === 'done' && <ResultDetails jobId={j.id} say={say} />}
      {sel && logs && <div className="log" ref={logRef}>{logs.join('\n') || '기록 없음'}</div>}
    </>
  );
}

const PRESETS = [30, 45, 60, 90];
function StartDialog({ ids, videos, onCancel, onStart }: { ids: number[]; videos: VideoRow[]; onCancel: () => void; onStart: (count: number, duration: number) => void }) {
  const [count, setCount] = useState(1);
  const [dur, setDur] = useState(60);
  useEffect(() => { void api.invoke<StudioSettings>('settings:get').then((s) => setDur(s.duration)); }, []);
  const vs = videos.filter((v) => ids.includes(v.id));
  const short = vs.filter((v) => count > 1 && (v.duration ?? 0) < count * dur * 0.9);
  const valid = dur >= 15 && dur <= 180;
  return (
    <div className="modal-bg" onClick={onCancel}>
      <div className="modal" role="dialog" aria-label="제작 옵션" onClick={(e) => e.stopPropagation()}>
        <h3>제작 옵션 — 영상 {vs.length}개</h3>
        <label>완성 길이</label>
        <div className="row">
          {PRESETS.map((p) => <button key={p} className={'chipbtn' + (dur === p ? ' on' : '')} onClick={() => setDur(p)}>{p}초</button>)}
          <input type="number" min={15} max={180} value={dur} onChange={(e) => setDur(Number(e.target.value))} style={{ width: 72 }} aria-label="완성 길이(초)" /> 초
        </div>
        <label>한 영상으로 만들 편수 (편마다 다른 장면·후킹)</label>
        <div className="row">
          {[1, 2, 3, 4, 5].map((n) => <button key={n} className={'chipbtn' + (count === n ? ' on' : '')} onClick={() => setCount(n)}>{n}편</button>)}
        </div>
        <p className="meta">{count > 1 ? `2편부터는 앞 편에서 쓴 장면을 빼고 고릅니다. 제목에 "(n편)"이 붙습니다. 총 ${vs.length * count}개 작업.` : '영상마다 1편씩 만듭니다.'}</p>
        {!valid && <div className="err">완성 길이는 15~180초로 정해 주세요.</div>}
        {short.map((v) => <div key={v.id} className="err">"{v.name}" ({Math.round(v.duration ?? 0)}초)은 {count}편 × {dur}초를 겹치지 않게 만들기에 짧습니다.</div>)}
        <div className="row" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
          <button onClick={onCancel}>취소</button>
          <button className="primary" disabled={!valid || short.length === vs.length} onClick={() => onStart(count, dur)}>제작 시작</button>
        </div>
      </div>
    </div>
  );
}

function Settings({ onClose }: { onClose: () => void }) {
  const [s, setS] = useState<StudioSettings | null>(null);
  const [cleaned, setCleaned] = useState('');
  useEffect(() => { void api.invoke<StudioSettings>('settings:get').then(setS); }, []);
  const set = <K extends keyof StudioSettings>(k: K, v: StudioSettings[K]) => setS((x) => (x ? { ...x, [k]: v } : x));
  const pick = async (k: keyof StudioSettings, kind: 'dir' | 'file') => { const p = await api.invoke<string | null>('settings:pick', kind); if (p) set(k, p as never); };
  const fields = useMemo(() => [
    ['outputRoot', '결과 저장 폴더', 'dir'], ['bgm', '배경음악 파일 (비우면 직접 합성한 음악 — 저작권 문제 없음)', 'file'], ['bgmLicense', '배경음악 출처·라이선스', null], ['musicDir', '내 음원 폴더 (배경음악 파일을 비웠을 때 분위기에 맞춰 자동 선택. 폴더·파일 이름에 긴장/슬픔/밝음, 라이선스는 같은 이름 .txt 또는 라이선스.txt)', 'dir'],
    ['font', '자막 글꼴 (비우면 맑은 고딕)', null], ['whisperBin', 'whisper-cli 실행 파일 (비우면 자동 찾기)', 'file'], ['whisperModel', 'whisper 모델 ggml-*.bin (비우면 자동 찾기)', 'file'],
    ['ollamaUrl', 'Ollama 주소', null], ['ollamaModel', 'Ollama 모델', null],
  ] as Array<[keyof StudioSettings, string, 'dir' | 'file' | null]>, []);
  if (!s) return null;
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" role="dialog" aria-label="설정" onClick={(e) => e.stopPropagation()}>
        <h3>설정</h3>
        <label>완성 영상 길이 (초)</label>
        <input type="number" min={15} max={180} value={s.duration} onChange={(e) => set('duration', Number(e.target.value))} />
        <label>세로(9:16) 화면 방식</label>
        <select value={s.framing} onChange={(e) => set('framing', e.target.value as StudioSettings['framing'])} aria-label="세로 화면 방식">
          <option value="auto">자동 — 얼굴이 충분히 보이면 얼굴을 따라가며 화면 가득, 아니면 흐린 배경</option>
          <option value="face">항상 얼굴 중심 (화면 가득, 양옆은 잘림)</option>
          <option value="blur">원본 전체 + 흐린 배경 (잘림 없음)</option>
        </select>
        <label>색보정</label>
        <select value={s.grade} onChange={(e) => set('grade', e.target.value as StudioSettings['grade'])} aria-label="색보정">
          <option value="natural">자연 (기본)</option><option value="warm">따뜻함</option><option value="cool">차가움</option><option value="film">영화톤 (대비↑, 채도↓, 가장자리 어둡게)</option>
        </select>
        <label>자막 스타일</label>
        <select value={s.subStyle} onChange={(e) => set('subStyle', e.target.value as StudioSettings['subStyle'])} aria-label="자막 스타일">
          <option value="basic">기본 (흰 글자, 강조 노랑)</option><option value="variety">예능형 (크고 두꺼운 테두리, 강조 분홍)</option><option value="cinema">영화형 (작고 얇게, 그림자)</option>
        </select>
        <label>내레이션 목소리</label>
        <div className="row">
          <select value={s.voiceGender} onChange={(e) => set('voiceGender', e.target.value as StudioSettings['voiceGender'])} aria-label="목소리 성별">
            <option value="male">남성</option><option value="female">여성 (설치된 한국어 여성 음성)</option>
          </select>
          <select value={s.voicePitch} onChange={(e) => set('voicePitch', e.target.value as StudioSettings['voicePitch'])} aria-label="목소리 높낮이">
            <option value="">높낮이 자동</option><option value="deep">중저음</option><option value="low">약간 낮게</option><option value="natural">원래 높이</option>
          </select>
          말 속도 <input type="number" step={0.01} min={0.85} max={1.15} value={s.voiceSpeed} onChange={(e) => set('voiceSpeed', Number(e.target.value))} style={{ width: 70 }} aria-label="말 속도" />배
        </div>
        <label>채널 로고·워터마크 (PNG 권장, 비우면 없음)</label>
        <div className="row">
          <input type="text" value={s.watermark} onChange={(e) => set('watermark', e.target.value)} style={{ flex: 1 }} aria-label="워터마크 파일" />
          <button onClick={() => void pick('watermark', 'file')}>찾기</button>
        </div>
        {s.watermark && <div className="row" style={{ marginTop: 6 }}>
          <select value={s.watermarkPos} onChange={(e) => set('watermarkPos', e.target.value as StudioSettings['watermarkPos'])} aria-label="워터마크 위치">
            <option value="tl">왼쪽 위</option><option value="tr">오른쪽 위</option><option value="bl">왼쪽 아래</option><option value="br">오른쪽 아래</option>
          </select>
          투명도 <input type="number" step={0.05} min={0.1} max={1} value={s.watermarkOpacity} onChange={(e) => set('watermarkOpacity', Number(e.target.value))} style={{ width: 64 }} aria-label="워터마크 투명도" />
          크기 <input type="number" step={0.01} min={0.05} max={0.4} value={s.watermarkSize} onChange={(e) => set('watermarkSize', Number(e.target.value))} style={{ width: 64 }} aria-label="워터마크 크기" />(화면 폭 대비)
        </div>}
        <label className="row"><input type="checkbox" checked={s.useAi} onChange={(e) => set('useAi', e.target.checked)} /> Ollama로 내레이션·제목 작성 (무료 로컬 AI, 유료 API 사용 안 함)</label>
        <label className="row"><input type="checkbox" checked={s.syncCheck} onChange={(e) => set('syncCheck', e.target.checked)} /> 완성 영상 재인식으로 자막 싱크 검사 (whisper.cpp 필요)</label>
        {fields.map(([k, label, kind]) => (
          <div key={k}>
            <label>{label}</label>
            <div className="row"><input type="text" value={String(s[k] ?? '')} onChange={(e) => set(k, e.target.value as never)} style={{ flex: 1 }} />{kind && <button onClick={() => void pick(k, kind)}>찾기</button>}</div>
          </div>
        ))}
        <label>저장 공간</label>
        <div className="row"><button onClick={async () => { const r = await api.invoke<{ freedMB: number; removed: number }>('cache:clean'); setCleaned(`${r.removed}개 정리, ${r.freedMB}MB 확보 (원본·완성 결과물은 그대로)`); }}>캐시·작업 폴더 정리</button><span className="meta">{cleaned || '썸네일·미리보기 사본·미리 듣기 음성, 실패한 작업의 남은 _work 폴더만 지웁니다'}</span></div>
        <div className="row" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
          <button onClick={onClose}>취소</button>
          <button className="primary" onClick={async () => { await api.invoke('settings:save', s); onClose(); }}>저장</button>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
