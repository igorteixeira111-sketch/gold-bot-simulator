import { HARD_MAX_ENTRIES_PER_DAY, HARD_RISK_PER_TRADE_PCT, type EngineConfig } from './types';
import { hm } from './time';

/**
 * Parâmetros iniciais pedidos na especificação. Spread/slippage/comissão são ESTIMATIVAS configuráveis:
 * a fonte gratuita de dados não fornece Bid/Ask. Contrato: 1 lote = 100 oz (padrão de mercado de CFD/spot; confira no seu caso).
 */
export function defaultConfig(versionId = 1): EngineConfig {
  return {
    versionId,
    instrument: { symbol: 'XAU/USD', contractOz: 100, minLot: 0.01, lotStep: 0.01 },
    strategy: {
      rangeStart: '08:00',
      rangeEnd: '09:00',
      entryEnd: '17:00',
      closeAt: '21:30',
      emaPeriod: 50,
      atrPeriod: 14,
      stopAtrMin: 1,
      stopAtrMax: 3,
      rr: 2,
      breakoutBufferUsd: 0,
      minRangeCandles: 45,
      allowLong: true,
      allowShort: true,
    },
    risk: {
      initialCapital: 10000,
      riskPerTradePct: 0.5,
      maxEntriesPerDay: HARD_MAX_ENTRIES_PER_DAY,
      maxExposurePct: 100,
      leverage: 20,
    },
    costs: { spreadUsd: 0.3, slippageUsd: 0.1, commissionPerLotUsd: 0, financingPerLotNightUsd: 0 },
    equityEvery: 5,
  };
}

/** Valida uma configuração; devolve a lista de erros (vazia = ok). */
export function validateConfig(cfg: EngineConfig): string[] {
  const e: string[] = [];
  const s = cfg.strategy;
  const r = cfg.risk;
  const num = (name: string, v: number, min: number, max = Infinity) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) e.push(`${name} fora do intervalo [${min}, ${max}]`);
  };
  try {
    const a = hm(s.rangeStart), b = hm(s.rangeEnd), c = hm(s.entryEnd), d = hm(s.closeAt);
    if (!(a < b && b < c && c <= d)) e.push('horários devem obedecer rangeStart < rangeEnd < entryEnd <= closeAt');
  } catch (err) {
    e.push((err as Error).message);
  }
  num('emaPeriod', s.emaPeriod, 2, 500);
  num('atrPeriod', s.atrPeriod, 2, 500);
  num('stopAtrMin', s.stopAtrMin, 0.1, 20);
  num('stopAtrMax', s.stopAtrMax, 0.1, 50);
  if (s.stopAtrMin > s.stopAtrMax) e.push('stopAtrMin deve ser <= stopAtrMax');
  num('rr', s.rr, 0.1, 20);
  num('breakoutBufferUsd', s.breakoutBufferUsd, 0, 100);
  if (s.rearm !== undefined && typeof s.rearm !== 'boolean') e.push('rearm deve ser verdadeiro ou falso');
  if (s.filters) {
    num('filters.minRangeVsMedian', s.filters.minRangeVsMedian ?? 0, 0, 10);
    num('filters.rangeHistoryDays', s.filters.rangeHistoryDays ?? 20, 10, 40);
    num('filters.maxCostR', s.filters.maxCostR ?? 0, 0, 5);
  }
  num('minRangeCandles', s.minRangeCandles, 1, 1440);
  num('initialCapital', r.initialCapital, 1, 1e9);
  num('riskPerTradePct', r.riskPerTradePct, 0.001, HARD_RISK_PER_TRADE_PCT);
  if (r.minLotMaxRiskPct !== undefined) num('minLotMaxRiskPct', r.minLotMaxRiskPct, 0.001, HARD_RISK_PER_TRADE_PCT);
  if (r.maxDailyLossPct !== undefined) num('maxDailyLossPct', r.maxDailyLossPct, 0.01, 100);
  num('maxEntriesPerDay', r.maxEntriesPerDay, 1, HARD_MAX_ENTRIES_PER_DAY);
  num('maxExposurePct', r.maxExposurePct, 1, 10000);
  num('leverage', r.leverage, 1, 1000);
  num('contractOz', cfg.instrument.contractOz, 0.0001, 1e6);
  num('minLot', cfg.instrument.minLot, 0.0001, 1000);
  num('lotStep', cfg.instrument.lotStep, 0.0001, 1000);
  num('spreadUsd', cfg.costs.spreadUsd, 0, 50);
  num('slippageUsd', cfg.costs.slippageUsd, 0, 50);
  num('commissionPerLotUsd', cfg.costs.commissionPerLotUsd, 0, 1000);
  num('financingPerLotNightUsd', cfg.costs.financingPerLotNightUsd, -1000, 1000);
  num('equityEvery', cfg.equityEvery, 1, 1440);
  return e;
}
