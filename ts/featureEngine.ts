// Calculo INCREMENTAL das 35 features (uma vela M1 por vez). Deve reproduzir python/features.py (pandas).
// Estado serializavel (toJSON/fromJSON) para persistir entre execucoes do Worker.
export const FEATURE_NAMES = ['r0','r1','r2','r3','r4','r9','m5','m15','m30','m60','m120','m240','m480','m1440',
  'rel_rg','vol_reg','sig_lvl','body','uw','lw','vol_rel','hs','hc','hs2','hc2','dw',
  'd_pdh','d_pdl','d_dh','d_dl','d_round','past_rel','p15_rel','trend_x_vol','mom_x_hi'] as const;
import { TIME_TABLES } from './timeTables';
export interface Candle { ts: number; open: number; high: number; low: number; close: number; volume: number } // ts em segundos UTC

const clip = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x); // NaN passa (comparacoes falsas)
class Ewm { // pandas ewm(alpha, adjust=True)
  num = 0; den = 0; started = false;
  constructor(public alpha: number) {}
  push(x: number): number {
    if (Number.isNaN(x)) return this.started ? this.num / this.den : NaN;
    const k = 1 - this.alpha; this.num = x + k * this.num; this.den = 1 + k * this.den; this.started = true; return this.num / this.den;
  }
}
const MED_WIN = 60 * 24 * 20, MED_MIN = 60 * 24;

export class FeatureEngine {
  private closes: number[] = []; private highs: number[] = []; private lows: number[] = []; private tss: number[] = [];
  private rcs: number[] = []; private pasts: number[] = [];
  private eSig = new Ewm(0.02); private eRf = new Ewm(0.1); private eRs = new Ewm(0.005); private eV = new Ewm(0.01);
  private day = -1; private dayHigh = NaN; private dayLow = NaN; private prevHigh = NaN; private prevLow = NaN; private hasPrev = false;
  count = 0;

  /** Retorna as 35 features na ordem de FEATURE_NAMES, ou null se a vela nao e valida para sinal. */
  push(c: Candle, emit = true): Float64Array | null {
    const prevClose = this.closes.length ? this.closes[this.closes.length - 1] : NaN;
    const rc = Math.log(c.close / prevClose); // NaN na primeira vela
    this.closes.push(c.close); this.highs.push(c.high); this.lows.push(c.low); this.tss.push(c.ts); this.rcs.push(rc);
    this.count++;
    const sig = this.eSig.push(Math.abs(rc)) + 1e-7;
    const rg = c.high - c.low;
    const rf = this.eRf.push(rg), rs = this.eRs.push(rg), ev = this.eV.push(c.volume);
    const n = this.closes.length;
    const day = Math.floor(c.ts / 86400);
    if (day !== this.day) { if (this.day !== -1) { this.prevHigh = this.dayHigh; this.prevLow = this.dayLow; this.hasPrev = true; } this.day = day; this.dayHigh = c.high; this.dayLow = c.low; }
    else { this.dayHigh = Math.max(this.dayHigh, c.high); this.dayLow = Math.min(this.dayLow, c.low); }
    // janelas moveis
    const rollHL = (w: number) => { if (n < w) return NaN; let hi = -Infinity, lo = Infinity; for (let i = n - w; i < n; i++) { if (this.highs[i] > hi) hi = this.highs[i]; if (this.lows[i] < lo) lo = this.lows[i]; } return (hi - lo) / c.close; };
    this.pasts.push(rollHL(60));
    const out = new Float64Array(FEATURE_NAMES.length);
    const lagRc = (i: number) => (n - 1 - i >= 0 ? this.rcs[n - 1 - i] : NaN);
    const rIdx = [0, 1, 2, 3, 4, 9];
    rIdx.forEach((i, k) => { out[k] = clip(lagRc(i) / sig, -6, 6); });
    [5, 15, 30, 60, 120, 240, 480, 1440].forEach((w, k) => { const p = n - 1 - w >= 0 ? this.closes[n - 1 - w] : NaN; out[6 + k] = clip(Math.log(c.close / p) / (sig * Math.sqrt(w)), -6, 6); });
    let o = 14;
    out[o++] = clip(rg / (rf + 1e-9), 0, 8); out[o++] = clip(Math.log(rf / rs), -2, 2); out[o++] = Math.log(sig * 1e4);
    out[o++] = (c.close - c.open) / (rg + 1e-9); out[o++] = (c.high - Math.max(c.open, c.close)) / (rg + 1e-9); out[o++] = (Math.min(c.open, c.close) - c.low) / (rg + 1e-9);
    out[o++] = clip(Math.log((c.volume + 1) / (ev + 1)), -3, 3);
    const mod = (Math.floor(c.ts / 3600) % 24) * 60 + (Math.floor(c.ts / 60) % 60); // minuto do dia UTC
    out[o++] = TIME_TABLES.hs[mod]; out[o++] = TIME_TABLES.hc[mod]; out[o++] = TIME_TABLES.hs2[mod]; out[o++] = TIME_TABLES.hc2[mod];
    out[o++] = (day + 4) % 7;
    const den = c.close * sig * Math.sqrt(60);
    out[o++] = this.hasPrev ? clip((c.close - this.prevHigh) / den, -8, 8) : NaN;
    out[o++] = this.hasPrev ? clip((c.close - this.prevLow) / den, -8, 8) : NaN;
    out[o++] = clip((c.close - this.dayHigh) / den, -8, 0); out[o++] = clip((c.close - this.dayLow) / den, 0, 8);
    const m = ((c.close % 100) + 100) % 100; out[o++] = clip(Math.min(m, 100 - m) / (c.close * sig * Math.sqrt(30)), 0, 8);
    if (!emit) { this.trim(); return null; }
    // mediana de 20 dias da faixa de 60 min
    const win = this.pasts.slice(Math.max(0, this.pasts.length - MED_WIN)).filter((x) => !Number.isNaN(x));
    let med = NaN;
    if (win.length >= MED_MIN) { win.sort((a, b) => a - b); const h = win.length >> 1; med = win.length % 2 ? win[h] : (win[h - 1] + win[h]) / 2; }
    const past = this.pasts[this.pasts.length - 1];
    const pastRel = clip(Math.log(past / med), -3, 3);
    const p15 = rollHL(15); const p15Rel = clip(Math.log(p15 / (med / 2)), -3, 3);
    out[o++] = pastRel; out[o++] = p15Rel; out[o++] = out[9] * pastRel; out[o++] = out[11] * out[15]; // m60*past_rel ; m240*vol_reg
    this.trim();
    // validade: todas finitas e sem lacuna > 4h nas ultimas 60 velas
    const tn = this.tss.length; const gapOk = tn > 60 && this.tss[tn - 1] - this.tss[tn - 61] <= 4 * 3600;
    for (let k = 0; k < out.length; k++) if (!Number.isFinite(out[k])) return null;
    return gapOk ? out : null;
  }
  private trim() { const keep = 62 + 1440;
    if (this.closes.length > keep + 5) { for (const a of [this.closes, this.highs, this.lows, this.tss, this.rcs]) a.splice(0, a.length - keep); }
    if (this.pasts.length > MED_WIN + 5) this.pasts.splice(0, this.pasts.length - MED_WIN); }
  toJSON() { return JSON.stringify(this); }
  static fromJSON(s: string): FeatureEngine { const e = new FeatureEngine(); const o = JSON.parse(s); Object.assign(e, o);
    e.eSig = Object.assign(new Ewm(0.02), o.eSig); e.eRf = Object.assign(new Ewm(0.1), o.eRf); e.eRs = Object.assign(new Ewm(0.005), o.eRs); e.eV = Object.assign(new Ewm(0.01), o.eV); return e; }
}
