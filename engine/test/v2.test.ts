// Testes dos filtros v2. Dados SINTÉTICOS (somente testes).
import { describe, expect, it } from 'vitest';
import { newState, runSteps, validateConfig } from '../src';
import type { Candle, EngineConfig, EngineEvent, StepOptions } from '../src';
import { D0, baseline, cfgTest, makeDay } from './helpers';

const DAY = 86400;
/** Dia com faixa de amplitude `amp` (oscila ±amp/2) e rompimento às 09:10. */
function day(i: number, amp: number): Candle[] {
  const base = D0 + i * DAY;
  return makeDay(base, 7 * 60, 22 * 60, (m) => (m < 9 * 60 + 10 ? 4000 + (m >= 8 * 60 && m < 9 * 60 ? (m % 2 ? amp / 2 : -amp / 2) : (m % 2 ? 0.8 : -0.8)) : 4000 + amp / 2 + 2 + (m - 550) * 0.05));
}
const run = (cfg: EngineConfig, candles: Candle[], optsFor?: (c: Candle) => StepOptions) =>
  runSteps(() => cfg, newState(cfg), candles, optsFor ?? (() => ({ entriesAllowed: true })));
const signals = (ev: EngineEvent[]) => ev.filter((e): e is Extract<EngineEvent, { type: 'signal' }> => e.type === 'signal');

describe('filtros v2 (padrão desligado = comportamento da v1)', () => {
  it('sem filtros: o sinal é executado e traz o custo em R', () => {
    const { events } = run(cfgTest(), day(0, 2));
    const s = signals(events);
    expect(s).toHaveLength(1);
    expect(s[0].status).toBe('acted');
    expect(s[0].costR).toBeGreaterThan(0);
  });

  it('H4 portão de custo: stop curto + custo alto → suprimido; limite folgado → opera', () => {
    const cfg = cfgTest();
    cfg.strategy.filters = { maxCostR: 0.01 };
    const s = signals(run(cfg, day(0, 2)).events);
    expect(s[0]).toMatchObject({ status: 'suppressed', reason: 'cost_gate' });
    const cfg2 = cfgTest();
    cfg2.strategy.filters = { maxCostR: 5 };
    expect(signals(run(cfg2, day(0, 2)).events)[0].status).toBe('acted');
  });

  it('H2 filtro de volatilidade: precisa de 10 faixas anteriores; depois bloqueia faixa estreita e aceita larga', () => {
    const cfg = cfgTest();
    cfg.strategy.filters = { minRangeVsMedian: 1, rangeHistoryDays: 10 };
    // 11 dias de faixa 4 (larga); dia 12 com faixa 1 (estreita); dia 13 com faixa 8 (larga)
    const days = [...Array.from({ length: 11 }, (_, i) => i), 11, 12];
    const candles = days.flatMap((i) => day(i, i === 11 ? 1 : i === 12 ? 8 : 4));
    const s = signals(run(cfg, candles).events);
    expect(s[0]).toMatchObject({ status: 'suppressed', reason: 'vol_filter_warmup' }); // dia 1: sem histórico
    expect(s.filter((x) => x.reason === 'vol_filter_warmup').length).toBeGreaterThanOrEqual(9);
    const dia12 = s.find((x) => x.ts >= D0 + 11 * DAY && x.ts < D0 + 12 * DAY)!;
    expect(dia12).toMatchObject({ status: 'suppressed', reason: 'vol_filter' });
    const dia13 = s.find((x) => x.ts >= D0 + 12 * DAY)!;
    expect(dia13.status).toBe('acted');
  });

  it('H3 bloqueio de notícias descarta o sinal do dia e registra o motivo', () => {
    const cfg = cfgTest();
    const { events } = run(cfg, day(0, 2), () => ({ entriesAllowed: true, blackout: true }));
    expect(signals(events)[0]).toMatchObject({ status: 'suppressed', reason: 'news_blackout' });
    expect(events.some((e) => e.type === 'trade_open')).toBe(false);
  });

  it('IA em modo active veta; em shadow só registra e a operação segue idêntica à sem IA', () => {
    const cfg = cfgTest();
    const veto = { veto: true, reason: 'regime_chop' };
    const active = run(cfg, day(0, 2), () => ({ entriesAllowed: true, aiVeto: { ...veto, mode: 'active' } }));
    expect(signals(active.events)[0]).toMatchObject({ status: 'suppressed', reason: 'ai_veto' });
    const shadow = run(cfg, day(0, 2), () => ({ entriesAllowed: true, aiVeto: { ...veto, mode: 'shadow' } }));
    const plain = run(cfg, day(0, 2));
    const sh = signals(shadow.events)[0];
    expect(sh.status).toBe('acted');
    expect(sh.shadow).toContain('ai_would_veto');
    const closes = (ev: EngineEvent[]) => ev.filter((e) => e.type === 'trade_close').map((e) => (e as { trade: { pnlNet: number; id: string } }).trade);
    expect(closes(shadow.events)).toEqual(closes(plain.events)); // shadow NÃO altera resultados
  });

  it('veto de IA com veto=false não bloqueia', () => {
    const { events } = run(cfgTest(), day(0, 2), () => ({ entriesAllowed: true, aiVeto: { veto: false, mode: 'active', reason: 'ok' } }));
    expect(signals(events)[0].status).toBe('acted');
  });

  it('validação da configuração dos filtros', () => {
    const cfg = cfgTest();
    cfg.strategy.filters = { minRangeVsMedian: 50, rangeHistoryDays: 3, maxCostR: -1 };
    expect(validateConfig(cfg).join(' ')).toMatch(/minRangeVsMedian[\s\S]*rangeHistoryDays[\s\S]*maxCostR/);
    cfg.strategy.filters = { minRangeVsMedian: 1, rangeHistoryDays: 20, maxCostR: 0.1 };
    expect(validateConfig(cfg)).toEqual([]);
  });

  it('estado antigo sem rangeHist continua funcionando (compatível)', () => {
    const cfg = cfgTest();
    const st = newState(cfg);
    delete (st as { rangeHist?: number[] }).rangeHist;
    const r = runSteps(() => cfg, st, day(0, 2));
    expect(signals(r.events)[0].status).toBe('acted');
  });
});
void baseline;
