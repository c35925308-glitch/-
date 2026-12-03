import { useEffect, useRef, useState } from 'react';
import { RATIO_SIZE, type Ratio, type StudioOptions } from '../engine/options';
import { call, clock, type ProjectView } from './api';

const MOMENT_LABEL: Record<string, string> = { tension: '긴장', action: '액션', touching: '감동', cider: '사이다', twist: '반전', dialogue: '대사', hook: '후킹' };

/** 원본/완성 영상 미리보기 + 제목 실시간 미리보기(화면 위에 겹쳐 보여주고 바로 수정) */
export function Preview({ project, opts, mode, setMode, hookIndex, onEditTitle }: {
  project: ProjectView; opts: StudioOptions; mode: 'source' | Ratio; setMode: (m: 'source' | Ratio) => void; hookIndex: number; onEditTitle: (t: string) => void;
}) {
  const out = project.outputs;
  const video = useRef<HTMLVideoElement>(null);
  const ratio: Ratio = mode === 'source' ? (opts.ratios[0] ?? '9x16') : mode;
  const size = RATIO_SIZE[ratio];
  const src = mode === 'source' ? project.source_path : out?.videos.find((v) => v.ratio === mode)?.file ?? '';
  const autoTitle = project.pack?.hookTitles?.[project.pack.recommendedHook ?? 0]?.text ?? project.pack?.bestTitle ?? '';
  const titleText = opts.title.text || autoTitle || '(제목 자동 생성 — [후킹 제목 5개 생성]을 누르세요)';
  const [editing, setEditing] = useState(false);
  const hook = project.analysis?.hookCandidates[hookIndex];

  useEffect(() => { if (video.current && mode === 'source' && hook) video.current.currentTime = hook.start; }, [hook, mode]);

  const t = opts.title;
  const scale = 0.32; // 화면 미리보기 축소 비율 (1080 폭 기준 글자 크기 → 화면 px)
  const box = mode === 'source' ? { w: ratio === '16x9' ? 560 : ratio === '1x1' ? 380 : 300 } : { w: ratio === '16x9' ? 560 : ratio === '1x1' ? 380 : 300 };
  const h = Math.round((box.w * size.h) / size.w);
  const fs = Math.round(t.size * (box.w / 1080) * (ratio === '16x9' ? 0.75 : 1) / scale * scale);
  const bg = t.bgOpacity > 0 ? `${t.bgColor}${Math.round(t.bgOpacity * 255).toString(16).padStart(2, '0')}` : 'transparent';

  return (
    <div className="preview">
      <div className="pv-tabs">
        <button className={mode === 'source' ? 'on' : ''} onClick={() => setMode('source')}>원본 영상</button>
        {out?.videos.map((v) => <button key={v.ratio} className={mode === v.ratio ? 'on' : ''} onClick={() => setMode(v.ratio as Ratio)}>완성 {RATIO_SIZE[v.ratio as Ratio]?.label ?? v.ratio}</button>)}
        {!out && <span className="hint">제작이 끝나면 완성 영상을 여기서 바로 재생합니다.</span>}
      </div>
      <div className="pv-stage">
        <div className="frame" style={{ width: box.w, height: h }}>
          {src && <video ref={video} key={src} src={window.studio.mediaUrl(src)} controls style={mode === 'source' ? { objectFit: 'contain' } : {}} />}
          {mode === 'source' && t.enabled && (
            <div className={'title-ov ' + t.position} style={{ fontSize: fs, color: t.color, background: bg, WebkitTextStroke: `${Math.max(0, t.outlineWidth * 0.25)}px ${t.outline}` }}
              onDoubleClick={() => setEditing(true)} title="두 번 눌러 제목 수정">
              {editing
                ? <input autoFocus defaultValue={opts.title.text || autoTitle} onBlur={(e) => { onEditTitle(e.target.value); setEditing(false); }} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
                : titleText}
            </div>
          )}
        </div>
        <div className="pv-info">
          {mode === 'source'
            ? <>
                <p><b>제목 실시간 미리보기</b> — 영상 위 제목을 두 번 누르면 바로 고칠 수 있습니다. 위치·크기·색은 오른쪽 [제목] 탭에서 바꿉니다.</p>
                <p className="hint">원본 화면 위에 {size.label} 기준 크기로 겹쳐 보여줍니다. 실제 완성 영상에는 같은 설정이 그대로 들어갑니다.</p>
                {hook && <p>선택된 후킹 장면: <b>{clock(hook.start)}~{clock(hook.end)}</b> “{hook.text || '(대사 없음)'}”</p>}
              </>
            : <>
                <p><b>{size.label}</b> {size.w}×{size.h}</p>
                {out?.videos.find((v) => v.ratio === mode)?.qa.map((q) => <div key={q.name} className={q.ok === false ? 'qbad' : q.ok ? 'qok' : 'qmid'}>{q.ok === false ? '✗' : q.ok ? '✓' : '?'} {q.name}: {q.detail}</div>)}
              </>}
        </div>
      </div>
    </div>
  );
}

/** 감정 곡선 + 하이라이트 + 지루한 구간 + 후킹 후보 타임라인 */
export function Timeline({ project, hookIndex, setHookIndex }: { project: ProjectView; hookIndex: number; setHookIndex: (i: number) => void }) {
  const a = project.analysis;
  const [frame, setFrame] = useState<{ t: number; img: string } | null>(null);
  if (!a) return <div className="timeline empty-tl">아직 분석 전입니다. <b>🧠 영상 분석</b>을 누르면 실제 대사·장면·얼굴·감정 곡선을 분석해 여기에 보여줍니다.</div>;
  const W = 1000, H = 120, D = Math.max(1, a.duration);
  const x = (t: number) => (t / D) * W;
  const line = (k: number) => a.curve.map((c, i) => `${i ? 'L' : 'M'}${x(c[0]).toFixed(1)},${(H - c[k] * (H - 10) - 4).toFixed(1)}`).join('');
  const peek = async (t: number) => { try { setFrame({ t, img: await call<string>('project:frame', project.id, t) }); } catch { /* 무시 */ } };
  const colors = ['#ff5b6e', '#ffb547', '#5bc8ff', '#7cff8a', '#c58bff'];
  const names = ['긴장', '액션', '감동', '사이다', '반전'];
  return (
    <div className="timeline">
      <div className="tl-head">
        <b>타임라인 · 감정 곡선</b>
        {names.map((n, i) => <span key={n} className="legend"><i style={{ background: colors[i] }} />{n}</span>)}
        <span className="legend"><i style={{ background: '#444' }} />지루한 구간</span>
        <span className="legend"><i style={{ background: '#2f7bff' }} />하이라이트</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H + 26}`} className="tl-svg" onClick={(e) => { const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); void peek(((e.clientX - r.left) / r.width) * D); }}>
        {a.boring.map(([s, e], i) => <rect key={'b' + i} x={x(s)} y={0} width={Math.max(1, x(e) - x(s))} height={H} fill="#ffffff14" />)}
        {a.highlights.map((m, i) => <rect key={'h' + i} x={x(m.start)} y={H - 3} width={Math.max(2, x(m.end) - x(m.start))} height={6} fill="#2f7bff" />)}
        {[1, 2, 3, 4, 5].map((k) => <path key={k} d={line(k)} fill="none" stroke={colors[k - 1]} strokeWidth={1.6} opacity={0.9} />)}
        {a.hookCandidates.map((m, i) => (
          <g key={'k' + i} onClick={(e) => { e.stopPropagation(); setHookIndex(i); void peek(m.start); }} style={{ cursor: 'pointer' }}>
            <rect x={x(m.start)} y={H + 6} width={Math.max(14, x(m.end) - x(m.start))} height={18} rx={4} fill={i === hookIndex ? '#2f7bff' : '#1b2a4a'} stroke="#5b8cff" />
            <text x={x(m.start) + 4} y={H + 19} fontSize={12} fill="#fff">{i + 1}</text>
          </g>
        ))}
        {frame && <line x1={x(frame.t)} x2={x(frame.t)} y1={0} y2={H} stroke="#fff" strokeDasharray="3 3" />}
      </svg>
      <div className="tl-axis"><span>00:00</span><span>{clock(D / 2)}</span><span>{clock(D)}</span></div>
      <div className="tl-body">
        <div className="hooks">
          <b>후킹 장면 후보 5개</b> <small>(첫 1~3초에 쓸 장면 — 눌러서 선택)</small>
          {a.hookCandidates.map((m, i) => (
            <div key={i} className={'hook' + (i === hookIndex ? ' sel' : '')} onClick={() => { setHookIndex(i); void peek(m.start); }}>
              <span className="n">{i + 1}</span> {clock(m.start)}~{clock(m.end)} <b>{MOMENT_LABEL[m.kind] ?? m.kind}</b> “{m.text || '(대사 없음)'}” <small>{m.reasons.join(', ')}</small>
            </div>
          ))}
          {!a.hookCandidates.length && <p className="hint">후킹 후보를 찾지 못했습니다.</p>}
        </div>
        {frame && <div className="peek"><img src={frame.img} alt="" /><small>{clock(frame.t)} 장면</small></div>}
      </div>
      <details className="analysis">
        <summary>분석 결과 자세히 (실제 측정값)</summary>
        <ul>
          <li>원본: {a.width}×{a.height}, {a.fps.toFixed(2)}fps, {a.duration.toFixed(1)}초, 장면 전환 {a.scenes}곳</li>
          <li>대사: {a.lines}줄 ({a.dialogueSource}), 언어 {a.language}</li>
          <li>등장인물: {a.speakerDetail}</li>
          <li>얼굴: {a.faces}</li>
          <li>표정: {a.expressionDetail}</li>
          <li>장르 추천: {a.genres.slice(0, 5).map((g) => `${g.genre} ${g.score.toFixed(1)}${g.hits.length ? ` (${g.hits.slice(0, 4).join(',')})` : ''}`).join(' / ')}</li>
          {a.notes.map((n, i) => <li key={i}>{n}</li>)}
        </ul>
        <div className="script">
          {a.segments.map((s, i) => <div key={i} onClick={() => void peek(s.start)}><span className="tm">{clock(s.start)}</span>{s.speaker !== null && <span className={'spk sp' + (s.speaker % 6)}>인물 {String.fromCharCode(65 + s.speaker)}</span>} {s.text}</div>)}
        </div>
      </details>
    </div>
  );
}
