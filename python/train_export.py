"""Treina os dois modelos finais (direcao 60 min e regime de volatilidade 60 min) e exporta em JSON compacto.
Uso: python train_export.py <m1_base.pkl|csv> <pasta_saida>
Base: velas M1 com colunas timestamp(s), open, high, low, close, volume. Nao inclui dados sinteticos."""
import sys, json, numpy as np, pandas as pd, lightgbm as lgb
from features import build_features, FEATURE_NAMES
src, out = sys.argv[1], sys.argv[2]
df = pd.read_pickle(src) if src.endswith('.pkl') else pd.read_csv(src)
df = df.sort_values('timestamp').drop_duplicates('timestamp').reset_index(drop=True)
ts = df.timestamp.values; C = df.close.astype('float64'); H = df.high.astype('float64'); L = df.low.astype('float64')
F, ok = build_features(df); N = len(df); HZ = 60  # HZ=60 e o horizonte do modelo de volatilidade
past = (H.rolling(60).max()-L.rolling(60).min())/C; med = past.rolling(60*24*20, min_periods=60*24).median()
okh = (pd.Series(ts).shift(-HZ) - pd.Series(ts)).values <= HZ*60*1.6
def dirlab(h):
    okx = (pd.Series(ts).shift(-h) - pd.Series(ts)).values <= h*60*1.6
    f = np.log(C.shift(-h)/C); return ok & okx & f.notna().values & (f != 0).values, (f > 0).astype(int).values
fh = H[::-1].rolling(HZ, min_periods=HZ).max()[::-1].shift(-1); fl = L[::-1].rolling(HZ, min_periods=HZ).min()[::-1].shift(-1)
frng = (fh-fl)/C
mask_vol = ok & okh & frng.notna().values & med.notna().values
X = F.values.astype('float64')
PRM = dict(n_estimators=200, learning_rate=0.03, num_leaves=31, min_child_samples=1500, subsample=0.7,
           subsample_freq=1, colsample_bytree=0.7, reg_lambda=10, verbose=-1, n_jobs=2, random_state=7)

def export(booster):
    d = booster.dump_model(); trees = []
    for t in d['tree_info']:
        feat, thr, left, right, dleft, leaf = [], [], [], [], [], []
        def walk(n):
            idx = len(feat)
            if 'leaf_value' in n:
                feat.append(-1); thr.append(0.0); left.append(-1); right.append(-1); dleft.append(1); leaf.append(n['leaf_value']); return idx
            assert n['decision_type'] == '<=', n['decision_type']
            feat.append(n['split_feature']); thr.append(n['threshold']); left.append(0); right.append(0)
            dleft.append(1 if n['default_left'] else 0); leaf.append(0.0)
            l = walk(n['left_child']); r = walk(n['right_child']); left[idx] = l; right[idx] = r; return idx
        walk(t['tree_structure']); trees.append(dict(f=feat, t=thr, l=left, r=right, d=dleft, v=leaf))
    return dict(features=FEATURE_NAMES, objective='binary_sigmoid', trees=trees)

def predict_json(m, x):
    raw = 0.0
    for t in m['trees']:
        i = 0
        while t['f'][i] >= 0:
            v = x[t['f'][i]]
            if v != v: i = t['l'][i] if t['d'][i] else t['r'][i]
            else: i = t['l'][i] if v <= t['t'][i] else t['r'][i]
        raw += t['v'][i]
    return 1/(1+np.exp(-raw))

res = {}
for name, (mask, y) in (('dir15', dirlab(15)), ('dir60', dirlab(60)), ('vol60', (mask_vol, (frng > med).astype(int).values))):
    idx = np.where(mask)[0][::10]
    mdl = lgb.LGBMClassifier(**PRM).fit(X[idx], y[idx])
    exp = export(mdl.booster_); exp['name'] = name; exp['train_rows'] = int(len(idx)); exp['train_until_utc'] = str(pd.to_datetime(ts[idx[-1]], unit='s'))
    json.dump(exp, open(f'{out}/{name}.json', 'w'), separators=(',', ':'))
    chk = np.where(mask)[0][-300:]
    diff = max(abs(predict_json(exp, X[i]) - mdl.predict_proba(X[i:i+1])[0, 1]) for i in chk)
    print(name, 'linhas treino', len(idx), 'trees', len(exp['trees']), 'max |dif| json vs lightgbm', diff)
    res[name] = mdl
# Janela dourada para teste de paridade (velas brutas reais + features + probabilidades esperadas)
W = 40000; lo = N - W
sub = df.iloc[lo:].reset_index(drop=True)
Fs, oks = build_features(sub)
Xs = Fs.values.astype('float64'); tail = np.arange(W-1500, W)
rows = []
for i in tail:
    if oks[i]:
        rows.append(dict(i=i, ts=int(sub.timestamp[i]), **{n: Xs[i, k] for k, n in enumerate(FEATURE_NAMES)},
                         p_dir15=res['dir15'].predict_proba(Xs[i:i+1])[0, 1], p_dir=res['dir60'].predict_proba(Xs[i:i+1])[0, 1], p_vol=res['vol60'].predict_proba(Xs[i:i+1])[0, 1]))
pd.DataFrame(rows).to_csv(f'{out}/golden_expected.csv.gz', index=False, float_format='%.12g', compression='gzip')
sub[['timestamp','open','high','low','close','volume']].to_csv(f'{out}/golden_candles.csv.gz', index=False, compression='gzip')
print('janela dourada:', W, 'velas;', len(rows), 'linhas esperadas')
