// iPhone 자비스 (PWA). Windows PC가 AI 서버 역할을 한다.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './ui/styles.css';
import { JarvisApi, ApiError } from './engine/api';
import { JarvisEngine, STATE_LABEL, type JarvisState } from './engine/conversation';
import { Hologram } from './ui/hologram';
import { DEFAULT_SETTINGS, type AllSettings } from '../shared/settings';
import type { DictEntry } from '../shared/korean';
import { GUIDE_TEXT } from '../shared/a11y';
import { useToast, Modal, VoiceControls, ThemeControls, DictionaryDialog, RecognitionTestDialog, EnrollDialog, PronunciationTuneDialog, HistoryView, TextAsk, AssistantCard, MemoryCard, useA11yTheme } from './ui/components';

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});

const params = new URLSearchParams(location.search);

function Pairing({ onPaired }: { onPaired: (token: string) => void }) {
  const code = params.get('pair');
  const [name, setName] = useState('내 iPhone');
  const [err, setErr] = useState('');
  const [manual, setManual] = useState(code ?? '');
  const pair = async (c: string) => {
    setErr('');
    try {
      const r = await new JarvisApi(null).json('/api/pair', { method: 'POST', body: JSON.stringify({ code: c, name }) });
      localStorage.setItem('jarvis-token', r.token);
      history.replaceState(null, '', location.pathname);
      onPaired(r.token);
    } catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="app">
      <div className="title" style={{ fontSize: 34, textAlign: 'center', margin: '30px 0 10px' }}>J.A.R.V.I.S</div>
      <div className="card">
        <h2>iPhone 등록</h2>
        <p>PC 자비스 제어판에서 <b>"QR코드 표시"</b>를 누르고, iPhone 카메라로 QR코드를 찍으면 자동으로 이 화면이 열립니다.</p>
        <div className="row"><label>기기 이름</label><input aria-label="기기 이름" value={name} onChange={(e) => setName(e.target.value)} style={{ flex: 1 }} /></div>
        <div className="row"><label>연결 코드 6자리</label><input aria-label="연결 코드" inputMode="numeric" value={manual} onChange={(e) => setManual(e.target.value.replace(/\D/g, '').slice(0, 6))} style={{ flex: 1, letterSpacing: 6 }} /></div>
        <button className="big" style={{ width: '100%' }} disabled={manual.length !== 6} onClick={() => pair(manual)}>이 iPhone을 자비스에 등록</button>
        {err && <div className="error">{err}</div>}
      </div>
    </div>
  );
}

function Main({ token, onRevoked }: { token: string; onRevoked: () => void }) {
  const api = useMemo(() => new JarvisApi(token), [token]);
  const engine = useMemo(() => new JarvisEngine(api), [api]);
  // 자동 테스트용: ?debug=1 로 열었을 때만 엔진을 노출
  useEffect(() => { if (params.has('debug')) (window as any).__jarvis = engine; }, [engine]);
  const [s, setS] = useState<AllSettings>(DEFAULT_SETTINGS);
  const [dict, setDict] = useState<DictEntry[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [server, setServer] = useState<'checking' | 'ok' | 'down'>('checking');
  const [state, setState] = useState<JarvisState>('off');
  const [sub, setSub] = useState('');
  const [started, setStarted] = useState(false);
  const [dialog, setDialog] = useState<null | 'settings' | 'dict' | 'test' | 'enroll' | 'tune' | 'disconnect' | 'assistant' | 'memory'>(null);
  const [voices, setVoices] = useState<any[]>([]);
  const [health, setHealth] = useState<any>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const holo = useRef<Hologram>();
  const toast = useToast();
  const wantMic = useRef(false);
  const [micOn, setMicOn] = useState(false);
  const [reminders, setReminders] = useState<any[]>([]);
  const [memos, setMemos] = useState<any[]>([]);
  const [memories, setMemories] = useState<any[]>([]);
  const startedRef = useRef(false);
  const [guiding, setGuiding] = useState(false);
  useA11yTheme(s.theme);

  useEffect(() => {
    holo.current = new Hologram(canvas.current!, { levels: () => engine.getLevels(), spectrum: () => engine.audio.spectrum() }, DEFAULT_SETTINGS.theme);
    holo.current.setVisibleImmediate(true);
    const offs = [
      engine.on('state', ({ state }) => { setState(state); if (holo.current) holo.current.state = state; ws.send({ type: 'state', state }); }),
      engine.on('wake', () => holo.current?.appear()),
      engine.on('transcript', (r) => r.text && setSub('나: ' + r.text)),
      engine.on('waiting', (w) => setSub(`나: ${w.text || '…'}  (계속 말씀하세요 · 최대 ${w.seconds}초)`)),
      engine.on('speaking', (t) => setSub(t)),
      engine.on('error', (m) => toast.show(m)),
      engine.on('mic', (on) => { wantMic.current = on; setMicOn(on); }),
    ];
    const ws = api.connect((m) => {
      if (m.type === 'revoked') return onRevoked();
      if (m.type === 'hello' || m.type === 'settings' || m.type === 'sync') {
        const ns = { ...m.settings, _profile: m.profile };
        setS(ns); engine.applySettings(ns); holo.current?.setTheme(ns.theme);
        document.documentElement.style.setProperty('--c', ns.theme.color);
        if (m.dictionary) setDict(m.dictionary);
        if (m.history) setHistory(m.history);
      }
      if (m.type === 'hello') { setReminders(m.reminders ?? []); setMemos(m.memos ?? []); setMemories(m.memories ?? []); }
      if (m.type === 'memories') setMemories(m.memories);
      if (m.type === 'reminders') setReminders(m.reminders);
      if (m.type === 'memos') setMemos(m.memos);
      if (m.type === 'reminder') {
        setSub('⏰ ' + m.reminder.label);
        // 화면을 눌러 소리가 켜진 상태에서만 음성으로 알림 (iOS 정책)
        if (startedRef.current) engine.announce(m.reminder, m.missed); else toast.show('⏰ 알림: ' + m.reminder.label);
      }
      if (m.type === 'dictionary') setDict(m.dictionary);
      if (m.type === 'history') setHistory((h) => [...h.slice(-199), m.row]);
      if (m.type === 'history-cleared') setHistory([]);
      if (m.type === 'notice') toast.show((m.level === 'warn' ? '⚠ ' : '✔ ') + m.message);
      if (m.type === 'emergency-stop') engine.emergencyStop();
    }, (c) => setServer(c ? 'ok' : 'down'));
    // 서버 상태 확인 (연결 불가를 정확하게 안내)
    const check = () => api.health().then((h) => { setServer('ok'); setHealth(h); }).catch((e) => {
      if (e instanceof ApiError && e.status === 401) onRevoked(); else setServer('down');
    });
    check();
    const t = setInterval(check, 8000);
    api.voices().then(setVoices).catch(() => {});
    // 화면이 꺼지거나 다른 앱으로 가면 iOS 정책상 마이크를 끄고, 돌아오면 다시 켠다
    let hiddenAt = 0;
    const vis = () => {
      if (document.hidden) { hiddenAt = Date.now(); const was = engine.audio.micOn; engine.standby(false); engine.micOff(); wantMic.current = was; return; }
      if (wantMic.current && started) engine.micOn().catch(() => {});
      // 오래 꺼져 있었으면(잠금·절전) 연결과 서버 엔진도 다시 확인
      if (hiddenAt && Date.now() - hiddenAt > 20000) { ws.reconnect(); api.resume().catch(() => {}); check(); }
      hiddenAt = 0;
    };
    document.addEventListener('visibilitychange', vis);
    return () => { offs.forEach((f) => f()); ws.close(); clearInterval(t); document.removeEventListener('visibilitychange', vis); holo.current?.dispose(); };
  }, [api, engine]); // eslint-disable-line

  /** iOS는 사용자가 화면을 눌러야 소리/마이크를 켤 수 있다 */
  const start = async () => {
    try {
      await engine.audio.resume();
      await engine.micOn();
      setStarted(true);
      startedRef.current = true;
      let guided = false;
      try { guided = !!localStorage.getItem('jarvis-guided'); localStorage.setItem('jarvis-guided', '1'); } catch { /* */ }
      if (!guided && params.get('listen') !== '1' && !params.has('noguide')) { setGuiding(true); engine.speak(GUIDE_TEXT).finally(() => { setGuiding(false); if (engine.state === 'speaking') engine.standby(false); }); }
      if (params.get('listen') === '1') { window.history.replaceState(null, '', location.pathname); await engine.wake(); }
    } catch (e: any) { toast.show('마이크를 켤 수 없습니다: ' + e.message); }
  };

  const save = async <K extends keyof AllSettings>(section: K, patch: Partial<AllSettings[K]>) => {
    try { const n = await api.saveSettings({ [section]: patch } as any); setS(n); engine.applySettings(n); holo.current?.setTheme(n.theme); } catch (e: any) { toast.show(e.message); }
  };

  // 연결 끊김 안내는 화면 위에 덮어서 표시한다 (아래 화면을 지우면 홀로그램 캔버스가 사라져 재연결 후 빈 화면이 됨)
  const downNotice = server === 'down' && (
      <div className="app" style={{ position: 'fixed', inset: 0, zIndex: 40, overflow: 'auto', maxWidth: 'none', background: 'var(--bg)' }}>
        <div className="title" style={{ textAlign: 'center', margin: '30px 0' }}>J.A.R.V.I.S</div>
        <div className="error" role="alert">
          <h2 style={{ color: '#fecaca' }}>PC 자비스 서버에 연결할 수 없습니다</h2>
          <ul>
            <li>Windows PC가 켜져 있고 자비스가 실행 중인지 확인하세요.</li>
            <li>iPhone과 PC가 같은 와이파이에 있는지, 또는 VPN(Tailscale)이 켜져 있는지 확인하세요.</li>
            <li>PC가 절전 모드이면 깨워 주세요.</li>
          </ul>
          <p className="subtitle">자동으로 다시 연결을 시도하고 있습니다…</p>
        </div>
        <button className="big" style={{ width: '100%' }} onClick={() => location.reload()}>다시 연결</button>
      </div>
  );

  const busy = state === 'listening' || state === 'speaking' || state === 'thinking' || state === 'waking';
  return (
    <div className="app" style={{ paddingTop: 'max(12px, env(safe-area-inset-top))' }}>
      {downNotice}
      <div style={{ position: 'relative', height: '46vh', minHeight: 300 }}>
        <canvas ref={canvas} style={{ width: '100%', height: '100%', display: 'block' }} aria-hidden="true" />
        <div style={{ position: 'absolute', top: 6, left: 0, right: 0, textAlign: 'center', letterSpacing: '.2em', color: 'var(--c)', fontWeight: 700 }}>
          {engine.stateLabel(state)}
        </div>
      </div>
      <div style={{ minHeight: 64, textAlign: 'center', fontSize: 22, padding: '0 8px' }} aria-live="polite">{sub}</div>
      {guiding && <button className="big" style={{ width: '100%', marginBottom: 12 }} onClick={() => { engine.interruptSpeech(); setGuiding(false); }}>⏭ 안내 건너뛰기</button>}
      {health && !health.ai?.ok && <div className="notice">⚠ {health.ai.detail}</div>}
      {health && !health.stt?.ok && <div className="notice">⚠ {health.stt.detail}</div>}

      {!started ? (
        <button className="big" style={{ width: '100%', minHeight: 110, fontSize: 28 }} onClick={start}>
          {params.get('listen') === '1' ? '🎤 탭하여 자비스와 대화' : '▶ 탭하여 자비스 시작'}
        </button>
      ) : (
        <div className="grid">
          <button className={'big wide ' + (busy ? 'on' : '')} style={{ minHeight: 96, fontSize: 26 }} onClick={() => (busy ? engine.standby() : engine.wake())}>{busy ? '⏸ 대화 끝내기' : '💬 대화하기'}</button>
          <button className={'big ' + (micOn ? 'on' : '')} onClick={() => (micOn ? engine.micOff() : engine.micOn().catch((e) => toast.show(e.message)))}>{micOn ? '🎤 마이크 끄기' : '🎤 마이크 켜기'}</button>
          <button className="big" onClick={() => engine.standby()}>대기 모드</button>
          <button className="big danger wide" onClick={() => { engine.emergencyStop(); api.emergencyStop().catch(() => {}); }}>⛔ 긴급 정지</button>
        </div>
      )}
      <TextAsk onAsk={(t) => { if (!started) start(); engine.ask(t); }} />

      <div className="card" style={{ marginTop: 14 }}>
        <div className="grid">
          <button className="big" onClick={() => setDialog('assistant')}>⏰ 알람 · 메모 ({reminders.length + memos.length})</button>
          <button className="big" onClick={() => setDialog('memory')}>🧠 자비스의 기억 ({memories.length})</button>
          <button className="big" onClick={() => setDialog('settings')}>⚙ 음성·디자인 설정</button>
          <button className="big" onClick={() => setDialog('enroll')}>🧑 내 목소리 등록</button>
          <button className="big" onClick={() => setDialog('test')}>🧪 음성 인식 테스트</button>
          <button className="big" onClick={() => setDialog('tune')}>🗣 개인 발음 맞춤</button>
          <button className="big" onClick={() => setDialog('dict')}>📖 발음 사전</button>
          <button className="big" onClick={() => api.sync().then(() => toast.show('동기화 완료'), (e) => toast.show(e.message))}>🔄 설정 동기화</button>
          <button className="big" onClick={() => setDialog('disconnect')}>🔌 연결 해제</button>
        </div>
      </div>
      <div className="card"><h2>대화 기록</h2><HistoryView items={history} /></div>

      {dialog === 'settings' && (
        <Modal title="음성 · 디자인 설정" onClose={() => setDialog(null)}>
          <VoiceControls v={s.voice} voices={voices} save={(p) => save('voice', p)} onPreview={(p) => engine.speak('안녕하세요. 저는 자비스입니다.', p)} />
          <ThemeControls t={s.theme} save={(p) => save('theme', p)} />
          <div className="row"><button className="small" onClick={() => engine.speak(GUIDE_TEXT)}>❓ 사용법 다시 듣기</button></div>
          <p className="subtitle">설정은 PC와 자동으로 동기화됩니다.</p>
        </Modal>
      )}
      {dialog === 'memory' && <Modal title="자비스의 기억" onClose={() => setDialog(null)}><MemoryCard api={api} memories={memories} toast={toast.show} allowSummary={false} /></Modal>}
      {dialog === 'assistant' && <Modal title="알람 · 메모" onClose={() => setDialog(null)}><AssistantCard api={api} reminders={reminders} memos={memos} toast={toast.show} desktop={false} /></Modal>}
      {dialog === 'dict' && <DictionaryDialog api={api} dictionary={dict} onClose={() => setDialog(null)} toast={toast.show} />}
      {dialog === 'test' && <RecognitionTestDialog engine={engine} onClose={() => setDialog(null)} onFix={() => setDialog('tune')} />}
      {dialog === 'enroll' && <EnrollDialog engine={engine} api={api} onClose={() => setDialog(null)} toast={toast.show} />}
      {dialog === 'tune' && <PronunciationTuneDialog api={api} onClose={() => setDialog(null)} toast={toast.show} />}
      {dialog === 'disconnect' && (
        <Modal title="연결 해제" onClose={() => setDialog(null)}>
          <p>이 iPhone의 등록을 해제합니다. 다시 쓰려면 PC에서 QR코드로 다시 연결해야 합니다.</p>
          <button className="big danger" style={{ width: '100%' }} onClick={async () => {
            engine.emergencyStop();
            await api.removeDevice('me').catch(() => {});
            onRevoked();
          }}>연결 해제</button>
        </Modal>
      )}
      {toast.node}
    </div>
  );
}

function App() {
  const [token, setToken] = useState<string | null>(() => { try { return localStorage.getItem('jarvis-token'); } catch { return null; } });
  // 새 QR 코드로 들어오면(재등록) 등록 화면을 먼저 보여준다
  const [pairing, setPairing] = useState(() => !!params.get('pair'));
  if (!token || pairing) return <Pairing onPaired={(t) => { params.delete('pair'); setPairing(false); setToken(t); }} />;
  return <Main token={token} onRevoked={() => { localStorage.removeItem('jarvis-token'); setToken(null); }} />;
}

createRoot(document.getElementById('root')!).render(<App />);
