import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_OPTIONS, GENRE_LABEL, normalizeOptions, RATIO_SIZE, type Ratio, type StudioOptions } from '../engine/options';
import { call, type Job, type ProjectItem, type ProjectView, type ToolStatus } from './api';
import { DiscoverView } from './Discover';
import { OptionsPanel, type PanelTab } from './Panels';
import { Preview, Timeline } from './Preview';
import { QueueView } from './Queue';
import { SettingsView } from './Settings';

type View = 'project' | 'discover' | 'queue' | 'trash' | 'settings';

const STATUS: Record<string, string> = {
  new: '새 프로젝트', queued: '대기 중', running: '제작 중', analyzed: '분석 완료', done: '완성', done_warn: '완성(확인 필요)', failed: '실패', cancelled: '취소됨',
};

export function App() {
  const [view, setView] = useState<View>('project');
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [trash, setTrash] = useState<ProjectItem[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [project, setProject] = useState<ProjectView | null>(null);
  const [opts, setOpts] = useState<StudioOptions>(DEFAULT_OPTIONS);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [tools, setTools] = useState<ToolStatus | null>(null);
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const [panel, setPanel] = useState<PanelTab>('length');
  const [hookIndex, setHookIndex] = useState(0);
  const [previewMode, setPreviewMode] = useState<'source' | Ratio>('source');
  const [install, setInstall] = useState<{ label: string; progress: number } | null>(null);
  const [importUrl, setImportUrl] = useState('');
  const [urlRights, setUrlRights] = useState(false);
  const saveTimer = useRef<number | null>(null);

  const say = (text: string, error = false) => { setToast({ text, error }); window.setTimeout(() => setToast(null), error ? 9000 : 4500); };
  const safe = async (fn: () => Promise<unknown>) => { try { await fn(); } catch (e) { say((e as Error).message, true); } };

  const loadProjects = useCallback(async () => {
    setProjects(await call<ProjectItem[]>('project:list', false));
    setTrash(await call<ProjectItem[]>('project:list', true));
  }, []);
  const loadProject = useCallback(async (id: number | null) => {
    if (!id) { setProject(null); return; }
    const p = await call<ProjectView | null>('project:get', id);
    setProject(p);
    if (p) setOpts(normalizeOptions(p.options));
  }, []);
  const loadJobs = useCallback(async () => setJobs(await call<Job[]>('job:list')), []);
  const loadTools = useCallback(async (force = false) => setTools(await call<ToolStatus>('tools:status', force)), []);

  useEffect(() => {
    void loadProjects(); void loadJobs(); void loadTools();
    const off = window.studio.on((ev, data) => {
      if (ev === 'jobs') { void loadJobs(); void loadProjects(); }
      if (ev === 'projects') void loadProjects();
      if (ev === 'progress') setJobs((js) => js.map((j) => (j.id === (data as { id: number }).id ? { ...j, progress: (data as { progress: number }).progress, step: (data as { step: string }).step, status: j.status === 'queued' ? 'running' : j.status } : j)));
      if (ev === 'install') setInstall(data as { label: string; progress: number });
      if (ev === 'notice') say(String(data));
    });
    return off;
  }, [loadProjects, loadJobs, loadTools]);

  useEffect(() => { void loadProject(selected); setHookIndex(0); setPreviewMode('source'); }, [selected, loadProject]);
  // 작업이 끝나면 선택된 프로젝트 새로고침
  const activeJob = jobs.find((j) => j.project_id === selected && ['running', 'paused', 'queued'].includes(j.status));
  const lastJob = jobs.find((j) => j.project_id === selected);
  const lastStatus = useRef('');
  useEffect(() => {
    const s = lastJob ? `${lastJob.id}:${lastJob.status}` : '';
    if (s !== lastStatus.current) {
      if (lastStatus.current && lastJob && ['done', 'failed', 'cancelled'].includes(lastJob.status)) {
        void loadProject(selected);
        if (lastJob.status === 'done') { say(`${lastJob.label} 완료!`); if (lastJob.kind === 'produce') setPreviewMode(project?.options.ratios[0] ?? '9x16'); }
        if (lastJob.status === 'failed') say(`${lastJob.label} 실패: ${lastJob.error}`, true);
      }
      lastStatus.current = s;
    }
  }, [lastJob, selected, loadProject, project]);

  // 설정 자동 저장
  const changeOpts = (o: StudioOptions) => {
    setOpts(o);
    if (!project) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void call('project:saveOptions', project.id, o), 400);
  };

  window.__studioSelect = (id) => { setView('project'); setSelected(id); };
  window.__studioSetDuration = (d) => changeOpts({ ...opts, duration: d });

  const importFiles = () => safe(async () => {
    const files = await call<string[]>('dialog:pick', 'video');
    if (!files.length) return;
    const ids = await call<number[]>('project:import', files, { rights: 'unknown' });
    await loadProjects();
    setSelected(ids[ids.length - 1]);
    setView('project');
    say(`영상 ${ids.length}개를 가져왔습니다. [영상 분석] 또는 [전체 자동 제작]을 누르세요.`);
  });
  const importFromUrl = () => safe(async () => {
    const id = await call<number>('project:importUrl', importUrl, urlRights, 'licensed');
    setImportUrl(''); setUrlRights(false); setInstall(null);
    await loadProjects(); setSelected(id); setView('project');
  });

  const need = () => { if (!project) { say('먼저 [영상 가져오기]로 영상을 넣고 프로젝트를 선택하세요.', true); return false; } return true; };
  const enqueue = (kind: 'analyze' | 'titles' | 'produce', label: string, o: Partial<StudioOptions> = {}, usePack = false) => safe(async () => {
    if (!need()) return;
    const merged = normalizeOptions({ ...opts, ...o });
    await call('project:saveOptions', project!.id, merged);
    setOpts(merged);
    await call('job:enqueue', project!.id, kind, label, { options: merged, hookIndex, usePack });
    say(`${label} 작업을 대기열에 넣었습니다.`);
    await loadJobs();
  });

  const runningOrPaused = activeJob && ['running', 'paused'].includes(activeJob.status) ? activeJob : jobs.find((j) => ['running', 'paused'].includes(j.status));
  const failedJob = jobs.find((j) => (j.project_id === selected || !selected) && ['failed', 'cancelled', 'interrupted'].includes(j.status));
  const out = project?.outputs;
  const file = (name: string) => (out ? out.files[name] ?? `${out.outDir}/${name}` : '');

  const buttons = (
    <div className="actions">
      <div className="row">
        <button className="btn" onClick={() => setView('discover')}>🔎 인기 드라마 발굴</button>
        <button className="btn" onClick={importFiles}>📂 영상 가져오기</button>
        <button className="btn" onClick={() => enqueue('analyze', '영상 분석')}>🧠 영상 분석</button>
        <button className="btn" onClick={() => enqueue('titles', '후킹 제목 5개 생성')}>✍️ 후킹 제목 5개 생성</button>
        <button className="btn" onClick={() => setPanel('narration')}>🎙 내레이션 선택</button>
        <button className={'btn' + (opts.subtitles.bubble ? ' on' : '')} onClick={() => { changeOpts({ ...opts, subtitles: { ...opts.subtitles, enabled: true, bubble: !opts.subtitles.bubble } }); setPanel('subtitles'); }}>💬 투명 말풍선 자막 {opts.subtitles.bubble ? '켬' : '끔'}</button>
      </div>
      <div className="row">
        <button className="btn big" onClick={() => enqueue('produce', '30초 자동 제작', { duration: 30 }, !!project?.pack)}>⏱ 30초 자동 제작</button>
        <button className="btn big" onClick={() => enqueue('produce', '60초 자동 제작', { duration: 60 }, !!project?.pack)}>⏱ 60초 자동 제작</button>
        <button className="btn big" onClick={() => enqueue('produce', '90초 자동 제작', { duration: 90 }, !!project?.pack)}>⏱ 90초 자동 제작</button>
        <button className="btn big" onClick={() => enqueue('produce', '쇼츠 자동 제작', { ratios: ['9x16'] }, !!project?.pack)}>📱 쇼츠 자동 제작</button>
        <button className="btn big" onClick={() => enqueue('produce', '일반 영상 자동 제작', { ratios: ['16x9'] }, !!project?.pack)}>🖥 일반 영상 자동 제작</button>
        <button className="btn huge" onClick={() => enqueue('produce', '전체 자동 제작', { ratios: [...new Set<Ratio>(['9x16', '16x9', ...opts.ratios])] }, !!project?.pack)}>🚀 전체 자동 제작</button>
      </div>
      <div className="row">
        <button className="btn" disabled={!out} onClick={() => setPreviewMode(out?.videos[0]?.ratio as Ratio ?? '9x16')}>▶ 영상 미리보기</button>
        <button className="btn" disabled={!out} onClick={() => safe(async () => { const r = await call<{ exe: string }>('capcut:launch', project?.id); say('CapCut 실행: ' + r.exe); })}>🎬 CapCut 가져오기</button>
        <button className="btn" disabled={!out} onClick={() => safe(async () => { const v = out!.videos[0]; const p = await call<string | null>('file:saveAs', v.file); if (p) say('저장했습니다: ' + p); })}>⬇ MP4 다운로드</button>
        <button className="btn" disabled={!out} onClick={() => safe(async () => { const p = await call<string | null>('file:saveAs', file('final_package.zip'), `${project!.name}_final_package.zip`); if (p) say('저장했습니다: ' + p); })}>🗜 전체 파일 ZIP 저장</button>
        {runningOrPaused?.status === 'paused'
          ? <button className="btn warn" onClick={() => call('job:resume', runningOrPaused.id).then(loadJobs)}>▶ 제작 계속</button>
          : <button className="btn warn" disabled={!runningOrPaused} onClick={() => runningOrPaused && call('job:pause', runningOrPaused.id).then(loadJobs)}>⏸ 제작 일시정지</button>}
        <button className="btn danger" disabled={!runningOrPaused && !activeJob} onClick={() => { const j = runningOrPaused ?? activeJob; if (j) void call('job:cancel', j.id).then(loadJobs); }}>⏹ 제작 취소</button>
        <button className="btn" disabled={!failedJob} onClick={() => failedJob && call('job:retry', failedJob.id).then(loadJobs)}>🔁 실패 작업 다시 시작</button>
      </div>
    </div>
  );

  const toolChip = (label: string, ok: boolean | null, title: string) => <span className={'chip ' + (ok ? 'ok' : ok === null ? 'mid' : 'bad')} title={title}>{ok ? '●' : '○'} {label}</span>;
  const t = tools?.tools;

  return (
    <div className="app">
      <header className="top">
        <div className="logo"><span className="mark">ASTRA</span> DRAMA STUDIO <b>8.0</b><small>FULL AUTOMATION ULTIMATE</small></div>
        <div className="chips">
          {toolChip('FFmpeg', !!t, t?.ffmpeg ?? tools?.error ?? '')}
          {toolChip('대사 인식', !!(t?.whisper && t?.whisperModel), t?.lines[2] ?? '')}
          {toolChip('내레이션', !!t?.tts.ok, t?.tts.detail ?? '')}
          {toolChip('로컬 AI', tools ? tools.ollama.ok : null, tools?.ollama.detail ?? '')}
          {toolChip('CapCut', tools ? !!tools.capcut : null, tools?.capcut ?? 'CapCut 설치 위치를 찾지 못함')}
        </div>
      </header>
      <div className="body">
        <nav className="side">
          <button className={view === 'project' ? 'tab on' : 'tab'} onClick={() => setView('project')}>🎞 프로젝트 ({projects.length})</button>
          <button className={view === 'discover' ? 'tab on' : 'tab'} onClick={() => setView('discover')}>🔎 인기 드라마 발굴</button>
          <button className={view === 'queue' ? 'tab on' : 'tab'} onClick={() => setView('queue')}>📋 작업 대기열 {jobs.filter((j) => ['running', 'queued', 'paused'].includes(j.status)).length || ''}</button>
          <button className={view === 'trash' ? 'tab on' : 'tab'} onClick={() => setView('trash')}>🗑 휴지통 ({trash.length})</button>
          <button className={view === 'settings' ? 'tab on' : 'tab'} onClick={() => setView('settings')}>⚙ 설정·도구</button>
          <div className="plist">
            <div className="plist-head">
              <button className="btn small" onClick={importFiles}>+ 영상 가져오기</button>
              <button className="btn small danger" disabled={!checked.size} onClick={() => safe(async () => { await call('project:trash', [...checked]); setChecked(new Set()); if (selected && checked.has(selected)) setSelected(null); await loadProjects(); say(`${checked.size}개를 휴지통으로 옮겼습니다.`); })}>선택 삭제 ({checked.size})</button>
            </div>
            {projects.map((p) => {
              const j = jobs.find((x) => x.project_id === p.id && ['running', 'paused', 'queued'].includes(x.status));
              return (
                <div key={p.id} className={'pitem' + (p.id === selected ? ' sel' : '')} onClick={() => { setSelected(p.id); setView('project'); }}>
                  <input type="checkbox" checked={checked.has(p.id)} onClick={(e) => e.stopPropagation()} onChange={(e) => { const s = new Set(checked); if (e.target.checked) s.add(p.id); else s.delete(p.id); setChecked(s); }} />
                  <div className="pname">{p.name}<small>{STATUS[p.status] ?? p.status}{j ? ` · ${Math.round(j.progress * 100)}%` : ''}</small></div>
                </div>
              );
            })}
            {!projects.length && <p className="hint">왼쪽 위 [+ 영상 가져오기]를 눌러 시작하세요.</p>}
            <div className="urlbox">
              <input placeholder="공식 다운로드 허용 영상 파일 주소 (https://…mp4)" value={importUrl} onChange={(e) => setImportUrl(e.target.value)} />
              <label><input type="checkbox" checked={urlRights} onChange={(e) => setUrlRights(e.target.checked)} /> 사용 권리 보유/공식 허용 영상임을 확인</label>
              <button className="btn small" disabled={!importUrl} onClick={importFromUrl}>주소로 가져오기</button>
            </div>
          </div>
        </nav>
        <main className="main">
          {view === 'project' && (
            <>
              {buttons}
              {install && install.progress < 1 && <div className="install">{install.label}: {Math.round(install.progress * 100)}%</div>}
              {!project && <div className="empty"><h2>영상 하나를 가져오고 <b>🚀 전체 자동 제작</b> 버튼을 누르세요.</h2><p>쇼츠(9:16)와 일반 영상(16:9), 자막·내레이션·제목·썸네일·업로드 자료·CapCut 파일까지 한 번에 만듭니다.</p><button className="btn huge" onClick={importFiles}>📂 영상 가져오기</button></div>}
              {project && (
                <div className="workspace">
                  <section className="left">
                    <div className="ptitle">
                      <h2>{project.name}</h2>
                      <span className={'status s-' + project.status}>{STATUS[project.status] ?? project.status}</span>
                      <span className="src" title={project.source_path}>{project.source_path}</span>
                    </div>
                    {(activeJob || (lastJob && lastJob.status !== 'done')) && <ProgressBox job={activeJob ?? lastJob!} />}
                    {project.error && project.status === 'failed' && <div className="err"><b>오류 원인</b><pre>{project.error}</pre></div>}
                    <Preview project={project} opts={opts} mode={previewMode} setMode={setPreviewMode} hookIndex={hookIndex} onEditTitle={(text) => changeOpts({ ...opts, title: { ...opts.title, text } })} />
                    <Timeline project={project} hookIndex={hookIndex} setHookIndex={setHookIndex} />
                    {out && <Outputs project={project} />}
                  </section>
                  <section className="right">
                    <OptionsPanel opts={opts} onChange={changeOpts} tab={panel} setTab={setPanel} project={project} hookIndex={hookIndex} setHookIndex={setHookIndex}
                      onSavePack={(pack) => safe(async () => { await call('project:savePack', project.id, pack); await loadProject(project.id); say('업로드 문안을 저장했습니다. 다음 제작에 그대로 씁니다.'); })} say={say} />
                  </section>
                </div>
              )}
            </>
          )}
          {view === 'discover' && <DiscoverView say={say} onImported={(id) => { void loadProjects(); setSelected(id); setView('project'); }} />}
          {view === 'queue' && <QueueView jobs={jobs} reload={loadJobs} />}
          {view === 'trash' && <TrashView items={trash} reload={loadProjects} say={say} />}
          {view === 'settings' && <SettingsView tools={tools} reloadTools={loadTools} say={say} install={install} />}
        </main>
      </div>
      {toast && <div className={'toast' + (toast.error ? ' error' : '')} onClick={() => setToast(null)}>{toast.text}</div>}
    </div>
  );
}

function ProgressBox({ job }: { job: Job }) {
  const pct = Math.round(job.progress * 100);
  const label: Record<string, string> = { running: '제작 중', paused: '일시정지', queued: '대기 중', failed: '실패', cancelled: '취소됨', interrupted: '중단됨', done: '완료' };
  return (
    <div className={'progress p-' + job.status}>
      <div className="phead"><b>{job.label}</b> — {label[job.status] ?? job.status} · {job.step}<span>{pct}%</span></div>
      <div className="bar"><div style={{ width: pct + '%' }} /></div>
      {job.error && <pre className="perr">{job.error}</pre>}
      <details><summary>진행 기록 보기</summary><pre className="log">{job.log}</pre></details>
    </div>
  );
}

function Outputs({ project }: { project: ProjectView }) {
  const o = project.outputs!;
  const names = ['shorts_9x16.mp4', 'youtube_16x9.mp4', 'sns_1x1.mp4', 'narration.wav', 'subtitles.srt', 'subtitles.ass', 'timeline.json', 'thumbnail_01.png', 'thumbnail_02.png', 'thumbnail_03.png',
    'youtube_titles.txt', 'youtube_description.txt', 'hashtags.txt', 'pinned_comment.txt', 'capcut_edit_guide.txt', 'sources.json', 'final_package.zip', 'qa_report.txt'];
  return (
    <div className="outputs">
      <h3>완성 파일 <small>{o.duration.toFixed(1)}초 · {GENRE_LABEL[o.genre as keyof typeof GENRE_LABEL] ?? o.genre} · 제작 {Math.round(o.seconds)}초</small>
        <button className="btn small" onClick={() => call('shell:open', o.outDir)}>폴더 열기</button></h3>
      <div className="thumbs">{['thumbnail_01.png', 'thumbnail_02.png', 'thumbnail_03.png'].map((t) => <img key={t} src={window.studio.mediaUrl(`${o.outDir}/${t}`)} alt={t} onClick={() => call('shell:open', `${o.outDir}/${t}`)} />)}</div>
      <div className="qa">
        {o.videos.map((v) => (
          <div key={v.ratio}><b>{RATIO_SIZE[v.ratio as Ratio]?.label ?? v.ratio}</b> FFprobe 검사: {v.qa.map((q) => <span key={q.name} className={q.ok === false ? 'qbad' : q.ok ? 'qok' : 'qmid'} title={q.detail}>{q.ok === false ? '✗' : q.ok ? '✓' : '?'} {q.name}</span>)}</div>
        ))}
        {o.failed.length > 0 && <div className="qbad">확인 필요: {o.failed.map((f) => `${f.name} (${f.detail})`).join(' / ')}</div>}
      </div>
      <div className="files">{names.filter((n) => o.files[n] || ['subtitles.srt', 'subtitles.ass'].includes(n)).map((n) => <button key={n} className="file" onClick={() => call('shell:show', o.files[n] ?? `${o.outDir}/${n}`)}>{n}</button>)}
        <button className="file" onClick={() => call('shell:open', `${o.outDir}/cuts`)}>cuts/ (원본 컷별 영상)</button></div>
    </div>
  );
}

function TrashView({ items, reload, say }: { items: ProjectItem[]; reload: () => Promise<void>; say: (s: string, e?: boolean) => void }) {
  const [sel, setSel] = useState<Set<number>>(new Set());
  const ids = [...sel];
  return (
    <div className="panel-page">
      <h2>🗑 휴지통</h2>
      <p className="hint">삭제한 프로젝트는 여기서 복구할 수 있습니다. 완전히 삭제하면 되돌릴 수 없습니다 (원본 영상 파일은 지우지 않습니다).</p>
      <div className="row">
        <button className="btn" disabled={!ids.length} onClick={async () => { await call('project:restore', ids); setSel(new Set()); await reload(); say(`${ids.length}개 복구`); }}>♻ 선택 복구</button>
        <button className="btn danger" disabled={!ids.length} onClick={async () => { if (!confirm(`${ids.length}개 프로젝트와 제작 결과 폴더를 완전히 삭제할까요?`)) return; await call('project:purge', ids, true); setSel(new Set()); await reload(); }}>완전 삭제</button>
      </div>
      <table className="tbl"><tbody>
        {items.map((p) => <tr key={p.id}><td><input type="checkbox" checked={sel.has(p.id)} onChange={(e) => { const s = new Set(sel); if (e.target.checked) s.add(p.id); else s.delete(p.id); setSel(s); }} /></td><td>{p.name}</td><td>{p.source}</td><td>{p.deleted?.slice(0, 16).replace('T', ' ')}</td></tr>)}
        {!items.length && <tr><td>휴지통이 비어 있습니다.</td></tr>}
      </tbody></table>
    </div>
  );
}

export default App;
