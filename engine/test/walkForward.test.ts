import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/config';
import type { Candle } from '../src/types';
import { volatilitySlippageMultiplier, walkForward } from '../src/walkForward';

function series(n: number): Candle[] {
  return Array.from({ length: n }, (_, i) => {
    const close = 4000 + Math.sin(i / 4) * 2;
    return { ts: 1_767_600_000 + i * 60, open: close - 0.1, high: close + 0.25, low: close - 0.25, close, volume: null };
  });
}

describe('walk-forward cronológico', () => {
  it('separa 70/30 e divide o OOS final em janelas contíguas', () => {
    const candles = series(300);
    const report = walkForward(candles, defaultConfig(), 3);
    expect(report.splitIndex).toBe(210);
    expect(report.development).toMatchObject({ label: 'development_70', fromTs: candles[0].ts, toTs: candles[209].ts + 60 });
    expect(report.outOfSample).toHaveLength(3);
    expect(report.outOfSample[0].fromTs).toBe(candles[210].ts);
    expect(report.outOfSample[0].toTs).toBe(report.outOfSample[1].fromTs);
    expect(report.outOfSample[2].toTs).toBe(candles[299].ts + 60);
    expect(report.note).toContain('1,5×');
  });

  it('calcula slippage variável só com volatilidade anterior à execução', () => {
    const candles = series(40);
    const baseline = 0.5;
    const original = volatilitySlippageMultiplier(candles, 20, baseline);
    const futureChanged = candles.map((c, i) => i >= 20 ? { ...c, high: c.high + 100, low: c.low - 100 } : c);
    expect(original).toBe(1);
    expect(volatilitySlippageMultiplier(futureChanged, 20, baseline)).toBe(original);
    const pastChanged = candles.map((c, i) => i === 19 ? { ...c, high: c.high + 1 } : c);
    expect(volatilitySlippageMultiplier(pastChanged, 20, baseline)).toBeGreaterThan(1);
    expect(volatilitySlippageMultiplier(pastChanged, 20, baseline)).toBeLessThanOrEqual(1.5);
  });
});
