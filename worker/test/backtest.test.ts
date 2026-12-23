// Backtest em fatias sobre candles persistidos. Dados SINTÉTICOS de teste (fixtures).
import { defaultConfig, newState, runSteps } from '@gold/engine';
import type { ClosedTrade, EngineEvent } from '@gold/engine';
import { describe, expect, it } from 'vitest';
import { advanceBacktest, advancePendingBacktest, createBacktest } from '../src/backtest';
import { storeCandles } from '../src/ingest';
import { ensureInit } from '../src/store';
import { D0, breakoutDay, makeEnv } from './fixtures';

const DAY = 86400;
async function seed(days: number, over = {}) {
  const { env, d1 } = makeEnv(over);
  await ensureInit(env.DB, D0);
  const series = Array.from({ length: days }, (_, i) => breakoutDay(D0 + i * DAY)).flat();
  await storeCandles(env.DB, 'XAU/USD', 'twelvedata', series, D0 + days * DAY, null);
  return { env, d1, series };
}
const refTrades = (series: ReturnType<typeof breakoutDay>) => {
  const cfg = defaultConfig(1);
  const r = runSteps(() => cfg, newState(cfg), series, () => ({ entriesAllowed: true }));
  return r.events.filter((e): e is Extract<EngineEvent, { type: 'trade_close' }> => e.type === 'trade_close').map((e) => e.trade as ClosedTrade);
};

describe('backtest em fatias', () => {
  it('recusa período com dados reais insuficientes (não fabrica nada)', async () => {
    const { env } = makeEnv();
    await ensureInit(env.DB, D0);
    const r = await createBacktest(env, null, D0, D0 + DAY, D0);
    expect('error' in r && r.error).toContain('insuficientes');
    const { env: e2 } = await seed(1);
    expect('error' in (await createBacktest(e2, 999, D0, D0 + DAY, D0))).toBe(true);
  });

  it('fatias pequenas dão o mesmo resultado que o motor puro, sem operações duplicadas; avançar de novo é inócuo', async () => {
    const { env, d1, series } = await seed(3, { BACKTEST_CHUNK: '300' });
    const c = await createBacktest(env, null, D0, D0 + 3 * DAY, D0 + 4 * DAY);
    expect('id' in c).toBe(true);
    const id = (c as { id: number }).id;
    let guard = 0;
    let st = await advanceBacktest(env, id, D0 + 5 * DAY);
    while (st.status === 'running' && guard++ < 50) st = await advanceBacktest(env, id, D0 + 5 * DAY);
    expect(st.status).toBe('done');
    expect(st.processed).toBe(series.length);
    const ref = refTrades(series);
    const db = d1.rows<{ id: string; pnl_net: number }>(`SELECT id, pnl_net FROM trades WHERE mode='backtest' AND run_id=? ORDER BY entry_ts`, id);
    expect(ref.length).toBe(3);
    expect(db.map((t) => t.id)).toEqual(ref.map((t) => t.id));
    db.forEach((t, i) => expect(t.pnl_net).toBeCloseTo(ref[i].pnlNet, 6));
    // reavançar não muda nada
    const before = d1.scalar(`SELECT COUNT(*) FROM trades`);
    const again = await advanceBacktest(env, id, D0 + 6 * DAY);
    expect(again.status).toBe('done');
    expect(d1.scalar(`SELECT COUNT(*) FROM trades`)).toBe(before);
    const summary = JSON.parse(d1.scalar<string>(`SELECT summary FROM backtest_runs WHERE id=?`, id));
    expect(summary.trades).toBe(3);
    expect(summary.netPnl).toBeCloseTo(ref.reduce((a, t) => a + t.pnlNet, 0), 5);
    // backtest não contamina o estado ao vivo
    expect(d1.scalar(`SELECT COUNT(*) FROM trades WHERE mode='live'`)).toBe(0);
  });

  it('reproduz a regra quantitativa M1 em backtest separado do modo base', async () => {
    const { env, d1 } = await seed(2, { BACKTEST_CHUNK: '5000' });
    const created = await createBacktest(env, null, D0, D0 + 2 * DAY, D0 + 3 * DAY, true);
    expect('id' in created).toBe(true);
    const id = (created as { id: number }).id;
    const result = await advanceBacktest(env, id, D0 + 3 * DAY);
    expect(result.status).toBe('done');
    expect(d1.scalar(`SELECT ai_quantitative FROM backtest_runs WHERE id=?`, id)).toBe(1);
    expect(d1.scalar(`SELECT COUNT(*) FROM signals WHERE mode='backtest' AND run_id=? AND reason='numeric_candle_pattern'`, id)).toBeGreaterThan(0);
    expect(d1.scalar(`SELECT COUNT(*) FROM trades WHERE mode='backtest' AND run_id=?`, id)).toBeGreaterThan(0);
    expect(d1.scalar(`SELECT COUNT(*) FROM trades WHERE mode='live'`)).toBe(0);
  });

  it('registra buracos inesperados no intervalo (data_range) e não preenche candles', async () => {
    const { env, d1 } = await seed(2);
    const n = d1.scalar(`SELECT COUNT(*) FROM candles`);
    const g0 = d1.scalar(`SELECT COUNT(*) FROM data_gaps WHERE kind='unexpected'`); // lacunas já registradas pelo próprio fixture (fora do horário 05–22)
    d1.exec(`DELETE FROM candles WHERE ts BETWEEN ${D0 + 12 * 3600} AND ${D0 + 12 * 3600 + 600}`); // 11 candles removidos
    expect(d1.scalar(`SELECT COUNT(*) FROM candles`)).toBe(n - 11);
    d1.exec(`INSERT INTO data_gaps (instrument_id, from_ts, to_ts, missing_candles, kind, detected_at) VALUES ('XAU/USD', ${D0 + 12 * 3600 - 60}, ${D0 + 12 * 3600 + 660}, 11, 'unexpected', ${D0})`);
    const c = (await createBacktest(env, null, D0, D0 + 2 * DAY, D0 + 3 * DAY)) as { id: number };
    const dr = JSON.parse(d1.scalar<string>(`SELECT data_range FROM backtest_runs WHERE id=?`, c.id));
    expect(dr.unexpectedGaps).toBe(g0 + 1);
    expect(dr.missingInUnexpected).toBeGreaterThanOrEqual(11);
    expect(dr.candles).toBe(n - 11);
  });

  it('advancePendingBacktest avança um por vez e marca falha sem derrubar o ciclo', async () => {
    const { env, d1 } = await seed(2, { BACKTEST_CHUNK: '5000' });
    expect(await advancePendingBacktest(env, D0)).toBeNull();
    const c = (await createBacktest(env, null, D0, D0 + 2 * DAY, D0 + 3 * DAY)) as { id: number };
    expect(await advancePendingBacktest(env, D0 + 3 * DAY)).toBe(c.id);
    expect(d1.scalar<string>(`SELECT status FROM backtest_runs WHERE id=?`, c.id)).toBe('done');
    const c2 = (await createBacktest(env, null, D0, D0 + 2 * DAY, D0 + 3 * DAY)) as { id: number };
    d1.exec(`UPDATE backtest_runs SET state='{lixo' WHERE id=${c2.id}`);
    expect(await advancePendingBacktest(env, D0 + 3 * DAY)).toBe(c2.id);
    expect(d1.scalar<string>(`SELECT status FROM backtest_runs WHERE id=?`, c2.id)).toBe('failed');
  });
});
