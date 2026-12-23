// Robustez estatística. Funções puras, sem rede e sem dependências.
// Objetivo: dizer se um resultado é distinguível de sorte, e quanto ele resiste a custos maiores.
// Nada aqui cria candles ou preços: trabalha sempre sobre candles reais recebidos e trades já fechados.
import type { Candle, ClosedTrade, EngineConfig, EngineEvent, Side } from './types';
import { newState, runSteps } from './engine';

/* ---------- utilidades numéricas ---------- */

/** Gerador pseudoaleatório determinístico (mulberry32): mesma semente, mesmo resultado. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
export const mean = (a: number[]) => (a.length ? sum(a) / a.length : NaN);
export function stdev(a: number[]): number {
  if (a.length < 2) return NaN;
  const m = mean(a);
  return Math.sqrt(sum(a.map((x) => (x - m) ** 2)) / (a.length - 1));
}

/** Função de distribuição normal padrão (Abramowitz-Stegun 7.1.26, erro < 1,5e-7). */
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp((-x * x) / 2);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}

/** Inversa da normal padrão (Acklam). */
export function normInv(p: number): number {
  if (p <= 0 || p >= 1) return p <= 0 ? -Infinity : Infinity;
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  let q: number, r: number;
  if (p < lo) {
    q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - lo) {
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  q = p - 0.5;
  r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/* ---------- R e estatística por operação ---------- */

/** Resultado líquido de cada operação em múltiplos do risco inicial (R). Ignora operações sem risco registrado. */
export function rMultiples(trades: Pick<ClosedTrade, 'pnlNet' | 'riskUsd'>[]): number[] {
  return trades.filter((t) => t.riskUsd > 0).map((t) => t.pnlNet / t.riskUsd);
}

export interface MeanStats {
  n: number;
  mean: number | null;
  sd: number | null;
  se: number | null;
  t: number | null;
  winRatePct: number | null;
}

export function meanStats(rs: number[]): MeanStats {
  const n = rs.length;
  if (n === 0) return { n: 0, mean: null, sd: null, se: null, t: null, winRatePct: null };
  const m = mean(rs);
  const sd = n > 1 ? stdev(rs) : NaN;
  const se = n > 1 ? sd / Math.sqrt(n) : NaN;
  return {
    n,
    mean: m,
    sd: Number.isFinite(sd) ? sd : null,
    se: Number.isFinite(se) ? se : null,
    t: Number.isFinite(se) && se > 0 ? m / se : null,
    winRatePct: (rs.filter((x) => x > 0).length / n) * 100,
  };
}

/** Intervalo bootstrap percentil do R médio. Determinístico pela semente. */
export function bootstrapCI(rs: number[], iters = 2000, seed = 1, alpha = 0.05): { lo: number; hi: number } | null {
  if (rs.length < 2) return null;
  const r = rng(seed);
  const means: number[] = [];
  for (let i = 0; i < iters; i++) {
    let s = 0;
    for (let j = 0; j < rs.length; j++) s += rs[(r() * rs.length) | 0];
    means.push(s / rs.length);
  }
  means.sort((a, b) => a - b);
  return { lo: means[Math.floor((alpha / 2) * iters)], hi: means[Math.min(iters - 1, Math.ceil((1 - alpha / 2) * iters) - 1)] };
}

/** Menor R médio líquido que daria t = tTarget com n operações e desvio-padrão sd (aritmética do erro padrão). */
export const minMeanRForT = (n: number, sd: number, tTarget = 3): number => (n > 0 ? (tTarget * sd) / Math.sqrt(n) : Infinity);

/* ---------- Sharpe deflacionado (Bailey e López de Prado) ---------- */

function moments(x: number[]): { skew: number; kurt: number } {
  const m = mean(x), s = stdev(x);
  const n = x.length;
  if (!(s > 0)) return { skew: 0, kurt: 3 };
  return { skew: sum(x.map((v) => ((v - m) / s) ** 3)) / n, kurt: sum(x.map((v) => ((v - m) / s) ** 4)) / n };
}

/**
 * Probabilidade de o Sharpe por operação verdadeiro superar `benchmarkSr`, corrigida por assimetria e curtose
 * (Probabilistic Sharpe Ratio). Sharpe aqui = média/desvio das operações (sem anualizar).
 */
export function probabilisticSharpe(rs: number[], benchmarkSr = 0): number | null {
  const n = rs.length;
  if (n < 5) return null;
  const sd = stdev(rs);
  if (!(sd > 0)) return null;
  const sr = mean(rs) / sd;
  const { skew, kurt } = moments(rs);
  const denom = Math.sqrt(Math.max(1e-12, 1 - skew * sr + ((kurt - 1) / 4) * sr * sr));
  return normCdf(((sr - benchmarkSr) * Math.sqrt(n - 1)) / denom);
}

/**
 * Sharpe deflacionado: PSR contra o Sharpe máximo esperado ao acaso entre `trials` variantes testadas.
 * trialSharpes = Sharpe por operação de cada variante já testada (para estimar a dispersão entre tentativas).
 * Com uma única tentativa, o benchmark é 0 e DSR = PSR.
 */
export function deflatedSharpe(rs: number[], trials: number, trialSharpes: number[] = []): { dsr: number | null; benchmarkSr: number; trials: number } {
  const N = Math.max(1, Math.floor(trials));
  let bench = 0;
  if (N > 1) {
    const v = trialSharpes.length > 1 ? stdev(trialSharpes) ** 2 : (1 / Math.max(2, rs.length - 1));
    const g = 0.5772156649015329;
    bench = Math.sqrt(v) * ((1 - g) * normInv(1 - 1 / N) + g * normInv(1 - 1 / (N * Math.E)));
  }
  return { dsr: probabilisticSharpe(rs, bench), benchmarkSr: bench, trials: N };
}

/* ---------- backtest offline reutilizando o motor ---------- */

export interface BacktestResult {
  trades: ClosedTrade[];
  events: EngineEvent[];
  signals: number;
  signalsActed: number;
  skippedSize: number; // entradas recusadas por lote mínimo / limite de risco
  /** Quais limites ficaram abaixo do lote mínimo nas recusas (uma recusa pode contar em mais de um). */
  skippedBy: { risk: number; exposure: number; margin: number };
}

/** Roda o motor sobre candles M1 reais já ordenados. Sem estado persistente: serve para análise fora do Worker. */
export function runBacktest(cfg: EngineConfig, candles: Candle[]): BacktestResult {
  const out = runSteps(() => cfg, newState(cfg), candles);
  const trades = out.events.filter((e): e is Extract<EngineEvent, { type: 'trade_close' }> => e.type === 'trade_close').map((e) => e.trade);
  const skipped = out.events.filter((e): e is Extract<EngineEvent, { type: 'risk' }> => e.type === 'risk' && e.kind === 'size_below_min');
  const below = (e: Extract<EngineEvent, { type: 'risk' }>, k: string) => Number(e.detail[k]) < cfg.instrument.minLot - 1e-12;
  return {
    trades,
    events: out.events,
    skippedBy: { risk: skipped.filter((e) => below(e, 'byRisk')).length, exposure: skipped.filter((e) => below(e, 'byExposure')).length, margin: skipped.filter((e) => below(e, 'byMargin')).length },
    signals: out.events.filter((e) => e.type === 'signal').length,
    signalsActed: out.events.filter((e) => e.type === 'signal' && e.status === 'acted').length,
    skippedSize: out.events.filter((e) => e.type === 'risk' && e.kind === 'size_below_min').length,
  };
}

const withCosts = (cfg: EngineConfig, mult: number): EngineConfig => ({
  ...cfg,
  costs: { ...cfg.costs, spreadUsd: cfg.costs.spreadUsd * mult, slippageUsd: cfg.costs.slippageUsd * mult },
});

export interface StressRow {
  mult: number;
  costPerOz: number; // ida e volta: spread + 2 x deslizamento
  trades: number;
  skippedSize: number;
  netPnl: number;
  expectancyR: number | null;
  t: number | null;
  winRatePct: number | null;
}

/** Repete o backtest com custos multiplicados (1x, 2x, 3x...). */
export function costStress(cfg: EngineConfig, candles: Candle[], mults = [1, 2, 3]): StressRow[] {
  return mults.map((mult) => {
    const c = withCosts(cfg, mult);
    const r = runBacktest(c, candles);
    const st = meanStats(rMultiples(r.trades));
    return {
      mult,
      costPerOz: c.costs.spreadUsd + 2 * c.costs.slippageUsd,
      trades: r.trades.length,
      skippedSize: r.skippedSize,
      netPnl: sum(r.trades.map((t) => t.pnlNet)),
      expectancyR: st.mean,
      t: st.t,
      winRatePct: st.winRatePct,
    };
  });
}

/* ---------- teste contra direção aleatória ---------- */

export interface TradeSim { rLong: number | null; rShort: number | null }

/**
 * Simula, na mesma hora de entrada, com o mesmo stop e alvo (em R) e os mesmos custos, uma operação comprada e uma vendida.
 * Espelha as regras do motor (entrada no open com custos, stop primeiro, gap pelo open, saída por horário em closeTs).
 * Resultado em R líquido de custos, sem financiamento. Se o dia termina sem candle de fechamento, devolve null.
 */
export function simulateBothSides(cfg: EngineConfig, candles: Candle[], entryTs: number, stopDist: number, closeTs: number): TradeSim {
  const start = candles.findIndex((c) => c.ts === entryTs);
  if (start < 0 || !(stopDist > 0)) return { rLong: null, rShort: null };
  const hs = cfg.costs.spreadUsd / 2, slip = cfg.costs.slippageUsd;
  const one = (side: Side): number | null => {
    const dir = side === 'long' ? 1 : -1;
    const fill = candles[start].open + dir * (hs + slip);
    const stop = fill - dir * stopDist;
    const target = fill + dir * stopDist * cfg.strategy.rr;
    // Espelha o motor: stop/alvo valem no preço executável (série ∓ meio spread); stop primeiro; gap usa o open.
    for (let i = start; i < candles.length; i++) {
      const c = candles[i];
      if (c.ts >= closeTs) { // saída por horário no open, com deslizamento
        const ex = c.open - dir * (hs + slip);
        return (dir * (ex - fill)) / stopDist;
      }
      const stopHit = side === 'long' ? c.low - hs <= stop : c.high + hs >= stop;
      const tgtHit = side === 'long' ? c.high - hs >= target : c.low + hs <= target;
      if (stopHit) {
        const series = side === 'long' ? Math.min(stop + hs, c.open) : Math.max(stop - hs, c.open);
        const ex = series - dir * (hs + slip);
        return (dir * (ex - fill)) / stopDist;
      }
      if (tgtHit) {
        const series = side === 'long' ? Math.max(target + hs, c.open) : Math.min(target - hs, c.open);
        const ex = series - dir * hs;
        return (dir * (ex - fill)) / stopDist;
      }
    }
    return null; // dia sem candle de fechamento: não inventa saída
  };
  return { rLong: one('long'), rShort: one('short') };
}

export interface RandomDirectionResult {
  n: number;
  realMeanR: number;
  alwaysLongMeanR: number;
  alwaysShortMeanR: number;
  nullMeanR: number;
  nullP95: number;
  pValue: number; // fração das direções aleatórias com R médio >= ao real
  iters: number;
}

/**
 * Teste de permutação: mantém os horários, stops e alvos das operações da estratégia e sorteia a direção.
 * Se a estratégia escolhe bem o lado, seu R médio fica acima do das direções sorteadas.
 */
export function randomDirectionTest(cfg: EngineConfig, candles: Candle[], trades: ClosedTrade[], iters = 5000, seed = 7, closeTsFor: (entryTs: number) => number): RandomDirectionResult | null {
  const rows: { real: number; l: number; s: number }[] = [];
  for (const t of trades) {
    if (!(t.riskUsd > 0)) continue;
    const stopDist = Math.abs(t.entryPrice - t.stop);
    const sim = simulateBothSides(cfg, candles, t.entryTs, stopDist, closeTsFor(t.entryTs));
    if (sim.rLong === null || sim.rShort === null) continue;
    rows.push({ real: t.pnlNet / t.riskUsd, l: sim.rLong, s: sim.rShort });
  }
  if (rows.length < 3) return null;
  const realMean = mean(rows.map((r) => r.real));
  const rand = rng(seed);
  const nulls: number[] = [];
  for (let i = 0; i < iters; i++) {
    let s = 0;
    for (const r of rows) s += rand() < 0.5 ? r.l : r.s;
    nulls.push(s / rows.length);
  }
  nulls.sort((a, b) => a - b);
  return {
    n: rows.length,
    realMeanR: realMean,
    alwaysLongMeanR: mean(rows.map((r) => r.l)),
    alwaysShortMeanR: mean(rows.map((r) => r.s)),
    nullMeanR: mean(nulls),
    nullP95: nulls[Math.floor(0.95 * iters)],
    pValue: (nulls.filter((x) => x >= realMean).length + 1) / (iters + 1),
    iters,
  };
}

/* ---------- portas de decisão ao vivo ---------- */

export interface Gate { id: string; label: string; status: 'ok' | 'falha' | 'pendente'; detail: string }

/**
 * Critérios definidos ANTES dos resultados (não ajustar depois):
 *  1. amostra: 100 operações ao vivo;
 *  2. R médio líquido > 0 com custo dobrado;
 *  3. t > 2 (confiança forte só perto de t = 3, cerca de 250 operações).
 * rsLive = R líquido ao vivo com os custos configurados; rsDoubleCost = as mesmas operações com custo dobrado (ver gateCostDelta).
 */
export function liveGates(rsLive: number[], rsDoubleCost: number[]): { gates: Gate[]; verdict: 'aprovada' | 'reprovada' | 'em_andamento' } {
  const n = rsLive.length;
  const sLive = meanStats(rsLive);
  const sDbl = meanStats(rsDoubleCost);
  const fmt = (x: number | null, d = 2) => (x === null ? '—' : x.toFixed(d));
  const g1: Gate = { id: 'amostra', label: '100 operações ao vivo', status: n >= 100 ? 'ok' : 'pendente', detail: `${n} de 100` };
  const g2: Gate = n < 100
    ? { id: 'custo2x', label: 'R médio > 0 com custo dobrado', status: 'pendente', detail: `parcial: ${fmt(sDbl.mean)} R em ${n} operações` }
    : { id: 'custo2x', label: 'R médio > 0 com custo dobrado', status: (sDbl.mean ?? -1) > 0 ? 'ok' : 'falha', detail: `${fmt(sDbl.mean)} R` };
  const g3: Gate = n < 100
    ? { id: 't2', label: 't maior que 2', status: 'pendente', detail: `parcial: t = ${fmt(sLive.t)}` }
    : { id: 't2', label: 't maior que 2', status: (sLive.t ?? -1) > 2 ? 'ok' : 'falha', detail: `t = ${fmt(sLive.t)}` };
  const gates = [g1, g2, g3];
  const verdict = gates.some((g) => g.status === 'falha') ? 'reprovada' : gates.every((g) => g.status === 'ok') ? 'aprovada' : 'em_andamento';
  return { gates, verdict };
}

/** Converte uma operação para R com custo extra por onça (ex.: dobrar o custo = somar o custo atual de novo). */
export function rWithExtraCost(t: Pick<ClosedTrade, 'pnlNet' | 'riskUsd' | 'lots'>, extraCostPerOz: number, contractOz: number): number | null {
  if (!(t.riskUsd > 0)) return null;
  return (t.pnlNet - extraCostPerOz * t.lots * contractOz) / t.riskUsd;
}
