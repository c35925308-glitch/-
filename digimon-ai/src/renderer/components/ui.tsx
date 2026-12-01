// 공용 화면 요소: 게이지, 카드, 그래프
import type { ReactNode } from 'react';
import type { DataSource } from '../../shared/types';

export function Card({ title, children, right, className = '' }: { title: string; children: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <section className={'card ' + className} aria-label={title}>
      <header className="card-head"><h2>{title}</h2>{right}</header>
      <div className="card-body">{children}</div>
    </section>
  );
}

export function Gauge({ label, ratio, text, kind }: { label: string; ratio?: number; text?: string; kind: 'hp' | 'ds' | 'exp' }) {
  const pct = ratio === undefined ? 0 : Math.max(0, Math.min(1, ratio)) * 100;
  return (
    <div className={'gauge gauge-' + kind} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
      <span className="gauge-label">{label}</span>
      <div className="gauge-track"><div className="gauge-fill" style={{ width: pct + '%' }} /></div>
      <span className="gauge-text">{ratio === undefined ? '인식 대기' : text ?? pct.toFixed(1) + '%'}</span>
    </div>
  );
}

export function SourceTag({ source }: { source?: DataSource | string }) {
  if (!source) return null;
  const label = source === 'SAMPLE' ? '예시' : source === 'USER_VERIFIED' ? '확인 자료' : source === 'GAME_OCR' ? '실제 게임' : source;
  return <span className={'tag tag-' + String(source).toLowerCase()}>{label}</span>;
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return <div className="stat"><div className="stat-label">{label}</div><div className="stat-value">{value}</div>{hint && <div className="stat-hint">{hint}</div>}</div>;
}

/** 시간-값 선 그래프 (SVG) */
export function LineChart({ points, height = 180, yLabel = '%', color = 'var(--blue)' }: { points: { x: number; y: number }[]; height?: number; yLabel?: string; color?: string }) {
  const W = 600, H = height, P = 34;
  if (points.length < 2) return <div className="empty">그래프를 그릴 기록이 아직 없습니다</div>;
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (y1 - y0 < 1e-6) { y0 -= 1; y1 += 1; }
  const sx = (x: number) => P + ((x - x0) / Math.max(1, x1 - x0)) * (W - P - 8);
  const sy = (y: number) => H - 22 - ((y - y0) / (y1 - y0)) * (H - 34);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
  const t = (ms: number) => new Date(ms).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="경험치 그래프">
      {[0, 0.5, 1].map((f) => { const y = y0 + (y1 - y0) * f; return <g key={f}><line x1={P} x2={W - 8} y1={sy(y)} y2={sy(y)} className="grid" /><text x={2} y={sy(y) + 4} className="axis">{y.toFixed(1)}{yLabel}</text></g>; })}
      <path d={d} fill="none" stroke={color} strokeWidth={2.5} strokeLinejoin="round" />
      <text x={P} y={H - 4} className="axis">{t(x0)}</text>
      <text x={W - 8} y={H - 4} className="axis" textAnchor="end">{t(x1)}</text>
    </svg>
  );
}

export function BarList({ rows, unit = '' }: { rows: { label: string; value: number }[]; unit?: string }) {
  if (!rows.length) return <div className="empty">기록 없음</div>;
  const max = Math.max(...rows.map((r) => r.value), 1e-9);
  return (
    <ul className="barlist">
      {rows.map((r) => (
        <li key={r.label}><span className="bl-label">{r.label}</span><span className="bl-track"><span className="bl-fill" style={{ width: (r.value / max) * 100 + '%' }} /></span><span className="bl-val">{r.value.toLocaleString('ko-KR')}{unit}</span></li>
      ))}
    </ul>
  );
}

export function Toggle({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-ui" aria-hidden />
      <span className="toggle-label">{label}{hint && <small>{hint}</small>}</span>
    </label>
  );
}

export function fmtTime(ms?: number) { return ms ? new Date(ms).toLocaleTimeString('ko-KR') : '-'; }
