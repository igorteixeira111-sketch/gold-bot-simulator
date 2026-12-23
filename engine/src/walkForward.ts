import type { Candle, ClosedTrade, EngineConfig } from './types';
import { HARD_MAX_ENTRIES_PER_DAY, HARD_RISK_PER_TRADE_PCT } from './types';
import { newState, runSteps } from './engine';
import { meanStats, rMultiples } from './robustness';

export interface WalkForwardPerformance {
  trades: number;
  openPositionAtEnd: boolean;
  winRatePct: number | null;
  meanR: number | null;
  t: number | null;
  pnlNet: number;
}

export interface WalkForwardPeriod {
  label: string;
  fromTs: number;
  toTs: number;
  base: WalkForwardPerformance;
  quantitative: WalkForwardPerformance;
  stressed: WalkForwardPerformance;
}

export interface WalkForwardRegime {
  regime: string;
  trades: number;
  base: WalkForwardPerformance;
  quantitative: WalkForwardPerformance;
  stressed: WalkForwardPerformance;
}

export interface WalkForwardReport {
  splitIndex: number;
  development: WalkForwardPeriod;
  outOfSample: WalkForwardPeriod[];
  regimes: WalkForwardRegime[];
  note: string;
}

function averageRange(candles: Candle[], from: number, to: number): number {
  if (to <= from) return 0;
  let total = 0;
  for (let i = from; i < to; i++) total += candles[i].high - candles[i].low;
  return total / (to - from);
}

/** Volatility/slippage multiplier uses only candles strictly before the execution candle. */
export function volatilitySlippageMultiplier(candles: Candle[], index: number, baselineRange: number, lookback = 20): number {
  if (index < lookback || !Number.isFinite(baselineRange) || baselineRange <= 0) return 1;
  const recent = averageRange(candles, index - lookback, index);
  return Math.round((1 + 0.5 * Math.min(1, Math.max(0, recent / baselineRange - 1))) * 1e6) / 1e6;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function boundedConfig(cfg: EngineConfig, quantitative: boolean): EngineConfig {
  const risk = {
    ...cfg.risk,
    riskPerTradePct: Math.min(cfg.risk.riskPerTradePct, HARD_RISK_PER_TRADE_PCT),
    maxDailyLossPct: undefined,
    maxEntriesPerDay: Math.min(cfg.risk.maxEntriesPerDay, HARD_MAX_ENTRIES_PER_DAY),
    minLotMaxRiskPct: cfg.risk.minLotMaxRiskPct === undefined ? undefined : Math.min(cfg.risk.minLotMaxRiskPct, HARD_RISK_PER_TRADE_PCT),
  };
  return { ...cfg, risk, strategy: { ...cfg.strategy, ...(quantitative ? { rearm: true } : {}) } };
}

interface WindowResult {
  trades: ClosedTrade[];
  openPositionAtEnd: boolean;
}

function performance(result: WindowResult): WalkForwardPerformance {
  const { trades } = result;
  const stats = meanStats(rMultiples(trades));
  return {
    trades: stats.n, openPositionAtEnd: result.openPositionAtEnd,
    winRatePct: stats.winRatePct, meanR: stats.mean, t: stats.t,
    pnlNet: trades.reduce((total, trade) => total + trade.pnlNet, 0),
  };
}

function runWindow(
  candles: Candle[], cfg: EngineConfig, start: number, end: number, kind: 'base' | 'quantitative' | 'stressed',
  baselineRange: number,
): WindowResult {
  const quantitative = kind !== 'base';
  const bounded = boundedConfig(cfg, quantitative);
  const activeCfg = kind === 'stressed'
    ? { ...bounded, costs: {
        spreadUsd: bounded.costs.spreadUsd * 1.5,
        slippageUsd: bounded.costs.slippageUsd * 1.5,
        commissionPerLotUsd: bounded.costs.commissionPerLotUsd * 1.5,
        financingPerLotNightUsd: bounded.costs.financingPerLotNightUsd * 1.5,
      } }
    : bounded;
  const input = kind === 'base' ? candles.slice(0, end) : candles;
  const indexByTs = new Map(candles.map((c, i) => [c.ts, i]));
  const output = runSteps(
    () => activeCfg, newState(activeCfg), input,
    (c) => {
      const index = indexByTs.get(c.ts) ?? -1;
      const testing = index >= start && index < end;
      return {
        entriesAllowed: testing,
        aiMode: !testing ? 'shadow' : quantitative ? 'active' : 'off',
        aiArmed: testing && quantitative,
        ...(kind === 'stressed' ? { slippageMultiplier: volatilitySlippageMultiplier(candles, index, baselineRange) } : {}),
      };
    },
  );
  const trades = output.events
    .filter((event): event is Extract<(typeof output.events)[number], { type: 'trade_close' }> => event.type === 'trade_close')
    .map((event) => event.trade)
    .filter((trade) => {
      const i = indexByTs.get(trade.entryTs) ?? -1;
      return i >= start && i < end;
    });
  const openIndex = output.state.position ? indexByTs.get(output.state.position.entryTs) ?? -1 : -1;
  return { trades, openPositionAtEnd: openIndex >= start && openIndex < end };
}

function regimeAt(candles: Candle[], index: number, baselineRange: number): string {
  const from = Math.max(0, index - 60);
  if (index - from < 20) return 'insufficient_history';
  const history = candles.slice(from, index);
  const movement = history[history.length - 1].close - history[0].close;
  const range = averageRange(history, 0, history.length);
  const trend = movement > range * 3 ? 'trend_up' : movement < -range * 3 ? 'trend_down' : 'range';
  const vol = range > baselineRange * 1.25 ? 'high_vol' : range < baselineRange * 0.75 ? 'low_vol' : 'normal_vol';
  return `${trend}_${vol}`;
}

export function walkForward(candles: Candle[], cfg: EngineConfig, windows = 3): WalkForwardReport {
  if (candles.length < 30) throw new Error('walk-forward exige ao menos 30 candles');
  if (!Number.isInteger(windows) || windows < 1 || windows > 12) throw new Error('windows deve estar entre 1 e 12');
  for (let i = 1; i < candles.length; i++) {
    if (candles[i].ts <= candles[i - 1].ts) throw new Error('candles devem estar em ordem cronológica e sem duplicatas');
  }

  const splitIndex = Math.floor(candles.length * 0.7);
  const baselineValues: number[] = [];
  for (let i = 20; i < splitIndex; i++) baselineValues.push(averageRange(candles, i - 20, i));
  const baselineRange = median(baselineValues);
  const buildPeriod = (label: string, start: number, end: number): WalkForwardPeriod => {
    const fromTs = candles[start].ts, toTs = candles[end - 1].ts + 60;
    const baseTrades = runWindow(candles, cfg, start, end, 'base', baselineRange);
    const quantitativeTrades = runWindow(candles, cfg, start, end, 'quantitative', baselineRange);
    const stressedTrades = runWindow(candles, cfg, start, end, 'stressed', baselineRange);
    return {
      label, fromTs, toTs, base: performance(baseTrades),
      quantitative: performance(quantitativeTrades), stressed: performance(stressedTrades),
    };
  };

  const development = buildPeriod('development_70', 0, splitIndex);
  const testSize = candles.length - splitIndex;
  const outOfSample = Array.from({ length: Math.min(windows, testSize) }, (_, n) => {
    const start = splitIndex + Math.floor(testSize * n / Math.min(windows, testSize));
    const end = splitIndex + Math.floor(testSize * (n + 1) / Math.min(windows, testSize));
    return buildPeriod(`oos_${n + 1}`, start, end);
  });

  const oosStart = splitIndex;
  const oosBase = runWindow(candles, cfg, oosStart, candles.length, 'base', baselineRange);
  const oosQuant = runWindow(candles, cfg, oosStart, candles.length, 'quantitative', baselineRange);
  const oosStress = runWindow(candles, cfg, oosStart, candles.length, 'stressed', baselineRange);
  const indexByTs = new Map(candles.map((c, i) => [c.ts, i]));
  const grouped = new Map<string, { base: ClosedTrade[]; quantitative: ClosedTrade[]; stressed: ClosedTrade[] }>();
  const addRegime = (kind: 'base' | 'quantitative' | 'stressed', trades: ClosedTrade[]) => {
    for (const trade of trades) {
      const index = indexByTs.get(trade.entryTs) ?? 0;
      const regime = regimeAt(candles, index, baselineRange);
      const group = grouped.get(regime) ?? { base: [], quantitative: [], stressed: [] };
      group[kind].push(trade);
      grouped.set(regime, group);
    }
  };
  addRegime('base', oosBase.trades); addRegime('quantitative', oosQuant.trades); addRegime('stressed', oosStress.trades);
  const regimes = [...grouped].sort(([a], [b]) => a.localeCompare(b)).map(([regime, group]) => ({
    regime, trades: Math.max(group.base.length, group.quantitative.length, group.stressed.length),
    base: performance({ trades: group.base, openPositionAtEnd: false }),
    quantitative: performance({ trades: group.quantitative, openPositionAtEnd: false }),
    stressed: performance({ trades: group.stressed, openPositionAtEnd: false }),
  }));
  return {
    splitIndex, development, outOfSample, regimes,
    note: '70% inicial é a janela de desenvolvimento; os 30% finais são separados cronologicamente em janelas OOS. Sem ajuste de parâmetros nem dados futuros nas decisões. Stress multiplica custos por 1,5 e varia slippage de 1,0× a 1,5× usando volatilidade passada. Regimes usam somente candles anteriores à entrada.',
  };
}
