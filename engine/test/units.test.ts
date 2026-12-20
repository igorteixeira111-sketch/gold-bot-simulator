import { describe, expect, it } from 'vitest';
import {
  checkSequence, findGaps, gapIsScheduledClosure, groupByPeriod, isClosed, isStale, isoWeekKey, marketCalendar,
  newInd, summarize, updateInd, validateCandle, byHour, byVolatility, byWeekday, drawdownCurve, maxDrawdownPct,
} from '../src';
import type { Candle } from '../src';

const c = (ts: number, o: number, h: number, l: number, cl: number): Candle => ({ ts, open: o, high: h, low: l, close: cl, volume: null });

describe('indicadores', () => {
  it('EMA é semeada com SMA e depois usa k = 2/(N+1)', () => {
    const ind = newInd();
    const closes = [10, 11, 12, 13, 14, 15];
    closes.forEach((x, i) => updateInd(ind, c(i * 60, x, x + 1, x - 1, x), 3, 3));
    // SMA(10,11,12)=11; k=0.5 → 12 → 13.5? calcula: 13: 11+0.5*(13-11)=12 ; 14: 12+0.5*(14-12)=13 ; 15: 13+0.5*(15-13)=14
    expect(ind.ema).toBeCloseTo(14, 10);
  });
  it('ATR de Wilder semeado com a média dos primeiros TR', () => {
    const ind = newInd();
    // TR: 2,2,2 (semente=2) ; depois candle com TR=5 → (2*2+5)/3 = 3
    [0, 1, 2].forEach((i) => updateInd(ind, c(i * 60, 100, 101, 99, 100), 5, 3));
    expect(ind.atr).toBeCloseTo(2, 10);
    updateInd(ind, c(180, 100, 105, 100, 100), 5, 3);
    expect(ind.atr).toBeCloseTo(3, 10);
  });
  it('só fica pronto depois do histórico mínimo', () => {
    const ind = newInd();
    for (let i = 0; i < 4; i++) updateInd(ind, c(i * 60, 1, 2, 0.5, 1), 5, 3);
    expect(ind.ema).toBeNull();
    updateInd(ind, c(240, 1, 2, 0.5, 1), 5, 3);
    expect(ind.ema).not.toBeNull();
  });
});

describe('validação de candles', () => {
  it('aceita candle íntegro', () => expect(validateCandle(c(60, 1, 2, 0.5, 1.5))).toEqual([]));
  it('rejeita OHLC inconsistente, NaN, timestamp não alinhado e preço <= 0', () => {
    expect(validateCandle(c(60, 1, 0.9, 0.5, 1.5)).length).toBeGreaterThan(0);
    expect(validateCandle(c(60, NaN, 2, 1, 1)).length).toBeGreaterThan(0);
    expect(validateCandle(c(61, 1, 2, 0.5, 1)).length).toBeGreaterThan(0);
    expect(validateCandle(c(60, 0, 2, 0, 1)).length).toBeGreaterThan(0);
  });
  it('sequência: duplicado, fora de ordem, gap', () => {
    expect(checkSequence(null, 60).status).toBe('first');
    expect(checkSequence(60, 60).status).toBe('duplicate');
    expect(checkSequence(120, 60).status).toBe('out_of_order');
    expect(checkSequence(60, 120).status).toBe('ok');
    expect(checkSequence(60, 300)).toEqual({ status: 'gap', missing: 3 });
  });
  it('encontra buracos numa série', () => {
    const s = [c(0, 1, 2, 1, 1), c(60, 1, 2, 1, 1), c(300, 1, 2, 1, 1)];
    expect(findGaps(s)).toEqual([{ fromTs: 60, toTs: 300, missing: 3 }]);
  });
  it('candle só está fechado depois de ts+60s; atraso é detectado', () => {
    const k = c(600, 1, 2, 1, 1);
    expect(isClosed(k, 650)).toBe(false);
    expect(isClosed(k, 700)).toBe(true);
    expect(isStale(k, 660 + 100, 180)).toBe(false);
    expect(isStale(k, 660 + 400, 180)).toBe(true);
  });
});

describe('calendário aproximado', () => {
  const t = (iso: string) => Date.parse(iso) / 1000;
  it('sábado fechado, terça aberta, pausa diária e fim de semana', () => {
    expect(marketCalendar(t('2026-01-10T12:00:00Z'))).toBe('closed_weekend');
    expect(marketCalendar(t('2026-01-06T12:00:00Z'))).toBe('open');
    expect(marketCalendar(t('2026-01-06T22:30:00Z'))).toBe('daily_break');
    expect(marketCalendar(t('2026-01-09T22:30:00Z'))).toBe('closed_weekend');
    expect(marketCalendar(t('2026-01-11T23:30:00Z'))).toBe('open');
  });
  it('buraco de fim de semana é fechamento programado; buraco no meio do dia não', () => {
    expect(gapIsScheduledClosure(t('2026-01-09T21:59:00Z'), t('2026-01-11T22:00:00Z'))).toBe(true);
    expect(gapIsScheduledClosure(t('2026-01-06T10:00:00Z'), t('2026-01-06T10:30:00Z'))).toBe(false);
  });
  it('semana ISO', () => {
    expect(isoWeekKey(t('2026-01-06T00:00:00Z'))).toBe('2026-W02');
    expect(isoWeekKey(t('2025-12-29T00:00:00Z'))).toBe('2026-W01');
  });
});

describe('métricas', () => {
  const tr = (exitTs: number, pnl: number, gross = pnl + 1, atr = 1) => ({ entryTs: exitTs - 600, exitTs, pnlNet: pnl, pnlGross: gross, costsTotal: gross - pnl, atrEntry: atr });
  const D = 86400;
  it('indicadores básicos', () => {
    const s = summarize([tr(1 * D, 100), tr(2 * D, -50), tr(3 * D, 100), tr(4 * D, -50), tr(5 * D, -50)], 10000);
    expect(s.trades).toBe(5);
    expect(s.winRatePct).toBe(40);
    expect(s.profitFactor).toBeCloseTo(200 / 150, 10);
    expect(s.expectancy).toBeCloseTo(50 / 5, 10);
    expect(s.payoff).toBeCloseTo(100 / 50, 10);
    expect(s.maxLossStreak).toBe(2);
    expect(s.maxWinStreak).toBe(1);
    expect(s.returnPct).toBeCloseTo(0.5, 10);
    expect(s.costsTotal).toBeCloseTo(5, 10);
  });
  it('profit factor indefinido (null) sem perdas; vazio não quebra', () => {
    expect(summarize([tr(D, 10)], 1000).profitFactor).toBeNull();
    expect(summarize([], 1000).winRatePct).toBeNull();
  });
  it('agrupamentos diário/semanal/mensal com acumulado', () => {
    const t0 = Date.UTC(2026, 0, 5) / 1000;
    const trades = [tr(t0 + 3600, 10), tr(t0 + 7200, -4), tr(t0 + 8 * D, 20), tr(t0 + 40 * D, 5)];
    const d = groupByPeriod(trades, 'daily');
    expect(d.map((x) => x.netPnl)).toEqual([6, 20, 5]);
    expect(d[2].cumulative).toBe(31);
    expect(groupByPeriod(trades, 'weekly')).toHaveLength(3);
    expect(groupByPeriod(trades, 'monthly').map((x) => x.period)).toEqual(['2026-01', '2026-02']);
  });
  it('drawdown máximo e buckets por hora/dia/volatilidade', () => {
    const eq = [100, 120, 90, 110].map((e, i) => ({ ts: i, equity: e }));
    expect(maxDrawdownPct(eq)).toBeCloseTo(25, 10);
    expect(drawdownCurve(eq)[3].drawdownPct).toBeCloseTo((10 / 120) * 100, 10);
    const t0 = Date.UTC(2026, 0, 5, 10) / 1000;
    const ts = [1, 2, 3, 4, 5, 6].map((i) => tr(t0 + i * D, i % 2 ? 5 : -2, undefined, i));
    expect(byHour(ts).length).toBeGreaterThan(0);
    expect(byWeekday(ts).length).toBeGreaterThan(0);
    expect(byVolatility(ts).map((b) => b.bucket)).toEqual(['Baixa', 'Média', 'Alta']);
    expect(byVolatility(ts.slice(0, 2))).toEqual([]);
  });
});
