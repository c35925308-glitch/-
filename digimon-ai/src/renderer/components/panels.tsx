// 기능별 탭 화면
import { useEffect, useRef, useState } from 'react';
import type { AppConfig, Digimon, Dungeon, EngineStatus, FeatureToggles, HuntingGround, Monster, Quest, Rect, RoiKey } from '../../shared/types';
import { api } from '../api';
import { BarList, Card, fmtTime, LineChart, SourceTag, Stat, Toggle } from './ui';
import { formatMinutes } from '../../core/exp';

type Row = Record<string, unknown>;
export interface DataAll {
  level: number;
  grounds: HuntingGround[]; monsters: Monster[]; quests: Quest[]; rankedQuests: (Quest & { score: number; expPerMin: number })[];
  dungeons: { dungeon: Dungeon; ok: boolean; risk: number; expPerMin: number; score: number; reasons: string[] }[];
  digimons: Digimon[]; training: { digimon: Digimon; score: number; remain: number }[];
  items: Row[]; decisions: Row[]; errors: Row[];
  inventoryAdvice: { name: string; count: number; category: string; advice: string; reason: string; needsConfirm: boolean }[];
  daily: { lastReset: number; nextReset: number };
  dayPlan: { order: number; kind: string; title: string; minutes: number; exp?: number; note?: string }[];
  hasExpTable: boolean;
}
type Notify = (m: string) => void;

export function StrategyPanel({ status, data }: { status: EngineStatus; data: DataAll | null }) {
  const sample = data?.grounds.some((g) => g.source === 'SAMPLE');
  return (
    <div className="grid2">
      {sample && <div className="warn wide">현재 사냥터·몬스터 자료는 <b>예시(SAMPLE) 데이터</b>입니다. 실제 게임 버전의 확인된 자료를 설정 &gt; 게임 자료 가져오기로 넣으면 추천이 실제 기준으로 바뀝니다.</div>}
      <Card title={`사냥터 효율 비교 (Lv.${status.lastSnapshot?.digimonLevel ?? data?.level ?? '-'} 기준)`} className="wide">
        <table className="table">
          <thead><tr><th>순위</th><th>사냥터</th><th>권장 레벨</th><th>추천 몬스터</th><th>예상 EXP/시간</th><th>위험도</th><th>판단 근거</th></tr></thead>
          <tbody>
            {status.recommendations.map((r, i) => (
              <tr key={r.ground.id}><td>{i + 1}</td><td>{r.ground.name} <SourceTag source={r.ground.source} /></td><td>{r.ground.minLevel}~{r.ground.maxLevel}</td>
                <td>{r.bestMonster?.name} Lv.{r.bestMonster?.level}</td><td>{r.expPerHourEst.toLocaleString()}</td><td>{Math.round(r.risk * 100)}%</td><td className="small">{r.reasons.join(' · ')}</td></tr>
            ))}
            {!status.recommendations.length && <tr><td colSpan={7} className="empty">레벨을 알아야 비교할 수 있습니다</td></tr>}
          </tbody>
        </table>
      </Card>
      <Card title="몬스터 데이터베이스" className="wide">
        <table className="table">
          <thead><tr><th>몬스터</th><th>레벨</th><th>경험치</th><th>위험도</th><th>선공</th><th>사냥터</th><th>출처</th></tr></thead>
          <tbody>{data?.monsters.map((m) => (
            <tr key={m.id}><td>{m.name}</td><td>{m.level}</td><td>{m.exp.toLocaleString()}</td><td>{'★'.repeat(m.danger)}</td><td>{m.aggressive ? '예' : ''}</td>
              <td>{data.grounds.find((g) => g.id === m.groundId)?.name}</td><td><SourceTag source={m.source} /></td></tr>
          ))}</tbody>
        </table>
      </Card>
    </div>
  );
}

export function TrainingPanel({ data, refresh, notify }: { data: DataAll | null; refresh: () => void; notify: Notify }) {
  const empty: Partial<Digimon> = { name: '', level: 1, targetLevel: 99, priority: 3, active: false };
  const [form, setForm] = useState<Partial<Digimon>>(empty);
  const save = async () => {
    if (!form.name?.trim()) return notify('디지몬 이름을 입력하세요');
    try { await api.call('data:digimon:save', form); setForm(empty); refresh(); notify('저장했습니다'); } catch (e) { notify((e as Error).message); }
  };
  const next = data?.training[0];
  return (
    <div className="grid2">
      <Card title="디지몬 목록 · 레벨 관리" className="wide">
        <table className="table">
          <thead><tr><th>육성 중</th><th>이름</th><th>레벨</th><th>목표</th><th>남은 레벨</th><th>전투력</th><th>진화 조건 메모</th><th>우선순위</th><th></th></tr></thead>
          <tbody>{data?.digimons.map((d) => (
            <tr key={d.id} className={d.active ? 'active-row' : ''}>
              <td><input type="radio" name="active" checked={d.active} onChange={async () => { await api.call('data:digimon:save', { ...d, active: true }); refresh(); }} aria-label={`${d.name} 육성 대상`} /></td>
              <td>{d.name}</td><td>{d.level}</td><td>{d.targetLevel}</td><td>{Math.max(0, d.targetLevel - d.level)}{d.level >= d.targetLevel && ' ✔ 달성'}</td><td>{d.power ?? '-'}</td><td className="small">{d.evolutionNote}</td><td>{d.priority}</td>
              <td><button className="btn sm" onClick={() => setForm(d)}>수정</button> <button className="btn sm danger" onClick={async () => { if (confirm(`${d.name}을(를) 삭제할까요?`)) { await api.call('data:delete', 'digimon', d.id); refresh(); } }}>삭제</button></td>
            </tr>
          ))}{!data?.digimons.length && <tr><td colSpan={9} className="empty">아래에서 디지몬을 등록하세요</td></tr>}</tbody>
        </table>
      </Card>
      <Card title={form.id ? '디지몬 수정' : '디지몬 등록'}>
        <div className="form">
          <label>이름<input value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>현재 레벨<input type="number" value={form.level ?? 1} onChange={(e) => setForm({ ...form, level: Number(e.target.value) })} /></label>
          <label>목표 레벨<input type="number" value={form.targetLevel ?? 99} onChange={(e) => setForm({ ...form, targetLevel: Number(e.target.value) })} /></label>
          <label>전투력<input type="number" value={form.power ?? ''} onChange={(e) => setForm({ ...form, power: e.target.value ? Number(e.target.value) : undefined })} /></label>
          <label>우선순위 (1~5)<input type="number" min={1} max={5} value={form.priority ?? 3} onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })} /></label>
          <label>진화 조건·장비 메모<input value={form.evolutionNote ?? ''} onChange={(e) => setForm({ ...form, evolutionNote: e.target.value })} /></label>
          <Toggle label="지금 육성 중" checked={!!form.active} onChange={(v) => setForm({ ...form, active: v })} />
          <div className="row gap"><button className="btn btn-start" onClick={() => void save()}>저장</button>{form.id && <button className="btn" onClick={() => setForm(empty)}>취소</button>}</div>
        </div>
      </Card>
      <Card title="육성 우선순위 · 다음 육성 대상">
        {next ? <div className="rec"><div className="rec-main"><b>{next.digimon.name}</b><span>목표까지 {next.remain}레벨</span></div></div> : <div className="empty">목표 레벨 미달 디지몬이 없습니다</div>}
        <ol className="plain">{data?.training.map((t) => <li key={t.digimon.id}>{t.digimon.name} - Lv.{t.digimon.level} → {t.digimon.targetLevel} (점수 {t.score})</li>)}</ol>
      </Card>
    </div>
  );
}

export function QuestPanel({ data, refresh, notify }: { data: DataAll | null; refresh: () => void; notify: Notify }) {
  const setStatus = async (id: number, s: string) => { try { await api.call('data:quest:status', id, s); refresh(); } catch (e) { notify((e as Error).message); } };
  const daily = data?.quests.filter((q) => q.daily) ?? [];
  const pendingDaily = daily.filter((q) => q.status !== 'done');
  return (
    <div className="grid2">
      <Card title="일일 퀘스트" right={data && <span className="muted">다음 초기화 {new Date(data.daily.nextReset).toLocaleString('ko-KR')}</span>}>
        {pendingDaily.length > 0 && <div className="warn">미완료 일일 퀘스트 {pendingDaily.length}개</div>}
        <QuestTable quests={daily} onStatus={setStatus} />
      </Card>
      <Card title="하루 육성 계획 (자동 생성, 3시간 기준)">
        <ol className="plan">{data?.dayPlan.map((p) => <li key={p.order}><b>{p.title}</b> <span className="muted">{p.minutes}분{p.exp ? ` · 약 ${p.exp.toLocaleString()} EXP` : ''}{p.note ? ` · ${p.note}` : ''}</span></li>)}</ol>
      </Card>
      <Card title="레벨업에 유리한 퀘스트 (분당 경험치 순)" className="wide">
        <table className="table">
          <thead><tr><th>순위</th><th>퀘스트</th><th>최소 레벨</th><th>경험치</th><th>예상 시간</th><th>분당 경험치</th><th>상태</th><th></th></tr></thead>
          <tbody>{data?.rankedQuests.map((q, i) => (
            <tr key={q.id}><td>{i + 1}</td><td>{q.name} <SourceTag source={q.source} /></td><td>{q.minLevel}</td><td>{q.expReward.toLocaleString()}</td><td>{q.estMinutes}분</td><td>{q.expPerMin.toLocaleString()}</td><td>{q.status === 'progress' ? '진행 중' : '가능'}</td>
              <td><button className="btn sm" onClick={() => void setStatus(q.id, 'progress')}>진행</button> <button className="btn sm" onClick={() => void setStatus(q.id, 'done')}>완료</button></td></tr>
          ))}</tbody>
        </table>
      </Card>
      <Card title="전체 퀘스트 기록" className="wide"><QuestTable quests={data?.quests ?? []} onStatus={setStatus} /></Card>
    </div>
  );
}

function QuestTable({ quests, onStatus }: { quests: Quest[]; onStatus: (id: number, s: string) => void }) {
  const label = { available: '미완료', progress: '진행 중', done: '완료' } as const;
  return (
    <table className="table">
      <thead><tr><th>퀘스트</th><th>레벨</th><th>경험치</th><th>상태</th><th>완료 시각</th><th></th></tr></thead>
      <tbody>{quests.map((q) => (
        <tr key={q.id} className={q.status === 'done' ? 'done-row' : ''}><td>{q.name} <SourceTag source={q.source} /></td><td>{q.minLevel}</td><td>{q.expReward.toLocaleString()}</td><td>{label[q.status]}</td><td>{q.doneAt ? new Date(q.doneAt).toLocaleString('ko-KR') : '-'}</td>
          <td>{q.status === 'done' ? <button className="btn sm" onClick={() => onStatus(q.id, 'available')}>되돌리기</button> : <button className="btn sm" onClick={() => onStatus(q.id, 'done')}>완료 기록</button>}</td></tr>
      ))}</tbody>
    </table>
  );
}

export function DungeonPanel({ data, refresh, notify }: { data: DataAll | null; refresh: () => void; notify: Notify }) {
  const log = async (id: number, result: string) => {
    const min = Number(prompt('소요 시간(분)?', '15') ?? 0);
    const exp = Number(prompt('획득 경험치?', '0') ?? 0);
    try { await api.call('data:dungeon:log', id, result, min, exp); refresh(); notify('던전 기록을 저장했습니다'); } catch (e) { notify((e as Error).message); }
  };
  return (
    <Card title={`던전 분석 (Lv.${data?.level ?? '-'} 기준)`}>
      <table className="table">
        <thead><tr><th>던전</th><th>입장 레벨</th><th>권장 전투력</th><th>보스 위험</th><th>경험치</th><th>분당 경험치</th><th>입장 가능</th><th>판단</th><th>기록</th></tr></thead>
        <tbody>{data?.dungeons.map((d) => (
          <tr key={d.dungeon.id} className={d.ok ? '' : 'done-row'}><td>{d.dungeon.name} <SourceTag source={d.dungeon.source} /></td><td>{d.dungeon.minLevel}</td><td>{d.dungeon.recommendedPower.toLocaleString()}</td>
            <td>{'★'.repeat(d.dungeon.bossDanger)} ({Math.round(d.risk * 100)}%)</td><td>{d.dungeon.expReward.toLocaleString()}</td><td>{d.expPerMin.toLocaleString()}</td><td>{d.ok ? '가능' : '불가'}</td>
            <td className="small">{d.reasons.join(' · ') || '추천'}</td>
            <td><button className="btn sm" onClick={() => void log(d.dungeon.id, 'clear')}>완료</button> <button className="btn sm danger" onClick={() => void log(d.dungeon.id, 'fail')}>실패</button></td></tr>
        ))}</tbody>
      </table>
      <p className="muted">공식적으로 허용된 던전 자동화 기능이 확인되기 전까지는 분석·추천·기록만 제공합니다.</p>
    </Card>
  );
}

export function ItemsPanel({ data }: { data: DataAll | null }) {
  const label: Record<string, string> = { protect: '보호', keep: '보유', store: '보관 추천', 'sell-candidate': '판매 후보' };
  return (
    <div className="grid2">
      <Card title="아이템 획득 기록">
        <table className="table"><thead><tr><th>시각</th><th>아이템</th><th>분류</th><th>맵</th><th>출처</th></tr></thead>
          <tbody>{data?.items.map((it) => <tr key={String(it.id)} className={Number(it.rare) ? 'rare-row' : ''}><td>{fmtTime(Number(it.at))}</td><td>{String(it.name)}{Number(it.rare) ? ' ★희귀' : ''}</td><td>{String(it.category)}</td><td>{String(it.map ?? '')}</td><td><SourceTag source={String(it.source)} /></td></tr>)}</tbody>
        </table>
      </Card>
      <Card title="인벤토리 정리 추천">
        <div className="warn">판매·삭제는 이 프로그램이 직접 하지 않습니다. 게임에서 직접 확인 후 진행하세요.</div>
        <table className="table"><thead><tr><th>아이템</th><th>획득 수</th><th>분류</th><th>추천</th><th>이유</th></tr></thead>
          <tbody>{data?.inventoryAdvice.map((a) => <tr key={a.name}><td>{a.name}</td><td>{a.count}</td><td>{a.category}</td><td className={'adv-' + a.advice}>{label[a.advice]}</td><td className="small">{a.reason}</td></tr>)}</tbody>
        </table>
      </Card>
    </div>
  );
}

interface StatsBundle { expGainPct: number; levelUps: number; huntMinutes: number; perHourPct: number; items: number; rareItems: number; potionsUsed: number;
  byDay: { day: string; gainPct: number; levelUps: number; minutes: number }[]; byGround: { ground: string; gainPct: number; minutes: number; perHourPct: number }[];
  byMonster: { monster: string; gainPct: number }[]; itemsByCategory: { category: string; count: number }[]; series: { at: number; level: number; exp: number }[]; sources: Record<string, number> }

export function StatsPanel({ notify }: { notify: Notify }) {
  const [period, setPeriod] = useState<'day' | 'week'>('day');
  const [s, setS] = useState<StatsBundle | null>(null);
  useEffect(() => { void api.call<StatsBundle>('stats', period).then(setS).catch((e) => notify((e as Error).message)); }, [period, notify]);
  const exp = async () => { try { const f = await api.call<string[]>('report:export', period); notify(`보고서 ${f.length}개 저장 (문서\\ASTRA_DIGIMON_AI_보고서)`); } catch (e) { notify((e as Error).message); } };
  return (
    <div className="grid2">
      <div className="row gap wide">
        <button className={'btn ' + (period === 'day' ? 'btn-start' : '')} onClick={() => setPeriod('day')}>오늘</button>
        <button className={'btn ' + (period === 'week' ? 'btn-start' : '')} onClick={() => setPeriod('week')}>최근 7일</button>
        <button className="btn" onClick={() => void exp()}>CSV · JSON 보고서 저장</button>
        {s && <span className="muted">기록 출처: {Object.entries(s.sources).map(([k, v]) => `${k === 'SAMPLE' ? '예시/테스트' : k === 'GAME_OCR' ? '실제 게임' : k} ${v}건`).join(', ') || '없음'}</span>}
      </div>
      <Card title="요약" className="wide">
        <div className="stats-grid six">
          <Stat label="경험치 획득" value={s ? s.expGainPct.toFixed(2) + '%' : '-'} hint="레벨 1개 = 100%" />
          <Stat label="시간당 경험치" value={s ? s.perHourPct.toFixed(2) + '%' : '-'} />
          <Stat label="레벨업" value={s?.levelUps ?? '-'} />
          <Stat label="사냥 시간" value={s ? formatMinutes(s.huntMinutes) : '-'} />
          <Stat label="아이템 / 희귀" value={s ? `${s.items} / ${s.rareItems}` : '-'} />
          <Stat label="물약 소비" value={s?.potionsUsed ?? '-'} />
        </div>
      </Card>
      <Card title="누적 경험치 그래프"><LineChart points={(s?.series ?? []).map((p) => ({ x: p.at, y: p.level * 100 + p.exp }))} yLabel="" /></Card>
      <Card title="일별 경험치"><BarList rows={(s?.byDay ?? []).map((d) => ({ label: d.day, value: d.gainPct }))} unit="%" /></Card>
      <Card title="사냥터별 시간당 경험치"><BarList rows={(s?.byGround ?? []).map((g) => ({ label: g.ground, value: g.perHourPct }))} unit="%/h" /></Card>
      <Card title="몬스터별 경험치"><BarList rows={(s?.byMonster ?? []).slice(0, 10).map((m) => ({ label: m.monster, value: m.gainPct }))} unit="%" /></Card>
      <Card title="아이템 분류별 획득"><BarList rows={(s?.itemsByCategory ?? []).map((c) => ({ label: c.category, value: c.count }))} unit="개" /></Card>
    </div>
  );
}

export function DecisionsPanel({ data }: { data: DataAll | null }) {
  return (
    <div className="grid2">
      <Card title="AI 판단 기록 (우선순위: 1 계정 안전 · 2 생존 · 3 레벨업 · 4 효율 · 5 퀘스트 · 6 아이템 · 7 물약 · 8 인벤토리)" className="wide">
        <table className="table"><thead><tr><th>시각</th><th>우선순위</th><th>분류</th><th>조치</th><th>내용</th><th>판단</th></tr></thead>
          <tbody>{data?.decisions.map((d) => <tr key={String(d.id)} className={'p' + d.priority}><td>{new Date(Number(d.at)).toLocaleString('ko-KR')}</td><td>{String(d.priority)}</td><td>{String(d.category)}</td><td>{String(d.action)}</td><td>{String(d.message)}{d.detail ? <div className="small">{String(d.detail)}</div> : null}</td><td>{d.by === 'ollama' ? '로컬 AI' : '규칙'}</td></tr>)}</tbody>
        </table>
      </Card>
      <Card title="오류 기록" className="wide">
        <table className="table"><thead><tr><th>시각</th><th>위치</th><th>내용</th></tr></thead>
          <tbody>{data?.errors.map((e) => <tr key={String(e.id)}><td>{new Date(Number(e.at)).toLocaleString('ko-KR')}</td><td>{String(e.place)}</td><td>{String(e.message)}</td></tr>)}{!data?.errors.length && <tr><td colSpan={3} className="empty">오류 없음</td></tr>}</tbody>
        </table>
      </Card>
    </div>
  );
}

const ROI_LABELS: Record<RoiKey, string> = {
  tamerLevel: '테이머 레벨', digimonLevel: '디지몬 레벨', hpBar: 'HP 막대', dsBar: 'DS 막대', expBar: 'EXP 막대', hpText: 'HP 숫자', dsText: 'DS 숫자', expText: 'EXP % 숫자',
  target: '대상 몬스터 이름·레벨', mapName: '맵 이름', minimap: '미니맵', potion: '물약 수량', chatLog: '채팅/시스템 로그', quest: '퀘스트 창', skillBar: '스킬 바', dialog: '알림/대화창',
};

export function CalibrationPanel({ cfg, save, notify }: { cfg: AppConfig; save: (p: unknown) => Promise<void>; notify: Notify }) {
  const [frame, setFrame] = useState<{ dataUrl: string; width: number; height: number; title: string } | null>(null);
  const [sel, setSel] = useState<RoiKey>('digimonLevel');
  const [drag, setDrag] = useState<{ x0: number; y0: number; r: Rect } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const grab = async () => { try { setFrame(await api.call('calibration:frame')); } catch (e) { notify((e as Error).message); } };
  const pos = (e: React.MouseEvent) => { const b = box.current!.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), y: Math.min(1, Math.max(0, (e.clientY - b.top) / b.height)) }; };
  return (
    <div className="grid2">
      <Card title="화면 영역 보정 - 게임 화면 위에서 드래그해 영역 지정" className="wide" right={<button className="btn" onClick={() => void grab()}>게임 화면 가져오기</button>}>
        <p className="muted">해상도가 바뀌어도 비율 좌표로 저장되어 같은 위치를 찾습니다. UI 크기 설정을 바꾸면 다시 보정하세요.</p>
        <div className="row gap wrap">{(Object.keys(ROI_LABELS) as RoiKey[]).map((k) => <button key={k} className={'chip ' + (sel === k ? 'on' : '')} onClick={() => setSel(k)}>{ROI_LABELS[k]}</button>)}</div>
        <div className="calib" ref={box}
          onMouseDown={(e) => { if (!frame) return; const p = pos(e); setDrag({ x0: p.x, y0: p.y, r: { x: p.x, y: p.y, w: 0, h: 0 } }); }}
          onMouseMove={(e) => { if (!drag) return; const p = pos(e); setDrag({ ...drag, r: { x: Math.min(drag.x0, p.x), y: Math.min(drag.y0, p.y), w: Math.abs(p.x - drag.x0), h: Math.abs(p.y - drag.y0) } }); }}
          onMouseUp={() => { if (drag && drag.r.w > 0.003 && drag.r.h > 0.003) { const r = drag.r; void save({ roi: { [sel]: r } }).then(() => notify(`${ROI_LABELS[sel]} 영역 저장`)); } setDrag(null); }}>
          {frame ? <img src={frame.dataUrl} alt="보정용 게임 화면" draggable={false} /> : <div className="empty tall">게임을 실행한 뒤 "게임 화면 가져오기"를 누르세요 (대시보드의 가상 테스트 화면을 켜면 테스트 화면을 가져옵니다)</div>}
          {frame && (Object.keys(cfg.roi) as RoiKey[]).map((k) => { const r = cfg.roi[k]; return <div key={k} className={'roi ' + (k === sel ? 'sel' : '')} style={{ left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' }}><span>{ROI_LABELS[k]}</span></div>; })}
          {drag && <div className="roi drawing" style={{ left: drag.r.x * 100 + '%', top: drag.r.y * 100 + '%', width: drag.r.w * 100 + '%', height: drag.r.h * 100 + '%' }} />}
        </div>
        {frame && <div className="muted">{frame.title} · {frame.width}×{frame.height}</div>}
      </Card>
      <Card title="게이지 색상">
        {(['hp', 'ds', 'exp'] as const).map((g) => (
          <div key={g} className="row gap">
            <b className="w60">{g.toUpperCase()}</b>
            <input type="color" aria-label={`${g} 색`} value={'#' + [cfg.gauges[g].r, cfg.gauges[g].g, cfg.gauges[g].b].map((v) => v.toString(16).padStart(2, '0')).join('')}
              onChange={(e) => { const h = e.target.value; void save({ gauges: { [g]: { r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) } } }); }} />
            <label className="inline">허용 오차 <input type="number" value={cfg.gauges[g].tolerance} onChange={(e) => void save({ gauges: { [g]: { tolerance: Number(e.target.value) } } })} /></label>
          </div>
        ))}
      </Card>
      <Card title="선택 영역 좌표 (비율)">
        <div className="form">
          {(['x', 'y', 'w', 'h'] as const).map((k) => <label key={k}>{k}<input type="number" step={0.001} value={cfg.roi[sel][k]} onChange={(e) => void save({ roi: { [sel]: { ...cfg.roi[sel], [k]: Number(e.target.value) } } })} /></label>)}
        </div>
      </Card>
    </div>
  );
}

const FEATURE_LABELS: Record<keyof FeatureToggles, string> = {
  vision: '게임 화면 분석', levelup: '레벨업 판단', hunt: '사냥 관리', skill: '스킬 관리', loot: '아이템 획득 관리', potion: '물약·HP 관리', training: '디지몬 육성',
  quest: '퀘스트 관리', dungeon: '던전 관리', inventory: '인벤토리 관리', daily: '일일 퀘스트', connection: '접속 상태 감지', voiceAlerts: '음성 알림', voiceCommands: '음성 명령', ollama: 'Ollama 로컬 AI 조언',
};

export function SettingsPanel({ cfg, save, notify, refresh }: { cfg: AppConfig; save: (p: unknown) => Promise<void>; notify: Notify; refresh: () => void }) {
  const [voiceStatus, setVoiceStatus] = useState('');
  const [windows, setWindows] = useState<string[]>([]);
  useEffect(() => { void api.call<{ detail: string }>('voice:status').then((s) => setVoiceStatus(s.detail)).catch(() => {}); }, []);
  const imp = async () => { try { const n = await api.call<Record<string, number> | null>('data:import'); if (n) { notify(`가져오기 완료: 사냥터 ${n.grounds}, 몬스터 ${n.monsters}, 퀘스트 ${n.quests}, 던전 ${n.dungeons}, 경험치 표 ${n.expLevels}`); refresh(); } } catch (e) { notify('가져오기 실패: ' + (e as Error).message); } };
  return (
    <div className="grid2">
      <Card title="기능별 켜기 · 끄기">
        <div className="toggles">{(Object.keys(FEATURE_LABELS) as (keyof FeatureToggles)[]).map((k) => <Toggle key={k} label={FEATURE_LABELS[k]} checked={cfg.features[k]} onChange={(v) => void save({ features: { [k]: v } })} />)}</div>
        <p className="muted">실행 모드에 포함되지 않은 기능은 켜져 있어도 동작하지 않습니다. (전체 통합 관리 모드는 모두 사용)</p>
      </Card>
      <Card title="안전 설정">
        <div className="form">
          <label>HP 알림 비율<input type="number" step={0.05} value={cfg.safety.hpAlertRatio} onChange={(e) => void save({ safety: { hpAlertRatio: Number(e.target.value) } })} /></label>
          <label>HP 위험 비율<input type="number" step={0.05} value={cfg.safety.hpDangerRatio} onChange={(e) => void save({ safety: { hpDangerRatio: Number(e.target.value) } })} /></label>
          <label>물약 부족 기준(개)<input type="number" value={cfg.safety.potionLowCount} onChange={(e) => void save({ safety: { potionLowCount: Number(e.target.value) } })} /></label>
          <label>최소 인식 신뢰도<input type="number" step={0.05} value={cfg.safety.minConfidence} onChange={(e) => void save({ safety: { minConfidence: Number(e.target.value) } })} /></label>
          <label>재분석 횟수 (이후 일시정지)<input type="number" value={cfg.safety.reanalyzeTries} onChange={(e) => void save({ safety: { reanalyzeTries: Number(e.target.value) } })} /></label>
          <label>긴급 정지 단축키<input value={cfg.safety.emergencyHotkey} onChange={(e) => void save({ safety: { emergencyHotkey: e.target.value } })} /></label>
          <label>분석 간격(ms)<input type="number" value={cfg.capture.intervalMs} onChange={(e) => void save({ capture: { intervalMs: Number(e.target.value) } })} /></label>
          <label>예약 종료 시각 (HH:MM, 비우면 없음)<input value={cfg.schedule.stopAt ?? ''} placeholder="예: 23:30" onChange={(e) => void save({ schedule: { stopAt: e.target.value || null } })} /></label>
          <Toggle label="예약 종료 시 게임도 종료" checked={cfg.game.closeGameOnScheduledStop} onChange={(v) => void save({ game: { closeGameOnScheduledStop: v } })} />
          <label>일일 초기화 시각(시)<input type="number" min={0} max={23} value={cfg.daily.resetHour} onChange={(e) => void save({ daily: { resetHour: Number(e.target.value) } })} /></label>
        </div>
      </Card>
      <Card title="게임 · 접속">
        <div className="form">
          <label>공식 런처 경로<div className="row gap"><input value={cfg.game.launcherPath} readOnly /><button className="btn sm" onClick={async () => { await api.call('launcher:pick'); }}>찾기</button></div></label>
          <label>게임 프로세스 이름 (쉼표 구분)<input value={cfg.game.processNames.join(', ')} onChange={(e) => void save({ game: { processNames: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) } })} /></label>
          <label>게임 창 제목 키워드 (쉼표 구분)<input value={cfg.game.windowTitleKeywords.join(', ')} onChange={(e) => void save({ game: { windowTitleKeywords: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) } })} /></label>
          <button className="btn" onClick={async () => setWindows(await api.call<string[]>('windows:list'))}>열린 창 목록 보기</button>
          {windows.length > 0 && <ul className="plain small">{windows.map((w) => <li key={w}>{w}</li>)}</ul>}
          <p className="muted">계정 비밀번호는 저장하지 않습니다. 로그인과 보안 인증은 공식 런처에서 직접 진행하세요.</p>
        </div>
      </Card>
      <Card title="게임 자료 (사냥터·몬스터·퀘스트·던전·경험치 표)">
        <p>실제 게임 버전에서 확인한 자료를 JSON으로 가져오면 예시 데이터를 대체합니다.</p>
        <div className="row gap"><button className="btn" onClick={() => void api.call('data:template').then((p) => p && notify('양식 저장: ' + p))}>입력 양식 저장</button><button className="btn btn-start" onClick={() => void imp()}>자료 가져오기</button></div>
      </Card>
      <Card title="음성">
        <div className="form">
          <label>음성 알림 속도<input type="number" step={0.1} min={0.5} max={2} value={cfg.voice.ttsRate} onChange={(e) => void save({ voice: { ttsRate: Number(e.target.value) } })} /></label>
          <label>whisper-server 경로 (음성 명령용, 선택)<input value={cfg.voice.whisperBin} onChange={(e) => void save({ voice: { whisperBin: e.target.value } })} placeholder="비우면 자동 탐색" /></label>
          <label>whisper 모델 경로 (ggml-*.bin)<input value={cfg.voice.whisperModel} onChange={(e) => void save({ voice: { whisperModel: e.target.value } })} placeholder="비우면 자동 탐색" /></label>
          <div className="muted">상태: {voiceStatus}</div>
        </div>
      </Card>
      <Card title="Ollama 로컬 AI (무료, 선택)">
        <div className="form">
          <label>주소<input value={cfg.ollama.url} onChange={(e) => void save({ ollama: { url: e.target.value } })} /></label>
          <label>모델<input value={cfg.ollama.model} onChange={(e) => void save({ ollama: { model: e.target.value } })} /></label>
          <p className="muted">Ollama 조언은 추천으로만 표시되며 정지·조작 권한이 없습니다. 연결되지 않으면 규칙 기반 판단만 사용합니다.</p>
        </div>
      </Card>
      <Card title="공식 자동화 연동 상태" className="wide">
        <p>{cfg.officialAutomation.note}</p>
        <p>확인된 공식 자동화 기능: <b>{cfg.officialAutomation.verifiedFeatures.length ? cfg.officialAutomation.verifiedFeatures.join(', ') : '없음 → 분석·추천·알림 모드로만 동작'}</b></p>
      </Card>
    </div>
  );
}
