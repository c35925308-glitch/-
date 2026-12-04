// ASTRA DIGIMON AI 4.0 - 게임 관리 대시보드
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppConfig, EngineStatus, RunMode } from '../shared/types';
import { api } from './api';
import { MODE_LABELS } from '../core/modes';
import { formatMinutes } from '../core/exp';
import { COMMAND_HELP } from '../core/commands';
import { configureTts, record, speak } from './voice';
import { BarList, Card, fmtTime, Gauge, LineChart, SourceTag, Stat } from './components/ui';
import { CalibrationPanel, DecisionsPanel, DungeonPanel, ItemsPanel, QuestPanel, SettingsPanel, StatsPanel, StrategyPanel, TrainingPanel, type DataAll } from './components/panels';

const TABS = [
  ['dash', '대시보드'], ['strategy', '사냥터·전략'], ['training', '디지몬 육성'], ['quest', '퀘스트·일일'], ['dungeon', '던전'],
  ['items', '아이템·인벤토리'], ['stats', '통계·보고서'], ['log', 'AI 판단 기록'], ['calib', '화면 보정'], ['settings', '설정'],
] as const;
type Tab = (typeof TABS)[number][0];

const STATE_LABEL: Record<EngineStatus['state'], string> = { idle: '대기', running: '실행 중', paused: '일시정지', emergency: '긴급 정지', error: '오류 정지' };

export default function App() {
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [preview, setPreview] = useState<string>('');
  const [tab, setTab] = useState<Tab>('dash');
  const [data, setData] = useState<DataAll | null>(null);
  const [toast, setToast] = useState('');
  const [testScreen, setTestScreen] = useState(false);
  const [history, setHistory] = useState<{ x: number; y: number }[]>([]);
  const lastAt = useRef(0);

  const notify = useCallback((m: string) => { setToast(m); window.setTimeout(() => setToast((t) => (t === m ? '' : t)), 6000); }, []);
  const refreshData = useCallback(async () => { try { setData(await api.call<DataAll>('data:all')); } catch (e) { notify((e as Error).message); } }, [notify]);

  useEffect(() => {
    void api.status().then(setStatus);
    void api.config().then((c) => { setCfg(c); configureTts(c.features.voiceAlerts && c.voice.ttsEnabled, c.voice.ttsRate); });
    void refreshData();
    const offs = [
      api.on<EngineStatus>('status', (s) => {
        setStatus(s);
        const sn = s.lastSnapshot;
        if (sn && sn.at !== lastAt.current && sn.digimonLevel && sn.expPercent !== undefined) {
          lastAt.current = sn.at;
          setHistory((h) => [...h.slice(-600), { x: sn.at, y: sn.digimonLevel! * 100 + sn.expPercent! }]);
        }
      }),
      api.on<string>('preview', setPreview),
      api.on<{ text: string; priority: number }>('speak', (p) => speak(p.text, p.priority)),
      api.on<string>('notice', (m) => notify(m)),
    ];
    const t = window.setInterval(() => void refreshData(), 15_000);
    return () => { offs.forEach((o) => o()); window.clearInterval(t); };
  }, [refreshData, notify]);

  const saveCfg = useCallback(async (patch: unknown) => {
    try { const c = await api.setConfig(patch); setCfg(c); configureTts(c.features.voiceAlerts && c.voice.ttsEnabled, c.voice.ttsRate); } catch (e) { notify((e as Error).message); }
  }, [notify]);

  const act = async (ch: string, ...a: unknown[]) => {
    try { const r = await api.call<string>(ch, ...a); if (typeof r === 'string') notify(r); setStatus(await api.status()); } catch (e) { notify((e as Error).message); }
  };

  if (!status || !cfg) return <div className="loading">ASTRA DIGIMON AI 불러오는 중…</div>;
  const s = status.lastSnapshot;
  const st = status.stats;
  const top = status.recommendations[0];
  const state = status.state;

  return (
    <div className={'app state-' + state}>
      <header className="topbar">
        <div className="brand"><b>ASTRA DIGIMON AI</b> <span>4.0</span></div>
        <div className={'state-badge s-' + state} role="status">{STATE_LABEL[state]}</div>
        <label className="mode-select">실행 모드
          <select value={cfg.mode} onChange={(e) => void saveCfg({ mode: e.target.value as RunMode })}>
            {(Object.keys(MODE_LABELS) as RunMode[]).map((m) => <option key={m} value={m}>{MODE_LABELS[m]}</option>)}
          </select>
        </label>
        <div className="controls">
          <button className="btn btn-start" disabled={state === 'running' || state === 'emergency'} onClick={() => void act('engine:start')}>▶ 전체 시작</button>
          <button className="btn btn-pause" disabled={state !== 'running'} onClick={() => void act('engine:pause')}>❚❚ 일시정지</button>
          <button className="btn btn-resume" disabled={state !== 'paused' && state !== 'error'} onClick={() => void act(state === 'error' ? 'engine:start' : 'engine:resume')}>↻ 다시 시작</button>
          {state === 'emergency'
            ? <button className="btn btn-reset" onClick={() => void act('engine:reset')}>긴급 정지 해제</button>
            : <button className="btn btn-emergency" onClick={() => void act('engine:emergency')} title={`단축키: ${cfg.safety.emergencyHotkey}`}>■ 긴급 정지</button>}
        </div>
      </header>

      <nav className="tabs" role="tablist">
        {TABS.map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'tab on' : 'tab'} onClick={() => { setTab(id); void refreshData(); }}>{label}</button>)}
      </nav>

      <div className="message-bar" role="log" aria-live="polite">
        <span>{status.message}</span>
        <span className="engines">
          <span className={status.ocrReady ? 'ok' : 'no'}>OCR {status.ocrReady ? '준비' : '없음'}</span>
          <span className={status.opencvReady ? 'ok' : 'no'}>OpenCV {status.opencvReady ? '준비' : '없음'}</span>
          <span className={status.ollamaReady ? 'ok' : 'off'}>Ollama {cfg.features.ollama ? (status.ollamaReady ? '연결' : '미연결') : '꺼짐'}</span>
          {s?.source === 'SAMPLE' && <span className="no">가상 테스트 화면 데이터</span>}
        </span>
      </div>

      <main className="content">
        {tab === 'dash' && (
          <div className="dash">
            <Card title="게임 화면 실시간 미리보기" className="preview-card" right={<span className="muted">{s?.windowTitle ?? (s?.gameRunning ? '창을 찾는 중' : '게임 미실행')}</span>}>
              {preview ? <img className="preview" src={preview} alt="게임 화면 미리보기" /> : <div className="preview empty">전체 시작을 누르면 게임 화면이 표시됩니다</div>}
              <div className="row gap">
                <button className="btn" onClick={() => void act('analyze:once')}>지금 한 번 분석</button>
                <label className="inline"><input type="checkbox" checked={testScreen} onChange={async (e) => { setTestScreen(e.target.checked); await api.call('engine:testScreen', e.target.checked); }} /> 가상 테스트 화면 사용 (실제 게임 아님)</label>
                <button className="btn" onClick={() => void act('launcher:open')}>공식 런처 실행</button>
              </div>
              <div className="conf">인식 신뢰도 {s ? Math.round(s.confidence * 100) + '%' : '-'} {s?.notes.length ? '· ' + s.notes.join(' · ') : ''}</div>
            </Card>

            <Card title="현재 레벨" className="level-card" right={<SourceTag source={s?.source} />}>
              <div className="levels">
                <div className="lv"><span>디지몬</span><b>{s?.digimonLevel ?? '-'}</b></div>
                <div className="lv"><span>테이머</span><b>{s?.tamerLevel ?? '-'}</b></div>
                <div className="lv target"><span>목표 레벨</span>
                  <input type="number" min={1} max={150} value={cfg.targetLevel} aria-label="목표 레벨" onChange={(e) => void saveCfg({ targetLevel: Number(e.target.value) })} />
                </div>
              </div>
              <Gauge kind="hp" label="HP" ratio={s?.hp?.ratio} text={s?.hp?.cur !== undefined ? `${s.hp.cur.toLocaleString()} / ${s.hp.max?.toLocaleString()}` : undefined} />
              <Gauge kind="ds" label="DS" ratio={s?.ds?.ratio} text={s?.ds?.cur !== undefined ? `${s.ds.cur.toLocaleString()} / ${s.ds.max?.toLocaleString()}` : undefined} />
              <Gauge kind="exp" label="EXP" ratio={s?.expPercent !== undefined ? s.expPercent / 100 : undefined} text={s?.expPercent !== undefined ? s.expPercent.toFixed(2) + '%' : undefined} />
              <div className="stats-grid">
                <Stat label="분당 경험치" value={st ? st.perMinutePct.toFixed(3) + '%' : '-'} />
                <Stat label="시간당 경험치" value={st ? st.perHourPct.toFixed(2) + '%' : '-'} hint={st?.perHourAbs ? st.perHourAbs.toLocaleString() + ' EXP' : undefined} />
                <Stat label="목표까지" value={st ? formatMinutes(st.etaMinutes) : '-'} hint={st?.etaEstimated ? '추정 (필요 경험치 표 없음)' : undefined} />
                <Stat label="레벨업 / 사냥" value={st ? `${st.levelUps}회 / ${st.huntMinutes}분` : '-'} />
                <Stat label="물약" value={s?.potions ?? '-'} hint={s?.potions !== undefined && s.potions <= cfg.safety.potionLowCount ? '부족' : undefined} />
                <Stat label="효율 추세" value={{ up: '상승 ▲', flat: '유지', down: '하락 ▼', unknown: '계산 중' }[st?.efficiencyTrend ?? 'unknown']} />
              </div>
            </Card>

            <Card title="경험치 그래프 (레벨×100 + %)">
              <LineChart points={history} yLabel="" />
            </Card>

            <Card title="추천 사냥터 · 추천 몬스터" right={top && <SourceTag source={top.ground.source} />}>
              {top ? (
                <div className="rec">
                  <div className="rec-main"><b>{top.ground.name}</b><span>Lv.{top.ground.minLevel}~{top.ground.maxLevel}</span></div>
                  <div className="rec-mon">추천 몬스터: <b>{top.bestMonster?.name}</b> Lv.{top.bestMonster?.level} · 예상 {top.expPerHourEst.toLocaleString()} EXP/시간 · 위험도 {Math.round(top.risk * 100)}%</div>
                  <ul className="reasons">{top.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                  {s?.target && <div className="cur-target">현재 대상: {s.target.name} {s.target.level ? `Lv.${s.target.level}` : ''}</div>}
                </div>
              ) : <div className="empty">디지몬 레벨을 인식하거나 디지몬 육성 탭에서 육성 중인 디지몬을 등록하세요</div>}
            </Card>

            <Card title="AI 판단 기록" className="decisions-card">
              <ul className="decisions">
                {status.lastDecisions.slice(0, 12).map((d, i) => (
                  <li key={d.at + ':' + i} className={'p' + d.priority}><span className="time">{fmtTime(d.at)}</span><span className="prio">{d.priority}</span><span className="msg">{d.message}{d.by === 'ollama' && <em> (로컬 AI)</em>}</span></li>
                ))}
                {!status.lastDecisions.length && <li className="empty">아직 판단 기록이 없습니다</li>}
              </ul>
            </Card>

            <Card title="아이템 획득 · 퀘스트 진행">
              <div className="two">
                <ul className="items">{(data?.items ?? []).slice(0, 8).map((it) => <li key={String(it.id)} className={Number(it.rare) ? 'rare' : ''}>{String(it.name)} <small>{fmtTime(Number(it.at))}</small></li>)}{!data?.items?.length && <li className="empty">획득 기록 없음</li>}</ul>
                <ul className="items">{(s?.questLines ?? []).map((q) => <li key={q}>{q}</li>)}{!s?.questLines?.length && <li className="empty">퀘스트 창 인식 대기</li>}</ul>
              </div>
            </Card>

            <CommandBox cfg={cfg} notify={notify} />
          </div>
        )}
        {tab === 'strategy' && <StrategyPanel status={status} data={data} />}
        {tab === 'training' && <TrainingPanel data={data} refresh={refreshData} notify={notify} />}
        {tab === 'quest' && <QuestPanel data={data} refresh={refreshData} notify={notify} />}
        {tab === 'dungeon' && <DungeonPanel data={data} refresh={refreshData} notify={notify} />}
        {tab === 'items' && <ItemsPanel data={data} />}
        {tab === 'stats' && <StatsPanel notify={notify} />}
        {tab === 'log' && <DecisionsPanel data={data} />}
        {tab === 'calib' && <CalibrationPanel cfg={cfg} save={saveCfg} notify={notify} />}
        {tab === 'settings' && <SettingsPanel cfg={cfg} save={saveCfg} notify={notify} refresh={refreshData} />}
      </main>
      {toast && <div className="toast" role="alert">{toast}</div>}
    </div>
  );
}

function CommandBox({ cfg, notify }: { cfg: AppConfig; notify: (m: string) => void }) {
  const [text, setText] = useState('');
  const [reply, setReply] = useState('');
  const [rec, setRec] = useState(false);
  const run = async (t: string) => {
    try {
      const r = await api.call<{ id: string | null; reply: string }>('cmd:text', t);
      setReply(r.reply); speak(r.reply, 3);
    } catch (e) { notify((e as Error).message); }
  };
  const voice = async () => {
    setRec(true); setReply('듣는 중… (3.5초)');
    try {
      const wav = await record(3500);
      setReply('인식 중…');
      const r = await api.call<{ text: string; reply: string }>('voice:transcribe', wav);
      setReply(`"${r.text}" → ${r.reply}`); speak(r.reply, 3);
    } catch (e) { setReply('음성 명령 실패: ' + (e as Error).message); }
    finally { setRec(false); }
  };
  return (
    <Card title="음성 · 텍스트 명령">
      <form className="row gap" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void run(text); setText(''); }}>
        <input className="cmd" value={text} onChange={(e) => setText(e.target.value)} placeholder="예: 현재 레벨 알려줘" aria-label="명령 입력" />
        <button className="btn" type="submit">실행</button>
        <button className="btn" type="button" disabled={rec || !cfg.features.voiceCommands} onClick={() => void voice()} title={cfg.features.voiceCommands ? '' : '설정에서 음성 명령을 켜세요'}>🎤 말하기</button>
      </form>
      <div className="chips">{COMMAND_HELP.map((c) => <button key={c.say} className="chip" onClick={() => void run(c.say)}>{c.say}</button>)}</div>
      {reply && <div className="reply">{reply}</div>}
    </Card>
  );
}

export { BarList };
