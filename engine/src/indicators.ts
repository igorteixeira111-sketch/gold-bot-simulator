import type { Candle, IndState } from './types';

export const newInd = (): IndState => ({ n: 0, emaSeed: [], ema: null, trSeed: [], atr: null, prevClose: null });

/** EMA semeada com SMA dos primeiros N fechamentos; ATR de Wilder semeado com a média dos primeiros N TR. Atualiza in-place. */
export function updateInd(ind: IndState, c: Candle, emaN: number, atrN: number): void {
  ind.n += 1;
  if (ind.ema === null) {
    ind.emaSeed.push(c.close);
    if (ind.emaSeed.length >= emaN) {
      ind.ema = ind.emaSeed.reduce((a, b) => a + b, 0) / emaN;
      ind.emaSeed = [];
    }
  } else {
    const k = 2 / (emaN + 1);
    ind.ema = ind.ema + k * (c.close - ind.ema);
  }
  const pc = ind.prevClose;
  const tr = pc === null ? c.high - c.low : Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  if (ind.atr === null) {
    ind.trSeed.push(tr);
    if (ind.trSeed.length >= atrN) {
      ind.atr = ind.trSeed.reduce((a, b) => a + b, 0) / atrN;
      ind.trSeed = [];
    }
  } else {
    ind.atr = (ind.atr * (atrN - 1) + tr) / atrN;
  }
  ind.prevClose = c.close;
}

export const indReady = (ind: IndState): boolean => ind.ema !== null && ind.atr !== null;
