// PC 제어판과 iPhone 앱이 함께 쓰는 React 구성요소
import React, { useEffect, useRef, useState } from 'react';
import type { AllSettings, VoiceSettings, ThemeSettings } from '../../shared/settings';
import { ENROLL_SENTENCES, proposeCorrections, type DictEntry } from '../../shared/korean';
import type { JarvisApi } from '../engine/api';
import type { JarvisEngine } from '../engine/conversation';

export function useToast() {
  const [msg, setMsg] = useState<string | null>(null);
  const t = useRef<number>();
  const show = (m: string) => { setMsg(m); clearTimeout(t.current); t.current = window.setTimeout(() => setMsg(null), 3500); };
  const node = msg ? <div className="toast" role="status" aria-live="polite">{msg}</div> : null;
  return { show, node };
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea, a[href], [tabindex]:not([tabindex="-1"])';

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const first = box.current?.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
    return () => { before?.focus?.(); };
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return onClose();
      if (e.key !== 'Tab' || !box.current) return;
      const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (!items.length) return;
      const firstEl = items[0], lastEl = items[items.length - 1];
      if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} ref={box}>
        <div className="row" style={{ justifyContent: 'space-between', marginTop: 0 }}>
          <h2 style={{ margin: 0 }}>{title}</h2>
          <button className="small" onClick={onClose}>닫기</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Slider(p: { label: string; value: number; min: number; max: number; step: number; format: (v: number) => string; onChange: (v: number) => void }) {
  const [v, setV] = useState(p.value);
  useEffect(() => setV(p.value), [p.value]);
  return (
    <div className="row">
      <label>{p.label}</label>
      <input type="range" aria-label={p.label} min={p.min} max={p.max} step={p.step} value={v}
        onChange={(e) => setV(Number(e.target.value))}
        onPointerUp={() => p.onChange(v)} onKeyUp={() => p.onChange(v)} onTouchEnd={() => p.onChange(v)} />
      <span className="value">{p.format(v)}</span>
    </div>
  );
}

export function Seg<T extends string>(p: { label: string; value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <div className="row">
      <label>{p.label}</label>
      <div className="seg" role="radiogroup" aria-label={p.label}>
        {p.options.map(([val, text]) => (
          <button key={val} role="radio" aria-checked={p.value === val} className={p.value === val ? 'on' : ''} onClick={() => p.onChange(val)}>{text}</button>
        ))}
      </div>
    </div>
  );
}

export function Toggle(p: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <div className="row">
      <label>{p.label}</label>
      <div className="seg" role="radiogroup" aria-label={p.label}>
        <button className={p.value ? 'on' : ''} aria-checked={p.value} role="radio" onClick={() => p.onChange(true)}>켜기</button>
        <button className={!p.value ? 'on' : ''} aria-checked={!p.value} role="radio" onClick={() => p.onChange(false)}>끄기</button>
      </div>
      {p.hint && <span className="subtitle">{p.hint}</span>}
    </div>
  );
}

export function VoiceControls({ v, save, voices, onPreview }: { v: VoiceSettings; save: (p: Partial<VoiceSettings>) => void; voices: Array<{ name: string; culture: string; gender: string }>; onPreview: (preview?: Partial<VoiceSettings>) => void }) {
  const ko = voices.filter((x) => x.culture?.toLowerCase().startsWith('ko'));
  return (
    <>
      <div className="row">
        <label>목소리 변경</label>
        <select aria-label="목소리 선택" value={v.voiceName} onChange={(e) => save({ voiceName: e.target.value })}>
          <option value="">자동 (한국어 남성 우선)</option>
          {ko.map((x) => <option key={x.name} value={x.name}>{x.name} ({x.gender === 'Male' ? '남성' : x.gender === 'Female' ? '여성' : x.gender})</option>)}
        </select>
        <button className="small" onClick={() => onPreview()}>🔊 음성 미리 듣기</button>
      </div>
      <Seg label="음색" value={v.pitchPreset} options={[['deep', '남성 중저음'], ['low', '조금 낮게'], ['natural', '원래 음성']]} onChange={(x) => save({ pitchPreset: x })} />
      <Seg label="낮추는 방식" value={v.pitchMethod} options={[['resample', '굵게 (기존)'], ['psola', '또렷하게 (음색 유지)']]} onChange={(x) => save({ pitchMethod: x })} />
      <div className="row" role="group" aria-label="같은 문장을 방식별로 비교해 듣기">
        <label>방식 비교 듣기</label>
        <button className="small" onClick={() => onPreview({ pitchPreset: 'natural' })}>원래 음성</button>
        <button className="small" onClick={() => onPreview({ pitchMethod: 'resample' })}>굵게</button>
        <button className="small" onClick={() => onPreview({ pitchMethod: 'psola' })}>또렷하게</button>
      </div>
      <Seg label="음성 엔진" value={v.ttsEngine} options={[['auto', '자동'], ['sapi', 'Windows'], ['browser', '브라우저']]} onChange={(x) => save({ ttsEngine: x })} />
      <Slider label="음성 속도" value={v.speed} min={0.5} max={2} step={0.1} format={(x) => x.toFixed(1) + '배'} onChange={(x) => save({ speed: x })} />
      <Slider label="문장 대기 시간" value={v.pauseSeconds} min={1} max={30} step={1} format={(x) => x + '초'} onChange={(x) => save({ pauseSeconds: x })} />
      <Slider label="자비스 볼륨" value={Math.round(v.volume * 100)} min={0} max={100} step={5} format={(x) => x + '%'} onChange={(x) => save({ volume: x / 100 })} />
      <Seg label="마이크 감도" value={v.micSensitivity} options={[['low', '낮음'], ['normal', '보통'], ['high', '높음 (작은 목소리)']]} onChange={(x) => save({ micSensitivity: x })} />
      <Toggle label="주변 소음 제거" value={v.noiseSuppression} onChange={(x) => save({ noiseSuppression: x })} hint="마이크를 다시 켜면 적용" />
      <Toggle label="에코 제거" value={v.echoCancellation} onChange={(x) => save({ echoCancellation: x })} />
      <Toggle label="개인 발음 보정" value={v.pronunciationCorrection} onChange={(x) => save({ pronunciationCorrection: x })} />
      <Toggle label="연속 음성 대화" value={v.continuousConversation} onChange={(x) => save({ continuousConversation: x })} />
      <Slider label="대기 모드 전환" value={v.idleToStandbySeconds} min={10} max={180} step={5} format={(x) => x + '초'} onChange={(x) => save({ idleToStandbySeconds: x })} />
      <Toggle label="음성 녹음 저장 동의" value={v.saveRecordingsConsent} onChange={(x) => save({ saveRecordingsConsent: x })} hint="기본: 저장 안 함 (PC에만 저장)" />
    </>
  );
}

const COLOR_PRESETS = ['#38bdf8', '#22d3ee', '#60a5fa', '#a78bfa', '#f472b6', '#f59e0b', '#ef4444', '#34d399'];

export function ThemeControls({ t, save }: { t: ThemeSettings; save: (p: Partial<ThemeSettings>) => void }) {
  return (
    <>
      <div className="row">
        <label>로고 색상 변경</label>
        <input type="color" aria-label="로고 색상" value={t.color} onChange={(e) => save({ color: e.target.value })} />
        {COLOR_PRESETS.map((c) => (
          <button key={c} aria-label={'색상 ' + c} onClick={() => save({ color: c })}
            style={{ width: 48, height: 48, borderRadius: 24, background: c, border: t.color === c ? '4px solid #fff' : '2px solid #0008', cursor: 'pointer' }} />
        ))}
      </div>
      <Slider label="로고 크기" value={Math.round(t.logoScale * 100)} min={30} max={100} step={5} format={(x) => x + '%'} onChange={(x) => save({ logoScale: x / 100 })} />
      <Slider label="빛 효과" value={Math.round(t.glow * 100)} min={0} max={100} step={5} format={(x) => x + '%'} onChange={(x) => save({ glow: x / 100 })} />
      <Slider label="회전 속도" value={t.rotationSpeed} min={0} max={3} step={0.1} format={(x) => x.toFixed(1) + '배'} onChange={(x) => save({ rotationSpeed: x })} />
      <Toggle label="데이터 입자" value={t.particles} onChange={(x) => save({ particles: x })} />
      <Toggle label="아주 큰 글씨" value={t.largeText} onChange={(x) => save({ largeText: x })} hint="음성: 글씨 크게" />
      <Toggle label="고대비 화면" value={t.highContrast} onChange={(x) => save({ highContrast: x })} hint="음성: 고대비 켜" />
    </>
  );
}

export function DictionaryDialog({ api, dictionary, onClose, toast }: { api: JarvisApi; dictionary: DictEntry[]; onClose: () => void; toast: (m: string) => void }) {
  const [heard, setHeard] = useState('');
  const [intended, setIntended] = useState('');
  const add = async () => {
    try { await api.addDictionary(heard, intended); setHeard(''); setIntended(''); toast('발음 사전에 저장했습니다'); } catch (e: any) { toast(e.message); }
  };
  return (
    <Modal title="발음 사전" onClose={onClose}>
      <p className="subtitle">자비스가 잘못 알아들은 말(들린 말)을 원래 뜻으로 고칩니다. 음성으로도 "날시를 날씨로 기억해"라고 말하면 저장됩니다.</p>
      <div className="row">
        <input aria-label="들린 말" placeholder="들린 말 (예: 날시)" value={heard} onChange={(e) => setHeard(e.target.value)} style={{ flex: 1 }} />
        <span>→</span>
        <input aria-label="원래 뜻" placeholder="원래 뜻 (예: 날씨)" value={intended} onChange={(e) => setIntended(e.target.value)} style={{ flex: 1 }} />
        <button className="small" onClick={add} disabled={!heard || !intended}>추가</button>
      </div>
      <table>
        <thead><tr><th>들린 말</th><th>원래 뜻</th><th>사용</th><th></th></tr></thead>
        <tbody>
          {dictionary.map((d) => (
            <tr key={d.id}><td>{d.heard}</td><td>{d.intended}</td><td>{d.count ?? 0}회</td>
              <td><button className="small" onClick={() => api.deleteDictionary(d.id!).then(() => toast('삭제했습니다'))}>삭제</button></td></tr>
          ))}
          {!dictionary.length && <tr><td colSpan={4} className="subtitle">아직 등록된 발음이 없습니다.</td></tr>}
        </tbody>
      </table>
    </Modal>
  );
}

/** 음성 인식 테스트: 실제로 녹음 → whisper 인식 → 발음 보정 결과를 보여준다 */
export function RecognitionTestDialog({ engine, onClose, onFix }: { engine: JarvisEngine; onClose: () => void; onFix: (heard: string) => void }) {
  const [status, setStatus] = useState('아래 버튼을 누르고 아무 문장이나 말해 보세요.');
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [level, setLevel] = useState(0);
  useEffect(() => { const id = setInterval(() => setLevel(engine.getLevels().mic), 80); return () => clearInterval(id); }, [engine]);
  const run = async () => {
    setBusy(true); setRes(null); setStatus('듣고 있습니다… 말을 마치면 잠시 기다려 주세요.');
    try {
      const r = await engine.recordOnce();
      setRes(r);
      setStatus(r.result.text ? '인식 완료' : '말소리는 들렸지만 글자로 바꾸지 못했습니다. 조금 더 크게, 마이크 가까이에서 말해 보세요.');
    } catch (e: any) { setStatus(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal title="음성 인식 테스트" onClose={onClose}>
      <div className="row"><label>마이크 입력</label><div className="meter" aria-label="마이크 음량"><i style={{ width: `${Math.round(level * 100)}%` }} /></div></div>
      <p>{status}</p>
      <button className="big" onClick={run} disabled={busy} style={{ width: '100%' }}>{busy ? '듣는 중…' : '🎤 말하기 시작'}</button>
      {res && (
        <div className="card" style={{ marginTop: 14 }}>
          <div><b>인식 원문:</b> {res.result.raw || '(없음)'}</div>
          <div><b>보정 결과:</b> <span style={{ color: 'var(--c)', fontSize: 24 }}>{res.result.text || '(없음)'}</span></div>
          {res.result.corrections?.length > 0 && <div className="subtitle">보정: {res.result.corrections.map((c: any) => `${c.from}→${c.to}`).join(', ')}</div>}
          <div className="subtitle">길이 {res.seconds.toFixed(1)}초 · 문장 {res.result.complete ? '완결' : '미완결(10초 대기 대상)'} · 호출어 {res.result.wake.found ? '감지됨' : '없음'}</div>
          {res.result.text && <button className="small" onClick={() => onFix(res.result.text)}>잘못 알아들었어요 → 발음 맞춤</button>}
        </div>
      )}
    </Modal>
  );
}

/** 내 목소리 등록: 예문을 읽어 작은 목소리/말 빠르기/발음 차이를 학습 (사용자 동의 후 저장) */
export function EnrollDialog({ engine, api, onClose, toast }: { engine: JarvisEngine; api: JarvisApi; onClose: () => void; toast: (m: string) => void }) {
  const [consent, setConsent] = useState(false);
  const [i, setI] = useState(0);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Array<{ expected: string; heard: string; seconds: number; rms: number; noise: number }>>([]);
  const [proposals, setProposals] = useState<Array<{ heard: string; intended: string; score: number; accept: boolean }>>([]);
  const done = i >= ENROLL_SENTENCES.length;
  const record = async () => {
    setBusy(true);
    try {
      const r = await engine.recordOnce({ pauseSeconds: 1.8 });
      const expected = ENROLL_SENTENCES[i];
      setResults((x) => [...x, { expected, heard: r.result.raw, seconds: r.seconds, rms: r.speechRms, noise: r.noiseFloor }]);
      const props = proposeCorrections(expected, r.result.raw).map((p) => ({ ...p, accept: true }));
      setProposals((x) => [...x, ...props.filter((p) => !x.some((q) => q.heard === p.heard))]);
      setI(i + 1);
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  };
  const finish = async () => {
    // 말 빠르기(초당 글자 수)와 목소리 크기로 맞춤 설정 계산
    const chars = results.reduce((a, r) => a + r.expected.replace(/[\s.,!?]/g, '').length, 0);
    const secs = results.reduce((a, r) => a + r.seconds, 0);
    const cps = chars / Math.max(1, secs);
    const avgRms = results.reduce((a, r) => a + r.rms, 0) / Math.max(1, results.length);
    const noise = results.reduce((a, r) => a + r.noise, 0) / Math.max(1, results.length);
    const snr = avgRms / Math.max(0.0005, noise);
    const quickSilenceMs = cps < 3 ? 1500 : cps < 4.5 ? 1150 : 900;
    const sensitivity = snr < 6 ? 'high' : snr > 20 ? 'low' : 'normal';
    try {
      await api.saveProfile({ charsPerSecond: Math.round(cps * 10) / 10, speechRms: avgRms, noiseFloor: noise, snr: Math.round(snr * 10) / 10, quickSilenceMs, enrolledAt: Date.now() });
      await api.saveSettings({ voice: { micSensitivity: sensitivity as any } });
      for (const p of proposals.filter((x) => x.accept)) await api.addDictionary(p.heard, p.intended);
      toast(`목소리 등록 완료: 말 빠르기 초당 ${cps.toFixed(1)}자, 마이크 감도 "${sensitivity === 'high' ? '높음' : sensitivity === 'low' ? '낮음' : '보통'}", 발음 ${proposals.filter((x) => x.accept).length}개 저장`);
      onClose();
    } catch (e: any) { toast(e.message); }
  };
  if (!consent) {
    return (
      <Modal title="내 목소리 등록" onClose={onClose}>
        <p>다섯 문장을 읽어 주시면 자비스가 <b>목소리 크기, 말하는 속도, 발음 특징</b>을 익힙니다.</p>
        <ul>
          <li>녹음된 소리는 <b>이 PC에서만</b> 글자로 바뀌고, 소리 파일은 저장하지 않습니다.</li>
          <li>저장되는 것: 말 빠르기·목소리 크기 수치, 그리고 직접 확인한 발음 사전 항목뿐입니다.</li>
          <li>정확한 발음을 요구하지 않습니다. 평소처럼 편하게 읽어 주세요.</li>
        </ul>
        <button className="big" style={{ width: '100%' }} onClick={() => setConsent(true)}>동의하고 시작</button>
      </Modal>
    );
  }
  return (
    <Modal title={`내 목소리 등록 (${Math.min(i + 1, ENROLL_SENTENCES.length)}/${ENROLL_SENTENCES.length})`} onClose={onClose}>
      {!done ? (
        <>
          <p className="subtitle">아래 문장을 평소처럼 읽어 주세요.</p>
          <div style={{ fontSize: 30, fontWeight: 800, color: 'var(--c)', margin: '18px 0' }}>{ENROLL_SENTENCES[i]}</div>
          <button className="big" style={{ width: '100%' }} disabled={busy} onClick={record}>{busy ? '듣는 중…' : '🎤 읽기 시작'}</button>
        </>
      ) : (
        <>
          <h3>자비스가 이렇게 들었습니다</h3>
          {results.map((r, k) => <div key={k} className="subtitle">“{r.expected}” → “{r.heard || '(인식 안 됨)'}”</div>)}
          <h3 style={{ marginTop: 16 }}>발음 사전에 추가할 항목 (확인 후 저장)</h3>
          {!proposals.length && <p>발음 차이가 없었습니다. 잘 알아듣고 있습니다!</p>}
          {proposals.map((p, k) => (
            <div className="row" key={k}>
              <label style={{ minWidth: 0 }}><input type="checkbox" checked={p.accept} onChange={(e) => setProposals((x) => x.map((q, j) => (j === k ? { ...q, accept: e.target.checked } : q)))} style={{ width: 28, height: 28 }} /> “{p.heard}” → “{p.intended}”</label>
            </div>
          ))}
          <button className="big" style={{ width: '100%' }} onClick={finish}>저장하고 완료</button>
        </>
      )}
    </Modal>
  );
}

/** 개인 발음 맞춤: 최근 인식 기록에서 잘못 들은 말을 골라 사전에 추가 */
export function PronunciationTuneDialog({ api, initial, onClose, toast }: { api: JarvisApi; initial?: string; onClose: () => void; toast: (m: string) => void }) {
  const [logs, setLogs] = useState<any[]>([]);
  const [heard, setHeard] = useState(initial ?? '');
  const [intended, setIntended] = useState('');
  const [sugg, setSugg] = useState<Array<{ heard: string; intended: string; count: number; example: string }>>([]);
  const loadSugg = () => api.suggestions().then(setSugg).catch(() => {});
  useEffect(() => { api.recognitions().then(setLogs).catch(() => {}); loadSugg(); }, [api]); // eslint-disable-line
  return (
    <Modal title="개인 발음 맞춤" onClose={onClose}>
      <h3>추천 교정 (같은 말을 다시 했을 때 달라진 단어)</h3>
      {!sugg.length && <p className="subtitle">아직 추천할 교정이 없습니다. 자비스가 잘못 알아들어서 다시 말씀하신 기록이 쌓이면 여기에 나타납니다.</p>}
      {sugg.map((s) => (
        <div className="row" key={s.heard + s.intended}>
          <span style={{ flex: 1 }}>“<b>{s.heard}</b>” → “<b style={{ color: 'var(--c)' }}>{s.intended}</b>” <span className="subtitle">({s.count}회 · 예: {s.example})</span></span>
          <button className="small" onClick={() => api.addDictionary(s.heard, s.intended).then(() => { toast(`저장: ${s.heard} → ${s.intended}`); loadSugg(); }, (e) => toast(e.message))}>사전에 추가</button>
        </div>
      ))}
      <h3 style={{ marginTop: 16 }}>직접 고치기</h3>
      <p className="subtitle">자비스가 잘못 알아들은 부분을 고르고, 원래 하려던 말을 적어 주세요. 다음부터 자동으로 고쳐 듣습니다.</p>
      <div className="row">
        <input aria-label="잘못 들린 말" placeholder="잘못 들린 말" value={heard} onChange={(e) => setHeard(e.target.value)} style={{ flex: 1 }} />
        <input aria-label="원래 하려던 말" placeholder="원래 하려던 말" value={intended} onChange={(e) => setIntended(e.target.value)} style={{ flex: 1 }} />
        <button className="small" disabled={!heard || !intended} onClick={() => api.addDictionary(heard, intended).then(() => { toast('저장했습니다. 다음부터 고쳐 듣겠습니다.'); setHeard(''); setIntended(''); }, (e) => toast(e.message))}>저장</button>
      </div>
      <h3>최근 인식 기록 (단어를 누르면 선택)</h3>
      <div className="log">
        {logs.map((l) => (
          <div key={l.id} className="msg assistant" style={{ maxWidth: '100%' }}>
            {l.raw.split(/\s+/).map((w: string, k: number) => (
              <button key={k} className="small" style={{ margin: 3 }} onClick={() => setHeard(w.replace(/[.,!?]/g, ''))}>{w}</button>
            ))}
            {l.raw !== l.corrected && <small>보정됨: {l.corrected}</small>}
          </div>
        ))}
        {!logs.length && <p className="subtitle">아직 기록이 없습니다. 자비스와 대화하거나 음성 인식 테스트를 해 보세요.</p>}
      </div>
    </Modal>
  );
}

export function HistoryView({ items }: { items: Array<{ id: number; role: string; text: string; ts: number; source: string }> }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.scrollTo(0, ref.current.scrollHeight); }, [items.length]);
  return (
    <div className="log" ref={ref} aria-live="polite">
      {items.map((h) => (
        <div key={h.id} className={'msg ' + h.role}>
          {h.text}
          <small>{h.role === 'user' ? '나' : '자비스'} · {new Date(h.ts).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}{h.source.startsWith('iphone') ? ' · iPhone' : ''}</small>
        </div>
      ))}
      {!items.length && <p className="subtitle">대화 기록이 없습니다.</p>}
    </div>
  );
}

export function TextAsk({ onAsk }: { onAsk: (t: string) => void }) {
  const [t, setT] = useState('');
  return (
    <form className="row" onSubmit={(e) => { e.preventDefault(); if (t.trim()) { onAsk(t.trim()); setT(''); } }}>
      <input aria-label="글로 질문하기" placeholder="말 대신 글로 물어보기" value={t} onChange={(e) => setT(e.target.value)} style={{ flex: 1 }} />
      <button className="small" type="submit">보내기</button>
    </form>
  );
}

export type SettingsSaver = <K extends keyof AllSettings>(section: K, patch: Partial<AllSettings[K]>) => void;

/** 음성 인식 모델: 실제 측정 속도와 PC 성능으로 추천, 변경, 내려받기 (PC 전용) */
export function ModelPanel({ api, toast }: { api: JarvisApi; toast: (m: string) => void }) {
  const [info, setInfo] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.sttModels().then(setInfo).catch(() => {});
  useEffect(() => { load(); const t = setInterval(load, 3000); return () => clearInterval(t); }, [api]); // eslint-disable-line
  if (!info) return null;
  const installed = new Set(info.installed.map((m: any) => m.file));
  const statOf = (f: string) => info.stats.find((s: any) => s.model === f);
  const dl = info.download;
  return (
    <div style={{ marginTop: 14 }}>
      <h3>음성 인식 모델</h3>
      <div className="notice">💡 추천: <b>{info.catalog.find((m: any) => m.file === info.recommendation.model)?.label ?? info.recommendation.model}</b> — {info.recommendation.reason}</div>
      <table>
        <thead><tr><th>모델</th><th>크기</th><th>측정 속도</th><th></th></tr></thead>
        <tbody>
          {info.catalog.map((m: any) => {
            const st = statOf(m.file);
            const isCur = info.current === m.file;
            return (
              <tr key={m.file}>
                <td>{m.label}{isCur && <b style={{ color: 'var(--c)' }}> · 사용 중</b>}</td>
                <td>{m.sizeMB}MB</td>
                <td>{st ? `말한 시간의 ${Math.round(st.avgRtf * 100)}% (${st.count}회)` : '측정 전'}</td>
                <td>
                  {isCur ? null : installed.has(m.file)
                    ? <button className="small" disabled={busy} onClick={async () => { setBusy(true); try { await api.setSttModel(m.file); toast(m.label + ' 모델로 바꿨습니다'); load(); } catch (e: any) { toast(e.message); } finally { setBusy(false); } }}>이 모델 사용</button>
                    : <button className="small" disabled={!!dl && !dl.done} onClick={() => api.downloadSttModel(m.file).then(load, (e) => toast(e.message))}>내려받기</button>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {dl && !dl.done && <div className="row"><label>{dl.model} 내려받는 중</label><div className="meter"><i style={{ width: `${dl.total ? Math.round((dl.received / dl.total) * 100) : 0}%` }} /></div></div>}
      {dl && dl.done && dl.error && <div className="error">{dl.error}</div>}
      <p className="subtitle">측정 속도가 낮을수록 빠릅니다. 대화할 때마다 실제 인식 시간을 재서 추천을 다시 계산합니다.</p>
      {info.wake && <WakeEngineRow api={api} wake={info.wake} reload={load} toast={toast} />}
    </div>
  );
}

/** 호출어("자비스") 대기 엔진: 가벼운 base 모델로 먼저 확인해 대기 중 CPU 사용을 줄임 */
function WakeEngineRow({ api, wake, reload, toast }: { api: JarvisApi; wake: any; reload: () => void; toast: (m: string) => void }) {
  const auto = wake.mode === 'auto';
  const s = wake.stats ?? { light: 0, confirm: 0, main: 0 };
  const total = s.light + s.confirm + s.main;
  const status = wake.light ? '가벼운 모델로 대기 중 (CPU 절약)' : !auto ? '주 모델로 대기 중' : wake.installed ? '주 모델로 대기 중 (주 모델이 이미 가벼운 모델)' : '가벼운 모델 없음 → 주 모델로 대기 중';
  return (
    <div style={{ marginTop: 10 }}>
      <div className="row">
        <label>호출어 대기</label>
        <span style={{ flex: 1 }}>{status}{total > 0 && ` · 확인 ${total}회 중 주 모델 사용 ${s.confirm + s.main}회`}</span>
        <button className="small" aria-pressed={auto} onClick={() => api.saveSettings({ voice: { wakeModel: auto ? 'same' : 'auto' } }).then(() => { toast(auto ? '호출어도 주 모델로 확인합니다' : '호출어는 가벼운 모델로 먼저 확인합니다'); reload(); }, (e) => toast(e.message))}>{auto ? '주 모델만 사용' : 'CPU 절약 사용'}</button>
        {auto && !wake.installed && <button className="small" onClick={() => api.downloadSttModel(wake.model).then(reload, (e) => toast(e.message))}>가벼운 모델 내려받기</button>}
      </div>
    </div>
  );
}

/** 알람·타이머·메모·허용된 프로그램 (PC 제어판과 iPhone 공용) */
export function AssistantCard({ api, reminders, memos, toast, desktop }: { api: JarvisApi; reminders: any[]; memos: any[]; toast: (m: string) => void; desktop: boolean }) {
  const [memo, setMemo] = useState('');
  const [label, setLabel] = useState('');
  const [time, setTime] = useState('07:00');
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  const err = (e: any) => toast(e.message);
  const fmt = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}시간 ${m}분` : m ? `${m}분 ${x}초` : `${x}초`; };
  const addAlarm = () => {
    const [h, m] = time.split(':').map(Number);
    const d = new Date(); d.setHours(h, m, 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    api.addReminder({ kind: 'alarm', label: label || '알람', due: d.getTime() }).then(() => { toast(`${d.getMonth() + 1}/${d.getDate()} ${time} 알람을 맞췄습니다`); setLabel(''); }, err);
  };
  return (
    <>
      <h3>⏰ 알람 · 타이머</h3>
      <div className="row">
        <input aria-label="알림 이름" placeholder="알림 이름 (선택)" value={label} onChange={(e) => setLabel(e.target.value)} style={{ flex: 1, minWidth: 160 }} />
        {[1, 5, 10, 30].map((min) => (
          <button key={min} className="small" onClick={() => api.addReminder({ kind: 'timer', label: label || `${min}분 타이머`, ms: min * 60000 }).then(() => { toast(`${min}분 타이머 시작`); setLabel(''); }, err)}>{min}분</button>
        ))}
      </div>
      <div className="row">
        <input type="time" aria-label="알람 시각" value={time} onChange={(e) => setTime(e.target.value)} style={{ minHeight: 50, fontSize: 20 }} />
        <button className="small" onClick={addAlarm}>알람 추가</button>
        {reminders.length > 0 && <button className="small" onClick={() => confirm('알림을 모두 취소할까요?') && api.clearReminders().catch(err)}>모두 취소</button>}
      </div>
      <table><tbody>
        {reminders.map((r) => (
          <tr key={r.id}>
            <td>{r.kind === 'timer' ? '⏱' : '⏰'} {r.label}</td>
            <td>{new Date(r.due).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
            <td className="value">{fmt(r.due - Date.now())} 남음</td>
            <td><button className="small" onClick={() => api.deleteReminder(r.id).catch(err)}>취소</button></td>
          </tr>
        ))}
        {!reminders.length && <tr><td className="subtitle">예약된 알림이 없습니다. "10분 뒤에 알려줘", "내일 아침 7시에 깨워줘"라고 말해 보세요.</td></tr>}
      </tbody></table>

      <h3 style={{ marginTop: 16 }}>📝 메모</h3>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (memo.trim()) api.addMemo(memo.trim()).then(() => setMemo(''), err); }}>
        <input aria-label="메모 내용" placeholder='메모 내용 (음성: "우유 사기 메모해줘")' value={memo} onChange={(e) => setMemo(e.target.value)} style={{ flex: 1 }} />
        <button className="small" type="submit">저장</button>
        {memos.length > 0 && <button className="small" type="button" onClick={() => confirm('메모를 모두 지울까요?') && api.clearMemos().catch(err)}>모두 지우기</button>}
      </form>
      <table><tbody>
        {memos.map((m) => (
          <tr key={m.id}><td>{m.text}</td><td className="subtitle">{new Date(m.created).toLocaleDateString('ko-KR')}</td>
            <td><button className="small" onClick={() => api.deleteMemo(m.id).catch(err)}>삭제</button></td></tr>
        ))}
        {!memos.length && <tr><td className="subtitle">메모가 없습니다.</td></tr>}
      </tbody></table>

      {desktop && (
        <>
          <h3 style={{ marginTop: 16 }}>💻 프로그램 열기 (허용된 프로그램만)</h3>
          <div className="row">
            {[['notepad', '메모장'], ['calc', '계산기'], ['paint', '그림판'], ['explorer', '파일 탐색기'], ['snip', '캡처 도구'], ['settings', 'Windows 설정']].map(([id, name]) => (
              <button key={id} className="small" onClick={() => api.openApp(id).then(() => toast(name + ' 열기'), err)}>{name}</button>
            ))}
          </div>
          <p className="subtitle">음성: "메모장 열어줘" → 자비스가 "메모장을 열까요?"라고 확인한 뒤 엽니다. 목록에 없는 프로그램이나 명령은 실행하지 않습니다.</p>
        </>
      )}
    </>
  );
}

/** 자비스의 기억: 보기·추가·수정·삭제, 오래된 대화 요약 (PC·iPhone 공용) */
export function MemoryCard({ api, memories, toast, allowSummary }: { api: JarvisApi; memories: any[]; toast: (m: string) => void; allowSummary: boolean }) {
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null);
  const [summary, setSummary] = useState<{ summary: string; count: number } | null>(null);
  const [del, setDel] = useState(false);
  const [busy, setBusy] = useState(false);
  const err = (e: any) => toast(e.message);
  useEffect(() => { if (allowSummary) api.historySummary().then(setSummary).catch(() => {}); }, [api, allowSummary]);
  return (
    <>
      <p className="subtitle">자비스가 기억하는 내용은 이 PC에만 저장되고 AI 답변에 반영됩니다. 대화 중 자기 이야기를 하시면 "기억해 둘까요?"라고 묻고, "응"이라고 하실 때만 저장합니다.</p>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (text.trim()) api.addMemory(text.trim()).then(() => setText(''), err); }}>
        <input aria-label="기억할 내용" placeholder='예: 내 이름은 동준이야 (음성: "…기억해")' value={text} onChange={(e) => setText(e.target.value)} style={{ flex: 1 }} />
        <button className="small" type="submit">기억하기</button>
      </form>
      <table><tbody>
        {memories.map((m) => (
          <tr key={m.id}>
            <td style={{ width: '70%' }}>
              {editing?.id === m.id
                ? <input aria-label="기억 수정" value={editing!.text} onChange={(e) => setEditing({ id: m.id, text: e.target.value })} style={{ width: '100%' }} />
                : <>{m.importance >= 2 ? '⭐ ' : ''}{m.text}</>}
            </td>
            <td style={{ whiteSpace: 'nowrap' }}>
              {editing?.id === m.id
                ? <button className="small" onClick={() => api.updateMemory(m.id, editing!.text).then(() => setEditing(null), err)}>저장</button>
                : <button className="small" onClick={() => setEditing({ id: m.id, text: m.text })}>수정</button>}
              {' '}<button className="small" onClick={() => api.deleteMemory(m.id).catch(err)}>삭제</button>
            </td>
          </tr>
        ))}
        {!memories.length && <tr><td className="subtitle">아직 기억하는 내용이 없습니다.</td></tr>}
      </tbody></table>
      {memories.length > 0 && <div className="row"><button className="small" onClick={() => confirm('기억을 모두 지울까요?') && api.clearMemories().catch(err)}>기억 모두 지우기</button></div>}
      {allowSummary && (
        <>
          <h3 style={{ marginTop: 16 }}>오래된 대화 요약</h3>
          <p className="subtitle">대화 기록 {summary?.count ?? 0}개. 최근 40개를 뺀 오래된 대화를 AI가 요약해 두면, 자비스가 예전 대화 내용을 기억합니다.</p>
          {summary?.summary && <div className="card" style={{ whiteSpace: 'pre-wrap' }}>{summary.summary}</div>}
          <div className="row">
            <label style={{ minWidth: 0 }}><input type="checkbox" checked={del} onChange={(e) => setDel(e.target.checked)} style={{ width: 26, height: 26 }} /> 요약한 원래 대화는 지우기</label>
            <button className="small" disabled={busy} onClick={async () => {
              if (del && !confirm('요약한 오래된 대화 기록을 지웁니다. 계속할까요?')) return;
              setBusy(true);
              try { const r = await api.summarizeHistory(del); toast(`대화 ${r.summarized}개를 요약했습니다${r.deleted ? ` (원문 ${r.deleted}개 삭제)` : ''}`); setSummary(await api.historySummary()); } catch (e: any) { toast(e.message); } finally { setBusy(false); }
            }}>{busy ? '요약 중…' : '지금 요약하기'}</button>
          </div>
        </>
      )}
    </>
  );
}

/** 아주 큰 글씨·고대비를 화면에 적용 */
export function useA11yTheme(theme: { largeText: boolean; highContrast: boolean }) {
  useEffect(() => {
    document.body.classList.toggle('large-text', !!theme.largeText);
    document.body.classList.toggle('high-contrast', !!theme.highContrast);
  }, [theme.largeText, theme.highContrast]);
}
