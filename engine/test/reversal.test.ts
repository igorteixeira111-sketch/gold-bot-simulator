import { describe, expect, it } from 'vitest';
import { PRESETS, decide } from '../src/reversalSignal';
import type { CompactModel } from '../src/lgbm';

// DADOS SINTÉTICOS: somente teste unitário
function model(prob: number, name: string): CompactModel {
  return {
    name,
    features: [],
    objective: 'binary_sigmoid',
    train_until_utc: '2026-11-11',
    trees: [{ f: [-1], t: [0], l: [0], r: [0], d: [1], v: [Math.log(prob / (1 - prob))] }],
  };
}

describe('Método de reversão seletiva', () => {
  it('v2 compra com os portões definidos e permite sobreposição', () => {
    const dir = model(0.60, 'dir15');
    const vol = model(0.85, 'vol');
    const features = new Float64Array(35);
    const d = decide(PRESETS.reversal_v2, { dir15: dir, dir60: model(0.5, 'dir60'), vol60: vol }, features, 28);
    expect(d.signal).toBe('BUY');
  });

  it('v2 vende em 0,40', () => {
    const d = decide(PRESETS.reversal_v2, {
      dir15: model(0.40, 'dir15'), dir60: model(0.5, 'dir60'), vol60: model(0.85, 'vol'),
    }, new Float64Array(35), 28);
    expect(d.signal).toBe('SELL');
  });

  it('v2 nada quando volatilidade está abaixo do portão', () => {
    const d = decide(PRESETS.reversal_v2, {
      dir15: model(0.60, 'dir15'), dir60: model(0.5, 'dir60'), vol60: model(0.79, 'vol'),
    }, new Float64Array(35), 28);
    expect(d.signal).toBe('NONE');
  });

  it('v1 respeita uma posição aberta e features nulas', () => {
    const models = { dir15: model(0.60, 'dir15'), dir60: model(0.60, 'dir60'), vol60: model(0.85, 'vol') };
    expect(decide(PRESETS.reversal_v1, models, new Float64Array(35), 1).signal).toBe('NONE');
    expect(decide(PRESETS.reversal_v1, models, null, 0).signal).toBe('NONE');
  });
});
