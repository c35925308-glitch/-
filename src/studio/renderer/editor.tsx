// 편집 화면: 후킹 문구·후킹 장면, 장면 순서·구간·구성, 내레이션, 대사 자막을 고쳐 새 버전으로 다시 만든다.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JobRow } from '../types';

type SectionId = 'setup' | 'conflict' | 'rising' | 'climax' | 'ending';
const SECTIONS: Array<[SectionId, string]> = [['setup', '사건의 시작'], ['conflict', '갈등 발생'], ['rising', '긴장감 상승'], ['climax', '핵심 하이라이트'], ['ending', '여운과 마무리']];
interface Seg { start: number; end: number; text: string }
interface Scene { start: number; end: number; section?: SectionId; key: number }
interface EditData {
  plan: { hook: { start: number; end: number }; scenes: Array<{ start: number; end: number; section?: SectionId }> };
  hookText: string; hookCandidates: string[]; narration: Partial<Record<SectionId, string>>; segments: Seg[]; duration: number;
  sourceUrl: string; sourceDuration: number; videoName: string; proxy: boolean;
}

const api = window.studio;
export const fmtT = (s: number) => { const m = Math.floor(s / 60); return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`; };
/** "1:23.4" 또는 "83.4" → 초 */
export function parseT(v: string): number | null {
  const m = v.trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  return (m[1] ? Number(m[1]) * 60 : 0) + Number(m[2]);
}
/** 내레이션 길이 어림 (한국어 1글자 ≈ 0.17초) */
const narSec = (t: string) => (t.trim() ? t.replace(/\s/g, '').length * 0.17 + 0.4 : 0);

function TimeInput({ value, onChange, label }: { value: number; onChange: (v: number) => void; label: string }) {
  const [txt, setTxt] = useState(fmtT(value));
  useEffect(() => setTxt(fmtT(value)), [value]);
  const bad = parseT(txt) === null;
  return <input type="text" aria-label={label} value={txt} style={{ width: 70, borderColor: bad ? 'var(--bad)' : undefined }}
    onChange={(e) => setTxt(e.target.value)} onBlur={() => { const v = parseT(txt); if (v !== null) onChange(v); else setTxt(fmtT(value)); }} />;
}

export function Editor({ job, onClose, onStarted }: { job: JobRow; onClose: () => void; onStarted: (j: JobRow) => void }) {
  const [d, setD] = useState<EditData | null>(null);
  const [err, setErr] = useState('');
  const [src, setSrc] = useState('');
  const [hook, setHook] = useState({ start: 0, end: 0 });
  const [hookText, setHookText] = useState('');
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [nar, setNar] = useState<Partial<Record<SectionId, string>>>({});
  const [segs, setSegs] = useState<Array<Seg & { key: number }>>([]);
  const [target, setTarget] = useState(60);
  const [onlyPicked, setOnlyPicked] = useState(true);
  const [audio, setAudio] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [now, setNow] = useState(0);
  const vid = useRef<HTMLVideoElement>(null);
  const stopAt = useRef<number | null>(null);
  const keyN = useRef(1);

  useEffect(() => {
    api.invoke<EditData>('edit:load', job.id).then((x) => {
      setD(x); setSrc(x.sourceUrl); setHook(x.plan.hook); setHookText(x.hookText); setNar(x.narration); setTarget(x.duration);
      setScenes(x.plan.scenes.map((s) => ({ ...s, key: keyN.current++ })));
      setSegs(x.segments.map((s) => ({ ...s, key: keyN.current++ })));
      if (x.proxy) void api.invoke<string>('edit:source-proxy', job.id).then(setSrc);
    }).catch((e) => setErr(String((e as Error).message)));
  }, [job.id]);

  const play = (s: number, e: number) => {
    const v = vid.current;
    if (!v) return;
    v.currentTime = s; stopAt.current = e; void v.play();
  };
  const cur = () => vid.current?.currentTime ?? 0;
  const setScene = (i: number, p: Partial<Scene>) => setScenes((xs) => xs.map((x, k) => (k === i ? { ...x, ...p } : x)));
  const move = (i: number, dir: -1 | 1) => setScenes((xs) => { const n = [...xs]; const j = i + dir; if (j < 0 || j >= n.length) return xs; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const textIn = (s: number, e: number) => segs.filter((x) => x.end > s + 0.05 && x.start < e - 0.05).map((x) => x.text).join(' ');

  const est = useMemo(() => {
    const srcSec = (hook.end - hook.start) + scenes.reduce((p, s) => p + Math.max(0, s.end - s.start), 0);
    const used = new Set(scenes.map((s) => s.section ?? 'setup'));
    const n = SECTIONS.reduce((p, [k]) => p + (k === 'ending' || used.has(k) ? narSec(nar[k] ?? '') : 0), 0);
    return { min: srcSec / 1.2 + n * 0.6, max: srcSec + n, srcSec };
  }, [hook, scenes, nar]);

  const problems: string[] = [];
  if (!scenes.length) problems.push('장면이 하나 이상 있어야 합니다.');
  if (hook.end - hook.start < 0.3) problems.push('후킹 장면이 너무 짧습니다.');
  scenes.forEach((s, i) => { if (s.end - s.start < 0.3) problems.push(`장면 ${i + 1}의 길이가 너무 짧습니다 (끝이 시작보다 0.3초 이상 뒤).`); });
  if (est.min > target + 1) problems.push(`예상 길이(약 ${est.min.toFixed(0)}초 이상)가 목표 ${target}초를 넘습니다. 장면을 줄이거나 목표 길이를 늘리세요.`);

  const rerender = async () => {
    setBusy('제작 대기열에 넣는 중…');
    try {
      const j = await api.invoke<JobRow>('edit:rerender', job.id, {
        plan: { hook, scenes: scenes.map(({ start, end, section }) => ({ start, end, section })) },
        hookText, narration: nar, segments: segs.map(({ start, end, text }) => ({ start, end, text })), duration: target,
      });
      onStarted(j);
    } catch (e) { setBusy(''); setErr(String((e as Error).message)); }
  };

  if (err && !d) return <div className="modal-bg"><div className="modal"><p className="err">{err}</p><button onClick={onClose}>닫기</button></div></div>;
  if (!d) return <div className="modal-bg"><div className="modal">편집 정보를 불러오는 중…</div></div>;
  const shownSegs = onlyPicked ? segs.filter((x) => [hook, ...scenes].some((s) => x.end > s.start && x.start < s.end)) : segs;

  return (
    <div className="editor" role="dialog" aria-label="편집">
      <div className="ed-head">
        <strong>편집 — {d.videoName}</strong>
        <span className="meta">고친 내용은 새 버전(새 결과 폴더)으로 만들어지고, 이전 결과와 원본은 그대로 남습니다.</span>
        <span style={{ flex: 1 }} />
        <button onClick={onClose}>닫기</button>
        <button className="primary" disabled={!!problems.filter((p) => !p.startsWith('예상')).length || !!busy} onClick={() => void rerender()}>새 버전으로 다시 만들기</button>
      </div>
      {err && <div className="err" style={{ padding: '4px 16px' }}>{err}</div>}
      <div className="ed-body">
        <div className="ed-col">
          <video ref={vid} className="player" src={src} controls preload="metadata"
            onTimeUpdate={(e) => { const t = e.currentTarget.currentTime; setNow(t); if (stopAt.current !== null && t >= stopAt.current) { e.currentTarget.pause(); stopAt.current = null; } }} />
          <div className="meta">원본 현재 위치 {fmtT(now)} / {fmtT(d.sourceDuration)} — 아래 "현재" 버튼은 이 위치를 넣습니다</div>

          <h3>후킹 (첫 화면)</h3>
          <div className="row">
            <input type="text" aria-label="후킹 문구" value={hookText} maxLength={40} onChange={(e) => setHookText(e.target.value)} style={{ flex: 1 }} />
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            {d.hookCandidates.map((c) => <button key={c} className={'chipbtn' + (c === hookText ? ' on' : '')} onClick={() => setHookText(c)}>{c}</button>)}
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            장면 <TimeInput label="후킹 시작" value={hook.start} onChange={(v) => setHook((h) => ({ ...h, start: v }))} /><button onClick={() => setHook((h) => ({ ...h, start: cur() }))}>현재</button>
            ~ <TimeInput label="후킹 끝" value={hook.end} onChange={(v) => setHook((h) => ({ ...h, end: v }))} /><button onClick={() => setHook((h) => ({ ...h, end: cur() }))}>현재</button>
            <button onClick={() => play(hook.start, hook.end)} aria-label="후킹 장면 재생">▶</button>
          </div>
          <div className="meta">{textIn(hook.start, hook.end) || '(대사 없음)'}</div>

          <h3>내레이션 <small className="meta">비우면 그 구간 내레이션을 뺍니다</small></h3>
          {SECTIONS.map(([k, label]) => (
            <div key={k} style={{ marginBottom: 8 }}>
              <div className="row"><span style={{ width: 100 }}>{label}</span><span className="meta">약 {narSec(nar[k] ?? '').toFixed(1)}초{k !== 'ending' && !scenes.some((s) => (s.section ?? '') === k) ? ' · 이 구간 장면이 없어 쓰이지 않음' : ''}</span>
                <span style={{ flex: 1 }} />
                <button disabled={!nar[k]?.trim()} onClick={async () => { setAudio((a) => ({ ...a, [k]: '' })); try { const r = await api.invoke<{ url: string }>('edit:tts-preview', nar[k]); setAudio((a) => ({ ...a, [k]: r.url })); } catch (e) { setErr(String((e as Error).message)); } }}>미리 듣기</button>
              </div>
              <textarea aria-label={label + ' 내레이션'} rows={2} value={nar[k] ?? ''} maxLength={200} onChange={(e) => setNar((n) => ({ ...n, [k]: e.target.value }))} />
              {audio[k] && <audio src={audio[k]} controls autoPlay style={{ width: '100%', height: 32 }} />}
            </div>
          ))}
        </div>

        <div className="ed-col">
          <h3>장면 구성 ({scenes.length}개)
            <span className="row">
              완성 길이 <input type="number" min={15} max={180} value={target} onChange={(e) => setTarget(Number(e.target.value))} style={{ width: 64 }} aria-label="완성 길이(초)" />초
            </span>
          </h3>
          <div className="meta">원본 사용 {est.srcSec.toFixed(1)}초 → 예상 완성 약 {est.min.toFixed(0)}~{est.max.toFixed(0)}초 (속도 1.0~1.2배, 내레이션 포함)</div>
          {problems.map((p) => <div key={p} className="err">{p}</div>)}
          <ol className="scenes">
            {scenes.map((s, i) => (
              <li key={s.key}>
                <div className="row">
                  <b>{i + 1}</b>
                  <select aria-label={`장면 ${i + 1} 구성`} value={s.section ?? ''} onChange={(e) => setScene(i, { section: (e.target.value || undefined) as SectionId | undefined })}>
                    <option value="">자동</option>
                    {SECTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                  <TimeInput label={`장면 ${i + 1} 시작`} value={s.start} onChange={(v) => setScene(i, { start: v })} /><button onClick={() => setScene(i, { start: cur() })}>현재</button>
                  ~ <TimeInput label={`장면 ${i + 1} 끝`} value={s.end} onChange={(v) => setScene(i, { end: v })} /><button onClick={() => setScene(i, { end: cur() })}>현재</button>
                  <span className="meta">{(s.end - s.start).toFixed(1)}초</span>
                </div>
                <div className="row" style={{ marginTop: 4 }}>
                  <button onClick={() => play(s.start, s.end)} aria-label={`장면 ${i + 1} 재생`}>▶</button>
                  <button disabled={i === 0} onClick={() => move(i, -1)} aria-label={`장면 ${i + 1} 위로`}>▲</button>
                  <button disabled={i === scenes.length - 1} onClick={() => move(i, 1)} aria-label={`장면 ${i + 1} 아래로`}>▼</button>
                  <button className="danger" onClick={() => setScenes((xs) => xs.filter((_x, k) => k !== i))} aria-label={`장면 ${i + 1} 빼기`}>빼기</button>
                  <span className="meta" style={{ flex: 1 }}>{textIn(s.start, s.end) || '(대사 없음)'}</span>
                </div>
              </li>
            ))}
          </ol>
          <button onClick={() => { const t = cur(); setScenes((xs) => [...xs, { start: t, end: Math.min(d.sourceDuration, t + 5), key: keyN.current++ }]); }}>+ 현재 위치부터 5초 장면 추가</button>

          <h3>대사 자막 <label className="row meta" style={{ margin: 0 }}><input type="checkbox" checked={onlyPicked} onChange={(e) => setOnlyPicked(e.target.checked)} /> 쓰는 장면의 대사만 보기</label></h3>
          <div className="meta">글자를 고치면 완성 영상 자막에 그대로 반영됩니다 (원본 시간 기준).</div>
          {!segs.length && <div className="meta">인식된 대사가 없습니다 (whisper.cpp 없음).</div>}
          <div className="segs">
            {shownSegs.map((x) => (
              <div key={x.key} className="row">
                <button onClick={() => play(x.start, x.end)} aria-label="대사 재생">▶</button>
                <TimeInput label="대사 시작" value={x.start} onChange={(v) => setSegs((ss) => ss.map((y) => (y.key === x.key ? { ...y, start: v } : y)))} />
                <TimeInput label="대사 끝" value={x.end} onChange={(v) => setSegs((ss) => ss.map((y) => (y.key === x.key ? { ...y, end: v } : y)))} />
                <input type="text" aria-label="대사" value={x.text} onChange={(e) => setSegs((ss) => ss.map((y) => (y.key === x.key ? { ...y, text: e.target.value } : y)))} style={{ flex: 1 }} />
                <button className="danger" onClick={() => setSegs((ss) => ss.filter((y) => y.key !== x.key))} aria-label="대사 지우기">✕</button>
              </div>
            ))}
          </div>
        </div>
      </div>
      {busy && <div className="toast">{busy}</div>}
    </div>
  );
}
