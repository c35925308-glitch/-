// iPhone 자비스 (PWA). Windows PC가 AI 서버 역할을 한다.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './ui/styles.css';
import { JarvisApi } from './engine/api';
import { JarvisEngine, STATE_LABEL, type JarvisState } from './engine/conversation';
import { Hologram } from './ui/hologram';
import { DEFAULT_SETTINGS, type AllSettings } from '../shared/settings';
import type { DictEntry } from '../shared/korean';
import { GUIDE_TEXT } from '../shared/a11y';
import { CheckHelper, measureMicLevel } from './ui/check-helper';
import { diagnoseDown, DOWN_TEXT, retryDelayMs, agoText, cleanAskParam, shortcutUrls, type DownReason } from '../shared/connection';
import { useToast, Modal, VoiceControls, ThemeControls, DictionaryDialog, RecognitionTestDialog, EnrollDialog, PronunciationTuneDialog, HistoryView, TextAsk, AssistantCard, RingBanner, MemoryCard, useA11yTheme } from './ui/components';

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});

const params = new URLSearchParams(location.search);
// 단축어 등으로 주소에 담겨 온 질문: 화면에 채워 두기만 하고, "보내기"를 눌러야 보낸다
const askFromUrl = cleanAskParam(params.get('ask'));
if (params.has('ask')) { params.delete('ask'); const q = params.toString(); history.replaceState(null, '', location.pathname + (q ? '?' + q : '')); }

function Pairing({ onPaired, notice }: { onPaired: (token: string) => void; notice?: DownReason | null }) {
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
        {notice === 'revoked' && (
          <div className="error big-notice" role="alert">
            <h2>{DOWN_TEXT.revoked.title}</h2>
            <ul>{DOWN_TEXT.revoked.tips.map((t) => <li key={t}>{t}</li>)}</ul>
          </div>
        )}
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

function Main({ token, onRevoked }: { token: string; onRevoked: (why?: DownReason) => void }) {
  const api = useMemo(() => new JarvisApi(token), [token]);
  const engine = useMemo(() => new JarvisEngine(api), [api]);
  // 자동 테스트용: ?debug=1 로 열었을 때만 엔진을 노출
  useEffect(() => { if (params.has('debug')) (window as any).__jarvis = engine; }, [engine]);
  const [s, setS] = useState<AllSettings>(DEFAULT_SETTINGS);
  const [dict, setDict] = useState<DictEntry[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  // 연결이 끊겼을 때: 가능성이 큰 이유, 끊긴 시각, 시도 횟수, 다음 시도 시각
  const [down, setDown] = useState<null | { reason: DownReason; since: number; attempts: number; nextAt: number }>(null);
  const lastOk = useRef(Date.now());
  const retryNow = useRef<() => void>(() => {});
  const [now, setNow] = useState(Date.now());
  const [ask, setAsk] = useState(askFromUrl);
  const [state, setState] = useState<JarvisState>('off');
  const [sub, setSub] = useState('');
  const [started, setStarted] = useState(false);
  const [dialog, setDialog] = useState<null | 'check' | 'shortcut' | 'settings' | 'dict' | 'test' | 'enroll' | 'tune' | 'disconnect' | 'assistant' | 'memory'>(null);
  const [voices, setVoices] = useState<any[]>([]);
  const [health, setHealth] = useState<any>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const holo = useRef<Hologram>();
  const toast = useToast();
  // 울리는 알람: "5분 뒤 다시" / "그만" 버튼 (1분 뒤 자동으로 닫힘)
  const [ring, setRing] = useState<{ reminder: any; missed: boolean } | null>(null);
  useEffect(() => { if (!ring) return; const t = setTimeout(() => setRing(null), 60000); return () => clearTimeout(t); }, [ring]);
  const wantMic = useRef(false);
  const [micOn, setMicOn] = useState(false);
  const [reminders, setReminders] = useState<any[]>([]);
  const [memos, setMemos] = useState<any[]>([]);
  const [memories, setMemories] = useState<any[]>([]);
  const startedRef = useRef(false);
  const [guiding, setGuiding] = useState(false);
  const [needTap, setNeedTap] = useState(false);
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
      if (m.type === 'revoked') return onRevoked('revoked');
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
        setRing({ reminder: m.reminder, missed: !!m.missed });
        // 화면을 눌러 소리가 켜진 상태에서만 음성으로 알림 (iOS 정책)
        if (startedRef.current) engine.announce(m.reminder, m.missed); else toast.show('⏰ 알림: ' + m.reminder.label);
      }
      if (m.type === 'dictionary') setDict(m.dictionary);
      if (m.type === 'history') setHistory((h) => [...h.slice(-199), m.row]);
      if (m.type === 'history-cleared') setHistory([]);
      if (m.type === 'notice') toast.show((m.level === 'warn' ? '⚠ ' : '✔ ') + m.message);
      if (m.type === 'emergency-stop') engine.emergencyStop();
    }, (c) => { if (c) check(); else schedule(400); });
    // 서버 상태 확인: 끊기면 이유를 추정해 보여 주고, 2초부터 15초까지 간격을 늘리며 자동으로 다시 시도
    let attempts = 0, timer: ReturnType<typeof setTimeout> | undefined, stopped = false, checking = false;
    const schedule = (ms: number) => { clearTimeout(timer); if (!stopped) timer = setTimeout(check, ms); };
    const check = async () => {
      if (checking || stopped) return;
      checking = true; clearTimeout(timer);
      const p = await api.probe();
      checking = false;
      if (stopped) return;
      const reason = diagnoseDown(p);
      if (!reason) {
        const wasDown = attempts > 0;
        attempts = 0; lastOk.current = Date.now(); setDown(null); setHealth(p.body);
        if (wasDown) ws.reconnect();
        return schedule(8000);
      }
      if (reason === 'revoked') return onRevoked('revoked');
      const delay = retryDelayMs(attempts++);
      setDown((d) => ({ reason, since: d?.since ?? Date.now(), attempts, nextAt: Date.now() + delay }));
      schedule(delay);
    };
    retryNow.current = () => { ws.reconnect(); check(); };
    check();
    const onOnline = () => { ws.reconnect(); check(); };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', check);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    api.voices().then(setVoices).catch(() => {});
    // 화면이 꺼지거나 다른 앱으로 가면 iOS 정책상 마이크를 끄고, 돌아오면 다시 켠다
    let hiddenAt = 0;
    const vis = () => {
      if (document.hidden) { hiddenAt = Date.now(); const was = engine.audio.micOn; engine.standby(false); engine.micOff(); wantMic.current = was; return; }
      // 돌아오면: iOS가 백그라운드에서 끊은 연결을 바로 다시 맺고 서버 상태를 확인
      ws.reconnect(); check();
      // 오래 꺼져 있었으면(잠금·절전) PC 엔진도 다시 확인
      if (hiddenAt && Date.now() - hiddenAt > 20000) api.resume().catch(() => {});
      hiddenAt = 0;
      // 마이크·소리 다시 준비 (iOS는 화면이 꺼지면 소리를 멈춤 → 다시 켜지지 않으면 한 번 눌러 달라고 안내)
      if (wantMic.current && startedRef.current) {
        engine.audio.resume().then(() => engine.micOn()).then(() => setNeedTap(false), () => setNeedTap(true));
      }
    };
    document.addEventListener('visibilitychange', vis);
    return () => { stopped = true; clearTimeout(timer); clearInterval(tick); offs.forEach((f) => f()); ws.close(); window.removeEventListener('online', onOnline); window.removeEventListener('offline', check); document.removeEventListener('visibilitychange', vis); holo.current?.dispose(); };
  }, [api, engine]); // eslint-disable-line

  /** iOS는 사용자가 화면을 눌러야 소리/마이크를 켤 수 있다 */
  const start = async () => {
    try {
      await engine.audio.resume();
      await engine.micOn();
      setStarted(true);
      setNeedTap(false);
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
  const downText = down && DOWN_TEXT[down.reason];
  const downNotice = down && downText && (
      <div className="app down-screen" role="alert" aria-live="assertive">
        <div className="title" style={{ textAlign: 'center', margin: '24px 0 12px' }}>J.A.R.V.I.S</div>
        <div className="error big-notice">
          <h2>PC 자비스 서버에 연결할 수 없습니다</h2>
          <p className="down-reason">{downText.title}</p>
          <ul>{downText.tips.map((t) => <li key={t}>{t}</li>)}</ul>
          <p className="subtitle">
            마지막 연결: {agoText(now - lastOk.current)} · 자동으로 다시 시도하는 중 ({down.attempts}번째, {Math.max(0, Math.ceil((down.nextAt - now) / 1000))}초 뒤 다시)
          </p>
        </div>
        <button className="big" style={{ width: '100%' }} onClick={() => retryNow.current()}>🔄 지금 다시 연결</button>
      </div>
  );

  const busy = state === 'listening' || state === 'speaking' || state === 'thinking' || state === 'waking';
  return (
    <div className="app mobile-main">
      {downNotice}
      {needTap && started && !down && (
        <button className="big wide" style={{ width: '100%', minHeight: 80, fontSize: 24, marginBottom: 12 }} onClick={start}>🔈 탭하여 다시 듣기 (화면이 꺼졌다 켜져 소리가 멈췄습니다)</button>
      )}
      {ask && (
        <div className="card ask-card" role="region" aria-label="단축어로 받은 질문">
          <h2>보낼 질문</h2>
          <p className="subtitle">단축어나 링크로 받은 질문입니다. 확인하고 "보내기"를 눌러야 자비스에게 전송됩니다.</p>
          <form className="row" onSubmit={(e) => { e.preventDefault(); const t = ask.trim(); if (!t) return; setAsk(''); if (!started) start(); engine.ask(t); }}>
            <input aria-label="보낼 질문" value={ask} maxLength={300} onChange={(e) => setAsk(e.target.value)} style={{ flex: 1, fontSize: 20 }} />
            <button className="big" type="submit">보내기</button>
            <button className="small" type="button" onClick={() => setAsk('')}>지우기</button>
          </form>
        </div>
      )}
      <div className="holo-pane">
        <canvas ref={canvas} style={{ width: '100%', height: '100%', display: 'block' }} aria-hidden="true" />
        <div className="holo-label">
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
          <button className="big" onClick={() => setDialog('shortcut')}>📲 단축어로 부르기</button>
          <button className="big" onClick={() => setDialog('check')}>🩺 점검 도우미</button>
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
      {dialog === 'check' && (
        <Modal title="점검 도우미" onClose={() => setDialog(null)}>
          <CheckHelper api={api} device="iphone" toast={toast.show} measureMic={async () => { if (!engine.audio.micOn) await engine.micOn(); return measureMicLevel(() => engine.getLevels().mic); }} />
        </Modal>
      )}
      {dialog === 'shortcut' && <Modal title="단축어로 부르기" onClose={() => setDialog(null)}><ShortcutGuide toast={toast.show} /></Modal>}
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
      <RingBanner ring={ring} api={api} toast={toast.show} onDone={() => setRing(null)} />
      {toast.node}
    </div>
  );
}

/** iPhone "단축어" 앱으로 자비스 부르기 안내 (주소 복사) */
function ShortcutGuide({ toast }: { toast: (m: string) => void }) {
  const u = shortcutUrls(location.origin);
  const copy = (t: string) => navigator.clipboard?.writeText(t).then(() => toast('주소를 복사했습니다'), () => toast('복사하지 못했습니다. 길게 눌러 복사하세요.'));
  const standalone = (navigator as any).standalone === true || matchMedia('(display-mode: standalone)').matches;
  return (
    <div className="shortcut-guide">
      <h3>1. "자비스" — 바로 대화 화면 열기</h3>
      <ol>
        <li><b>단축어</b> 앱 → 오른쪽 위 <b>+</b> → <b>동작 추가</b> → "URL" 검색 → <b>URL 열기</b></li>
        <li>URL 칸에 아래 주소를 붙여 넣기</li>
        <li>단축어 이름을 <b>자비스</b>로 저장 → "시리야, 자비스"</li>
      </ol>
      <div className="row"><code className="url">{u.talk}</code><button className="small" onClick={() => copy(u.talk)}>복사</button></div>
      <h3>2. "자비스에게 물어보기" — 질문을 담아 열기</h3>
      <ol>
        <li><b>입력 요청</b> 동작 추가 (질문: "무엇을 물어볼까요?")</li>
        <li><b>URL 인코딩</b> 동작 추가 (입력: 제공된 입력)</li>
        <li><b>URL 열기</b> 동작 추가 → 아래 주소 뒤에 "URL 인코딩된 텍스트"를 넣기</li>
        <li>이름을 <b>자비스에게 물어보기</b>로 저장</li>
      </ol>
      <div className="row"><code className="url">{u.ask}<i>(질문)</i></code><button className="small" onClick={() => copy(u.ask)}>복사</button></div>
      <p className="notice">질문은 화면에 채워지기만 합니다. 내용을 확인하고 <b>보내기</b>를 눌러야 전송됩니다. 링크만 눌러서는 아무것도 보내지 않습니다.</p>
      <p className="subtitle">
        단축어로 연 주소는 <b>Safari</b>에서 열립니다. Safari와 홈 화면 앱은 등록 정보를 따로 저장하므로, Safari에서도 한 번 QR코드로 등록해야 합니다.
        {standalone ? ' (지금은 홈 화면 앱에서 보고 있습니다.)' : ''} iOS 정책상 마이크는 화면을 한 번 눌러야 켜집니다.
      </p>
    </div>
  );
}

function App() {
  const [token, setToken] = useState<string | null>(() => { try { return localStorage.getItem('jarvis-token'); } catch { return null; } });
  // 새 QR 코드로 들어오면(재등록) 등록 화면을 먼저 보여준다
  const [pairing, setPairing] = useState(() => !!params.get('pair'));
  const [notice, setNotice] = useState<DownReason | null>(null);
  if (!token || pairing) return <Pairing notice={notice} onPaired={(t) => { params.delete('pair'); setPairing(false); setNotice(null); setToken(t); }} />;
  return <Main token={token} onRevoked={(why) => { try { localStorage.removeItem('jarvis-token'); } catch { /* */ } setNotice(why === 'revoked' ? 'revoked' : null); setToken(null); }} />;
}

createRoot(document.getElementById('root')!).render(<App />);
