import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, type J } from '../api';

export function Card({ title, children, right }: { title?: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="rounded-xl border border-edge bg-panel/80 p-4 shadow-lg shadow-black/20">
      {(title || right) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-sm font-semibold uppercase tracking-wide text-gold">{title}</h2>}
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, sub, cls = '' }: { label: string; value: ReactNode; sub?: ReactNode; cls?: string }) {
  return (
    <div className="rounded-lg border border-edge bg-navy/70 p-3">
      <div className="text-xs text-muted">{label}</div>
      <div className={`num mt-1 text-xl font-semibold ${cls}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
    </div>
  );
}

export function Badge({ kind, children }: { kind: 'ok' | 'warn' | 'bad' | 'off'; children: ReactNode }) {
  const c = { ok: 'bg-up/15 text-up border-up/40', warn: 'bg-gold/15 text-gold border-gold/40', bad: 'bg-down/15 text-down border-down/40', off: 'bg-edge/40 text-muted border-edge' }[kind];
  return <span className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${c}`}>{children}</span>;
}

export function Notice({ kind = 'warn', children }: { kind?: 'warn' | 'bad' | 'info'; children: ReactNode }) {
  const c = { warn: 'border-gold/40 bg-gold/10 text-gold-soft', bad: 'border-down/40 bg-down/10 text-red-200', info: 'border-edge bg-navy text-muted' }[kind];
  return <div className={`rounded-lg border p-3 text-sm ${c}`}>{children}</div>;
}

export function Btn({ children, onClick, kind = 'default', disabled, type = 'button' }: { children: ReactNode; onClick?: () => void; kind?: 'default' | 'gold' | 'danger'; disabled?: boolean; type?: 'button' | 'submit' }) {
  const c = { default: 'border-edge bg-navy hover:bg-edge/50', gold: 'border-gold bg-gold/90 text-ink hover:bg-gold', danger: 'border-down/60 bg-down/20 text-red-100 hover:bg-down/40' }[kind];
  return <button type={type} disabled={disabled} onClick={onClick} className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition disabled:opacity-40 ${c}`}>{children}</button>;
}

export function Table({ head, rows, empty = 'Sem dados.' }: { head: string[]; rows: ReactNode[][]; empty?: string }) {
  if (!rows.length) return <p className="py-6 text-center text-sm text-muted">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-max text-left text-sm">
        <thead><tr className="border-b border-edge text-xs uppercase text-muted">{head.map((h) => <th key={h} className="whitespace-nowrap px-2 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-b border-edge/40 hover:bg-navy/60">{r.map((c, j) => <td key={j} className="num whitespace-nowrap px-2 py-1.5">{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** Carrega dados da API e mostra estado de carregamento/erro (sem inventar valores quando falha). */
export function useApi<T = J>(path: string | null, refreshMs = 0): { data: T | null; error: string | null; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (path === null) return;
    let alive = true;
    setLoading(true);
    api(path)
      .then((d) => { if (alive) { setData(d as T); setError(null); } })
      .catch((e: Error) => { if (alive) setError(e.message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [path, tick]);
  useEffect(() => {
    if (!refreshMs) return;
    const id = setInterval(reload, refreshMs);
    return () => clearInterval(id);
  }, [refreshMs, reload]);
  return { data, error, loading, reload };
}

export function Async({ state, children }: { state: { data: unknown; error: string | null; loading: boolean }; children: ReactNode }) {
  if (state.error && !state.data) return <Notice kind="bad">Dados indisponíveis: {state.error}</Notice>;
  if (!state.data) return <p className="py-10 text-center text-muted">Carregando…</p>;
  return <>{children}</>;
}

/** Curva simples em SVG (patrimônio / drawdown). */
export function LineChart({ points, color = '#d4af37', height = 180, fill = false, invert = false }: { points: { x: number; y: number }[]; color?: string; height?: number; fill?: boolean; invert?: boolean }) {
  if (points.length < 2) return <p className="py-8 text-center text-sm text-muted">Dados insuficientes para o gráfico.</p>;
  const w = 600;
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (y0 === y1) { y0 -= 1; y1 += 1; }
  const X = (x: number) => ((x - x0) / (x1 - x0 || 1)) * w;
  const Y = (y: number) => (invert ? ((y - y0) / (y1 - y0)) * height : height - ((y - y0) / (y1 - y0)) * height);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ');
  return (
    <div>
      <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className="h-44 w-full">
        {fill && <path d={`${d} L${w},${invert ? 0 : height} L0,${invert ? 0 : height} Z`} fill={color} opacity="0.12" />}
        <path d={d} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="num flex justify-between text-xs text-muted"><span>mín {y0.toFixed(2)}</span><span>máx {y1.toFixed(2)}</span></div>
    </div>
  );
}
