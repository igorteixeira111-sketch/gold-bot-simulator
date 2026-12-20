// DADOS SINTÉTICOS: usados SOMENTE em testes unitários. Nunca em relatórios operacionais.
import type { Candle, EngineConfig, EngineEvent, ClosedTrade } from '../src';
import { defaultConfig } from '../src';

export const D0 = Date.UTC(2026, 0, 6) / 1000; // terça-feira, 2026-01-06 00:00 UTC (data de TESTE)

/** Constrói candles M1 de [fromM, toM) minutos do dia, com preço de fechamento dado por f(minuto). */
export function makeDay(dayStartTs: number, fromM: number, toM: number, f: (m: number) => number, prevClose?: number): Candle[] {
  const out: Candle[] = [];
  let prev = prevClose ?? f(fromM);
  for (let m = fromM; m < toM; m++) {
    const close = f(m);
    const open = prev;
    out.push({ ts: dayStartTs + m * 60, open, high: Math.max(open, close) + 0.2, low: Math.min(open, close) - 0.2, close, volume: null });
    prev = close;
  }
  return out;
}

/** Faixa 08:00–09:00 oscilando 3999..4001; depois, g(m). */
export const baseline = (m: number) => 4000 + (m % 2 === 0 ? 1 : -1) * 0.8;

export function cfgTest(over: Partial<EngineConfig> = {}): EngineConfig {
  const c = defaultConfig(1);
  c.costs = { spreadUsd: 0.3, slippageUsd: 0.1, commissionPerLotUsd: 0, financingPerLotNightUsd: 0 };
  return { ...c, ...over };
}

export const tradesOf = (events: EngineEvent[]): ClosedTrade[] =>
  events.filter((e): e is Extract<EngineEvent, { type: 'trade_close' }> => e.type === 'trade_close').map((e) => e.trade);
