import type { Candle } from '@gold/engine';

export type ProviderErrorKind = 'auth' | 'rate_limit' | 'unavailable' | 'bad_response' | 'not_found' | 'plan' | 'config';

export class ProviderError extends Error {
  constructor(public kind: ProviderErrorKind, message: string, public retryAfterSec?: number) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface FetchRequest {
  symbol: string;
  outputsize?: number; // últimos N candles
  startSec?: number; // intervalo histórico (backfill)
  endSec?: number;
}

export interface FetchResult {
  candles: Candle[]; // ordenados, sem duplicados, ainda podem incluir o candle em formação
  meta: { provider: string; symbol: string; interval: string; credits: number; rawCount: number; dropped: number; warnings: string[] };
}

/** Qualquer fornecedor compatível com candles M1 reais implementa esta interface. */
export interface CandleProvider {
  readonly id: string;
  fetchM1(req: FetchRequest): Promise<FetchResult>;
}
