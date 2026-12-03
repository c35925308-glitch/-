import { useEffect, useState } from 'react';
import type { UploadPack } from '../engine/metadata';
import { DURATION_CHOICES, GENRE_LABEL, GENRES, NARRATION_LABEL, RATIO_SIZE, type Genre, type NarrationStyle, type Ratio, type StudioOptions } from '../engine/options';
import { call, type ProjectView } from './api';

export type PanelTab = 'length' | 'genre' | 'narration' | 'subtitles' | 'title' | 'music' | 'rights' | 'upload';
const TABS: Array<[PanelTab, string]> = [['length', '길이·화면'], ['genre', '장르'], ['narration', '내레이션'], ['subtitles', '자막'], ['title', '제목'], ['music', '음악'], ['rights', '권리·작품'], ['upload', '업로드 문안']];

type Say = (s: string, e?: boolean) => void;

export function OptionsPanel({ opts, onChange, tab, setTab, project, hookIndex, setHookIndex, onSavePack, say }: {
  opts: StudioOptions; onChange: (o: StudioOptions) => void; tab: PanelTab; setTab: (t: PanelTab) => void; project: ProjectView; hookIndex: number; setHookIndex: (i: number) => void;
  onSavePack: (p: UploadPack) => void; say: Say;
}) {
  const set = <K extends keyof StudioOptions>(k: K, v: StudioOptions[K]) => onChange({ ...opts, [k]: v });
  return (
    <div className="options">
      <div className="otabs">{TABS.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
      <div className="obody">
        {tab === 'length' && <LengthTab opts={opts} set={set} />}
        {tab === 'genre' && <GenreTab opts={opts} set={set} project={project} hookIndex={hookIndex} setHookIndex={setHookIndex} />}
        {tab === 'narration' && <NarrationTab opts={opts} set={set} say={say} />}
        {tab === 'subtitles' && <SubtitleTab opts={opts} set={set} project={project} />}
        {tab === 'title' && <TitleTab opts={opts} set={set} project={project} />}
        {tab === 'music' && <MusicTab opts={opts} set={set} />}
        {tab === 'rights' && <RightsTab opts={opts} set={set} />}
        {tab === 'upload' && <UploadTab project={project} onSave={onSavePack} say={say} />}
      </div>
      <p className="hint autosave">설정은 자동 저장됩니다. 프로젝트마다 따로 기억합니다.</p>
    </div>
  );
}

type SetFn = <K extends keyof StudioOptions>(k: K, v: StudioOptions[K]) => void;

function Check({ label, value, onChange, hint }: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return <label className="check"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} /> {label}{hint && <small> — {hint}</small>}</label>;
}
function Slider({ label, value, min, max, step, onChange, fmt }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; fmt?: (v: number) => string }) {
  return <label className="slider"><span>{label} <b>{fmt ? fmt(value) : value}</b></span><input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} /></label>;
}

function LengthTab({ opts, set }: { opts: StudioOptions; set: SetFn }) {
  const [custom, setCustom] = useState(DURATION_CHOICES.includes(opts.duration) ? '' : String(opts.duration));
  const toggleRatio = (r: Ratio) => { const has = opts.ratios.includes(r); const next = has ? opts.ratios.filter((x) => x !== r) : [...opts.ratios, r]; if (next.length) set('ratios', next); };
  return (
    <>
      <h4>완성 길이</h4>
      <div className="chips-row">{DURATION_CHOICES.map((d) => <button key={d} className={'chipbtn' + (opts.duration === d ? ' on' : '')} onClick={() => { setCustom(''); set('duration', d); }}>{d}초</button>)}</div>
      <label className="inline">직접 입력 <input type="number" min={10} max={600} value={custom} placeholder="초" onChange={(e) => { setCustom(e.target.value); const v = Number(e.target.value); if (v >= 10) set('duration', v); }} /> 초</label>
      <h4>화면 비율 (여러 개 고르면 동시에 만듭니다)</h4>
      {(Object.keys(RATIO_SIZE) as Ratio[]).map((r) => <Check key={r} label={`${RATIO_SIZE[r].label} (${RATIO_SIZE[r].w}×${RATIO_SIZE[r].h}) → ${RATIO_SIZE[r].file}`} value={opts.ratios.includes(r)} onChange={() => toggleRatio(r)} />)}
      <h4>세로 화면 배치</h4>
      <div className="chips-row">
        <button className={'chipbtn' + (opts.crop === 'blur' ? ' on' : '')} onClick={() => set('crop', 'blur')}>원본 전체 + 흐린 배경</button>
        <button className={'chipbtn' + (opts.crop === 'face' ? ' on' : '')} onClick={() => set('crop', 'face')}>인물 얼굴 중심 꽉 찬 화면</button>
      </div>
      <h4>편집</h4>
      <Slider label="최대 재생 속도" value={opts.maxSpeed} min={1} max={1.2} step={0.05} onChange={(v) => set('maxSpeed', v)} fmt={(v) => v.toFixed(2) + '배'} />
      <Check label="슬로모션 다시보기" value={opts.slowmo} onChange={(v) => set('slowmo', v)} hint="절정 장면 뒤 0.6초를 0.5배 속도로" />
      <Check label="원본 프레임 수 유지" value={opts.keepFps} onChange={(v) => set('keepFps', v)} hint="끄면 30fps" />
      <p className="hint">항상 적용: 첫 1~3초 후킹 · 긴장감 순서 배치 · 핵심 대사 유지 · 무음/지루한 구간 제거 · 자연스러운 확대 · 결말 왜곡 금지 · MP4(H.264/AAC)</p>
    </>
  );
}

function GenreTab({ opts, set, project, hookIndex, setHookIndex }: { opts: StudioOptions; set: SetFn; project: ProjectView; hookIndex: number; setHookIndex: (i: number) => void }) {
  const a = project.analysis;
  return (
    <>
      <h4>장르 스타일</h4>
      <p className="hint">{a ? <>AI 추천: <b>{GENRE_LABEL[a.recommendedGenre as Genre] ?? a.recommendedGenre}</b> (실제 대사 단어·컷 속도·소리 크기 근거)</> : '영상 분석 후 AI가 장르를 추천합니다.'}</p>
      <div className="genre-grid">
        <button className={'chipbtn' + (opts.genre === 'auto' ? ' on' : '')} onClick={() => set('genre', 'auto')}>🤖 AI 자동 추천</button>
        {GENRES.map((g) => {
          const sc = a?.genres.find((x) => x.genre === g);
          return <button key={g} className={'chipbtn' + (opts.genre === g ? ' on' : '')} onClick={() => set('genre', g)} title={sc?.hits.join(', ')}>{GENRE_LABEL[g]}{sc && sc.score > 0 ? <small> {sc.score.toFixed(0)}</small> : null}</button>;
        })}
      </div>
      {a && (
        <>
          <h4>첫 장면(후킹) 선택</h4>
          {a.hookCandidates.map((m, i) => <label key={i} className="radio"><input type="radio" checked={hookIndex === i} onChange={() => setHookIndex(i)} /> {i + 1}. “{m.text || '(대사 없음)'}” <small>{m.reasons.join(', ')}</small></label>)}
        </>
      )}
    </>
  );
}

function NarrationTab({ opts, set, say }: { opts: StudioOptions; set: SetFn; say: Say }) {
  const n = opts.narration;
  const [busy, setBusy] = useState(false);
  const [audio, setAudio] = useState<string | null>(null);
  const preview = async () => {
    setBusy(true);
    try { const f = await call<string>('voice:preview', n.style, n.speed, ''); setAudio(window.studio.mediaUrl(f)); } catch (e) { say((e as Error).message, true); }
    setBusy(false);
  };
  return (
    <>
      <Check label="AI 한국어 내레이션 사용" value={n.enabled} onChange={(v) => set('narration', { ...n, enabled: v })} hint="끄면 원본 대사만" />
      <h4>목소리</h4>
      {(Object.keys(NARRATION_LABEL) as NarrationStyle[]).map((s) => <label key={s} className="radio"><input type="radio" checked={n.style === s} onChange={() => set('narration', { ...n, style: s })} /> {NARRATION_LABEL[s]}</label>)}
      <Slider label="말 속도" value={n.speed} min={0.7} max={1.3} step={0.05} onChange={(v) => set('narration', { ...n, speed: v })} fmt={(v) => v.toFixed(2) + '배'} />
      <Slider label="내레이션 볼륨" value={n.volume} min={0} max={2} step={0.1} onChange={(v) => set('narration', { ...n, volume: v })} fmt={(v) => Math.round(v * 100) + '%'} />
      <button className="btn" disabled={busy} onClick={preview}>{busy ? '만드는 중…' : '🔊 미리 듣기'}</button>
      {audio && <audio src={audio} controls autoPlay />}
      <p className="hint">내레이션은 대사 사이 빈 곳에만 넣고, 실제 대사·장면과 맞는 내용만 씁니다. 원본 대사와 겹치면 품질 검사에서 표시합니다.</p>
    </>
  );
}

function SubtitleTab({ opts, set, project }: { opts: StudioOptions; set: SetFn; project: ProjectView }) {
  const s = opts.subtitles;
  const u = (p: Partial<StudioOptions['subtitles']>) => set('subtitles', { ...s, ...p });
  return (
    <>
      <Check label="자막 넣기" value={s.enabled} onChange={(v) => u({ enabled: v })} />
      <Check label="투명 말풍선 자막" value={s.bubble} onChange={(v) => u({ bubble: v })} hint="말하는 인물 얼굴 옆에 붙고, 인물이 움직이면 따라갑니다. 얼굴은 가리지 않습니다" />
      <Check label="화자별 색 구분" value={s.speakerColors} onChange={(v) => u({ speakerColors: v })} hint="목소리로 추정한 인물 A/B/C…" />
      <Check label="강조 단어 색" value={s.emphasis} onChange={(v) => u({ emphasis: v })} />
      <Check label="외국어 대사 한국어 번역" value={s.translate} onChange={(v) => u({ translate: v })} hint="로컬 AI(Ollama) 필요 — 없으면 원문 그대로" />
      <Slider label="글자 크기" value={s.fontScale} min={0.6} max={1.6} step={0.05} onChange={(v) => u({ fontScale: v })} fmt={(v) => Math.round(v * 100) + '%'} />
      <h4>기본 위치 (말풍선을 못 붙일 때)</h4>
      <div className="chips-row">{([['auto', '자동'], ['top', '위'], ['middle', '가운데'], ['bottom', '아래']] as const).map(([k, l]) => <button key={k} className={'chipbtn' + (s.position === k ? ' on' : '')} onClick={() => u({ position: k })}>{l}</button>)}</div>
      <h4>대사 자막 파일 (선택)</h4>
      <p className="hint">작품의 공식 자막(SRT)이 있으면 넣으세요. 음성 인식보다 정확합니다.</p>
      <div className="row">
        <button className="btn small" onClick={async () => { const f = await call<string[]>('dialog:pick', 'srt'); if (f[0]) set('dialogueSrt', f[0]); }}>SRT 고르기</button>
        {opts.dialogueSrt && <><span className="path">{opts.dialogueSrt}</span><button className="btn small" onClick={() => set('dialogueSrt', undefined)}>빼기</button></>}
      </div>
      <p className="hint">출력: subtitles.srt (화자 표시), subtitles.ass (말풍선·색·위치 포함){project.analysis ? ` · 인식된 대사 ${project.analysis.lines}줄` : ''}</p>
    </>
  );
}

function TitleTab({ opts, set, project }: { opts: StudioOptions; set: SetFn; project: ProjectView }) {
  const t = opts.title;
  const u = (p: Partial<StudioOptions['title']>) => set('title', { ...t, ...p });
  const hooks = project.pack?.hookTitles ?? [];
  return (
    <>
      <Check label="영상 위 제목 표시" value={t.enabled} onChange={(v) => u({ enabled: v })} />
      <h4>후킹 제목</h4>
      {hooks.length ? hooks.map((h, i) => <label key={i} className="radio"><input type="radio" checked={t.text === h.text} onChange={() => u({ text: h.text })} /> <b>{h.label}</b> {h.text}</label>)
        : <p className="hint">[✍️ 후킹 제목 5개 생성]을 누르면 스릴러형·궁금증형·반전형·사이다형·감동형 제목 5개를 만듭니다.</p>}
      <label className="block">직접 쓰기 (비우면 추천 제목)<input value={t.text} onChange={(e) => u({ text: e.target.value })} placeholder="예: 형사가 마지막에 본 것" /></label>
      <div className="chips-row"><button className={'chipbtn' + (t.position === 'top' ? ' on' : '')} onClick={() => u({ position: 'top' })}>상단</button><button className={'chipbtn' + (t.position === 'bottom' ? ' on' : '')} onClick={() => u({ position: 'bottom' })}>하단</button></div>
      <Slider label="크기" value={t.size} min={40} max={140} step={2} onChange={(v) => u({ size: v })} fmt={(v) => v + 'px'} />
      <div className="colors">
        <label>글자색 <input type="color" value={t.color} onChange={(e) => u({ color: e.target.value.toUpperCase() })} /></label>
        <label>외곽선 <input type="color" value={t.outline} onChange={(e) => u({ outline: e.target.value.toUpperCase() })} /></label>
        <label>배경색 <input type="color" value={t.bgColor} onChange={(e) => u({ bgColor: e.target.value.toUpperCase() })} /></label>
      </div>
      <Slider label="외곽선 두께" value={t.outlineWidth} min={0} max={12} step={1} onChange={(v) => u({ outlineWidth: v })} />
      <Slider label="배경 불투명도" value={t.bgOpacity} min={0} max={1} step={0.05} onChange={(v) => u({ bgOpacity: v })} fmt={(v) => Math.round(v * 100) + '%'} />
      <p className="hint">왼쪽 미리보기 화면에 바로 반영됩니다. 제목을 두 번 누르면 그 자리에서 고칠 수 있습니다.</p>
    </>
  );
}

function MusicTab({ opts, set }: { opts: StudioOptions; set: SetFn }) {
  const m = opts.music;
  const u = (p: Partial<StudioOptions['music']>) => set('music', { ...m, ...p });
  return (
    <>
      <h4>배경음악</h4>
      {([['auto', '분위기에 맞는 배경음 자동 (프로그램이 직접 합성 — 저작권 없음)'], ['file', '내 음원 파일 사용 (사용 허가 확인 필요)'], ['none', '배경음악 없음'], ['original_only', '원본 소리만 사용 (효과음·내레이션도 끔)']] as const)
        .map(([k, l]) => <label key={k} className="radio"><input type="radio" checked={m.mode === k} onChange={() => u({ mode: k })} /> {l}</label>)}
      {m.mode === 'file' && (
        <div className="sub">
          <div className="row"><button className="btn small" onClick={async () => { const f = await call<string[]>('dialog:pick', 'audio'); if (f[0]) u({ file: f[0] }); }}>음원 고르기</button><span className="path">{m.file ?? '없음'}</span></div>
          <label className="block">사용 허가 정보 (필수)<input value={m.license ?? ''} onChange={(e) => u({ license: e.target.value })} placeholder="예: YouTube 오디오 보관함 / CC BY 4.0 / 직접 작곡" /></label>
          {!m.license && <p className="warn">허가 정보를 적지 않으면 이 음원은 쓰지 않습니다.</p>}
        </div>
      )}
      <Slider label="배경음 볼륨" value={m.volume} min={0} max={2} step={0.1} onChange={(v) => u({ volume: v })} fmt={(v) => Math.round(v * 100) + '%'} />
      <Check label="장면 전환 효과음 (직접 합성)" value={m.sfx} onChange={(v) => u({ sfx: v })} />
      <p className="hint">대사·내레이션이 나올 때 배경음을 자동으로 줄이고(더킹), 전체 소리 크기를 유튜브 기준(-14 LUFS)으로 맞춥니다.</p>
    </>
  );
}

function RightsTab({ opts, set }: { opts: StudioOptions; set: SetFn }) {
  return (
    <>
      <h4>영상 사용 권리</h4>
      {([['own', '내가 직접 만든 영상 / 저작권 보유'], ['licensed', '사용 허가를 받은 영상'], ['official_clip', '공식 배포 클립 (배포처 정책 확인)'], ['unknown', '확인 안 됨']] as const)
        .map(([k, l]) => <label key={k} className="radio"><input type="radio" checked={opts.rights === k} onChange={() => set('rights', k)} /> {l}</label>)}
      {opts.rights === 'unknown' && <p className="warn">권리가 확인되지 않은 영상은 업로드 전에 반드시 확인하세요. 결과 파일 sources.json에 "확인 안 됨"으로 기록됩니다.</p>}
      <label className="block">출처·크레딧<input value={opts.credit} onChange={(e) => set('credit', e.target.value)} placeholder="예: 영상 제공 OOO 방송" /></label>
      <label className="block">원본 주소<input value={opts.sourceUrl ?? ''} onChange={(e) => set('sourceUrl', e.target.value)} placeholder="https://" /></label>
      <label className="block">작품명 (모르면 비워 두세요 → "확인 불가")<input value={opts.workTitle} onChange={(e) => set('workTitle', e.target.value)} /></label>
      <label className="block">회차<input value={opts.episode} onChange={(e) => set('episode', e.target.value)} placeholder="예: 3화" /></label>
      <h4>로컬 AI (Ollama · 무료)</h4>
      <Check label="AI로 해설·제목·번역 다듬기" value={opts.ai.enabled} onChange={(v) => set('ai', { ...opts.ai, enabled: v })} />
      <label className="block">주소<input value={opts.ai.url} onChange={(e) => set('ai', { ...opts.ai, url: e.target.value })} /></label>
      <label className="block">글 모델<input value={opts.ai.model} onChange={(e) => set('ai', { ...opts.ai, model: e.target.value })} /></label>
      <label className="block">표정 분석 비전 모델 (예: llava)<input value={opts.ai.visionModel} onChange={(e) => set('ai', { ...opts.ai, visionModel: e.target.value })} /></label>
      <Check label="완성 영상 대사 재인식 검사" value={opts.syncCheck} onChange={(v) => set('syncCheck', v)} hint="자막 싱크를 한 번 더 확인 (시간이 더 걸림)" />
    </>
  );
}

function UploadTab({ project, onSave, say }: { project: ProjectView; onSave: (p: UploadPack) => void; say: Say }) {
  const [p, setP] = useState<UploadPack | null>(project.pack);
  const [ratio, setRatio] = useState<Ratio>('9x16');
  const [privacy, setPrivacy] = useState<'private' | 'unlisted' | 'public'>('private');
  const [busy, setBusy] = useState(false);
  useEffect(() => setP(project.pack), [project.pack]);
  if (!p) return <p className="hint">[✍️ 후킹 제목 5개 생성] 또는 제작을 하면 유튜브 제목·설명·해시태그·태그·고정 댓글·썸네일 문구가 만들어집니다.</p>;
  const lines = (k: 'shortsTitles' | 'longTitles' | 'hashtags' | 'searchTags' | 'pinnedComments' | 'thumbnailTexts', label: string, n: number) => (
    <label className="block">{label} ({p[k].length}/{n})<textarea rows={Math.min(8, Math.max(3, p[k].length))} value={p[k].join('\n')} onChange={(e) => setP({ ...p, [k]: e.target.value.split('\n') })} /></label>
  );
  const upload = async () => {
    if (privacy === 'public' && !confirm('공개로 바로 올릴까요? (기본은 비공개입니다)')) return;
    setBusy(true);
    try {
      const r = await call<{ url: string; privacy: string }>('youtube:upload', project.id, ratio, { title: ratio === '16x9' ? p.longTitles[0] ?? p.bestTitle : p.bestTitle, description: p.description, tags: p.searchTags, privacy });
      say(`업로드 완료 (${r.privacy}): ${r.url}`);
    } catch (e) { say((e as Error).message, true); }
    setBusy(false);
  };
  return (
    <>
      <label className="block">추천 제목 1개<input value={p.bestTitle} onChange={(e) => setP({ ...p, bestTitle: e.target.value })} /></label>
      {lines('shortsTitles', '쇼츠 제목', 5)}
      {lines('longTitles', '일반 영상 제목', 5)}
      <label className="block">영상 설명<textarea rows={6} value={p.description} onChange={(e) => setP({ ...p, description: e.target.value })} /></label>
      {lines('hashtags', '해시태그', 15)}
      {lines('searchTags', '검색 태그', 20)}
      {lines('pinnedComments', '고정 댓글', 3)}
      {lines('thumbnailTexts', '썸네일 문구', 3)}
      <p className="hint">작품명: {p.workTitle || '확인 불가'} · 회차: {p.episode || '확인 불가'}</p>
      <button className="btn" onClick={() => onSave({ ...p, hashtags: p.hashtags.filter(Boolean), searchTags: p.searchTags.filter(Boolean) })}>💾 문안 저장</button>
      <h4>유튜브 업로드 (선택 · 무료 API)</h4>
      <div className="row">
        <select value={ratio} onChange={(e) => setRatio(e.target.value as Ratio)}>{(project.outputs?.videos ?? []).map((v) => <option key={v.ratio} value={v.ratio}>{RATIO_SIZE[v.ratio as Ratio]?.label}</option>)}</select>
        <select value={privacy} onChange={(e) => setPrivacy(e.target.value as typeof privacy)}><option value="private">비공개 (기본)</option><option value="unlisted">일부 공개</option><option value="public">공개</option></select>
        <button className="btn" disabled={busy || !project.outputs} onClick={upload}>{busy ? '올리는 중…' : '⬆ 유튜브에 올리기'}</button>
      </div>
      <p className="hint">설정 화면에서 Google OAuth 클라이언트를 넣고 [유튜브 로그인]을 한 번 해야 합니다. 업로드는 사용자가 버튼을 누를 때만 합니다.</p>
    </>
  );
}
