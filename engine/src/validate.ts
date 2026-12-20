import type { Candle } from './types';
import { MIN } from './time';

/** Retorna lista de problemas (vazia = candle íntegro). */
export function validateCandle(c: Candle): string[] {
  const p: string[] = [];
  const nums = [c.ts, c.open, c.high, c.low, c.close];
  if (!nums.every(Number.isFinite)) p.push('valor não numérico');
  if (!Number.isInteger(c.ts) || c.ts % MIN !== 0) p.push('timestamp não alinhado ao minuto');
  if (p.length) return p;
  if (c.open <= 0 || c.high <= 0 || c.low <= 0 || c.close <= 0) p.push('preço <= 0');
  if (c.high < Math.max(c.open, c.close, c.low)) p.push('high menor que open/close/low');
  if (c.low > Math.min(c.open, c.close, c.high)) p.push('low maior que open/close/high');
  if (c.volume !== null && (!Number.isFinite(c.volume) || c.volume < 0)) p.push('volume inválido');
  return p;
}

export type SeqStatus = 'ok' | 'first' | 'duplicate' | 'out_of_order' | 'gap';

export function checkSequence(prevTs: number | null, ts: number): { status: SeqStatus; missing: number } {
  if (prevTs === null) return { status: 'first', missing: 0 };
  if (ts === prevTs) return { status: 'duplicate', missing: 0 };
  if (ts < prevTs) return { status: 'out_of_order', missing: 0 };
  const missing = (ts - prevTs) / MIN - 1;
  return missing > 0 ? { status: 'gap', missing } : { status: 'ok', missing: 0 };
}

export interface Gap {
  fromTs: number; // último candle antes do buraco
  toTs: number; // primeiro candle depois do buraco
  missing: number;
}

/** Lista buracos numa série ordenada. */
export function findGaps(candles: Candle[]): Gap[] {
  const out: Gap[] = [];
  for (let i = 1; i < candles.length; i++) {
    const missing = (candles[i].ts - candles[i - 1].ts) / MIN - 1;
    if (missing > 0) out.push({ fromTs: candles[i - 1].ts, toTs: candles[i].ts, missing });
  }
  return out;
}

/** Candle só é "fechado" depois de ts+60s (+ margem de segurança). */
export const isClosed = (c: Candle, nowSec: number, safetySec = 3): boolean => c.ts + MIN + safetySec <= nowSec;

/** Quanto tempo o candle levou para chegar até nós, depois de fechar. */
export const latencySec = (c: Candle, fetchedAtSec: number): number => fetchedAtSec - (c.ts + MIN);
export const isStale = (c: Candle, fetchedAtSec: number, maxLatencySec: number): boolean =>
  latencySec(c, fetchedAtSec) > maxLatencySec;
