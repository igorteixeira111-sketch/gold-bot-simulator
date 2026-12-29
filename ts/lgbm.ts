// Inferencia de modelos LightGBM exportados por python/train_export.py (formato compacto).
export interface CompactTree { f: number[]; t: number[]; l: number[]; r: number[]; d: number[]; v: number[] }
export interface CompactModel { name: string; features: string[]; objective: 'binary_sigmoid'; trees: CompactTree[]; train_until_utc: string }

export function predictRaw(m: CompactModel, x: ArrayLike<number>): number {
  let raw = 0;
  for (const t of m.trees) {
    let i = 0;
    while (t.f[i] >= 0) {
      const v = x[t.f[i]];
      if (Number.isNaN(v)) i = t.d[i] ? t.l[i] : t.r[i];
      else i = v <= t.t[i] ? t.l[i] : t.r[i];
    }
    raw += t.v[i];
  }
  return raw;
}
export const predictProb = (m: CompactModel, x: ArrayLike<number>) => 1 / (1 + Math.exp(-predictRaw(m, x)));
