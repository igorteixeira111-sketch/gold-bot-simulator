"""Features de referencia do metodo "Reversao seletiva com portao de volatilidade".
Implementacao em lote (pandas). A versao em TypeScript (ts/featureEngine.ts) DEVE reproduzir
estes valores (teste de paridade em ts/parity.test.ts). Nao altere sem regenerar os modelos."""
import numpy as np, pandas as pd

FEATURE_NAMES = (['r0','r1','r2','r3','r4','r9'] + [f'm{w}' for w in (5,15,30,60,120,240,480,1440)] +
  ['rel_rg','vol_reg','sig_lvl','body','uw','lw','vol_rel','hs','hc','hs2','hc2','dw',
   'd_pdh','d_pdl','d_dh','d_dl','d_round','past_rel','p15_rel','trend_x_vol','mom_x_hi'])

def build_features(df: pd.DataFrame) -> pd.DataFrame:
    """df: colunas timestamp (segundos UTC), open, high, low, close, volume; velas M1 ordenadas."""
    ts = df.timestamp.values
    O = df.open.astype('float64').reset_index(drop=True); H = df.high.astype('float64').reset_index(drop=True)
    L = df.low.astype('float64').reset_index(drop=True); C = df.close.astype('float64').reset_index(drop=True)
    V = df.volume.astype('float64').reset_index(drop=True)
    rc = np.log(C).diff()
    sig = rc.abs().ewm(alpha=0.02).mean() + 1e-7
    F = pd.DataFrame(index=C.index)
    for i in (0,1,2,3,4,9): F[f'r{i}'] = (rc.shift(i)/sig).clip(-6,6)
    for w in (5,15,30,60,120,240,480,1440):
        F[f'm{w}'] = (np.log(C/C.shift(w))/(sig*np.sqrt(w))).clip(-6,6)
    rg = H-L; rf = rg.ewm(alpha=0.1).mean(); rs = rg.ewm(alpha=0.005).mean()
    F['rel_rg'] = (rg/(rf+1e-9)).clip(0,8); F['vol_reg'] = np.log(rf/rs).clip(-2,2)
    F['sig_lvl'] = np.log(sig*1e4)
    F['body'] = (C-O)/(rg+1e-9); F['uw'] = (H-np.maximum(O,C))/(rg+1e-9); F['lw'] = (np.minimum(O,C)-L)/(rg+1e-9)
    F['vol_rel'] = np.log((V+1)/(V.ewm(alpha=0.01).mean()+1)).clip(-3,3)
    sec = pd.Series(ts)
    hr = (sec//3600%24) + (sec//60%60)/60; dw = ((sec//86400)+4)%7
    F['hs'] = np.sin(2*np.pi*hr/24); F['hc'] = np.cos(2*np.pi*hr/24)
    F['hs2'] = np.sin(4*np.pi*hr/24); F['hc2'] = np.cos(4*np.pi*hr/24); F['dw'] = dw
    day = sec//86400
    dH = H.groupby(day).cummax(); dL = L.groupby(day).cummin()
    pH = H.groupby(day).max().shift(1); pL = L.groupby(day).min().shift(1)
    pHs = day.map(pH).values; pLs = day.map(pL).values
    F['d_pdh'] = ((C-pHs)/(C*sig*np.sqrt(60))).clip(-8,8); F['d_pdl'] = ((C-pLs)/(C*sig*np.sqrt(60))).clip(-8,8)
    F['d_dh'] = ((C-dH)/(C*sig*np.sqrt(60))).clip(-8,0); F['d_dl'] = ((C-dL)/(C*sig*np.sqrt(60))).clip(0,8)
    m = C % 100; F['d_round'] = (np.minimum(m,100-m)/(C*sig*np.sqrt(30))).clip(0,8)
    past = (H.rolling(60).max()-L.rolling(60).min())/C
    med = past.rolling(60*24*20, min_periods=60*24).median()
    F['past_rel'] = np.log(past/med).clip(-3,3)
    p15 = (H.rolling(15).max()-L.rolling(15).min())/C; F['p15_rel'] = np.log(p15/(med/2)).clip(-3,3)
    F['trend_x_vol'] = F['m60']*F['past_rel']; F['mom_x_hi'] = F['m240']*F['vol_reg']
    F = F[FEATURE_NAMES]
    ok = F.notna().all(axis=1).values & ((sec - sec.shift(60)).values <= 4*3600)   # sem lacuna > 4h nas ultimas 60 velas
    return F, ok
