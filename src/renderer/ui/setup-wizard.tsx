// 🧭 시작 마법사: ① 마이크 ② "자비스" 세 번 ③ 목소리 ④ AI ⑤ iPhone. 단계마다 설명 한 줄과 "다음 / 건너뛰기 / 나중에".
// 어디까지 했는지만 저장하고 음성은 저장하지 않는다 (호출어 확인 소리는 PC 안에서 인식만 하고 버림).
import React, { useEffect, useRef, useState } from 'react';
import type { JarvisApi } from '../engine/api';
import type { JarvisEngine } from '../engine/conversation';
import type { AllSettings, VoiceSettings } from '../../shared/settings';
import { SETUP_STEPS, SETUP_TEXT, wakeTestVerdict, type SetupStep } from '../../shared/setup';
import { Seg } from './components';

type Saver = <K extends keyof AllSettings>(section: K, patch: Partial<AllSettings[K]>) => void | Promise<void>;
type Progress = { steps: Partial<Record<SetupStep, 'done' | 'skipped'>>; current: SetupStep };

export function SetupWizard({ api, engine, settings, save, toast, onClose, pauseOverlay, openSettings }: {
  api: JarvisApi; engine: JarvisEngine; settings: AllSettings; save: Saver; toast: (m: string) => void; onClose: () => void;
  /** 오른쪽 아래 자비스(호출어 대기)의 마이크를 잠시 끄고/다시 켜기 (이 화면에서 마이크를 쓰는 동안) */
  pauseOverlay: (pause: boolean) => void;
  /** Windows 설정 열기 (PC 앱에서만, 없으면 버튼을 숨김) */
  openSettings?: (which: 'mic') => void;
}) {
  const [prog, setProg] = useState<Progress | null>(null);
  const [finished, setFinished] = useState(false);
  const [ok, setOk] = useState(false); // 이 단계를 통과했는지 ("다음"을 누를 수 있는지)
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { api.setup().then((w) => setProg({ steps: w.steps ?? {}, current: w.current ?? 'mic' })).catch((e) => toast(e.message)); }, [api]); // eslint-disable-line
  const step = prog?.current;
  // 단계가 바뀌면 제목으로 포커스 (화면 읽기 프로그램이 새 단계를 읽음)
  useEffect(() => { setOk(false); heading.current?.focus(); }, [step, finished]);
  // 마이크를 쓰는 단계(①②)에서만 위젯 마이크를 잠시 끔
  useEffect(() => {
    const usesMic = step === 'mic' || step === 'wake';
    if (!finished && usesMic) pauseOverlay(true); else { engine.micOff(); pauseOverlay(false); }
  }, [step, finished]); // eslint-disable-line
  useEffect(() => () => { engine.micOff(); pauseOverlay(false); }, []); // eslint-disable-line

  if (!prog || !step) return <div>불러오는 중…</div>;
  const idx = SETUP_STEPS.indexOf(step);
  const go = async (mark: 'done' | 'skipped') => {
    const steps = { ...prog.steps, [step]: mark };
    const next = SETUP_STEPS[idx + 1];
    const body: any = { steps, ...(next ? { current: next } : { finished: true }) };
    try { await api.saveSetup(body); } catch (e: any) { toast(e.message); }
    setProg({ steps, current: next ?? step });
    if (!next) setFinished(true);
  };
  const later = async () => { await api.saveSetup({ later: true, current: step }).catch(() => {}); onClose(); };

  if (finished) return (
    <div className="setup">
      <h3 ref={heading} tabIndex={-1} className="setup-title">준비가 끝났습니다</h3>
      <ul className="setup-summary">
        {SETUP_STEPS.map((k) => <li key={k}>{prog.steps[k] === 'done' ? '✅' : '—'} {SETUP_TEXT[k].title} · {prog.steps[k] === 'done' ? '완료' : '건너뜀'}</li>)}
      </ul>
      <p className="setup-line">"자비스"라고 부르면 언제든 대답합니다. 이 안내는 제어판 위쪽 "🧭 시작 마법사"에서 다시 열 수 있습니다.</p>
      <div className="row setup-actions">
        <button className="big" onClick={onClose}>끝내기</button>
        <button className="small" onClick={async () => { await api.saveSetup({ restart: true }).catch(() => {}); setFinished(false); setProg({ steps: {}, current: 'mic' }); }}>처음부터 다시</button>
      </div>
    </div>
  );

  return (
    <div className="setup">
      <div className="subtitle" aria-hidden="true">{idx + 1} / {SETUP_STEPS.length}</div>
      <ol className="setup-dots" aria-label="단계">
        {SETUP_STEPS.map((k, i) => <li key={k} className={i === idx ? 'now' : prog.steps[k] ? 'past' : ''} aria-current={i === idx ? 'step' : undefined}>{SETUP_TEXT[k].title}</li>)}
      </ol>
      <h3 ref={heading} tabIndex={-1} className="setup-title">{SETUP_TEXT[step].title}</h3>
      <p className="setup-line">{SETUP_TEXT[step].line}</p>
      {step === 'mic' && <MicStep engine={engine} settings={settings} save={save} onOk={setOk} openSettings={openSettings} />}
      {step === 'wake' && <WakeStep api={api} engine={engine} onOk={setOk} />}
      {step === 'voice' && <VoiceStep api={api} engine={engine} v={settings.voice} save={(p) => save('voice', p)} onOk={setOk} />}
      {step === 'ai' && <AiStep api={api} model={settings.ai.model} onOk={setOk} />}
      {step === 'iphone' && <IphoneStep api={api} onOk={setOk} />}
      <div className="row setup-actions">
        <button className="big" disabled={!ok} onClick={() => go('done')}>다음 ▶</button>
        <button className="big" onClick={() => go('skipped')}>건너뛰기</button>
        <button className="small" onClick={later}>나중에</button>
      </div>
    </div>
  );
}

/** ① 마이크 고르기와 소리 크기 */
function MicStep({ engine, settings, save, onOk, openSettings }: { engine: JarvisEngine; settings: AllSettings; save: Saver; onOk: (v: boolean) => void; openSettings?: (w: 'mic') => void }) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [err, setErr] = useState<'' | 'blocked' | 'none' | string>('');
  const [level, setLevel] = useState(0);
  const [peak, setPeak] = useState(0);
  const start = async () => {
    setErr(''); setPeak(0);
    try {
      await engine.micOn();
      setDevices((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'));
    } catch (e: any) {
      const n = e?.name ?? '';
      setErr(n === 'NotAllowedError' || n === 'SecurityError' ? 'blocked' : n === 'NotFoundError' || n === 'OverconstrainedError' ? 'none' : String(e?.message ?? e));
    }
  };
  useEffect(() => { start(); }, [settings.desktop.micDeviceId]); // eslint-disable-line
  useEffect(() => {
    const t = setInterval(() => { const l = engine.getLevels().mic; setLevel(l); setPeak((p) => Math.max(p, l)); }, 100);
    return () => clearInterval(t);
  }, [engine]);
  const heard = peak >= 0.1;
  useEffect(() => onOk(heard && !err), [heard, err]); // eslint-disable-line
  return (
    <div>
      {devices.length > 0 && (
        <div className="row">
          <label htmlFor="setup-mic">마이크</label>
          <select id="setup-mic" value={settings.desktop.micDeviceId} onChange={(e) => { const d = devices.find((x) => x.deviceId === e.target.value); save('desktop', { micDeviceId: e.target.value, micLabel: d?.label ?? '' }); }}>
            <option value="">Windows 기본 마이크</option>
            {devices.filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications').map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `마이크 ${i + 1}`}</option>)}
          </select>
        </div>
      )}
      <div className="setup-meter" role="meter" aria-label="마이크 소리 크기" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}>
        <div style={{ width: `${Math.min(100, level * 100)}%` }} />
      </div>
      <p className="setup-status" role="status">{err ? '' : heard ? '✔ 소리가 잘 들립니다' : '평소 목소리로 "안녕하세요"라고 말해 보세요…'}</p>
      {err === 'blocked' && (
        <div className="error" role="alert">
          마이크 사용이 막혀 있습니다. Windows 설정 → 개인 정보 → 마이크에서 "앱이 마이크에 액세스하도록 허용"을 켜 주세요.
          <div className="row">
            {openSettings && <button className="big" onClick={() => openSettings('mic')}>Windows 마이크 설정 열기</button>}
            <button className="big" onClick={start}>다시 시도</button>
          </div>
        </div>
      )}
      {err === 'none' && <div className="error" role="alert">마이크를 찾지 못했습니다. 마이크(또는 헤드셋)를 연결한 뒤 "다시 시도"를 누르세요. <button className="big" onClick={start}>다시 시도</button></div>}
      {err && err !== 'blocked' && err !== 'none' && <div className="error" role="alert">마이크를 켤 수 없습니다: {err} <button className="big" onClick={start}>다시 시도</button></div>}
    </div>
  );
}

/** ② "자비스" 세 번 불러 보기 */
function WakeStep({ api, engine, onOk }: { api: JarvisApi; engine: JarvisEngine; onOk: (v: boolean) => void }) {
  const [stt, setStt] = useState<{ ok: boolean; detail: string } | null>(null);
  const [tries, setTries] = useState<Array<{ found: boolean; heard: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const check = () => api.health().then((h) => setStt({ ok: !!h.stt?.ok, detail: h.stt?.detail ?? '' }), () => setStt({ ok: false, detail: 'PC 자비스 서버에 연결할 수 없습니다.' }));
  useEffect(() => { check(); }, []); // eslint-disable-line
  const v = wakeTestVerdict(tries.map((t) => t.found));
  useEffect(() => onOk(v.done), [v.done]); // eslint-disable-line
  const say = async () => {
    setBusy(true); setErr('');
    try {
      const r = await engine.recordOnce({ pauseSeconds: 1.2, timeoutMs: 10000, mode: 'wake-test' });
      setTries((t) => [...t, { found: !!r.result.wake?.found, heard: r.result.raw || r.result.text || '(들리지 않음)' }]);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  if (!stt) return <p>음성 인식 엔진을 확인하는 중…</p>;
  if (!stt.ok) return (
    <div className="error" role="alert">
      <p>음성 인식 엔진이 준비되지 않았습니다. {stt.detail}</p>
      <p>자비스를 내려받은 폴더(INSTALL_WINDOWS.bat이 있는 곳)에서 <b>REPAIR_JARVIS.bat</b>을 두 번 눌러 실행한 뒤 "다시 확인"을 누르세요.</p>
      <button className="big" onClick={check}>다시 확인</button>
    </div>
  );
  return (
    <div>
      <button className="big wide" disabled={busy || tries.length >= 3} onClick={say}>{busy ? '듣는 중… "자비스"라고 부르세요' : `🎤 말하기 (${Math.min(tries.length + 1, 3)}번째)`}</button>
      <ol className="setup-tries">{tries.map((t, i) => <li key={i}>{t.found ? '✅ 알아들음' : '❌ 못 알아들음'} · 들린 말: “{t.heard}”</li>)}</ol>
      {err && <p className="error" role="alert">{err}</p>}
      <p className="setup-status" role="status">{tries.length ? v.message : ''}</p>
      {tries.length >= 3 && !v.done && <button className="big" onClick={() => setTries([])}>다시 해 보기</button>}
    </div>
  );
}

/** ③ 목소리 고르기와 들어 보기 */
function VoiceStep({ api, engine, v, save, onOk }: { api: JarvisApi; engine: JarvisEngine; v: VoiceSettings; save: (p: Partial<VoiceSettings>) => void; onOk: (v: boolean) => void }) {
  const [voices, setVoices] = useState<Array<{ name: string; culture: string; gender: string }>>([]);
  const [heard, setHeard] = useState(false);
  useEffect(() => { api.voices().then(setVoices).catch(() => {}); }, [api]);
  useEffect(() => onOk(heard), [heard]); // eslint-disable-line
  const ko = voices.filter((x) => x.culture?.toLowerCase().startsWith('ko'));
  // "자비스"를 넣지 않음: 위젯이 이 소리를 듣고 깨지 않도록
  const listen = () => { setHeard(true); engine.speak('안녕하세요. 이 목소리로 알려 드릴게요.').catch(() => {}); };
  return (
    <div>
      <div className="row">
        <label htmlFor="setup-voice">목소리</label>
        <select id="setup-voice" value={v.voiceName} onChange={(e) => save({ voiceName: e.target.value })}>
          <option value="">자동 (한국어 남성 우선)</option>
          {ko.map((x) => <option key={x.name} value={x.name}>{x.name} ({x.gender === 'Male' ? '남성' : x.gender === 'Female' ? '여성' : x.gender})</option>)}
        </select>
      </div>
      <Seg label="음색" value={v.pitchPreset} options={[['deep', '남성 중저음'], ['low', '조금 낮게'], ['natural', '원래 음성']]} onChange={(x) => save({ pitchPreset: x })} />
      <button className="big wide" onClick={listen}>🔊 들어 보기</button>
      {!ko.length && voices.length > 0 && <p className="notice">한국어 음성이 없습니다. Windows 설정 → 시간 및 언어 → 언어 및 지역 → 한국어 → 언어 옵션에서 "음성"을 설치하세요. 그동안은 브라우저 음성을 씁니다.</p>}
      <p className="setup-status" role="status">{heard ? '마음에 들면 "다음"을 누르세요. 나중에 제어판 "음성"에서 바꿀 수 있습니다.' : ''}</p>
    </div>
  );
}

/** ④ AI(Ollama) 연결 확인, 없으면 설치 방법 */
function AiStep({ api, model, onOk }: { api: JarvisApi; model: string; onOk: (v: boolean) => void }) {
  const [ai, setAi] = useState<{ ok: boolean; model?: string; detail?: string } | null>(null);
  const check = () => { setAi(null); api.health().then((h) => setAi(h.ai), () => setAi({ ok: false, detail: 'PC 자비스 서버에 연결할 수 없습니다.' })); };
  useEffect(() => { check(); }, []); // eslint-disable-line
  useEffect(() => onOk(!!ai?.ok), [ai?.ok]); // eslint-disable-line
  if (!ai) return <p role="status">확인하는 중…</p>;
  if (ai.ok) return <p className="setup-status" role="status">✔ 연결되었습니다: {ai.model}</p>;
  return (
    <div className="notice" role="alert">
      <p>{ai.detail}</p>
      <ol>
        <li><a href="https://ollama.com/download" target="_blank" rel="noreferrer">ollama.com</a>에서 Ollama를 무료로 내려받아 설치합니다.</li>
        <li>명령 프롬프트에서 <code>ollama pull {model}</code>을 실행해 AI 모델을 받습니다. (처음 한 번, 몇 GB)</li>
        <li>아래 "다시 확인"을 누릅니다.</li>
      </ol>
      <p className="subtitle">AI가 없어도 알람·메모·음성 인식은 동작합니다. 지금 못 하면 "건너뛰기"를 누르세요.</p>
      <button className="big" onClick={check}>다시 확인</button>
    </div>
  );
}

/** ⑤ iPhone 연결 (QR) */
function IphoneStep({ api, onOk }: { api: JarvisApi; onOk: (v: boolean) => void }) {
  const [pair, setPair] = useState<any>(null);
  const [count0, setCount0] = useState<number | null>(null);
  const [linked, setLinked] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { api.health().then((h) => setCount0(h.devices ?? 0)).catch(() => setCount0(0)); }, [api]);
  // QR을 띄운 동안 새 기기가 등록되면 완료
  useEffect(() => {
    if (!pair || count0 == null) return;
    const t = setInterval(() => api.health().then((h) => { if ((h.devices ?? 0) > count0) setLinked(true); }).catch(() => {}), 2000);
    return () => clearInterval(t);
  }, [pair, count0]); // eslint-disable-line
  useEffect(() => onOk(linked), [linked]); // eslint-disable-line
  const show = async () => { setErr(''); try { setPair(await api.pairStart()); } catch (e: any) { setErr(e.message); } };
  return (
    <div>
      {!pair && <button className="big wide" onClick={show}>📱 QR코드 표시</button>}
      {err && <p className="error" role="alert">{err}</p>}
      {pair && !linked && (
        <>
          <p>iPhone 카메라로 ① 인증서 QR을 찍어 설치·신뢰한 뒤, ② 자비스 연결 QR을 찍으세요. (자세한 방법: IPHONE_SETUP_KR.md)</p>
          <div className="row" style={{ justifyContent: 'space-around' }}>
            <div style={{ textAlign: 'center' }}><div className="qr" dangerouslySetInnerHTML={{ __html: pair.certQr }} /><div>① 인증서</div></div>
            <div style={{ textAlign: 'center' }}><div className="qr" dangerouslySetInnerHTML={{ __html: pair.qr }} /><div>② 자비스 연결</div></div>
          </div>
          <p>연결 코드: <b style={{ fontSize: 30, letterSpacing: 6, color: 'var(--c)' }}>{pair.code}</b></p>
        </>
      )}
      <p className="setup-status" role="status">{linked ? '✔ iPhone이 연결되었습니다' : pair ? 'iPhone에서 등록을 기다리는 중…' : ''}</p>
    </div>
  );
}
