import { dayKey, isoWeekKey, monthKey, weekday } from './time';

export interface TradeLike {
  entryTs: number;
  exitTs: number;
  pnlNet: number;
  pnlGross: number;
  costsTotal: number;
  atrEntry?: number | null;
}

export interface Summary {
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  netPnl: number;
  grossPnl: number;
  costsTotal: number;
  profitFactor: number | null; // null = sem perdas (indefinido)
  expectancy: number | null; // média de resultado líquido por operação
  avgWin: number | null;
  avgLoss: number | null;
  payoff: number | null; // média dos ganhos / média das perdas (módulo)
  maxWinStreak: number;
  maxLossStreak: number;
  returnPct: number;
}

export function summarize(trades: TradeLike[], initialCapital: number): Summary {
  const ordered = [...trades].sort((a, b) => a.exitTs - b.exitTs);
  const wins = ordered.filter((t) => t.pnlNet > 0);
  const losses = ordered.filter((t) => t.pnlNet <= 0);
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const gw = sum(wins.map((t) => t.pnlNet));
  const gl = -sum(losses.map((t) => t.pnlNet));
  let cw = 0, cl = 0, mw = 0, ml = 0;
  for (const t of ordered) {
    if (t.pnlNet > 0) { cw++; cl = 0; } else { cl++; cw = 0; }
    mw = Math.max(mw, cw);
    ml = Math.max(ml, cl);
  }
  const net = sum(ordered.map((t) => t.pnlNet));
  const avgWin = wins.length ? gw / wins.length : null;
  const avgLoss = losses.length ? -gl / losses.length : null;
  return {
    trades: ordered.length,
    wins: wins.length,
    losses: losses.length,
    winRatePct: ordered.length ? (wins.length / ordered.length) * 100 : null,
    netPnl: net,
    grossPnl: sum(ordered.map((t) => t.pnlGross)),
    costsTotal: sum(ordered.map((t) => t.costsTotal)),
    profitFactor: gl > 0 ? gw / gl : null,
    expectancy: ordered.length ? net / ordered.length : null,
    avgWin,
    avgLoss,
    payoff: avgWin !== null && avgLoss !== null && avgLoss !== 0 ? avgWin / Math.abs(avgLoss) : null,
    maxWinStreak: mw,
    maxLossStreak: ml,
    returnPct: initialCapital > 0 ? (net / initialCapital) * 100 : 0,
  };
}

export interface PeriodRow {
  period: string;
  trades: number;
  netPnl: number;
  grossPnl: number;
  costsTotal: number;
  winRatePct: number | null;
  cumulative: number;
}

export function groupByPeriod(trades: TradeLike[], kind: 'daily' | 'weekly' | 'monthly'): PeriodRow[] {
  const key = kind === 'daily' ? dayKey : kind === 'weekly' ? isoWeekKey : monthKey;
  const map = new Map<string, TradeLike[]>();
  for (const t of [...trades].sort((a, b) => a.exitTs - b.exitTs)) {
    const k = key(t.exitTs);
    (map.get(k) ?? map.set(k, []).get(k)!).push(t);
  }
  let cum = 0;
  return [...map.entries()].map(([period, ts]) => {
    const net = ts.reduce((a, t) => a + t.pnlNet, 0);
    cum += net;
    return {
      period,
      trades: ts.length,
      netPnl: net,
      grossPnl: ts.reduce((a, t) => a + t.pnlGross, 0),
      costsTotal: ts.reduce((a, t) => a + t.costsTotal, 0),
      winRatePct: (ts.filter((t) => t.pnlNet > 0).length / ts.length) * 100,
      cumulative: cum,
    };
  });
}

export interface BucketRow { bucket: string; trades: number; netPnl: number; grossPnl: number; winRatePct: number | null; profitFactor: number | null }

function bucketRow(bucket: string, ts: TradeLike[]): BucketRow {
  const s = summarize(ts, 1);
  return { bucket, trades: s.trades, netPnl: s.netPnl, grossPnl: s.grossPnl, winRatePct: s.winRatePct, profitFactor: s.profitFactor };
}

export function byHour(trades: TradeLike[]): BucketRow[] {
  const m = new Map<number, TradeLike[]>();
  for (const t of trades) { const h = new Date(t.entryTs * 1000).getUTCHours(); (m.get(h) ?? m.set(h, []).get(h)!).push(t); }
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([h, ts]) => bucketRow(`${String(h).padStart(2, '0')}:00 UTC`, ts));
}

const WD = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
export function byWeekday(trades: TradeLike[]): BucketRow[] {
  const m = new Map<number, TradeLike[]>();
  for (const t of trades) { const d = weekday(t.entryTs); (m.get(d) ?? m.set(d, []).get(d)!).push(t); }
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([d, ts]) => bucketRow(WD[d], ts));
}

/** Volatilidade = ATR no momento da entrada, dividido em tercis dos próprios dados (baixa/média/alta). */
export function byVolatility(trades: TradeLike[]): BucketRow[] {
  const withAtr = trades.filter((t) => typeof t.atrEntry === 'number' && Number.isFinite(t.atrEntry));
  if (withAtr.length < 3) return [];
  const sorted = withAtr.map((t) => t.atrEntry as number).sort((a, b) => a - b);
  const q1 = sorted[Math.floor(sorted.length / 3)];
  const q2 = sorted[Math.floor((2 * sorted.length) / 3)];
  const low = withAtr.filter((t) => (t.atrEntry as number) < q1);
  const mid = withAtr.filter((t) => (t.atrEntry as number) >= q1 && (t.atrEntry as number) < q2);
  const high = withAtr.filter((t) => (t.atrEntry as number) >= q2);
  return [bucketRow('Baixa', low), bucketRow('Média', mid), bucketRow('Alta', high)];
}

export function drawdownCurve(equity: { ts: number; equity: number }[]): { ts: number; drawdownPct: number }[] {
  let peak = -Infinity;
  return equity.map((e) => {
    peak = Math.max(peak, e.equity);
    return { ts: e.ts, drawdownPct: peak > 0 ? ((peak - e.equity) / peak) * 100 : 0 };
  });
}

export const maxDrawdownPct = (equity: { ts: number; equity: number }[]): number =>
  drawdownCurve(equity).reduce((m, d) => Math.max(m, d.drawdownPct), 0);
