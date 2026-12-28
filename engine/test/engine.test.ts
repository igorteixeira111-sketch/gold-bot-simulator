import { describe, expect, it } from 'vitest';
import { newState, runSteps, step, validateConfig, defaultConfig } from '../src';
import type { Candle, EngineConfig } from '../src';
import { D0, baseline, cfgTest, makeDay, tradesOf } from './helpers';

/** Dia de teste: aquecimento + faixa plana; rompe para cima às 09:10 e depois segue g(m). */
function breakoutDay(g: (m: number) => number): Candle[] {
  return makeDay(D0, 7 * 60, 22 * 60, (m) => (m < 9 * 60 + 10 ? baseline(m) : g(m)));
}
const up = (m: number) => 4002 + (m - 550) * 0.05; // sobe devagar após o rompimento
const run = (cfg: EngineConfig, candles: Candle[]) => runSteps(() => cfg, newState(cfg), candles);

describe('estratégia gold_range', () => {
  it('executa ordem direta da IA fora da faixa matinal quando ativa e armada', () => {
    const cfg = cfgTest();
    const candles = makeDay(D0, 7 * 60, 18 * 60, () => 4000);
    const { events } = runSteps(
      () => cfg,
      newState(cfg),
      candles,
      () => ({
        entriesAllowed: true,
        aiMode: 'active',
        aiArmed: true,
        aiTrade: {
          mode: 'active',
          side: 'long',
          pattern: 'external_ai_direction',
          reason: 'IA ordenou compra',
          confidence: 0.8,
        },
      }),
    );
    const signal = events.find((e) => e.type === 'signal');
    expect(signal).toMatchObject({
      side: 'long',
      status: 'acted',
      reason: 'numeric_candle_pattern',
      ai: { pattern: 'external_ai_direction', confidence: 0.8 },
    });
  });

  it('compra no rompimento da faixa e executa no OPEN do candle seguinte (sem olhar o futuro)', () => {
    const cfg = cfgTest();
    const { events } = run(cfg, breakoutDay(up));
    const sig = events.find((e) => e.type === 'signal');
    expect(sig).toMatchObject({ side: 'long', status: 'acted' });
    expect(sig?.type === 'signal' ? sig.evaluation : null).toMatchObject({
      evaluator: 'range_breakout',
      setup: { side: 'long', emaConfirmed: true },
      controls: { outcome: 'entry_created' },
    });
    const open = events.find((e) => e.type === 'trade_open');
    expect(open!.type === 'trade_open' && open!.position.entryTs).toBe((sig as { ts: number }).ts + 60);
    // entrada = open do candle seguinte + meio spread + slippage
    const candles = breakoutDay(up);
    const next = candles.find((c) => c.ts === (sig as { ts: number }).ts + 60)!;
    expect(open!.type === 'trade_open' && open!.position.entryFill).toBeCloseTo(next.open + 0.15 + 0.1, 5);
  });

  it('vende no rompimento para baixo quando permitido; ignora quando allowShort=false', () => {
    const down = (m: number) => 3998 - (m - 550) * 0.05;
    const cfg = cfgTest();
    const candles = makeDay(D0, 7 * 60, 22 * 60, (m) => (m < 9 * 60 + 10 ? baseline(m) : down(m)));
    expect(run(cfg, candles).events.find((e) => e.type === 'signal')).toMatchObject({ side: 'short' });
    const cfg2 = cfgTest();
    cfg2.strategy.allowShort = false;
    expect(run(cfg2, candles).events.find((e) => e.type === 'signal')).toBeUndefined();
  });

  it('não gera sinal sem histórico suficiente (EMA/ATR não prontos)', () => {
    const cfg = cfgTest();
    const candles = makeDay(D0, 8 * 60, 22 * 60, (m) => (m < 9 * 60 + 10 ? baseline(m) : up(m)));
    cfg.strategy.emaPeriod = 100; // começa às 08:00: só há 70 candles no rompimento
    const sig = run(cfg, candles).events.find((e) => e.type === 'signal') as { ts: number } | undefined;
    // nenhum sinal enquanto a EMA100 não está pronta (candle nº 100 = 09:39); depois disso a condição vale
    expect(sig === undefined || sig.ts >= candles[99].ts).toBe(true);
  });

  it('invalida a faixa quando há poucos candles (buraco nos dados) e não opera', () => {
    const cfg = cfgTest();
    const candles = breakoutDay(up).filter((c) => !(c.ts >= D0 + (8 * 60 + 10) * 60 && c.ts < D0 + (8 * 60 + 50) * 60));
    const { events } = run(cfg, candles);
    expect(events.some((e) => e.type === 'risk' && e.kind === 'range_invalid')).toBe(true);
    expect(events.some((e) => e.type === 'signal')).toBe(false);
  });

  it('apenas um sinal por dia', () => {
    const cfg = cfgTest();
    const { events } = run(cfg, breakoutDay((m) => 4002 + (m % 7)));
    expect(events.filter((e) => e.type === 'signal').length).toBeLessThanOrEqual(1);
  });
});

describe('saídas', () => {
  it('Take Profit: resultado positivo e motivo registrado', () => {
    const cfg = cfgTest();
    const { events } = run(cfg, breakoutDay((m) => 4002 + (m - 550) * 0.6));
    const t = tradesOf(events)[0];
    expect(t.exitReason).toBe('take_profit');
    expect(t.pnlNet).toBeGreaterThan(0);
  });

  it('Stop Loss: resultado negativo; perda ≈ risco-alvo ou menor (tamanho limitado pela exposição)', () => {
    const cfg = cfgTest();
    const { events } = run(cfg, breakoutDay((m) => (m < 560 ? 4002 + (m - 550) * 0.05 : 3985)));
    const t = tradesOf(events)[0];
    expect(t.exitReason).toBe('stop_loss');
    expect(t.pnlNet).toBeLessThan(0);
    expect(Math.abs(t.pnlNet)).toBeLessThanOrEqual(cfg.risk.initialCapital * (cfg.risk.riskPerTradePct / 100) * 1.05);
  });

  it('SL e TP no mesmo candle: vale o stop (conservador) e marca ambiguidade', () => {
    const cfg = cfgTest();
    const candles = breakoutDay(up);
    const sigIdx = candles.findIndex((c) => c.ts === D0 + (9 * 60 + 10) * 60);
    // candle seguinte ao de entrada vira um "pavio gigante" que toca stop e alvo
    candles[sigIdx + 2] = { ...candles[sigIdx + 2], high: 4100, low: 3900 };
    const t = tradesOf(run(cfg, candles).events)[0];
    expect(t.exitReason).toBe('stop_loss');
    expect(t.ambiguous).toBe(true);
  });

  it('gap contra a posição: executa no open, pior que o stop', () => {
    const cfg = cfgTest();
    const candles = breakoutDay(up);
    const i = candles.findIndex((c) => c.ts === D0 + (9 * 60 + 20) * 60);
    for (let k = i; k < candles.length; k++) {
      const c = candles[k];
      candles[k] = { ...c, open: c.open - 30, high: c.high - 30, low: c.low - 30, close: c.close - 30 };
    }
    const t = tradesOf(run(cfg, candles).events)[0];
    expect(t.exitReason).toBe('stop_loss');
    expect(t.exitSeries).toBeLessThan(t.stop - 5); // preencheu bem abaixo do stop
  });

  it('encerra por horário às 21:30 (nada passa a noite)', () => {
    const cfg = cfgTest();
    const { events, state } = run(cfg, breakoutDay((m) => 4002 + (m - 550) * 0.0001));
    const t = tradesOf(events)[0];
    expect(t.exitReason).toBe('time_close');
    expect(t.exitTs).toBe(D0 + (21 * 60 + 30) * 60);
    expect(state.position).toBeNull();
  });
});

describe('custos e contas', () => {
  it('pnlBruto − pnlLíquido = soma dos custos (spread + slippage + comissão + financiamento)', () => {
    const cfg = cfgTest();
    cfg.costs.commissionPerLotUsd = 3;
    for (const g of [(m: number) => 4002 + (m - 550) * 0.6, (m: number) => (m < 560 ? 4002 : 3985)]) {
      const t = tradesOf(run(cfg, breakoutDay(g)).events)[0];
      const costs = t.costSpread + t.costSlippage + t.costCommission + t.costFinancing;
      expect(t.pnlGross - t.pnlNet).toBeCloseTo(costs, 4);
    }
  });

  it('o saldo final bate com a soma dos resultados líquidos', () => {
    const cfg = cfgTest();
    cfg.costs.commissionPerLotUsd = 2;
    const { events, state } = run(cfg, breakoutDay((m) => 4002 + (m - 550) * 0.6));
    const sum = tradesOf(events).reduce((a, t) => a + t.pnlNet, 0);
    expect(state.balance).toBeCloseTo(cfg.risk.initialCapital + sum, 4);
  });

  it('exposição nominal máxima limita o volume', () => {
    const cfg = cfgTest();
    const o = run(cfg, breakoutDay(up)).events.find((e) => e.type === 'trade_open');
    const pos = o!.type === 'trade_open' ? o!.position : null;
    expect(pos!.lots * cfg.instrument.contractOz * pos!.entrySeries).toBeLessThanOrEqual(cfg.risk.initialCapital * 1.0001);
  });

  it('cancela a entrada quando o volume calculado fica abaixo do mínimo', () => {
    const cfg = cfgTest();
    cfg.risk.initialCapital = 100;
    const { events } = run(cfg, breakoutDay(up));
    expect(events.some((e) => e.type === 'order' && e.status === 'cancelled' && e.reason === 'size_below_min')).toBe(true);
    expect(tradesOf(events)).toHaveLength(0);
  });
});

describe('risco', () => {
  it('limite diário de perda: encerra a posição, suspende o dia e não reabre', () => {
    const cfg = cfgTest();
    cfg.risk.maxDailyLossPct = 0.02;
    cfg.risk.maxEntriesPerDay = 5;
    const g = (m: number) => (m < 560 ? 4002 + (m - 550) * 0.05 : 4002 - (m - 560) * 0.3);
    const { events } = run(cfg, breakoutDay(g));
    expect(events.some((e) => e.type === 'risk' && e.kind === 'daily_loss_halt')).toBe(true);
    expect(tradesOf(events)).toHaveLength(1);
    expect(tradesOf(events)[0].exitReason).toBe('daily_loss');
    expect(events.filter((e) => e.type === 'trade_open')).toHaveLength(1);
  });

  it('máximo de entradas por dia respeitado', () => {
    const cfg = cfgTest();
    cfg.risk.maxEntriesPerDay = 1;
    expect(run(cfg, breakoutDay(up)).events.filter((e) => e.type === 'trade_open').length).toBeLessThanOrEqual(1);
  });
});

describe('integridade e recuperação', () => {
  it('candle duplicado ou fora de ordem não altera o estado', () => {
    const cfg = cfgTest();
    const candles = breakoutDay(up);
    const s = runSteps(() => cfg, newState(cfg), candles.slice(0, 200)).state;
    const dup = step(cfg, s, candles[199], { entriesAllowed: true });
    expect(dup.state).toBe(s);
    expect(dup.events[0]).toMatchObject({ type: 'anomaly', kind: 'duplicate_candle' });
    const old = step(cfg, s, candles[100], { entriesAllowed: true });
    expect(old.events[0]).toMatchObject({ kind: 'out_of_order_candle' });
  });

  it('candle inválido é rejeitado sem alterar o estado', () => {
    const cfg = cfgTest();
    const s = newState(cfg);
    const bad: Candle = { ts: D0, open: 4000, high: 3990, low: 4010, close: 4000, volume: null };
    const out = step(cfg, s, bad, { entriesAllowed: true });
    expect(out.state).toBe(s);
    expect(out.events[0]).toMatchObject({ kind: 'invalid_candle' });
  });

  it('reinício: serializar/restaurar o estado no meio do dia dá o mesmo resultado que rodar direto', () => {
    const cfg = cfgTest();
    const candles = breakoutDay((m) => 4002 + (m - 550) * 0.01);
    const direct = runSteps(() => cfg, newState(cfg), candles);
    for (const cut of [100, 190, 200, 205, 330, 600]) {
      const a = runSteps(() => cfg, newState(cfg), candles.slice(0, cut));
      const restored = JSON.parse(JSON.stringify(a.state));
      const b = runSteps(() => cfg, restored, candles.slice(cut));
      expect(b.state).toEqual(direct.state);
      expect([...a.events, ...b.events]).toEqual(direct.events);
    }
  });

  it('sem informação futura: decisões até o candle t não mudam se candles posteriores forem alterados', () => {
    const cfg = cfgTest();
    const candles = breakoutDay(up);
    const cut = 200;
    const a = runSteps(() => cfg, newState(cfg), candles.slice(0, cut));
    const tampered = candles.map((c, i) => (i >= cut ? { ...c, open: 1, high: 9999, low: 1, close: 5000 } : c));
    const b = runSteps(() => cfg, newState(cfg), tampered.slice(0, cut));
    expect(b.events).toEqual(a.events);
    expect(b.state).toEqual(a.state);
  });

  it('buraco de dados cancela a ordem pendente (não executa com preço velho) e registra anomalia', () => {
    const cfg = cfgTest();
    const candles = breakoutDay(up);
    const i = candles.findIndex((c) => c.ts === D0 + (9 * 60 + 10) * 60);
    const withGap = [...candles.slice(0, i + 1), ...candles.slice(i + 4)];
    const { events } = run(cfg, withGap);
    expect(events.some((e) => e.type === 'order' && e.status === 'cancelled' && e.reason === 'expired_gap')).toBe(true);
    expect(events.some((e) => e.type === 'anomaly' && e.kind === 'data_gap')).toBe(true);
    expect(tradesOf(events)).toHaveLength(0);
  });

  it('dados atrasados/recuperação: sinal fica SUPRIMIDO e registrado, sem operação retroativa', () => {
    const cfg = cfgTest();
    const { events } = runSteps(() => cfg, newState(cfg), breakoutDay(up), () => ({ entriesAllowed: false, suppressReason: 'stale' }));
    expect(events.find((e) => e.type === 'signal')).toMatchObject({ status: 'suppressed', reason: 'stale' });
    expect(events.some((e) => e.type === 'trade_open')).toBe(false);
  });

  it('posição aberta continua sendo gerenciada mesmo com entradas bloqueadas', () => {
    const cfg = cfgTest();
    const candles = breakoutDay((m) => 4002 + (m - 550) * 0.6);
    const sigTs = D0 + (9 * 60 + 10) * 60;
    const { events } = runSteps(() => cfg, newState(cfg), candles, (c) => (c.ts > sigTs + 60 ? { entriesAllowed: false, suppressReason: 'paused' } : { entriesAllowed: true }));
    expect(tradesOf(events)[0]?.exitReason).toBe('take_profit');
  });

  it('versões: o trade registra a versão da configuração vigente na entrada', () => {
    const cfg1 = cfgTest();
    const cfg2 = { ...cfgTest(), versionId: 2 };
    const t = tradesOf(runSteps((ts) => (ts < D0 + 9 * 3600 ? cfg1 : cfg2), newState(cfg1), breakoutDay(up)).events)[0];
    expect(t.versionId).toBe(2);
    expect(t.id).toMatch(/^T2-/);
  });
});

describe('configuração', () => {
  it('padrão cumpre a especificação e valida', () => {
    const c = defaultConfig();
    expect(validateConfig(c)).toEqual([]);
    expect(c.risk).toMatchObject({ initialCapital: 10000, riskPerTradePct: 0.5, maxEntriesPerDay: 50, maxExposurePct: 100 });
    expect(c.risk.maxDailyLossPct).toBeUndefined();
    expect(c.strategy).toMatchObject({ rangeStart: '08:00', rangeEnd: '09:00', entryEnd: '21:30', closeAt: '21:30', emaPeriod: 50, rr: 2 });
  });
  it('rejeita configurações inválidas', () => {
    const c = defaultConfig();
    c.strategy.closeAt = '08:30';
    c.risk.riskPerTradePct = -1;
    c.strategy.rangeStart = '8h';
    expect(validateConfig(c).length).toBeGreaterThanOrEqual(2);
  });
});
