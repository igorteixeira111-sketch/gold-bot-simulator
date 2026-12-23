import { newState, defaultConfig, runSteps } from '@gold/engine';
import type { Candle, ClosedTrade, EngineEvent, SimState } from '@gold/engine';
import { describe, expect, it } from 'vitest';
import { ProviderError } from '../src/adapters/types';
import { runCycle } from '../src/ingest';
import { quantitativeConfig } from '../src/store';
import { D0, FakeProvider, breakoutDay, enableSim, makeEnv } from './fixtures';

const T = (h: number, m = 0) => D0 + (h * 60 + m) * 60;

async function bootstrapDb(env: ReturnType<typeof makeEnv>['env'], d1: ReturnType<typeof makeEnv>['d1'], now: number) {
  const { ensureInit } = await import('../src/store');
  await ensureInit(env.DB, now);
  enableSim(d1, now);
}

/** Roda um ciclo por minuto, como o cron faria, entre [h0, h1). */
async function liveDay(env: any, p: FakeProvider, from: number, to: number) {
  for (let t = from; t < to; t += 60) {
    p.now = t + 5; // 5s depois do início do minuto t → o candle t ainda está em formação
    await runCycle(env, p, t + 65); // 5s após o fechamento do candle t
  }
}

const liveState = (d1: any): SimState => JSON.parse(d1.scalar(`SELECT state FROM simulator_state WHERE id='live'`));

describe('ciclo agendado (ingestão + simulação + persistência)', () => {
  it('limites operacionais reduzem versões antigas e removem o halt diário', () => {
    const old = defaultConfig();
    old.risk.riskPerTradePct = 2;
    old.risk.maxDailyLossPct = 2;
    old.risk.maxEntriesPerDay = 80;
    old.risk.minLotMaxRiskPct = 3;
    const effective = quantitativeConfig(old);
    expect(effective.risk).toMatchObject({ riskPerTradePct: 0.5, maxEntriesPerDay: 50, minLotMaxRiskPct: 0.5 });
    expect(effective.risk.maxDailyLossPct).toBeUndefined();
    expect(effective.strategy.rearm).toBe(true);
  });

  it('simulação desligada: não consulta a fonte', async () => {
    const { env } = makeEnv();
    const p = new FakeProvider(breakoutDay());
    const r = await runCycle(env, p, T(9));
    expect(r).toMatchObject({ status: 'skipped', reason: 'simulacao_desligada' });
    expect(p.calls).toBe(0);
  });

  it('dia completo ao vivo (1 ciclo por minuto) gera exatamente as mesmas operações do motor puro', async () => {
    const { env, d1 } = makeEnv({ DAILY_CREDIT_BUDGET: '5000' }); // (1 ciclo/min gastaria > 700 créditos; o cron real roda a cada 2 min)
    await bootstrapDb(env, d1, T(5));
    const series = breakoutDay();
    const p = new FakeProvider(series);
    await liveDay(env, p, T(6), T(22));

    // referência: motor puro com os mesmos candles
    const cfg = { ...defaultConfig(1), strategy: { ...defaultConfig(1).strategy, rearm: true } };
    const ref = runSteps(() => cfg, newState(cfg), series.filter((c) => c.ts >= T(6) - 300 * 60 && c.ts < T(22)),
      (c) => ({ entriesAllowed: c.ts >= T(6), aiMode: 'active', aiArmed: true }));
    const refTrades = ref.events.filter((e): e is Extract<EngineEvent, { type: 'trade_close' }> => e.type === 'trade_close').map((e) => e.trade as ClosedTrade);
    const dbTrades = d1.rows<{ id: string; pnl_net: number; exit_reason: string; entry_ts: number }>(`SELECT id, pnl_net, exit_reason, entry_ts FROM trades WHERE mode='live' ORDER BY entry_ts`);
    expect(refTrades.length).toBe(1);
    expect(dbTrades).toHaveLength(1);
    expect(dbTrades[0].id).toBe(refTrades[0].id);
    expect(dbTrades[0].pnl_net).toBeCloseTo(refTrades[0].pnlNet, 6);
    expect(dbTrades[0].exit_reason).toBe(refTrades[0].exitReason);
    expect(d1.scalar(`SELECT COUNT(*) FROM candles`)).toBeGreaterThan(900);
    expect(d1.scalar(`SELECT COUNT(*) FROM positions`)).toBe(0);
    // saldo persistido bate com a soma dos resultados
    expect(liveState(d1).balance).toBeCloseTo(10000 + dbTrades[0].pnl_net, 4);
  });

  it('é idempotente: repetir o ciclo com os mesmos dados não duplica candles, sinais, ordens nem operações', async () => {
    const { env, d1 } = makeEnv();
    await bootstrapDb(env, d1, T(5));
    const p = new FakeProvider(breakoutDay());
    await liveDay(env, p, T(6), T(14));
    const snap = () => ['candles', 'signals', 'virtual_orders', 'trades', 'equity_snapshots', 'risk_events'].map((t) => d1.scalar(`SELECT COUNT(*) FROM ${t}`));
    const before = snap();
    for (let i = 0; i < 5; i++) await runCycle(env, p, T(14));
    expect(snap()).toEqual(before);
    // simula perda do ponteiro last_candle_ts (estado avançado, ponteiro atrasado): o motor ignora candles repetidos
    d1.exec(`UPDATE simulator_state SET last_candle_ts = ${T(9)} WHERE id='live'`);
    p.now = T(14) + 5;
    await runCycle(env, p, T(14) + 65);
    // chegou 1 candle novo (13:59); sinais, ordens e operações não mudam
    expect(snap().slice(0, 4)).toEqual([before[0] + 1, ...before.slice(1, 4)]);
  });

  it('duplicados vindos da fonte e candle em formação não entram', async () => {
    const { env, d1 } = makeEnv();
    await bootstrapDb(env, d1, T(5));
    const series = breakoutDay();
    const p = new FakeProvider(series);
    p.extra = [series.find((c) => c.ts === T(9))!, series.find((c) => c.ts === T(9))!];
    await liveDay(env, p, T(8, 30), T(9, 30));
    expect(d1.scalar(`SELECT COUNT(*) FROM candles WHERE ts = ${T(9)}`)).toBe(1);
    // o último candle completo gravado é o anterior ao que está em formação
    expect(d1.scalar(`SELECT MAX(ts) FROM candles`)).toBe(T(9, 29));
  });

  it('dados atrasados: candles chegam tarde → sinal SUPRIMIDO e registrado; nenhuma operação retroativa', async () => {
    const { env, d1 } = makeEnv();
    await bootstrapDb(env, d1, T(5));
    const p = new FakeProvider(breakoutDay());
    await liveDay(env, p, T(6), T(9)); // normal até 09:00
    // a fonte "some" por 30 minutos e volta: tudo que chega agora está atrasado
    p.now = T(9, 40) + 5;
    const r = await runCycle(env, p, T(9, 40) + 65);
    expect(r.mode).toBe('recovery');
    const sig = d1.rows<{ status: string; reason: string }>(`SELECT status, reason FROM signals`);
    expect(sig).toHaveLength(1);
    expect(sig[0]).toMatchObject({ status: 'suppressed', reason: 'stale' });
    expect(d1.scalar(`SELECT COUNT(*) FROM trades`) + d1.scalar(`SELECT COUNT(*) FROM positions`)).toBe(0);
    expect(d1.scalar(`SELECT COUNT(*) FROM logs WHERE event='recovery_mode'`)).toBe(1);
    expect(d1.scalar(`SELECT detail FROM scheduled_runs WHERE mode='recovery' LIMIT 1`) ?? null).toBeNull();
  });

  it('buraco nos dados é registrado como inesperado; fim de semana como fechamento programado', async () => {
    const { env, d1 } = makeEnv();
    await bootstrapDb(env, d1, T(5));
    const series = breakoutDay().filter((c) => !(c.ts >= T(8, 20) && c.ts < T(8, 30)));
    const p = new FakeProvider(series);
    await liveDay(env, p, T(8), T(9));
    const g = d1.rows<{ missing_candles: number; kind: string }>(`SELECT missing_candles, kind FROM data_gaps`);
    expect(g).toEqual([{ missing_candles: 10, kind: 'unexpected' }]);
    expect(d1.scalar(`SELECT COUNT(*) FROM risk_events WHERE kind = 'anomaly:data_gap'`)).toBeGreaterThan(0);
  });

  it('falha da API: marca a fonte como indisponível, registra log e não derruba o ciclo', async () => {
    const { env, d1 } = makeEnv();
    await bootstrapDb(env, d1, T(5));
    const p = new FakeProvider(breakoutDay());
    p.now = T(8);
    p.error = new ProviderError('unavailable', 'HTTP 503');
    const r = await runCycle(env, p, T(8) + 65);
    expect(r.status).toBe('ok');
    expect(d1.rows(`SELECT status, last_error FROM data_sources WHERE id='twelvedata'`)[0]).toMatchObject({ status: 'unavailable' });
    expect(d1.scalar(`SELECT COUNT(*) FROM logs WHERE event='provider_error'`)).toBe(1);
    expect(d1.scalar(`SELECT locked_until FROM simulator_state`)).toBe(0); // trava liberada
    // limite de requisições do provedor → "degradada"
    p.error = new ProviderError('rate_limit', 'HTTP 429', 60);
    await runCycle(env, p, T(8) + 125);
    expect(d1.scalar(`SELECT status FROM data_sources WHERE id='twelvedata'`)).toBe('degraded');
  });

  it('orçamento diário de créditos: depois do limite não consulta mais a fonte', async () => {
    const { env, d1 } = makeEnv({ DAILY_CREDIT_BUDGET: '3' });
    await bootstrapDb(env, d1, T(5));
    const p = new FakeProvider(breakoutDay());
    p.now = T(8);
    for (let i = 0; i < 6; i++) await runCycle(env, p, T(8) + 65 + i * 120);
    expect(p.calls).toBe(3);
    expect(d1.scalar(`SELECT credits FROM api_usage`)).toBe(3);
    expect(d1.scalar(`SELECT COUNT(*) FROM scheduled_runs WHERE status='skipped'`)).toBe(3);
  });

  it('trava: um ciclo em andamento impede outro simultâneo', async () => {
    const { env, d1 } = makeEnv();
    await bootstrapDb(env, d1, T(5));
    d1.exec(`UPDATE simulator_state SET locked_until = ${T(8) + 1000}`);
    const p = new FakeProvider(breakoutDay());
    p.now = T(8);
    expect(await runCycle(env, p, T(8) + 65)).toMatchObject({ status: 'skipped', reason: 'trava_ativa' });
    expect(p.calls).toBe(0);
  });

  it('reinício: processar em fatias pequenas (várias "reinicializações") dá o mesmo estado final que processar de uma vez', async () => {
    const run = async (perCycle: string) => {
      const { env, d1 } = makeEnv({ MAX_CANDLES_PER_CYCLE: perCycle });
      await bootstrapDb(env, d1, T(5));
      const p = new FakeProvider(breakoutDay());
      await liveDay(env, p, T(6), T(14));
      // alcance: processa o que sobrou em vários ciclos extras
      for (let i = 0; i < 12; i++) { p.now = T(14) + 5; await runCycle(env, p, T(14) + 65 + i); }
      return { state: liveState(d1), trades: d1.scalar(`SELECT COUNT(*) FROM trades`) + d1.scalar(`SELECT COUNT(*) FROM positions`) };
    };
    const a = await run('7');
    const b = await run('500');
    expect(a.state.lastTs).toBe(b.state.lastTs);
    expect(a.state.position).toEqual(b.state.position);
    expect(a.state.balance).toBe(b.state.balance);
    expect(a.trades).toBe(b.trades);
  });

  it('persistência atômica: se o lote falhar, nada avança (estado, eventos e posição voltam juntos)', async () => {
    const { env, d1 } = makeEnv();
    await bootstrapDb(env, d1, T(5));
    const p = new FakeProvider(breakoutDay());
    await liveDay(env, p, T(6), T(9, 5));
    const before = { st: d1.scalar(`SELECT state FROM simulator_state`), c: d1.scalar(`SELECT COUNT(*) FROM equity_snapshots`) };
    // injeta falha SOMENTE no lote de processamento: o próximo batch (candles) passa, o seguinte falha
    const origBatch = d1.batch.bind(d1);
    let n = 0;
    d1.batch = async (s: any) => { n++; if (n === 2) throw new Error('falha injetada'); return origBatch(s); };
    p.now = T(9, 6) + 5;
    const r = await runCycle(env, p, T(9, 6) + 65);
    d1.batch = origBatch;
    expect(r.status).toBe('error');
    expect(d1.scalar(`SELECT state FROM simulator_state`)).toBe(before.st);
    expect(d1.scalar(`SELECT COUNT(*) FROM equity_snapshots`)).toBe(before.c);
    // na próxima execução normal o candle pendente é processado normalmente
    p.now = T(9, 7) + 5;
    const r2 = await runCycle(env, p, T(9, 7) + 65);
    expect(r2.status).toBe('ok');
    expect(r2.processed).toBeGreaterThan(0);
  });

  it('pausa: continua gerenciando posição, mas não abre novas entradas', async () => {
    const { env, d1 } = makeEnv();
    await bootstrapDb(env, d1, T(5));
    d1.exec(`UPDATE simulator_state SET paused = 1`);
    const p = new FakeProvider(breakoutDay());
    await liveDay(env, p, T(6), T(12));
    expect(d1.scalar(`SELECT COUNT(*) FROM trades`)).toBe(0);
    expect(d1.rows<{ status: string; reason: string }>(`SELECT status, reason FROM signals`)[0]).toMatchObject({ status: 'suppressed', reason: 'paused' });
  });
});

void (null as unknown as Candle);

describe('cadência de consulta', () => {
  it('1/min na janela de entradas, 2/min no resto, 0 fora do pregão; orçamento diário < 700', async () => {
    const { pollThisMinute } = await import('../src/ingest');
    const at = (h: number, m: number) => D0 + (h * 60 + m) * 60;
    expect(pollThisMinute(at(10, 1))).toBe(true);
    expect(pollThisMinute(at(10, 2))).toBe(true);
    expect(pollThisMinute(at(18, 1))).toBe(false);
    expect(pollThisMinute(at(18, 2))).toBe(true);
    expect(pollThisMinute(at(23, 0))).toBe(false);
    let n = 0;
    for (let m = 0; m < 1440; m++) if (pollThisMinute(D0 + m * 60)) n++;
    expect(n).toBeLessThan(700);
  });
});
