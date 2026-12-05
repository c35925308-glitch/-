'use client';
// 편집 화면: 미리보기(실제 렌더와 같은 배치 계산) · 클립 자르기/순서/속도 · 대사·번역·말풍선 수정 · 제목 · 소리 · 실행 취소/다시 실행 · 자동 저장
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Fragment, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, fmtTime } from '@/lib/client/api';
import { bubblePath, layoutBubbles, titleMetrics, type BubbleEvent, type SourceGeo } from '@/lib/engine/bubbles';
import { clipOutLen, clipStarts, clipTransform, setFontMetrics, timelineLength, type FontMetrics } from '@/lib/engine/geom';
import { FORMAT_SIZE, MODE_LABELS, NARRATION_LABELS, type BubblePosition, type Clip, type Line, type Metadata, type OutputFormat, type ProjectOptions, type TailDir, type Timeline, type Transition } from '@/lib/engine/types';

interface Src extends SourceGeo { id: string; name: string; duration: number; hasAudio: boolean; notes: string[]; mode: { mode: string } | null; language: string | null }
interface EditorData { project: { id: string; name: string; status: string; options: ProjectOptions; timeline: Timeline | null; metadata: Metadata | null }; sources: Src[]; metrics: FontMetrics; reasons: Record<string, string> }

const uid = () => Math.random().toString(36).slice(2, 10);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const r2 = (v: number) => Math.round(v * 100) / 100;
/** ASS 도형 명령 → SVG path */
const assToSvg = (p: string) => p.replace(/\bm\b/g, 'M').replace(/\bl\b/g, 'L').replace(/\bb\b/g, 'C') + ' Z';
const TRANS: Record<Transition, string> = { cut: '바로 전환', fade: '부드럽게(페이드)', slide: '밀기', zoom: '확대 전환' };
const POS: Record<BubblePosition, string> = { auto: '자동', above: '머리 위', left: '왼쪽', right: '오른쪽', below: '아래' };
const TAILS: Record<TailDir | 'auto', string> = { auto: '자동(화자 쪽)', up: '위', down: '아래', left: '왼쪽', right: '오른쪽', none: '꼬리 없음' };
const DISP: Record<Line['display'], string> = { bubble: '💬 말풍선', subtitle: '📝 일반 자막', hidden: '🚫 숨기기' };

/** 결과 영상 시각 t → 클립 번호와 원본 시각 */
function locate(clips: Clip[], starts: number[], t: number) {
  let ci = 0;
  for (let i = 0; i < clips.length; i++) if (starts[i] <= t + 1e-6) ci = i;
  const c = clips[ci];
  return { ci, srcT: c ? clamp(c.in + (t - starts[ci]) * c.speed, c.in, c.out) : 0 };
}

function interp(e: BubbleEvent, t: number) {
  const k = e.keyframes;
  let i = 0;
  while (i + 1 < k.length && k[i + 1].t <= t) i++;
  const a = k[i]; const b = k[i + 1];
  if (!b) return { x: a.x, y: a.y, tail: a.tail };
  const f = clamp((t - a.t) / Math.max(0.001, b.t - a.t), 0, 1);
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, tail: a.tail };
}

export default function Editor({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [data, setData] = useState<EditorData | null>(null);
  const [err, setErr] = useState('');
  const [tl, setTl] = useState<Timeline | null>(null);
  const [fmt, setFmt] = useState<OutputFormat>('9x16');
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selClip, setSelClip] = useState(0);
  const [selLine, setSelLine] = useState<string | null>(null);
  const [tab, setTab] = useState<'clip' | 'lines' | 'style' | 'title' | 'audio'>('lines');
  const [allLines, setAllLines] = useState(false);
  const [save, setSave] = useState<'saved' | 'dirty' | 'saving' | 'error'>('saved');
  const [toast, setToast] = useState('');
  const [audioBusy, setAudioBusy] = useState(false);
  const [voice, setVoice] = useState<Timeline['narration']['voice']>('none');
  const [bgm, setBgm] = useState<string>('auto');
  const [sfxOn, setSfxOn] = useState(true);
  const [dragClip, setDragClip] = useState<number | null>(null);
  const [stageW, setStageW] = useState(360);
  // 미리보기 글꼴 보정: 브라우저 한글 글꼴 폭을 렌더 글꼴(libass 측정값)에 맞춤
  const [fontFix, setFontFix] = useState(1);

  const past = useRef<string[]>([]); const future = useRef<string[]>([]);
  const lastKey = useRef<{ key: string; at: number } | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const bgRef = useRef<HTMLCanvasElement>(null);
  const stageBox = useRef<HTMLDivElement>(null);
  const tRef = useRef(0); const playRef = useRef(false);
  const tlRef = useRef<Timeline | null>(null);
  const loaded = useRef(false);
  const drag = useRef<{ lineId: string; x: number; y: number; dx: number; dy: number; snap: string } | null>(null);
  tRef.current = t; playRef.current = playing; tlRef.current = tl;

  const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 3500); };

  useEffect(() => {
    api<EditorData>(`projects/${id}/editor`).then((d) => {
      setFontMetrics(d.metrics);
      try {
        const cx = document.createElement('canvas').getContext('2d');
        if (cx) { cx.font = `700 100px ${getComputedStyle(document.body).fontFamily}`; const w = cx.measureText('가나다라마바사아자차').width; if (w > 0) setFontFix(clamp((d.metrics.hangul * 1000) / w, 0.6, 1.3)); }
      } catch { /* 보정 없이 */ }
      setData(d); setTl(d.project.timeline);
      setVoice(d.project.options.narration); setBgm(String(d.project.options.bgm ?? 'auto')); setSfxOn(d.project.options.sfx);
      if (d.project.options.outputs.includes('youtube_16x9.mp4') && !d.project.options.outputs.includes('shorts_9x16.mp4')) setFmt('16x9');
      setTimeout(() => { loaded.current = true; }, 0);
    }).catch((e) => setErr(e.message));
  }, [id]);

  // 화면 크기에 맞춰 미리보기 크기 결정
  useEffect(() => {
    const f = () => { const w = stageBox.current?.clientWidth ?? 360; const { w: W, h: H } = FORMAT_SIZE[fmt]; const maxH = Math.max(320, window.innerHeight * 0.62); setStageW(Math.floor(Math.min(w, (maxH * W) / H))); };
    f(); window.addEventListener('resize', f); return () => window.removeEventListener('resize', f);
  }, [fmt, data]);

  // ----- 변경 · 실행 취소 -----
  const change = useCallback((fn: (d: Timeline) => void, key?: string) => {
    const cur = tlRef.current; if (!cur) return;
    const now = Date.now();
    const coalesce = key && lastKey.current && lastKey.current.key === key && now - lastKey.current.at < 1200;
    if (!coalesce) { past.current.push(JSON.stringify(cur)); if (past.current.length > 200) past.current.shift(); future.current = []; }
    lastKey.current = key ? { key, at: now } : null;
    const next = structuredClone(cur); fn(next); setTl(next);
  }, []);
  const undo = useCallback(() => { const p = past.current.pop(); if (!p || !tlRef.current) return; future.current.push(JSON.stringify(tlRef.current)); lastKey.current = null; setTl(JSON.parse(p)); }, []);
  const redo = useCallback(() => { const f = future.current.pop(); if (!f || !tlRef.current) return; past.current.push(JSON.stringify(tlRef.current)); lastKey.current = null; setTl(JSON.parse(f)); }, []);

  // ----- 자동 저장 (1.5초) -----
  const saveNow = useCallback(async (note = '편집기 자동 저장') => {
    if (!tlRef.current) return;
    setSave('saving');
    try { await api(`projects/${id}`, { method: 'PATCH', body: { timeline: tlRef.current, note } }); setSave('saved'); }
    catch { setSave('error'); }
  }, [id]);
  useEffect(() => {
    if (!tl || !loaded.current) return;
    setSave('dirty');
    const h = setTimeout(() => { void saveNow(); }, 1500);
    return () => clearTimeout(h);
  }, [tl, saveNow]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (save === 'dirty' || save === 'saving') { e.preventDefault(); } };
    window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn);
  }, [save]);

  const srcMap = useMemo(() => Object.fromEntries((data?.sources ?? []).map((s) => [s.id, s])), [data]);
  const geo = useMemo(() => Object.fromEntries((data?.sources ?? []).map((s) => [s.id, { width: s.width, height: s.height, tracks: s.tracks }])) as Record<string, SourceGeo>, [data]);
  const starts = useMemo(() => (tl ? clipStarts(tl.clips) : []), [tl]);
  const total = useMemo(() => (tl ? timelineLength(tl.clips) : 0), [tl]);
  const events = useMemo(() => (tl ? layoutBubbles({ clips: tl.clips, lines: tl.lines, geo, style: tl.bubble, fmt, title: tl.title }) : []), [tl, geo, fmt]);

  // ----- 재생 -----
  const syncVideo = useCallback((time: number, forceSeek: boolean) => {
    const v = videoRef.current; const cur = tlRef.current; if (!v || !cur || !cur.clips.length) return;
    const st = clipStarts(cur.clips);
    const { ci, srcT } = locate(cur.clips, st, time);
    const c = cur.clips[ci];
    if (v.dataset.src !== c.sourceId) { v.dataset.src = c.sourceId; v.src = `/api/media/source/${c.sourceId}`; v.currentTime = srcT; forceSeek = false; if (playRef.current) v.play().catch(() => {}); }
    v.playbackRate = c.speed;
    v.muted = c.muted;
    v.volume = clamp(cur.mix.original, 0, 1);
    if (forceSeek || (!v.seeking && Math.abs(v.currentTime - srcT) > 0.3)) v.currentTime = srcT;
  }, []);

  useEffect(() => { if (!playing) syncVideo(t, true); }, [t, playing, syncVideo, tl, selClip]);

  useEffect(() => {
    if (!playing) { videoRef.current?.pause(); return; }
    let raf = 0; let last = performance.now();
    const v = videoRef.current; v?.play().catch(() => {});
    const step = (now: number) => {
      const dt = (now - last) / 1000; last = now;
      const cur = tlRef.current; if (!cur) return;
      const len = timelineLength(cur.clips);
      // 영상이 버퍼링 중이면 시간을 멈춤
      const nt = v && (v.seeking || v.readyState < 3) ? tRef.current : tRef.current + dt;
      if (nt >= len) { setPlaying(false); setT(0); return; }
      tRef.current = nt; setT(nt); syncVideo(nt, false);
      // 흐림 배경 그리기
      const cv = bgRef.current; if (cv && v && v.readyState >= 2) cv.getContext('2d')?.drawImage(v, 0, 0, cv.width, cv.height);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, syncVideo]);

  // 멈춰 있을 때도 흐림 배경 갱신
  const drawBg = () => { const cv = bgRef.current; const v = videoRef.current; if (cv && v && v.readyState >= 2) cv.getContext('2d')?.drawImage(v, 0, 0, cv.width, cv.height); };

  // 단축키
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') { e.preventDefault(); setPlaying((p) => !p); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [undo, redo]);

  if (err) return <div className="card err">{err} <Link href="/">← 처음으로</Link></div>;
  if (!data) return <div className="card">편집 화면을 준비하는 중… (글꼴 크기 측정 포함)</div>;
  if (!tl) return <div className="card">아직 자동 제작이 끝나지 않았습니다. <Link href={`/project/${id}`}>진행 상황 보기</Link></div>;

  // ----- 미리보기 배치 -----
  const { w: W, h: H } = FORMAT_SIZE[fmt];
  const sc = stageW / W;
  const loc = locate(tl.clips, starts, t);
  const curClip = tl.clips[loc.ci];
  const curSrc = curClip ? srcMap[curClip.sourceId] : null;
  const xf = curClip && curSrc ? clipTransform(curClip, curSrc.width, curSrc.height, fmt) : null;
  const visible = events.filter((e) => e.start <= t && t < e.end);
  const tm = tl.title.enabled && tl.title.text.trim() && t >= tl.title.start && (tl.title.duration <= 0 || t < tl.title.start + tl.title.duration) ? titleMetrics(tl.title, W, H) : null;
  const clip = tl.clips[Math.min(selClip, tl.clips.length - 1)];
  const clipSrc = clip ? srcMap[clip.sourceId] : null;
  const seek = (time: number) => { setT(clamp(time, 0, Math.max(0, total - 0.01))); };
  const seekClip = (i: number) => { setSelClip(i); seek(starts[i] + 0.01); };

  const lineList = tl.lines.filter((l) => allLines || (clip && l.sourceId === clip.sourceId && l.end > clip.in && l.start < clip.out)).sort((a, b) => (a.sourceId === b.sourceId ? a.start - b.start : a.sourceId < b.sourceId ? -1 : 1));
  const updLine = (lid: string, patch: Partial<Line>, key?: string) => change((d) => { const l = d.lines.find((x) => x.id === lid); if (l) Object.assign(l, patch, { edited: true }); }, key);
  const updClip = (i: number, patch: Partial<Clip>, key?: string) => change((d) => { Object.assign(d.clips[i], patch); }, key);
  const moveClip = (from: number, to: number) => { if (to < 0 || to >= tl.clips.length || from === to) return; change((d) => { const [c] = d.clips.splice(from, 1); d.clips.splice(to, 0, c); d.clips.forEach((x, i) => { if (i === 0 && x.transition !== 'cut') x.transition = 'cut'; }); }); setSelClip(to); };
  const splitAt = () => {
    const { ci, srcT } = locate(tl.clips, starts, t); const c = tl.clips[ci];
    if (srcT - c.in < 0.4 || c.out - srcT < 0.4) { say('자르는 위치가 클립 끝에 너무 가깝습니다.'); return; }
    change((d) => { const a = d.clips[ci]; const b: Clip = { ...a, id: uid(), in: r2(srcT), role: a.role === 'hook' ? 'main' : a.role, transition: 'cut', reason: `${a.reason} (나눔)` }; a.out = r2(srcT); d.clips.splice(ci + 1, 0, b); });
    setSelClip(ci + 1);
  };
  const delClip = (i: number) => { if (tl.clips.length <= 1) { say('클립이 하나뿐이라 지울 수 없습니다.'); return; } change((d) => { d.clips.splice(i, 1); if (d.clips[0]) d.clips[0].transition = 'cut'; }); setSelClip(Math.max(0, i - 1)); };
  const labelFor = (sourceId: string, track: number) => tl.lines.find((l) => l.sourceId === sourceId && l.speakerTrack === track && l.speakerLabel && l.speakerLabel !== '화자 불확실')?.speakerLabel
    ?? `인물 ${new Set(tl.lines.filter((l) => l.sourceId === sourceId && l.speakerTrack !== null).map((l) => l.speakerTrack)).size + 1}`;

  // 말풍선 끌어서 옮기기
  const onBubDown = (e: React.PointerEvent, lid: string) => {
    const l = tl.lines.find((x) => x.id === lid); if (!l) return;
    e.preventDefault(); (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    setSelLine(lid); setTab('lines'); setPlaying(false);
    drag.current = { lineId: lid, x: e.clientX, y: e.clientY, dx: l.dx, dy: l.dy, snap: JSON.stringify(tl) };
  };
  const onBubMove = (e: React.PointerEvent) => {
    const g = drag.current; if (!g) return;
    const dx = r2(clamp(g.dx + (e.clientX - g.x) / sc / W, -0.6, 0.6)); const dy = r2(clamp(g.dy + (e.clientY - g.y) / sc / H, -0.6, 0.6));
    setTl((cur) => cur && { ...cur, lines: cur.lines.map((l) => (l.id === g.lineId ? { ...l, dx, dy, edited: true } : l)) });
  };
  const onBubUp = () => { const g = drag.current; if (!g) return; drag.current = null; past.current.push(g.snap); future.current = []; lastKey.current = null; };

  async function remakeAudio() {
    setAudioBusy(true);
    try {
      await saveNow('소리 다시 만들기 전 저장');
      const r = await api<{ timeline: Timeline; logs: string[] }>(`projects/${id}/audio`, { body: { voice, bgm, sfx: sfxOn, timeline: tlRef.current } });
      past.current.push(JSON.stringify(tlRef.current)); future.current = [];
      setTl(r.timeline); say(r.logs.join(' ') || '소리를 다시 만들었습니다.');
    } catch (e) { say((e as Error).message); }
    setAudioBusy(false);
  }
  async function render() {
    await saveNow('렌더링 전 저장');
    try { await api(`projects/${id}/run`, { body: { kind: 'render' } }); router.push(`/project/${id}`); } catch (e) { say((e as Error).message); }
  }

  const B = tl.bubble; const T = tl.title;
  const setB = (patch: Partial<typeof B>, key?: string) => change((d) => { Object.assign(d.bubble, patch); }, key);
  const setTitle = (patch: Partial<typeof T>, key?: string) => change((d) => { Object.assign(d.title, patch); }, key);
  const stroke = (w: number, c: string) => ({ WebkitTextStroke: `${Math.max(0.5, w * 2 * sc)}px ${c}`, paintOrder: 'stroke fill' as const });

  return (
    <>
      <div className="row" style={{ marginBottom: 10 }}>
        <Link className="btn sm" href={`/project/${id}`}>← 결과</Link>
        <b className="grow" style={{ fontSize: 18 }}>✂️ {data.project.name}</b>
        <span className={`pill ${save === 'saved' ? 'ok' : save === 'error' ? 'bad' : 'warn'}`}>{save === 'saved' ? '✔ 자동 저장됨' : save === 'saving' ? '저장 중…' : save === 'error' ? '저장 실패' : '수정됨'}</span>
        <button className="btn sm" onClick={undo} disabled={!past.current.length} title="Ctrl+Z">↶ 실행 취소</button>
        <button className="btn sm" onClick={redo} disabled={!future.current.length} title="Ctrl+Shift+Z">↷ 다시 실행</button>
        <button className="btn primary" onClick={render}>🎞 이대로 영상 만들기</button>
      </div>
      <div className="ed">
        <div>
          <div className="tabs">{(Object.keys(FORMAT_SIZE) as OutputFormat[]).map((f) => <button key={f} className={fmt === f ? 'on' : ''} onClick={() => setFmt(f)}>{f.replace('x', ':')}</button>)}</div>
          <div ref={stageBox} style={{ width: '100%' }}>
            <div className="stage" style={{ width: stageW, height: H * sc }} onPointerMove={onBubMove} onPointerUp={onBubUp} onPointerCancel={onBubUp}>
              {xf && xf.mode !== 'crop' && <canvas ref={bgRef} width={36} height={64} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', filter: 'blur(14px) brightness(.8)', transform: 'scale(1.15)' }} />}
              {xf && curSrc && <video ref={videoRef} playsInline preload="auto" onLoadedData={drawBg} onSeeked={drawBg}
                style={{ left: (-xf.x0 * xf.k + xf.ox) * sc, top: (-xf.y0 * xf.k + xf.oy) * sc, width: curSrc.width * xf.k * sc, height: curSrc.height * xf.k * sc,
                  clipPath: xf.mode === 'crop' ? undefined : `inset(${(xf.y0 * xf.k) * sc}px ${(curSrc.width - xf.x0 - xf.cw) * xf.k * sc}px ${(curSrc.height - xf.y0 - xf.ch) * xf.k * sc}px ${xf.x0 * xf.k * sc}px)` }} />}
              {tm && <div className="ttl" style={{ top: tl.title.position === 'bottom' ? undefined : tm.y * sc, bottom: tl.title.position === 'bottom' ? H * 0.03 * sc : undefined, fontSize: tm.fs * sc * fontFix, color: T.color, lineHeight: 1.18, ...stroke(6, '#000') }}>{tm.lines.join('\n')}</div>}
              {visible.map((e) => {
                const p = interp(e, t);
                const fade = Math.min(1, (t - e.start) / (B.fadeMs / 1000 || 0.01), (e.end - t) / (B.fadeMs / 1000 || 0.01));
                if (e.kind === 'subtitle') return (
                  <div key={e.lineId} className={`bub ${selLine === e.lineId ? 'sel' : ''}`} onPointerDown={(ev) => onBubDown(ev, e.lineId)}
                    style={{ left: (p.x - e.w / 2) * sc, top: (p.y - e.h / 2) * sc, width: e.w * sc, height: e.h * sc, fontSize: e.fontSize * sc * fontFix, color: B.textColor, opacity: fade, ...stroke(Math.max(3, B.outlineWidth), B.outlineColor) }}>
                    <span className="tx">{e.lines.join('\n')}</span></div>);
                const tail = p.tail ? { dir: p.tail.dir, tx: p.tail.tx - p.x, ty: p.tail.ty - p.y } : null;
                return (
                  <div key={e.lineId} className={`bub ${selLine === e.lineId ? 'sel' : ''}`} onPointerDown={(ev) => onBubDown(ev, e.lineId)}
                    style={{ left: p.x * sc, top: p.y * sc, width: e.w * sc, height: e.h * sc, fontSize: e.fontSize * sc * fontFix, lineHeight: data.metrics.lineH ?? 1.22, color: B.textColor, opacity: fade }}>
                    <svg width={e.w * sc} height={e.h * sc} viewBox={`0 0 ${e.w} ${e.h}`}><path d={assToSvg(bubblePath(e.w, e.h, B.radius, tail))} fill={B.bgColor} fillOpacity={e.opacity / 100} stroke={B.borderColor} strokeWidth={B.borderWidth * 2} strokeLinejoin="round" /></svg>
                    <span className="tx" style={stroke(B.outlineWidth, B.outlineColor)}>{e.lines.join('\n')}{e.original.length > 0 && <span style={{ display: 'block', fontSize: e.fontSize * 0.55 * sc * fontFix, fontWeight: 400 }}>{e.original.join('\n')}</span>}</span>
                  </div>);
              })}
            </div>
          </div>
          <div className="row" style={{ marginTop: 10, justifyContent: 'center' }}>
            <button className="btn sm" onClick={() => seek(t - 2)}>⏪ 2초</button>
            <button className="btn primary" style={{ minWidth: 120 }} onClick={() => setPlaying(!playing)}>{playing ? '⏸ 일시정지' : '▶ 재생'}</button>
            <button className="btn sm" onClick={() => seek(t + 2)}>2초 ⏩</button>
          </div>
          <input type="range" min={0} max={total} step={0.02} value={Math.min(t, total)} onChange={(e) => { setPlaying(false); seek(Number(e.target.value)); }} style={{ width: '100%', marginTop: 8 }} />
          <div className="row muted"><span className="grow">{fmtTime(t)} / {fmtTime(total)}</span><span>목표 {tl.targetDuration}초 · 클립 {tl.clips.length}개</span></div>
          <p className="muted">미리보기는 원본 소리만 들립니다. 내레이션·배경음악·효과음은 완성 영상에 섞입니다. 말풍선은 손가락이나 마우스로 끌어서 옮길 수 있습니다.</p>
        </div>

        <div>
          <div className="tabs">{([['lines', '💬 대사·말풍선'], ['clip', '🎞 클립'], ['style', '🎨 말풍선 모양'], ['title', '🔤 후킹 제목'], ['audio', '🔊 소리']] as const).map(([k, v]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{v}</button>)}</div>

          {tab === 'clip' && clip && clipSrc && <div className="card">
            <div className="row"><b className="grow">클립 {selClip + 1} · {clipSrc.name}</b><span className="pill">{clip.role === 'hook' ? '⚡ 후킹' : clip.role === 'slowmo' ? '🐢 슬로모션' : '본편'}</span></div>
            <p className="muted">{clip.reason}</p>
            <div className="kv">
              <span>시작 (원본)</span><div className="row"><button className="btn sm" onClick={() => updClip(selClip, { in: r2(clamp(clip.in - 0.5, 0, clip.out - 0.3)) })}>−0.5</button><button className="btn sm" onClick={() => updClip(selClip, { in: r2(clamp(clip.in - 0.1, 0, clip.out - 0.3)) })}>−0.1</button><b>{fmtTime(clip.in)}</b><button className="btn sm" onClick={() => updClip(selClip, { in: r2(clamp(clip.in + 0.1, 0, clip.out - 0.3)) })}>+0.1</button><button className="btn sm" onClick={() => updClip(selClip, { in: r2(clamp(clip.in + 0.5, 0, clip.out - 0.3)) })}>+0.5</button></div>
              <span>끝 (원본)</span><div className="row"><button className="btn sm" onClick={() => updClip(selClip, { out: r2(clamp(clip.out - 0.5, clip.in + 0.3, clipSrc.duration)) })}>−0.5</button><button className="btn sm" onClick={() => updClip(selClip, { out: r2(clamp(clip.out - 0.1, clip.in + 0.3, clipSrc.duration)) })}>−0.1</button><b>{fmtTime(clip.out)}</b><button className="btn sm" onClick={() => updClip(selClip, { out: r2(clamp(clip.out + 0.1, clip.in + 0.3, clipSrc.duration)) })}>+0.1</button><button className="btn sm" onClick={() => updClip(selClip, { out: r2(clamp(clip.out + 0.5, clip.in + 0.3, clipSrc.duration)) })}>+0.5</button></div>
              <span>길이</span><span>{clipOutLen(clip).toFixed(1)}초 (결과 영상 기준)</span>
              <span>속도</span><select value={clip.speed} onChange={(e) => updClip(selClip, { speed: Number(e.target.value) })}>{[0.5, 0.75, 1, 1.1, 1.15, 1.2].map((s) => <option key={s} value={s}>{s}배{s < 1 ? ' (슬로모션)' : ''}</option>)}</select>
              <span>앞 클립과 전환</span><select value={clip.transition} disabled={selClip === 0} onChange={(e) => updClip(selClip, { transition: e.target.value as Transition })}>{Object.entries(TRANS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              <span>화면 맞춤</span><select value={clip.cropCx === null ? 'fit' : 'crop'} onChange={(e) => updClip(selClip, e.target.value === 'fit' ? { cropCx: null, cropCy: null } : { cropCx: 0.5, cropCy: 0.45 })}><option value="crop">인물 중심으로 자르기</option><option value="fit">전체 보이기 (흐림 배경)</option></select>
              {clip.cropCx !== null && <><span>좌우 위치</span><input type="range" min={0} max={1} step={0.01} value={clip.cropCx} onChange={(e) => updClip(selClip, { cropCx: Number(e.target.value) }, `cx${clip.id}`)} />
                <span>위아래 위치</span><input type="range" min={0} max={1} step={0.01} value={clip.cropCy ?? 0.45} onChange={(e) => updClip(selClip, { cropCy: Number(e.target.value) }, `cy${clip.id}`)} /></>}
              <span>확대 (표정 강조)</span><input type="range" min={1} max={1.25} step={0.01} value={clip.zoom} onChange={(e) => updClip(selClip, { zoom: Number(e.target.value) }, `z${clip.id}`)} />
              <span>원본 소리</span><label className="chk"><input type="checkbox" checked={!clip.muted} onChange={(e) => updClip(selClip, { muted: !e.target.checked })} />켜기</label>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <button className="btn sm" onClick={() => moveClip(selClip, selClip - 1)} disabled={selClip === 0}>◀ 앞으로</button>
              <button className="btn sm" onClick={() => moveClip(selClip, selClip + 1)} disabled={selClip >= tl.clips.length - 1}>뒤로 ▶</button>
              <button className="btn sm" onClick={splitAt}>✂ 재생 위치에서 나누기</button>
              <button className="btn sm red" onClick={() => delClip(selClip)}>🗑 클립 빼기</button>
            </div>
          </div>}

          {tab === 'lines' && <div className="card">
            <div className="row"><b className="grow">실제 대사 {lineList.length}개 {allLines ? '(전체)' : `(클립 ${selClip + 1})`}</b><label className="chk"><input type="checkbox" checked={allLines} onChange={(e) => setAllLines(e.target.checked)} />모든 대사 보기</label></div>
            <p className="muted">말하는 사람이 확실한 대사만 말풍선이 됩니다. 확실하지 않으면 일반 자막으로 표시합니다. 없는 대사는 만들지 않습니다.</p>
            <div className="lines">
              {!lineList.length && <div className="muted">이 클립에는 인식된 대사가 없습니다.</div>}
              {lineList.map((l) => {
                const src = srcMap[l.sourceId];
                const tracks = (src?.tracks ?? []).filter((tr) => tr.start <= l.end + 0.5 && tr.end >= l.start - 0.5);
                const op = l.opacity ?? B.bgOpacity;
                return (
                  <div key={l.id} className={`ln ${selLine === l.id ? 'on' : ''}`} onClick={() => setSelLine(l.id)}>
                    <div className="row"><button className="btn sm" onClick={() => { const ci = tl.clips.findIndex((c) => c.sourceId === l.sourceId && l.start < c.out && l.end > c.in); if (ci >= 0) { setSelClip(ci); setPlaying(false); seek(starts[ci] + (Math.max(l.start, tl.clips[ci].in) - tl.clips[ci].in) / tl.clips[ci].speed + 0.02); } else say('이 대사는 지금 편집에 포함되지 않은 부분입니다.'); }}>▶ {fmtTime(l.start)}</button>
                      <select value={l.display} onChange={(e) => updLine(l.id, { display: e.target.value as Line['display'] })} style={{ width: 'auto' }}>{Object.entries(DISP).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                      <select value={l.speakerTrack ?? ''} onChange={(e) => { const v = e.target.value; updLine(l.id, v === '' ? { speakerTrack: null, speakerLabel: '화자 불확실', display: l.display === 'bubble' ? 'subtitle' : l.display } : { speakerTrack: Number(v), speakerLabel: labelFor(l.sourceId, Number(v)), speakerConfidence: 1 }); }} style={{ width: 'auto' }}>
                        <option value="">화자 불확실</option>{tracks.map((tr) => <option key={tr.id} value={tr.id}>{labelFor(l.sourceId, tr.id)} (얼굴 #{tr.id})</option>)}</select>
                      <span className="muted">확신도 {Math.round(l.speakerConfidence * 100)}%</span></div>
                    <label className="f" style={{ marginTop: 8 }}><span>한국어 번역 {l.translation === 'manual' ? '(직접 수정)' : l.translation === 'none' ? '(번역 없음 - 직접 입력하세요)' : `(${l.translation})`}</span>
                      <textarea rows={2} value={l.ko} onChange={(e) => updLine(l.id, { ko: e.target.value, translation: 'manual' }, `ko${l.id}`)} /></label>
                    <label className="f"><span>원문 대사</span><textarea rows={2} value={l.text} onChange={(e) => updLine(l.id, { text: e.target.value }, `tx${l.id}`)} /></label>
                    {selLine === l.id && <div className="kv" style={{ marginTop: 8 }}>
                      <span>배경 불투명도</span><div className="row"><input type="range" className="grow" min={0} max={100} value={op} onChange={(e) => updLine(l.id, { opacity: Number(e.target.value) }, `op${l.id}`)} /><span>{op}%</span>{l.opacity !== null && <button className="btn sm" onClick={() => updLine(l.id, { opacity: null })}>기본값</button>}</div>
                      <span>위치</span><select value={l.position} onChange={(e) => updLine(l.id, { position: e.target.value as BubblePosition })}>{Object.entries(POS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                      <span>꼬리</span><select value={l.tail} onChange={(e) => updLine(l.id, { tail: e.target.value as Line['tail'] })}>{Object.entries(TAILS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                      <span>끌어서 옮긴 위치</span><div className="row"><span>{Math.round(l.dx * 100)}%, {Math.round(l.dy * 100)}%</span><button className="btn sm" onClick={() => updLine(l.id, { dx: 0, dy: 0 })}>원래 자리로</button></div>
                      <span>판단 근거</span><span className="muted">{data.reasons[l.id] ?? '-'}</span>
                    </div>}
                  </div>);
              })}
            </div>
          </div>}

          {tab === 'style' && <div className="card"><div className="kv">
            <span>말풍선 사용</span><label className="chk"><input type="checkbox" checked={B.enabled} onChange={(e) => setB({ enabled: e.target.checked })} />켜기 (끄면 모두 일반 자막)</label>
            <span>배경 불투명도</span><div className="row"><input className="grow" type="range" min={0} max={100} value={B.bgOpacity} onChange={(e) => setB({ bgOpacity: Number(e.target.value) }, 'bgop')} /><b>{B.bgOpacity}%</b></div>
            <span>배경 색</span><input type="color" value={B.bgColor} onChange={(e) => setB({ bgColor: e.target.value }, 'bgc')} />
            <span>글자 크기</span><div className="row"><input className="grow" type="range" min={34} max={84} value={B.fontSize} onChange={(e) => setB({ fontSize: Number(e.target.value) }, 'fs')} /><b>{B.fontSize}</b></div>
            <span>글자 색</span><input type="color" value={B.textColor} onChange={(e) => setB({ textColor: e.target.value }, 'tc')} />
            <span>글자 외곽선</span><div className="row"><input type="color" value={B.outlineColor} onChange={(e) => setB({ outlineColor: e.target.value }, 'oc')} /><input className="grow" type="range" min={0} max={8} value={B.outlineWidth} onChange={(e) => setB({ outlineWidth: Number(e.target.value) }, 'ow')} /><b>{B.outlineWidth}</b></div>
            <span>테두리</span><div className="row"><input type="color" value={B.borderColor} onChange={(e) => setB({ borderColor: e.target.value }, 'brc')} /><input className="grow" type="range" min={0} max={8} value={B.borderWidth} onChange={(e) => setB({ borderWidth: Number(e.target.value) }, 'bw')} /><b>{B.borderWidth}</b></div>
            <span>모서리 둥글기</span><input type="range" min={6} max={60} value={B.radius} onChange={(e) => setB({ radius: Number(e.target.value) }, 'rad')} />
            <span>기본 위치</span><select value={B.position} onChange={(e) => setB({ position: e.target.value as BubblePosition })}>{Object.entries(POS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <span>꼬리</span><select value={B.tail} onChange={(e) => setB({ tail: e.target.value as TailDir | 'auto' })}><option value="auto">켜기 (화자를 가리킴)</option><option value="none">끄기</option></select>
            <span>나타남·사라짐</span><div className="row"><input className="grow" type="range" min={0} max={500} step={20} value={B.fadeMs} onChange={(e) => setB({ fadeMs: Number(e.target.value) }, 'fade')} /><b>{B.fadeMs}ms</b></div>
            <span>대사 후 유지</span><div className="row"><input className="grow" type="range" min={0} max={0.4} step={0.05} value={B.holdSec} onChange={(e) => setB({ holdSec: Number(e.target.value) }, 'hold')} /><b>{B.holdSec}초</b></div>
            <span>원문 함께 표시</span><label className="chk"><input type="checkbox" checked={B.showOriginal} onChange={(e) => setB({ showOriginal: e.target.checked })} />번역 아래 작게</label>
          </div><button className="btn sm" style={{ marginTop: 10 }} onClick={() => setB({ bgOpacity: 0, bgColor: '#000000', textColor: '#FFFFFF', outlineColor: '#000000', outlineWidth: 4, borderColor: '#FFFFFF', borderWidth: 3, radius: 36, fadeMs: 160 })}>기본 모양(완전 투명)으로</button></div>}

          {tab === 'title' && <div className="card"><div className="kv">
            <span>제목 표시</span><label className="chk"><input type="checkbox" checked={T.enabled} onChange={(e) => setTitle({ enabled: e.target.checked })} />켜기</label>
            <span>제목 글</span><textarea rows={2} value={T.text} onChange={(e) => setTitle({ text: e.target.value }, 'ttext')} />
            <span>추천 후킹 제목</span><div className="col">{(data.project.metadata?.hookTitles ?? []).map((h) => <button key={h} className={`btn sm ${T.text === h ? 'primary' : ''}`} style={{ textAlign: 'left' }} onClick={() => setTitle({ text: h })}>{h}</button>)}</div>
            <span>글자 색</span><input type="color" value={T.color} onChange={(e) => setTitle({ color: e.target.value }, 'tcol')} />
            <span>글자 크기</span><div className="row"><input className="grow" type="range" min={0} max={110} value={T.fontSize} onChange={(e) => setTitle({ fontSize: Number(e.target.value) }, 'tfs')} /><b>{T.fontSize === 0 ? '자동' : T.fontSize}</b></div>
            <span>위치</span><select value={T.position} onChange={(e) => setTitle({ position: e.target.value as typeof T.position })}><option value="top">맨 위</option><option value="upper">위쪽</option><option value="bottom">아래</option></select>
            <span>나오는 시각</span><div className="row"><input className="grow" type="range" min={0} max={Math.max(1, Math.floor(total))} step={0.5} value={T.start} onChange={(e) => setTitle({ start: Number(e.target.value) }, 'tst')} /><b>{T.start}초</b></div>
            <span>표시 시간</span><div className="row"><input className="grow" type="range" min={0} max={Math.max(1, Math.ceil(total))} step={0.5} value={T.duration} onChange={(e) => setTitle({ duration: Number(e.target.value) }, 'tdu')} /><b>{T.duration === 0 ? '끝까지' : `${T.duration}초`}</b></div>
          </div></div>}

          {tab === 'audio' && <div className="card">
            <h3 style={{ marginTop: 0 }}>음량</h3>
            <div className="kv">{([['original', '원본 소리'], ['narration', '내레이션'], ['bgm', '배경음악'], ['sfx', '효과음']] as const).map(([k, label]) => <Fragment key={k}><span>{label}</span><div className="row"><input className="grow" type="range" min={0} max={k === 'bgm' ? 1 : 1.5} step={0.01} value={tl.mix[k]} onChange={(e) => change((d) => { d.mix[k] = Number(e.target.value); }, `mix${k}`)} /><b>{Math.round(tl.mix[k] * 100)}%</b></div></Fragment>)}</div>
            <h3>내레이션 · 배경음악 · 효과음</h3>
            <div className="kv">
              <span>AI 내레이션</span><select value={voice} onChange={(e) => setVoice(e.target.value as typeof voice)}>{Object.entries(NARRATION_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              <span>배경음악</span><select value={bgm} onChange={(e) => setBgm(e.target.value)}><option value="auto">모드에 맞춰 자동</option><option value="none">없음</option><option value="comic">밝고 경쾌한</option><option value="touching">잔잔한 감동</option><option value="tension">긴장감</option></select>
              <span>효과음</span><label className="chk"><input type="checkbox" checked={sfxOn} onChange={(e) => setSfxOn(e.target.checked)} />어울리는 순간에만 넣기</label>
            </div>
            <button className="btn" style={{ marginTop: 10 }} disabled={audioBusy} onClick={remakeAudio}>{audioBusy ? '만드는 중…' : '🔄 소리 다시 만들기'}</button>
            <p className="muted">내레이션은 대사가 없는 빈 구간에만 들어가며 대사와 겹치지 않습니다. 기본 배경음악·효과음은 프로그램이 직접 합성한 저작권 없는 소리입니다.</p>
            <h3>현재 들어간 소리</h3>
            <div className="list">
              {tl.narration.items.map((n) => <div key={n.id} className="row"><span className="pill">🎙 {fmtTime(n.t)}</span><span className="grow">{n.text}</span><button className="btn sm" onClick={() => change((d) => { d.narration.items = d.narration.items.filter((x) => x.id !== n.id); })}>빼기</button></div>)}
              {tl.sfx.map((s) => <div key={s.id} className="row"><span className="pill">🔔 {fmtTime(s.t)}</span><span className="grow">{s.kind}</span><button className="btn sm" onClick={() => change((d) => { d.sfx = d.sfx.filter((x) => x.id !== s.id); })}>빼기</button></div>)}
              <div className="muted">배경음악: {tl.bgm.kind === 'none' ? '없음' : `${tl.bgm.kind} · ${tl.bgm.license}`}</div>
            </div>
          </div>}
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <div className="row"><b className="grow">타임라인 (끌어서 순서 바꾸기 · 눌러서 선택)</b><span className="muted">모드: {MODE_LABELS[(data.project.options.mode === 'auto' ? data.sources[0]?.mode?.mode : data.project.options.mode) as keyof typeof MODE_LABELS] ?? '-'}</span></div>
        <div className="tl">
          {tl.clips.map((c, i) => (
            <div key={c.id} draggable className={`clip ${c.role} ${i === selClip ? 'on' : ''} ${dragClip === i ? 'drag' : ''}`} style={{ width: Math.max(56, clipOutLen(c) * 22) }}
              onClick={() => { seekClip(i); setTab('clip'); }} onDragStart={() => setDragClip(i)} onDragEnd={() => setDragClip(null)} onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); if (dragClip !== null) moveClip(dragClip, i); setDragClip(null); }}>
              <b>{i + 1}{c.role === 'hook' ? ' ⚡' : c.role === 'slowmo' ? ' 🐢' : ''}</b><div>{clipOutLen(c).toFixed(1)}초{c.speed !== 1 ? ` ×${c.speed}` : ''}</div><div className="muted" style={{ fontSize: 11 }}>{srcMap[c.sourceId]?.name.slice(0, 12)}</div>
            </div>))}
        </div>
        <div style={{ position: 'relative', height: 14, background: '#0b0d13', borderRadius: 6 }} onClick={(e) => { const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect(); seek(((e.clientX - r.left) / r.width) * total); }}>
          {events.map((e) => <div key={e.lineId} style={{ position: 'absolute', top: 2, bottom: 2, left: `${(e.start / total) * 100}%`, width: `${((e.end - e.start) / total) * 100}%`, background: e.kind === 'bubble' ? '#ffe14d' : '#6c7393', borderRadius: 3 }} />)}
          <div style={{ position: 'absolute', top: -3, bottom: -3, width: 2, background: '#fff', left: `${(t / Math.max(total, 0.01)) * 100}%` }} />
        </div>
        <div className="muted" style={{ marginTop: 4 }}>노란색 = 말풍선 · 회색 = 일반 자막</div>
      </div>
      {toast && <div className="toast">{toast}</div>}
    </>
  );
}
