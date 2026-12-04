// PC 제어판: 모든 버튼이 실제 기능과 연결된다. 큰 글씨, 큰 버튼.
import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './ui/styles.css';
import { JarvisApi } from './engine/api';
import { JarvisEngine } from './engine/conversation';
import { mountLogo, LOGO_CSS } from './ui/logo-widget';
import { CheckHelper, measureMicLevel } from './ui/check-helper';
import { SetupWizard } from './ui/setup-wizard';
import { WeatherCard } from './ui/weather-card';
import { DEFAULT_SETTINGS, type AllSettings, type VoiceSettings } from '../shared/settings';
import { GUIDE_TEXT } from '../shared/a11y';
import type { DictEntry } from '../shared/korean';
import {
  useToast, Modal, VoiceControls, ClearHistoryDialog, DataDialog, UpdateCard, WakeWordDialog, ThemeControls, DictionaryDialog, RecognitionTestDialog, EnrollDialog,
  PronunciationTuneDialog, HistoryView, TextAsk, Slider, Toggle, Seg, ModelPanel, AssistantCard, RingBanner, MemoryCard, useA11yTheme,
} from './ui/components';

const desk = window.jarvisDesktop;
const css = document.createElement('style');
css.textContent = LOGO_CSS;
document.head.appendChild(css);

type Dialog = null | 'wake' | 'dict' | 'test' | 'enroll' | 'tune' | 'qr' | 'reset' | 'devices' | 'clear' | 'data' | 'status' | 'check' | 'setup';

function App() {
  const api = useMemo(() => new JarvisApi(), []);
  // 테스트/미리듣기 전용 엔진 (호출어 대기 없음)
  const engine = useMemo(() => { const e = new JarvisEngine(api); e.wakeWordEnabled = false; e.conversationEnabled = false; e.pcMic = true; return e; }, [api]);
  const [s, setS] = useState<AllSettings>(DEFAULT_SETTINGS);
  const [dict, setDict] = useState<DictEntry[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [health, setHealth] = useState<any>(null);
  const [connected, setConnected] = useState(false);
  const [engineState, setEngineState] = useState<{ state: string; label: string }>({ state: 'off', label: '확인 중' });
  const [micOn, setMicOn] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [tuneWord, setTuneWord] = useState('');
  const [pair, setPair] = useState<any>(null);
  const [devices, setDevices] = useState<any[]>([]);
  const [voices, setVoices] = useState<any[]>([]);
  const [displays, setDisplays] = useState<any[]>([]);
  const [autoLaunch, setAutoLaunch] = useState<boolean | null>(null);
  const [onlineDevices, setOnlineDevices] = useState<string[]>([]);
  const [reminders, setReminders] = useState<any[]>([]);
  const [memos, setMemos] = useState<any[]>([]);
  const [memories, setMemories] = useState<any[]>([]);
  const toast = useToast();
  // 울리는 알람: "5분 뒤 다시" / "그만" 버튼 (1분 뒤 자동으로 닫힘)
  const [ring, setRing] = useState<{ reminder: any; missed: boolean } | null>(null);
  useEffect(() => { if (!ring) return; const t = setTimeout(() => setRing(null), 60000); return () => clearTimeout(t); }, [ring]);
  const logoRef = React.useRef<HTMLDivElement>(null);
  const logo = React.useRef<ReturnType<typeof mountLogo>>();

  useEffect(() => {
    logo.current = mountLogo(logoRef.current!, s.theme);
    const conn = api.connect((m) => {
      if (m.type === 'hello') { setReminders(m.reminders ?? []); setMemos(m.memos ?? []); setMemories(m.memories ?? []); }
      if (m.type === 'memories') setMemories(m.memories);
      if (m.type === 'sync' && m.history) setHistory(m.history);
      if (m.type === 'reminders') setReminders(m.reminders);
      if (m.type === 'memos') setMemos(m.memos);
      if (m.type === 'reminder') { toast.show((m.missed ? '놓친 알림: ' : '⏰ 알림: ') + m.reminder.label); setRing({ reminder: m.reminder, missed: !!m.missed }); }
      if (m.type === 'hello') { setS(m.settings); setDict(m.dictionary); setHistory(m.history); setDevices(m.devices); engine.applySettings(m.settings); }
      if (m.type === 'settings' || m.type === 'sync') { setS(m.settings); engine.applySettings(m.settings); if (m.dictionary) setDict(m.dictionary); }
      if (m.type === 'dictionary') setDict(m.dictionary);
      if (m.type === 'history') setHistory((h) => [...h.slice(-199), m.row]);
      if (m.type === 'history-cleared') setHistory([]);
      if (m.type === 'notice') { toast.show((m.level === 'warn' ? '⚠ ' : '✔ ') + m.message); api.health().then(setHealth).catch(() => {}); }
      if (m.type === 'devices') setDevices(m.devices);
      if (m.type === 'clients') setOnlineDevices(m.devices ?? []);
      if (m.type === 'state' && m.from === 'desktop') setEngineState({ state: m.state, label: m.state });
      if (m.type === 'emergency-stop') engine.emergencyStop();
    }, setConnected);
    const refresh = () => api.health().then(setHealth).catch(() => setHealth(null));
    refresh();
    const t = setInterval(refresh, 10000);
    api.voices().then(setVoices).catch(() => {});
    const offs: Array<() => void> = [];
    if (desk) {
      offs.push(desk.on('engine:state', (st) => setEngineState(st)));
      offs.push(desk.on('engine:mic', (on) => setMicOn(on)));
      offs.push(desk.on('panel:dialog', (d) => setDialog(d)));
      desk.invoke('desktop:displays').then(setDisplays).catch(() => {});
      desk.invoke('desktop:autolaunch-get').then(setAutoLaunch).catch(() => {});
      desk.invoke('engine:get-state').then((st) => { if (st) { setEngineState(st); setMicOn(!!st.mic); } }).catch(() => {});
    }
    return () => { conn.close(); clearInterval(t); offs.forEach((f) => f()); };
  }, [api, engine]);

  useA11yTheme(s.theme);
  useEffect(() => { logo.current?.setTheme(s.theme); document.documentElement.style.setProperty('--c', s.theme.color); }, [s.theme]);

  const save = async <K extends keyof AllSettings>(section: K, patch: Partial<AllSettings[K]>) => {
    try { const n = await api.saveSettings({ [section]: patch } as any); setS(n); engine.applySettings(n); } catch (e: any) { toast.show(e.message); }
  };
  const cmd = (c: string, args?: any) => api.command(c, args).catch((e) => toast.show(e.message));
  // 처음 실행이면 시작 마법사를 자동으로 엶 (PC 앱에서만 켜짐. "나중에"를 누르면 다음 실행까지 안 엶)
  useEffect(() => { api.setup().then((w) => { if (w.autoOpen) setDialog((d) => d ?? 'setup'); }).catch(() => {}); }, [api]);
  // 시작 마법사가 마이크를 쓰는 동안만 위젯 마이크를 잠시 끔
  const setupPaused = React.useRef(false);
  const pauseOverlay = (pause: boolean) => {
    if (pause && !setupPaused.current && micOn) { setupPaused.current = true; cmd('mic-off'); }
    if (!pause && setupPaused.current) { setupPaused.current = false; cmd('mic-on'); }
  };
  const sys = async (channel: string, payload?: any, okMsg?: string) => {
    if (!desk) return toast.show('Windows 앱에서만 가능한 기능입니다');
    try { const r = await desk.invoke(channel, payload); if (r?.message) toast.show(r.message); else if (okMsg) toast.show(okMsg); return r; } catch (e: any) { toast.show(e.message); }
  };
  /** 테스트 중에는 오버레이 마이크를 잠시 끈다 (중복 인식 방지) */
  const withOverlayMicPaused = async (open: Dialog) => { if (micOn) await cmd('mic-off'); (window as any)._resumeMic = micOn; setDialog(open); };
  const closeDialog = () => { setDialog(null); engine.micOff(); if ((window as any)._resumeMic) { cmd('mic-on'); (window as any)._resumeMic = false; } };

  const showQr = async () => {
    try { setPair(await api.pairStart()); setDialog('qr'); } catch (e: any) { toast.show(e.message); }
  };
  const preview = (p?: Partial<VoiceSettings>) => engine.speak('안녕하세요. 저는 자비스입니다. 이 목소리와 속도가 마음에 드시나요?', p).catch((e) => toast.show(e.message));

  const st = (ok: boolean | undefined, label: string, detail?: string) => (
    <span className="chip" title={detail}><span className={'dot ' + (ok ? 'ok' : ok === false ? 'bad' : '')} />{label}</span>
  );

  return (
    <div className="app">
      <a className="skip" href="#main-buttons">주요 버튼으로 건너뛰기</a>
      <div className="header">
        <div className="jlogo" ref={logoRef} aria-hidden="true" />
        <div style={{ flex: 1 }}>
          <div className="title">J.A.R.V.I.S</div>
          <div className="subtitle">ASTRA JARVIS AI 15.0 · 상태: <b style={{ color: 'var(--c)' }}>{engineState.label}</b></div>
          <div className="statebar" style={{ marginTop: 8 }}>
            {st(connected, connected ? '서버 연결됨' : '서버 연결 끊김')}
            {st(health?.ai?.ok, health?.ai?.ok ? `AI: ${health.ai.model}` : 'AI 꺼짐', health?.ai?.detail)}
            {st(health?.stt?.ok, health?.stt?.ok ? '음성 인식 준비' : '음성 인식 없음', health?.stt?.detail)}
            {st(health?.tts?.ok, health?.tts?.ok ? (health.tts.maleKorean ? '한국어 남성 음성' : '한국어 음성(중저음 변환)') : '음성 합성: 브라우저', health?.tts?.detail)}
            <button className="chip" onClick={() => setDialog('status')} aria-label="상태 자세히 보기">📊 상태</button>
            <button className="chip" onClick={() => setDialog('check')}>🩺 점검 도우미</button>
            <button className="chip" onClick={() => setDialog('setup')}>🧭 시작 마법사</button>
            {st(onlineDevices.length > 0 ? true : undefined, onlineDevices.length ? `iPhone 연결: ${onlineDevices.join(', ')}` : `등록 iPhone ${devices.length}대`)}
          </div>
        </div>
      </div>

      {health && (!health.ai?.ok || !health.stt?.ok || !health.tts?.ok) && (
        <div className="notice">
          {!health.ai?.ok && <div>⚠ {health.ai?.detail}</div>}
          {!health.stt?.ok && <div>⚠ {health.stt?.detail}</div>}
          {!health.tts?.ok && <div>⚠ {health.tts?.detail}</div>}
        </div>
      )}

      <div className="card" id="main-buttons" tabIndex={-1}>
        <h2>자비스</h2>
        <div className="grid">
          <button className="big" onClick={() => cmd('start')}>▶ 자비스 실행</button>
          <button className="big" onClick={() => cmd('wake')}>💬 음성 대화</button>
          <button className={'big ' + (micOn ? 'on' : '')} onClick={() => cmd('mic-toggle')}>{micOn ? '🎤 마이크 끄기' : '🎤 마이크 켜기'}</button>
          <button className="big" onClick={() => cmd('standby')}>⏸ 대기 모드</button>
          <button className="big" onClick={() => sys('overlay:set-mode', 'hologram')}>✨ 홀로그램 표시</button>
          <button className="big" onClick={() => sys('overlay:set-mode', 'hidden')}>🙈 홀로그램 숨기기</button>
          <button className="big" onClick={() => sys('overlay:set-mode', 'fullscreen')}>⛶ 전체 화면</button>
          <button className="big" onClick={() => sys('overlay:set-mode', 'widget')}>◉ 작은 화면</button>
          <button className="big" onClick={() => cmd('speak', { text: GUIDE_TEXT })}>❓ 사용법 듣기</button>
          <button className="big danger wide" onClick={() => { api.emergencyStop().catch(() => {}); desk?.send('emergency-stop'); engine.emergencyStop(); toast.show('긴급 정지: 마이크와 음성 출력을 멈췄습니다'); }}>⛔ 긴급 정지</button>
        </div>
        <TextAsk onAsk={(t) => cmd('ask', { text: t })} />
      </div>

      <div className="card">
        <h2>자비스의 기억 ({memories.length})</h2>
        <MemoryCard api={api} memories={memories} toast={toast.show} allowSummary={true} />
      </div>

      <div className="card">
        <h2>알람 · 메모 · 프로그램</h2>
        <AssistantCard api={api} reminders={reminders} memos={memos} toast={toast.show} desktop={!!desk} />
      </div>

      <WeatherCard api={api} toast={toast.show} />

      <div className="card">
        <h2>내 목소리 맞춤</h2>
        <div className="grid">
          <button className="big" onClick={() => withOverlayMicPaused('enroll')}>🧑 내 목소리 등록</button>
          <button className="big" onClick={() => withOverlayMicPaused('wake')}>📣 호출어</button>
          <button className="big" onClick={() => { setTuneWord(''); setDialog('tune'); }}>🗣 개인 발음 맞춤</button>
          <button className="big" onClick={() => withOverlayMicPaused('test')}>🧪 음성 인식 테스트</button>
          <button className="big" onClick={() => setDialog('dict')}>📖 발음 사전 ({dict.length})</button>
        </div>
        <ModelPanel api={api} toast={toast.show} />
      </div>

      <div className="card">
        <h2>목소리 · 음성 설정</h2>
        <VoiceControls v={s.voice} voices={voices} save={(p) => save('voice', p)} onPreview={preview} />
      </div>

      <div className="card">
        <h2>로고 · 홀로그램</h2>
        <ThemeControls t={s.theme} save={(p) => save('theme', p)} />
        <Seg label="호출 시 표시" value={s.desktop.hologramMode} options={[['center', '화면 중앙'], ['fullscreen', '전체 화면']]} onChange={(x) => save('desktop', { hologramMode: x })} />
        <Slider label="화면 투명도" value={Math.round(s.desktop.opacity * 100)} min={20} max={100} step={5} format={(x) => x + '%'} onChange={(x) => save('desktop', { opacity: x / 100 })} />
        <Slider label="위젯 크기" value={s.desktop.widgetSize} min={100} max={400} step={10} format={(x) => x + 'px'} onChange={(x) => save('desktop', { widgetSize: x })} />
        <Toggle label="항상 위에 표시" value={s.desktop.alwaysOnTop} onChange={(x) => save('desktop', { alwaysOnTop: x })} />
        <Toggle label="홀로그램 마우스 클릭 통과" value={s.desktop.clickThrough} onChange={(x) => save('desktop', { clickThrough: x })} />
        {displays.length > 1 && (
          <div className="row">
            <label>표시할 모니터</label>
            <select aria-label="모니터 선택" value={s.desktop.displayId ?? ''} onChange={(e) => save('desktop', { displayId: e.target.value ? Number(e.target.value) : null, widgetPosition: null })}>
              <option value="">주 모니터</option>
              {displays.map((d, k) => <option key={d.id} value={d.id}>모니터 {k + 1} ({d.width}×{d.height}){d.primary ? ' · 주' : ''}</option>)}
            </select>
          </div>
        )}
        <div className="row"><button className="small" onClick={() => save('desktop', { widgetPosition: null })}>위젯 위치 초기화 (오른쪽 아래)</button></div>
      </div>

      <div className="card">
        <h2>Windows</h2>
        <div className="grid">
          <button className="big" onClick={() => sys('wallpaper:apply')}>🖼 Windows 배경화면 적용</button>
          <button className="big" onClick={() => sys('wallpaper:restore')}>↩ 기존 배경화면 복원</button>
          <button className={'big ' + (autoLaunch ? 'on' : '')} onClick={async () => { const r = await sys('desktop:autolaunch-set', !autoLaunch); if (r) setAutoLaunch(r.enabled); }}>
            {autoLaunch ? '✅ 자동 실행 켜짐' : '⏻ Windows 자동 실행'}
          </button>
          <button className="big" onClick={() => sys('desktop:shortcut', undefined, '바탕화면 바로가기를 만들었습니다')}>🔗 바탕화면 바로가기</button>
        </div>
      </div>

      <div className="card">
        <h2>iPhone · 설정</h2>
        <div className="grid">
          <button className="big" onClick={showQr}>📱 iPhone 연결</button>
          <button className="big" onClick={showQr}>🔳 QR코드 표시</button>
          <button className="big" onClick={() => setDialog('devices')}>🔌 연결 해제</button>
          <button className="big" onClick={() => api.sync().then(() => toast.show('모든 기기에 설정을 동기화했습니다'), (e) => toast.show(e.message))}>🔄 설정 동기화</button>
          <button className="big" onClick={() => api.saveSettings(s as any).then(() => toast.show('설정을 저장했습니다 (SQLite + 설정 파일)'), (e) => toast.show(e.message))}>💾 설정 저장</button>
          <button className="big" onClick={() => setDialog('reset')}>♻ 기본 설정 복원</button>
          <button className="big" onClick={() => setDialog('data')}>📁 내 데이터</button>
        </div>
        <div className="row">
          <label>외부 접속 VPN 주소</label>
          <input aria-label="VPN 주소" placeholder="예: my-pc.tailnet.ts.net (선택)" defaultValue={s.mobile.vpnHost} onBlur={(e) => save('mobile', { vpnHost: e.target.value.trim() })} style={{ flex: 1 }} />
        </div>
        <div className="row">
          <label>AI 모델 (Ollama)</label>
          <select aria-label="AI 모델" value={s.ai.model} onChange={(e) => save('ai', { model: e.target.value })}>
            {[...new Set([s.ai.model, ...(health?.ai?.models ?? [])])].map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
        <Slider label="답변 길이 (최대 문장)" value={s.ai.maxSentences} min={1} max={6} step={1} format={(x) => x + '문장'} onChange={(x) => save('ai', { maxSentences: x })} />
        <Toggle label="답이 늦으면 &quot;잠시만요&quot; 먼저 말하기" value={s.ai.waitPhraseMs > 0} onChange={(x) => save('ai', { waitPhraseMs: x ? 1500 : 0 })} hint="첫 문장이 1.5초보다 늦을 때만" />
      </div>

      <UpdateCard api={api} toast={toast.show} invoke={desk ? (ch) => desk.invoke(ch) : undefined} />

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginTop: 0 }}>
          <h2 style={{ margin: 0 }}>대화 기록</h2>
          <button className="small" onClick={() => setDialog('clear')}>기록 지우기</button>
        </div>
        <HistoryView items={history} />
      </div>

      {dialog === 'setup' && (
        <Modal title="시작 마법사" onClose={() => setDialog(null)}>
          <SetupWizard api={api} engine={engine} settings={s} save={save} toast={toast.show} onClose={() => setDialog(null)} pauseOverlay={pauseOverlay}
            openSettings={desk ? (w) => desk.invoke('desktop:open-settings', w).then((r: any) => r?.message && toast.show(r.message), (e: any) => toast.show(e.message)) : undefined} />
        </Modal>
      )}
      {dialog === 'check' && (
        <Modal title="점검 도우미" onClose={() => setDialog(null)}>
          <CheckHelper api={api} device="pc" toast={toast.show} measureMic={async () => {
            // 오른쪽 아래 자비스(호출어 대기)의 마이크는 3초 동안만 잠시 끄고 이 화면에서 잰 뒤 다시 켬
            const resume = micOn;
            if (resume) await cmd('mic-off');
            try { await engine.micOn(); return await measureMicLevel(() => engine.getLevels().mic); }
            finally { engine.micOff(); if (resume) cmd('mic-on'); }
          }} />
        </Modal>
      )}
      {dialog === 'status' && <Modal title="상태" onClose={() => setDialog(null)}><StatusView api={api} /></Modal>}
      {dialog === 'dict' && <DictionaryDialog api={api} dictionary={dict} onClose={() => setDialog(null)} toast={toast.show} />}
      {dialog === 'test' && <RecognitionTestDialog engine={engine} onClose={closeDialog} onFix={(w) => { closeDialog(); setTuneWord(w); setDialog('tune'); }} />}
      {dialog === 'enroll' && <EnrollDialog engine={engine} api={api} onClose={closeDialog} toast={toast.show} />}
      {dialog === 'wake' && <WakeWordDialog engine={engine} api={api} settings={s} onClose={closeDialog} toast={toast.show} />}
      {dialog === 'tune' && <PronunciationTuneDialog api={api} initial={tuneWord} onClose={() => setDialog(null)} toast={toast.show} />}
      {dialog === 'qr' && pair && (
        <Modal title="iPhone 연결" onClose={() => setDialog(null)}>
          <ol>
            <li><b>처음 한 번만:</b> iPhone 카메라로 왼쪽 QR을 찍어 보안 인증서를 설치하고, <b>설정 → 일반 → 정보 → 인증서 신뢰 설정</b>에서 켜세요.</li>
            <li>오른쪽 QR을 찍으면 자비스가 열리고 자동으로 등록됩니다. (5분 안에, 한 번만 사용 가능)</li>
            <li>Safari 공유 버튼 → <b>홈 화면에 추가</b>를 누르면 자비스 아이콘이 생깁니다.</li>
          </ol>
          <div className="row" style={{ justifyContent: 'space-around' }}>
            <div style={{ textAlign: 'center' }}><div className="qr" dangerouslySetInnerHTML={{ __html: pair.certQr }} /><div>① 인증서</div></div>
            <div style={{ textAlign: 'center' }}><div className="qr" dangerouslySetInnerHTML={{ __html: pair.qr }} /><div>② 자비스 연결</div></div>
          </div>
          <p>연결 코드: <b style={{ fontSize: 30, letterSpacing: 6, color: 'var(--c)' }}>{pair.code}</b></p>
          <p className="subtitle">주소: {pair.url}<br />iPhone과 PC가 같은 와이파이에 있어야 합니다. 밖에서는 VPN(Tailscale 등)으로만 접속하세요. 인터넷에 포트를 열지 마세요.</p>
        </Modal>
      )}
      {dialog === 'devices' && (
        <Modal title="연결된 기기 / 연결 해제" onClose={() => setDialog(null)}>
          <table><tbody>
            {devices.map((d) => (
              <tr key={d.id}><td>{d.name}</td><td className="subtitle">마지막 접속 {new Date(d.lastSeen).toLocaleString('ko-KR')}</td>
                <td><button className="small" onClick={() => api.removeDevice(d.id).then(() => toast.show(d.name + ' 연결을 해제했습니다'))}>연결 해제</button></td></tr>
            ))}
            {!devices.length && <tr><td className="subtitle">등록된 기기가 없습니다.</td></tr>}
          </tbody></table>
        </Modal>
      )}
      {dialog === 'reset' && (
        <Modal title="기본 설정 복원" onClose={() => setDialog(null)}>
          <p>음성, 로고, 화면, AI 설정을 처음 상태로 되돌립니다. 발음 사전과 대화 기록, iPhone 연결은 그대로 유지됩니다.</p>
          <button className="big danger" style={{ width: '100%' }} onClick={() => api.resetSettings().then((n) => { setS(n); setDialog(null); toast.show('기본 설정으로 복원했습니다'); })}>복원하기</button>
        </Modal>
      )}
      {dialog === 'clear' && <ClearHistoryDialog api={api} count={history.length} desktop onClose={() => setDialog(null)} toast={toast.show} />}
      {dialog === 'data' && <DataDialog api={api} onClose={() => setDialog(null)} toast={toast.show} />}
      <RingBanner ring={ring} api={api} toast={toast.show} onDone={() => setRing(null)} />
      {toast.node}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);

/** 오래 켜 두기 상태: 켜진 시간, 메모리, 엔진 재시작·멈춤 횟수, 최근 알림 (5초마다 새로 고침) */
function StatusView({ api }: { api: JarvisApi }) {
  const [h, setH] = useState<any>(null);
  useEffect(() => {
    const load = () => api.health().then(setH).catch(() => setH(null));
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  const r = h?.runtime;
  if (!r) return <div>상태를 불러오는 중…</div>;
  const up = r.uptimeSec, d = Math.floor(up / 86400), hh = Math.floor((up % 86400) / 3600), mm = Math.floor((up % 3600) / 60);
  const eng = (e: any) => `${e.running ? '켜짐' : '꺼짐'} · 다시 켬 ${e.restarts}번 · 갑자기 멈춤 ${e.crashes}번 · 시간 초과 ${e.timeouts}번`;
  const rows: Array<[string, string]> = [
    ['켜진 시간', (d ? d + '일 ' : '') + hh + '시간 ' + mm + '분'],
    ['서버 메모리', `${r.memoryMB.rss} MB (힙 ${r.memoryMB.heap} MB)`],
    ['음성 인식 엔진', eng(r.stt)],
    ['호출어 엔진', eng(r.wake)],
    ['AI 엔진', (h.ai?.ok ? '연결됨' : '꺼짐') + ` · 꺼진 횟수 ${r.aiDowns}번`],
    ['음성 캐시', `${r.ttsCache.entries}개 · ${(r.ttsCache.bytes / 1048576).toFixed(1)} MB`],
    ['연결된 화면', r.clients + '개'],
  ];
  return (
    <div>
      <table className="status-table"><tbody>{rows.map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td>{v}</td></tr>)}</tbody></table>
      <h3 style={{ marginTop: 12 }}>최근 알림</h3>
      {r.notices.length ? <ul>{r.notices.slice().reverse().map((n: any) => <li key={n.at + n.message}>{new Date(n.at).toLocaleTimeString()} · {n.message}</li>)}</ul> : <div style={{ opacity: 0.7 }}>없음</div>}
    </div>
  );
}
