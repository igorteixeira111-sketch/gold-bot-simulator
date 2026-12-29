// Teste de paridade: o motor TypeScript deve reproduzir features e probabilidades geradas pelo Python (velas reais da janela dourada).
import { readFileSync } from 'node:fs'; import { gunzipSync } from 'node:zlib';
import { FeatureEngine, FEATURE_NAMES, Candle } from './featureEngine'; import { predictProb } from './lgbm';
const csv = (p: string) => gunzipSync(readFileSync(p)).toString().trim().split('\n').map((l) => l.split(','));
const base = process.argv[2] ?? '..';
const cand = csv(`${base}/data/golden_candles.csv.gz`).slice(1).map((r) => ({ ts: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5] }) as Candle);
const expRows = csv(`${base}/data/golden_expected.csv.gz`); const hdr = expRows[0]; const exp = new Map<number, number[]>(); for (const r of expRows.slice(1)) exp.set(+r[hdr.indexOf('i')], r.map(Number));
const dir = JSON.parse(readFileSync(`${base}/models/dir60.json`, 'utf8')); const vol = JSON.parse(readFileSync(`${base}/models/vol60.json`, 'utf8')); const dir15 = JSON.parse(readFileSync(`${base}/models/dir15.json`, 'utf8'));
const eng = new FeatureEngine(); let maxF = 0, maxP = 0, n = 0, nullButExpected = 0, worst = '';
cand.forEach((c, i) => {
  const e = exp.get(i); const f = eng.push(c, !!e);
  if (!e) { return; }
  if (!f) { nullButExpected++; return; }
  FEATURE_NAMES.forEach((nm, k) => { const d = Math.abs(f[k] - e[hdr.indexOf(nm)]); if (d > maxF) { maxF = d; worst = nm; } });
  maxP = Math.max(maxP, Math.abs(predictProb(dir15, f) - e[hdr.indexOf('p_dir15')]), Math.abs(predictProb(dir, f) - e[hdr.indexOf('p_dir')]), Math.abs(predictProb(vol, f) - e[hdr.indexOf('p_vol')])); n++;
});
console.log(JSON.stringify({ linhas_comparadas: n, esperadas: exp.size, nulas_inesperadas: nullButExpected, max_dif_features: maxF, pior_feature: worst, max_dif_prob: maxP }));
if (n < exp.size * 0.99 || maxF > 1e-6 || maxP > 1e-6) { console.error('FALHOU a paridade'); process.exit(1); }
console.log('PARIDADE OK');
