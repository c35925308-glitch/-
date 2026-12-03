// PC 제어판과 iPhone 앱이 함께 쓰는 React 구성요소
import React, { useEffect, useRef, useState } from 'react';
import type { AllSettings, VoiceSettings, ThemeSettings } from '../../shared/settings';
import { describeRepeat, normalizeRepeat, ruleDays } from '../../shared/reminders';
import { BARGE_MODES } from '../../shared/barge';
import { ENROLL_SENTENCES, proposeCorrections, bestWakeMatch, wakeWordWarnings, normalizeWakeWord, compact, type DictEntry } from '../../shared/korean';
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
      <Seg label="말하는 중 끼어들기" value={v.bargeIn} options={BARGE_MODES} onChange={(x) => save({ bargeIn: x })} />
      <p className="subtitle">자비스가 말하는 중에 "자비스, 그만" 또는 "자비스, (새 질문)"이라고 하면 멈추고 듣습니다. 스피커로는 자비스 목소리가 다시 마이크로 들어가 잘못 멈출 수 있어 기본은 이어폰·헤드셋일 때만 켜집니다.</p>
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
/** 반복 규칙 고르기: 반복 안 함 / 매일 / 평일 / 주말 / 요일 직접 */
export function RepeatPicker({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const days = ruleDays(value) ?? [];
  const custom = value.startsWith('days:');
  const names = ['일', '월', '화', '수', '목', '금', '토'];
  const setDay = (d: number) => {
    const next = days.includes(d) ? days.filter((x) => x !== d) : [...days, d];
    if (!next.length) return; // 요일을 하나도 안 고를 수는 없음 (반복을 끄려면 "반복 안 함")
    onChange(next.length ? normalizeRepeat(`days:${next.join(',')}`) || `days:${next.join(',')}` : '');
  };
  return (
    <>
      <select aria-label={label} value={custom ? 'custom' : value} onChange={(e) => onChange(e.target.value === 'custom' ? 'days:1' : e.target.value)}>
        <option value="">반복 안 함</option>
        <option value="daily">매일</option>
        <option value="weekdays">평일 (월~금)</option>
        <option value="weekends">주말 (토·일)</option>
        <option value="custom">요일 고르기</option>
      </select>
      {custom && (
        <span role="group" aria-label={label + ' 요일'} className="day-picks">
          {[1, 2, 3, 4, 5, 6, 0].map((d) => <button key={d} type="button" className={'small ' + (days.includes(d) ? 'on' : '')} aria-pressed={days.includes(d)} onClick={() => setDay(d)}>{names[d]}</button>)}
        </span>
      )}
    </>
  );
}

/** 알람이 울릴 때: "5분 뒤 다시" / "그만" (말로도 할 수 있음) */
export function RingBanner({ ring, api, onDone, toast }: { ring: { reminder: any; missed: boolean } | null; api: JarvisApi; onDone: () => void; toast: (m: string) => void }) {
  if (!ring) return null;
  const r = ring.reminder;
  return (
    <div className="ring-banner" role="alertdialog" aria-label="알람">
      <div className="ring-title">⏰ {ring.missed ? '놓친 알림' : '알림'} · {r.label}{r.repeat ? ` (${describeRepeat(r.repeat)})` : ''}</div>
      <div className="row">
        <button className="big" onClick={() => api.snoozeReminder(r.id, 5).then(() => { toast('5분 뒤에 다시 알려 드립니다'); onDone(); }, (e) => toast(e.message))}>⏰ 5분 뒤 다시</button>
        <button className="big" onClick={onDone}>그만</button>
      </div>
      <p className="subtitle">말로도 됩니다: "5분 뒤에 다시", "그만"</p>
    </div>
  );
}

const hhmm = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

export function AssistantCard({ api, reminders, memos, toast, desktop }: { api: JarvisApi; reminders: any[]; memos: any[]; toast: (m: string) => void; desktop: boolean }) {
  const [memo, setMemo] = useState('');
  const [label, setLabel] = useState('');
  const [time, setTime] = useState('07:00');
  const [repeat, setRepeat] = useState('');
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  const err = (e: any) => toast(e.message);
  const fmt = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}시간 ${m}분` : m ? `${m}분 ${x}초` : `${x}초`; };
  const addAlarm = () => {
    const [h, m] = time.split(':').map(Number);
    const d = new Date(); d.setHours(h, m, 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    api.addReminder({ kind: 'alarm', label: label || '알람', due: d.getTime(), repeat: repeat || undefined }).then(() => { toast(repeat ? `${describeRepeat(repeat)} ${time} 알람을 맞췄습니다` : `${d.getMonth() + 1}/${d.getDate()} ${time} 알람을 맞췄습니다`); setLabel(''); }, err);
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
        <RepeatPicker label="새 알람 반복" value={repeat} onChange={setRepeat} />
        <button className="small" onClick={addAlarm}>알람 추가</button>
        {reminders.length > 0 && <button className="small" onClick={() => confirm('알림을 모두 취소할까요?') && api.clearReminders().catch(err)}>모두 취소</button>}
      </div>
      <table><tbody>
        {reminders.map((r) => (
          <tr key={r.id}>
            <td>{r.kind === 'timer' ? '⏱' : '⏰'} {r.label}{r.repeat ? <span className="subtitle"> · {describeRepeat(r.repeat)}</span> : null}</td>
            <td>
              {r.kind === 'alarm'
                ? <input type="time" aria-label={`${r.label} 시각`} value={hhmm(r.due)} onChange={(e) => e.target.value && api.updateReminder(r.id, { time: e.target.value }).catch(err)} />
                : new Date(r.due).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
              {r.kind === 'alarm' && <RepeatPicker label={`${r.label} 반복`} value={r.repeat ?? ''} onChange={(v) => api.updateReminder(r.id, { repeat: v }).catch(err)} />}
            </td>
            <td className="value">{r.repeat ? '다음 ' : ''}{fmt(r.due - Date.now())} 남음</td>
            <td><button className="small" onClick={() => api.deleteReminder(r.id).catch(err)}>{r.repeat ? '끄기' : '취소'}</button></td>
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

const kb = (n: number) => (n >= 1024 ? `${(n / 1024).toFixed(1)}MB` : `${n}KB`);

/** 대화 기록 지우기 확인 (선택: 이전 백업에서도 지우기) */
export function ClearHistoryDialog({ api, count, desktop, onClose, toast }: { api: JarvisApi; count: number; desktop: boolean; onClose: () => void; toast: (m: string) => void }) {
  const [backups, setBackups] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="대화 기록 지우기" onClose={onClose}>
      <p>지금까지의 대화 <b>{count}개</b>와 자비스가 들은 말 원문, 예전 대화 요약을 지웁니다. 되돌릴 수 없습니다.</p>
      <p className="subtitle">기억, 메모, 발음 사전, 설정은 그대로 남습니다.</p>
      {desktop && (
        <label style={{ display: 'flex', gap: 12, alignItems: 'center', margin: '12px 0' }}>
          <input type="checkbox" checked={backups} onChange={(e) => setBackups(e.target.checked)} style={{ width: 28, height: 28 }} />
          이전 백업 파일에서도 대화를 지우기 (백업 파일은 남고, 그 안의 대화만 지움)
        </label>
      )}
      <button className="big danger" style={{ width: '100%' }} disabled={busy} onClick={async () => {
        setBusy(true);
        try {
          const r = await api.clearHistory(backups ? { backups: true, confirm: true } : {});
          toast(r.backups ? `대화 기록을 지웠습니다 (백업 ${r.backups.files}개에서도 지움)` : '대화 기록을 지웠습니다');
          onClose();
        } catch (e: any) { toast(e.message); } finally { setBusy(false); }
      }}>{backups ? '대화와 백업 속 대화 지우기' : '대화 기록 지우기'}</button>
    </Modal>
  );
}

/** 내 데이터: 위치·개수·백업 관리·내보내기·가져오기·초기화 (PC 전용) */
export function DataDialog({ api, onClose, toast }: { api: JarvisApi; onClose: () => void; toast: (m: string) => void }) {
  const [s, setS] = useState<any>(null);
  const [keep, setKeep] = useState(0);
  const [victims, setVictims] = useState<string[] | null>(null);
  const [exRec, setExRec] = useState(false);
  const [imp, setImp] = useState<{ text: string; preview: any } | null>(null);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [impRec, setImpRec] = useState(false);
  const [reset, setReset] = useState(0); // 0 = 닫힘, 1 = 첫 확인, 2 = 마지막 확인
  const [resetText, setResetText] = useState('');
  const [resetRec, setResetRec] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const load = () => api.dataSummary().then((x) => { setS(x); setKeep(x.backupKeep); }).catch((e) => toast(e.message));
  useEffect(() => { load(); }, []); // eslint-disable-line
  const err = (e: any) => toast(e.message);
  if (!s) return <Modal title="내 데이터" onClose={onClose}><p>불러오는 중…</p></Modal>;
  const c = s.counts;
  const changeKeep = async (k: number) => {
    setKeep(k);
    const p = await api.backupPreview(k).catch(() => ({ files: [] }));
    setVictims(p.files.length ? p.files : null);
    if (!p.files.length) { await api.setBackupKeep(k, false).then(() => { toast(k ? `백업을 최근 ${k}개만 보관합니다` : '백업을 모두 보관합니다'); load(); }, err); }
  };
  return (
    <Modal title="내 데이터" onClose={onClose}>
      <p className="subtitle">모든 데이터는 이 PC에만 있습니다.<br />저장 위치: <code style={{ wordBreak: 'break-all' }}>{s.dataDir}</code></p>
      <table><tbody>
        <tr><td>대화 기록</td><td>{c.history}개{c.hasSummary ? ' + 예전 대화 요약' : ''}</td></tr>
        <tr><td>들은 말 원문 (발음 학습용)</td><td>{c.recognitions}개 (최근 500개까지)</td></tr>
        <tr><td>기억</td><td>{c.memories}개</td></tr>
        <tr><td>메모</td><td>{c.memos}개</td></tr>
        <tr><td>발음 사전</td><td>{c.dictionary}개</td></tr>
        <tr><td>음성 녹음 (동의한 경우만)</td><td>{s.recordings.count}개 · {kb(s.recordings.sizeKB)}</td></tr>
        <tr><td>데이터베이스</td><td>{kb(s.dbSizeKB)}</td></tr>
        <tr><td>백업</td><td>{s.backups.length}개 · {kb(s.backupSizeKB)}</td></tr>
      </tbody></table>

      <h3>백업 보관</h3>
      <p className="subtitle">자비스를 켤 때마다 하루 1개씩 백업합니다. 대화를 지워도 이전 백업에는 남아 있을 수 있습니다.</p>
      <div className="row">
        <label>보관 개수</label>
        <select aria-label="백업 보관 개수" value={keep} onChange={(e) => changeKeep(Number(e.target.value))}>
          {[0, 3, 7, 14, 30].map((n) => <option key={n} value={n}>{n ? `최근 ${n}개` : '모두 보관 (기본)'}</option>)}
        </select>
      </div>
      {victims && (
        <div className="notice" role="alert">
          <p>다음 <b>{victims.length}개</b>의 오래된 백업 파일이 지워집니다:</p>
          <ul>{victims.slice(0, 10).map((f) => <li key={f}>{f}</li>)}{victims.length > 10 && <li>외 {victims.length - 10}개</li>}</ul>
          <div className="row">
            <button className="big danger" onClick={() => api.setBackupKeep(keep, true).then((r) => { toast(`백업 ${r.deleted.length}개를 지웠습니다`); setVictims(null); load(); }, err)}>지우고 저장</button>
            <button className="big" onClick={() => { setVictims(null); setKeep(s.backupKeep); }}>취소</button>
          </div>
        </div>
      )}

      <h3>내보내기 (PC를 옮길 때)</h3>
      <p className="subtitle">설정, 발음 사전, 기억, 메모, 목소리 정보를 파일 하나로 저장합니다. 대화 기록과 iPhone 연결 정보는 넣지 않습니다.</p>
      <label style={{ display: 'flex', gap: 12, alignItems: 'center' }}><input type="checkbox" checked={exRec} onChange={(e) => setExRec(e.target.checked)} style={{ width: 28, height: 28 }} /> 음성 녹음도 넣기 ({s.recordings.count}개)</label>
      <button className="big" style={{ width: '100%', marginTop: 8 }} onClick={async () => {
        try {
          const blob = await api.exportData(exRec);
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = `jarvis-data-${new Date().toISOString().slice(0, 10)}.json`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 5000);
          toast('내보내기 파일을 만들었습니다');
        } catch (e: any) { toast(e.message); }
      }}>💾 데이터 내보내기</button>

      <h3>가져오기</h3>
      <input ref={fileRef} type="file" accept=".json,application/json" aria-label="가져올 파일" style={{ display: 'none' }} onChange={async (e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        try { const text = await f.text(); setImp({ text, preview: await api.importPreview(text) }); } catch (er: any) { toast(er.message); }
      }} />
      <button className="big" style={{ width: '100%' }} onClick={() => fileRef.current?.click()}>📂 가져올 파일 고르기</button>
      {imp && (
        <div className="notice">
          <p>{imp.preview.exportedAt ? new Date(imp.preview.exportedAt).toLocaleString('ko-KR') + '에 만든 파일' : '자비스 데이터 파일'}: 발음 사전 {imp.preview.incoming.dictionary}개, 기억 {imp.preview.incoming.memories}개, 메모 {imp.preview.incoming.memos}개{imp.preview.incoming.recordings ? `, 녹음 ${imp.preview.incoming.recordings}개` : ''}</p>
          <Seg label="방식" value={mode} options={[['merge', '합치기'], ['replace', '바꾸기']]} onChange={setMode} />
          <p className="subtitle">{mode === 'merge'
            ? `지금 것은 그대로 두고 더합니다 (새 사전 ${imp.preview.merge.newDictionary}개, 바뀌는 사전 ${imp.preview.merge.changedDictionary}개, 새 기억 ${imp.preview.merge.newMemories}개). 설정은 바꾸지 않습니다.`
            : `지금 발음 사전 ${imp.preview.current.dictionary}개, 기억 ${imp.preview.current.memories}개, 메모 ${imp.preview.current.memos}개를 지우고 파일 내용으로 바꿉니다. 설정도 파일대로 바뀝니다.`}
            {' '}가져오기 전 지금 상태를 백업해 둡니다.</p>
          {imp.preview.incoming.recordings > 0 && <label style={{ display: 'flex', gap: 12, alignItems: 'center' }}><input type="checkbox" checked={impRec} onChange={(e) => setImpRec(e.target.checked)} style={{ width: 28, height: 28 }} /> 음성 녹음도 가져오기 (같은 이름의 파일은 덮어쓰지 않음)</label>}
          <div className="row">
            <button className={'big' + (mode === 'replace' ? ' danger' : '')} onClick={() => api.importData(imp.text, mode, impRec).then((r) => { toast(`가져왔습니다 (사전 ${r.dictionary}, 기억 ${r.memories}, 메모 ${r.memos})`); setImp(null); load(); }, err)}>{mode === 'merge' ? '합쳐서 가져오기' : '바꿔서 가져오기'}</button>
            <button className="big" onClick={() => setImp(null)}>취소</button>
          </div>
        </div>
      )}

      <h3>모든 데이터 초기화</h3>
      {reset === 0 && <button className="big danger" style={{ width: '100%' }} onClick={() => setReset(1)}>♻ 모든 데이터 초기화…</button>}
      {reset === 1 && (
        <div className="notice" role="alert">
          <p>대화 기록, 기억, 메모, 발음 사전, 목소리 정보, 알림, <b>iPhone 연결</b>, 설정이 모두 처음 상태가 됩니다.</p>
          <p className="subtitle">초기화 직전 상태는 백업 폴더에 따로 저장해 둡니다.</p>
          <label style={{ display: 'flex', gap: 12, alignItems: 'center' }}><input type="checkbox" checked={resetRec} onChange={(e) => setResetRec(e.target.checked)} style={{ width: 28, height: 28 }} /> 음성 녹음 파일({s.recordings.count}개)도 지우기</label>
          <div className="row"><button className="big danger" onClick={() => setReset(2)}>계속</button><button className="big" onClick={() => setReset(0)}>취소</button></div>
        </div>
      )}
      {reset === 2 && (
        <div className="notice" role="alert">
          <p>정말 초기화하려면 아래 칸에 <b>{RESET_TEXT}</b>라고 입력하세요.</p>
          <input aria-label="초기화 확인 문구" value={resetText} onChange={(e) => setResetText(e.target.value)} style={{ width: '100%' }} />
          <div className="row">
            <button className="big danger" disabled={resetText.trim() !== RESET_TEXT} onClick={() => api.resetAllData(resetText.trim(), resetRec).then((r) => { toast('모든 데이터를 초기화했습니다 (직전 상태 백업: ' + r.backup + ')'); setReset(0); setResetText(''); load(); }, err)}>초기화</button>
            <button className="big" onClick={() => { setReset(0); setResetText(''); }}>취소</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
const RESET_TEXT = '모든 데이터 초기화';

/** 업데이트 알림 (PC 전용): 켤지 묻기 → 새 버전 알림 → 사용자가 누를 때만 내려받기·설치 */
export function UpdateCard({ api, toast, invoke }: { api: JarvisApi; toast: (m: string) => void; invoke?: (ch: string) => Promise<any> }) {
  const [st, setSt] = useState<any>(null);
  const [notes, setNotes] = useState(false);
  const [later, setLater] = useState('');
  const load = () => api.updateStatus().then(setSt).catch(() => {});
  useEffect(() => { load(); }, []); // eslint-disable-line
  useEffect(() => { if (st?.state !== 'downloading') return; const t = setInterval(load, 1000); return () => clearInterval(t); }, [st?.state]); // eslint-disable-line
  if (!st) return null;
  const err = (e: any) => toast(e.message);
  const run = (p: Promise<any>) => p.then(setSt, err);
  const v = st.latest?.version;
  const mb = (n: number) => (n / 1048576).toFixed(1) + 'MB';
  const lu = st.lastUpdate;
  return (
    <div className="card" aria-live="polite">
      <h2>업데이트</h2>
      {lu && Date.now() - lu.at < 7 * 86400000 && (
        <div className={lu.ok ? 'notice' : 'error'}>{lu.ok ? `${lu.from} → ${lu.to} 업데이트를 마쳤습니다.` : `${lu.to} 버전이 정상으로 시작하지 않아 ${lu.from} 버전으로 되돌렸습니다.`}</div>
      )}
      {st.setting === 'unset' && (
        <>
          <p>새 버전이 나오면 알려 드릴까요? 하루 한 번 GitHub에 <b>최신 버전 번호만</b> 물어봅니다. 대화·음성·기기 정보는 보내지 않고, 설치는 직접 누를 때만 합니다.</p>
          <div className="row"><button className="big" onClick={() => run(api.updateSetting(true))}>알림 켜기</button><button className="big" onClick={() => run(api.updateSetting(false))}>켜지 않기</button></div>
        </>
      )}
      {st.setting !== 'unset' && (
        <div className="row">
          <label>현재 버전 {st.current}</label>
          <span style={{ flex: 1 }} className="subtitle">{st.setting === 'on' ? '하루 한 번 새 버전 확인' : '자동 확인 꺼짐'}{st.lastCheck ? ` · 마지막 확인 ${new Date(st.lastCheck).toLocaleString('ko-KR')}` : ''}</span>
          <button className="small" onClick={() => run(api.updateSetting(st.setting !== 'on'))}>{st.setting === 'on' ? '자동 확인 끄기' : '자동 확인 켜기'}</button>
          <button className="small" disabled={st.state === 'checking' || st.state === 'downloading'} onClick={() => run(api.updateCheck())}>지금 확인</button>
        </div>
      )}
      {st.state === 'latest' && <p className="subtitle">최신 버전을 쓰고 있습니다.</p>}
      {st.state === 'checking' && <p className="subtitle">확인 중…</p>}
      {(st.state === 'available' || st.state === 'downloading' || st.state === 'ready') && v && later !== v && (
        <div className="notice" role="status">
          <p style={{ fontSize: '1.2em' }}><b>새 버전 {v}이(가) 있습니다</b> {st.latest.size ? `(${mb(st.latest.size)})` : ''}</p>
          {notes && <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto' }}>{st.latest.notes || '바뀐 점 설명이 없습니다.'}</pre>}
          {st.state === 'downloading' && <div className="row"><label>내려받는 중</label><div className="meter" aria-label="내려받기 진행"><i style={{ width: `${st.progress?.total ? Math.round((st.progress.received / st.progress.total) * 100) : 0}%` }} /></div><button className="small" onClick={() => run(api.updateCancel())}>취소</button></div>}
          <div className="row">
            <button className="big" onClick={() => setNotes(!notes)}>{notes ? '바뀐 점 닫기' : '바뀐 점 보기'}</button>
            {st.state === 'available' && <button className="big" onClick={() => { setSt({ ...st, state: 'downloading', progress: { received: 0, total: st.latest.size } }); run(api.updateDownload()); }}>업데이트</button>}
            {st.state === 'ready' && <button className="big" onClick={() => invoke ? invoke('update:install').then((r) => r?.message && toast(r.message), err) : toast('PC 프로그램에서만 설치할 수 있습니다')}>지금 설치 (자비스 다시 시작)</button>}
            {st.state !== 'downloading' && <button className="big" onClick={() => setLater(v)}>나중에</button>}
          </div>
          {st.state === 'ready' && <p className="subtitle">내려받은 파일의 검증값(SHA256)을 확인했습니다. 설치 전에 데이터를 백업해 두었고, 새 버전이 정상으로 켜지지 않으면 자동으로 이전 버전으로 돌아갑니다.</p>}
        </div>
      )}
      {st.state === 'error' && <div className="error" role="alert">{st.error}</div>}
      {st.canRollback && <button className="small" onClick={() => invoke?.('update:rollback').then((r) => r?.message && toast(r.message), err)}>이전 버전으로 되돌리기</button>}
      <p className="subtitle">자비스는 유료 코드 서명을 쓰지 않아 Windows가 처음 실행할 때 &quot;알 수 없는 게시자&quot; 경고를 보여 줄 수 있습니다. 릴리스 페이지의 .sha256 검증값과 파일이 같은지 확인한 뒤 &quot;추가 정보 → 실행&quot;을 누르세요.</p>
    </div>
  );
}

const ENROLL_TIMES = 5;

/** 호출어: 바꾸기(경고), 내 목소리로 등록(5번 말하기), 잘못 깬 기록·거의 호출어 기록 보고 고치기 (PC 전용) */
export function WakeWordDialog({ engine, api, settings, onClose, toast }: { engine: JarvisEngine; api: JarvisApi; settings: AllSettings; onClose: () => void; toast: (m: string) => void }) {
  const current = settings.voice.wakeWords[0] ?? '자비스';
  const [word, setWord] = useState(current);
  const [keepJarvis, setKeepJarvis] = useState(settings.voice.wakeWords.includes('자비스') && current !== '자비스');
  const [step, setStep] = useState<'main' | 'enroll'>('main');
  const [tries, setTries] = useState<Array<{ heard: string; found: boolean; match: string; score: number }>>([]);
  const [busy, setBusy] = useState(false);
  const [accept, setAccept] = useState<Record<string, boolean>>({});
  const [log, setLog] = useState<Awaited<ReturnType<JarvisApi['wakeLog']>>>([]);
  const loadLog = () => api.wakeLog().then(setLog).catch(() => {});
  useEffect(() => { loadLog(); }, []); // eslint-disable-line
  const err = (e: any) => toast(e.message);
  const clean = normalizeWakeWord(word);
  const warnings = wakeWordWarnings(clean);
  const saveWord = () => {
    const words = keepJarvis && compact(clean) !== '자비스' ? [clean, '자비스'] : [clean];
    return api.saveSettings({ voice: { wakeWords: words } }).then(() => toast(`이제 "${clean}"(으)로 부르세요`), err);
  };
  // 등록: 들린 말 중 호출어와 비슷하지만 다르게 들린 발음을 사전 후보로
  const variants = [...new Map(tries.filter((t) => t.match && compact(t.match) !== compact(current) && t.score >= 0.45).map((t) => [t.match, t])).values()];
  const record = async () => {
    setBusy(true);
    try {
      const r = await engine.recordOnce({ pauseSeconds: 1.2, timeoutMs: 10000, mode: 'wake-test' }); // 실제 호출어 확인과 같은 방식, 기록에는 남기지 않음
      const m = bestWakeMatch(r.result.raw || r.result.text, current);
      setTries((x) => [...x, { heard: r.result.raw || r.result.text, found: r.result.wake.found, match: m.heard, score: m.score }]);
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  };
  const saveVariants = async () => {
    const chosen = variants.filter((v) => accept[v.match] !== false);
    for (const v of chosen) await api.addDictionary(v.match, current).catch(err);
    toast(`발음 ${chosen.length}개를 "${current}"(으)로 알아듣도록 저장했습니다`);
    setStep('main'); setTries([]);
  };
  const acceptNear = async (id: number, heard: string) => {
    const m = bestWakeMatch(heard, current);
    if (!m.heard) return;
    await api.addDictionary(m.heard, current).then(() => toast(`"${m.heard}"도 호출어로 알아듣겠습니다`), err);
    await api.clearWakeLog(id); loadLog();
  };
  const neverWake = async (id: number, heard: string) => {
    const m = bestWakeMatch(heard, current);
    const what = m.heard || heard;
    // 호출어를 정확히 말한 것이면 빼지 않음 (빼면 "자비스"에 아예 깨지 않게 됨) → 기록만 지움
    if (settings.voice.wakeWords.some((w) => compact(w) === compact(what))) {
      toast(`"${what}"은 호출어 그대로라 뺄 수 없습니다. 기록만 지웠습니다.`);
      await api.clearWakeLog(id); loadLog();
      return;
    }
    await api.saveSettings({ voice: { wakeExclude: [...settings.voice.wakeExclude, what] } }).then(() => toast(`"${what}"에는 깨어나지 않겠습니다`), err);
    // 같은 발음을 호출어로 알아듣게 저장해 둔 사전 항목이 있으면 함께 지움 (서로 반대되는 설정이 남지 않게)
    const dict = await api.dictionary().catch(() => [] as DictEntry[]);
    for (const d of dict) if (compact(d.heard) === compact(what) && settings.voice.wakeWords.some((w) => compact(w) === compact(d.intended)) && d.id) await api.deleteDictionary(d.id).catch(() => {});
    await api.clearWakeLog(id); loadLog();
  };
  if (step === 'enroll') {
    const done = tries.length >= ENROLL_TIMES;
    return (
      <Modal title={`호출어 등록 (${Math.min(tries.length + 1, ENROLL_TIMES)}/${ENROLL_TIMES})`} onClose={onClose}>
        {!done ? (
          <>
            <p className="subtitle">평소에 부르듯이 한 번 말해 주세요.</p>
            <div style={{ fontSize: 34, fontWeight: 800, color: 'var(--c)', margin: '16px 0' }}>{current}</div>
            <button className="big" style={{ width: '100%' }} disabled={busy} onClick={record}>{busy ? '듣는 중…' : '🎤 말하기'}</button>
          </>
        ) : (
          <>
            <p><b>{ENROLL_TIMES}번 중 {tries.filter((t) => t.found).length}번</b> 바로 알아들었습니다.</p>
            {variants.length > 0 ? (
              <>
                <p className="subtitle">이렇게도 들렸습니다. 이 발음도 호출어로 알아들을까요?</p>
                {variants.map((v) => (
                  <label key={v.match} style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                    <input type="checkbox" checked={accept[v.match] !== false} onChange={(e) => setAccept((a) => ({ ...a, [v.match]: e.target.checked }))} style={{ width: 28, height: 28 }} /> “{v.match}” → “{current}”
                  </label>
                ))}
                <button className="big" style={{ width: '100%', marginTop: 10 }} onClick={saveVariants}>저장</button>
              </>
            ) : <p className="subtitle">다르게 들린 발음이 없습니다. 지금 그대로 잘 알아듣습니다.</p>}
            <button className="big" style={{ width: '100%', marginTop: 8 }} onClick={() => { setStep('main'); setTries([]); }}>닫기</button>
          </>
        )}
        {tries.length > 0 && <div className="subtitle" style={{ marginTop: 10 }}>{tries.map((t, k) => <div key={k}>{k + 1}. “{t.heard || '(인식 안 됨)'}” {t.found ? '✓' : '✗'}</div>)}</div>}
      </Modal>
    );
  }
  return (
    <Modal title="호출어" onClose={onClose}>
      <div className="row">
        <label htmlFor="wake-word">부르는 이름</label>
        <input id="wake-word" aria-label="호출어" value={word} onChange={(e) => setWord(e.target.value)} style={{ flex: 1 }} />
      </div>
      {warnings.map((w) => <div key={w} className="notice" role="alert">⚠ {w}</div>)}
      {compact(clean) !== '자비스' && (
        <label style={{ display: 'flex', gap: 12, alignItems: 'center', margin: '8px 0' }}>
          <input type="checkbox" checked={keepJarvis} onChange={(e) => setKeepJarvis(e.target.checked)} style={{ width: 28, height: 28 }} /> "자비스"라고 불러도 계속 깨어나기
        </label>
      )}
      <button className="big" style={{ width: '100%' }} disabled={!clean} onClick={saveWord}>호출어 저장</button>

      <h3>내 목소리로 호출어 등록</h3>
      <p className="subtitle">"{current}"를 {ENROLL_TIMES}번 말하면, 다르게 들린 발음도 호출어로 알아듣도록 발음 사전에 저장합니다. 소리 파일은 녹음 저장에 동의한 경우에만 남습니다.</p>
      <button className="big" style={{ width: '100%' }} onClick={() => { setTries([]); setStep('enroll'); }}>🎤 등록 시작</button>

      <h3>호출어 기록</h3>
      <p className="subtitle">잘못 깨어났을 때 "방금은 부른 게 아니야"라고 말하면 여기에 남습니다. 호출어와 비슷했지만 알아듣지 않은 말, 자비스가 말하는 중에 "자비스"로 들려 멈춘 말도 남습니다 (최근 200개, 대화 기록을 지우면 함께 지워짐).</p>
      {log.some((l) => l.kind === 'barge') && <p className="subtitle">말하는 중 멈춤: {log.filter((l) => l.kind === 'barge').length}번 · 부르지 않았는데 멈췄다면 "이 말에는 멈추지 않기"를 누르세요.</p>}
      {log.length === 0 && <p className="subtitle">기록이 없습니다.</p>}
      {log.slice(0, 30).map((l) => (
        <div key={l.id} className="row" style={{ flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 180 }}>{l.kind === 'false' ? '잘못 깸' : l.kind === 'barge' ? '말하는 중 멈춤' : '거의 호출어'} · “{l.heard}” <small className="subtitle">{new Date(l.ts).toLocaleString('ko-KR')}</small></span>
          {l.kind === 'near'
            ? <button className="small" onClick={() => acceptNear(l.id, l.heard)}>호출어로 인정</button>
            : <button className="small" onClick={() => neverWake(l.id, l.heard)}>{l.kind === 'barge' ? '이 말에는 멈추지 않기' : '이 말에는 깨지 않기'}</button>}
          <button className="small" onClick={() => api.clearWakeLog(l.id).then(loadLog, err)}>지우기</button>
        </div>
      ))}
      {log.length > 0 && <button className="small" onClick={() => api.clearWakeLog().then(loadLog, err)}>기록 모두 지우기</button>}
      {settings.voice.wakeExclude.length > 0 && (
        <>
          <h3>깨어나지 않을 말</h3>
          {settings.voice.wakeExclude.map((x) => (
            <div key={x} className="row"><span style={{ flex: 1 }}>“{x}”</span><button className="small" onClick={() => api.saveSettings({ voice: { wakeExclude: settings.voice.wakeExclude.filter((y) => y !== x) } }).then(() => toast(`"${x}" 제외를 풀었습니다`), err)}>다시 인정</button></div>
          ))}
        </>
      )}
    </Modal>
  );
}
