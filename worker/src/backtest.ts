import { newState, summarize, validateConfig } from '@gold/engine';
import type { ClosedTrade } from '@gold/engine';
import { cfgNum, type Env } from './env';
import { eventStatements, processCandles } from './sim';
import { all, boundedConfig, first, loadVersions, quantitativeConfig } from './store';
import { blackoutEvents, inBlackout } from './ai';

export async function createBacktest(env: Env, versionId: number | null, fromTs: number, toTs: number, now: number, aiQuantitative = false): Promise<{ id: number } | { error: string }> {
  const db = env.DB;
  const symbol = env.SYMBOL ?? 'XAU/USD';
  const versions = await loadVersions(db);
  const v = versionId === null ? versions[versions.length - 1] : versions.find((x) => x.id === versionId);
  if (!v) return { error: 'versão inexistente' };
  const cfg = aiQuantitative ? quantitativeConfig(v.cfg) : boundedConfig(v.cfg);
  const errs = validateConfig(cfg);
  if (errs.length) return { error: `versão inválida: ${errs.join('; ')}` };
  const info = await first<{ n: number; lo: number | null; hi: number | null }>(db, `SELECT COUNT(*) AS n, MIN(ts) AS lo, MAX(ts) AS hi FROM candles WHERE instrument_id = ? AND ts >= ? AND ts <= ?`, symbol, fromTs, toTs);
  if (!info || info.n < 200) return { error: `dados reais insuficientes no período (${info?.n ?? 0} candles; mínimo 200). Use o backfill primeiro.` };
  const unexpected = (await all<{ missing_candles: number; kind: string }>(db, `SELECT missing_candles, kind FROM data_gaps WHERE instrument_id = ? AND from_ts >= ? AND to_ts <= ?`, symbol, fromTs, toTs));
  const dataRange = { first: info.lo, last: info.hi, candles: info.n, unexpectedGaps: unexpected.filter((g) => g.kind === 'unexpected').length, missingInUnexpected: unexpected.filter((g) => g.kind === 'unexpected').reduce((a, g) => a + g.missing_candles, 0) };
  const r = await db.prepare(`INSERT INTO backtest_runs (strategy_version_id, from_ts, to_ts, status, state, total, data_range, created_at, ai_quantitative) VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(v.id, fromTs, toTs, 'running', JSON.stringify(newState(cfg)), info.n, JSON.stringify(dataRange), now, aiQuantitative ? 1 : 0).run();
  return { id: Number(r.meta.last_row_id) };
}

/** Avança um backtest em fatias (o plano gratuito limita o CPU por execução). */
export async function advanceBacktest(env: Env, id: number, now: number): Promise<{ status: string; processed: number; total: number }> {
  const db = env.DB;
  const symbol = env.SYMBOL ?? 'XAU/USD';
  const chunk = cfgNum(env.BACKTEST_CHUNK, 500);
  const run = await first<{ id: number; strategy_version_id: number; from_ts: number; to_ts: number; status: string; cursor_ts: number | null; state: string; processed: number; total: number; ai_quantitative: number }>(
    db, 'SELECT id, strategy_version_id, from_ts, to_ts, status, cursor_ts, state, processed, total, ai_quantitative FROM backtest_runs WHERE id = ?', id);
  if (!run) return { status: 'not_found', processed: 0, total: 0 };
  if (run.status !== 'running') return { status: run.status, processed: run.processed, total: run.total };
  const versions = await loadVersions(db);
  const v = versions.find((x) => x.id === run.strategy_version_id)!;
  const rows = await all<{ ts: number; open: number; high: number; low: number; close: number; volume: number | null }>(
    db, `SELECT ts, open, high, low, close, volume FROM candles WHERE instrument_id = ? AND ts >= ? AND ts > ? AND ts <= ? ORDER BY ts LIMIT ?`,
    symbol, run.from_ts, run.cursor_ts ?? 0, run.to_ts, chunk);
  const aiQuantitative = run.ai_quantitative === 1;
  const cfg = aiQuantitative ? quantitativeConfig(v.cfg) : boundedConfig(v.cfg);
  const newsTimes = aiQuantitative && rows.length
    ? await blackoutEvents(db, rows[0].ts, rows[rows.length - 1].ts + 60)
    : [];
  const { state, tagged } = processCandles(JSON.parse(run.state), rows, () => cfg, (c) => ({
    entriesAllowed: true,
    ...(aiQuantitative ? {
      aiMode: 'active',
      aiArmed: true,
      blackout: inBlackout(newsTimes, c.ts + 60),
    } : {}),
  }));
  const done = rows.length < chunk;
  const processed = run.processed + rows.length;
  const ctx = { mode: 'backtest' as const, runId: run.id, instrument: symbol, now };
  const stmts = eventStatements(db, ctx, tagged);
  if (done) {
    const tr = await all<{ entry_ts: number; exit_ts: number; pnl_net: number; pnl_gross: number; cost_spread: number; cost_slippage: number; cost_commission: number; cost_financing: number; atr_entry: number | null }>(
      db, `SELECT entry_ts, exit_ts, pnl_net, pnl_gross, cost_spread, cost_slippage, cost_commission, cost_financing, atr_entry FROM trades WHERE mode = 'backtest' AND run_id = ?`, run.id);
    const extra = tagged.flatMap((t) => (t.ev.type === 'trade_close' ? [t.ev.trade] : [])) as ClosedTrade[];
    const all2 = [
      ...tr.map((t) => ({ entryTs: t.entry_ts, exitTs: t.exit_ts, pnlNet: t.pnl_net, pnlGross: t.pnl_gross, costsTotal: t.cost_spread + t.cost_slippage + t.cost_commission + t.cost_financing, atrEntry: t.atr_entry })),
      ...extra.map((t) => ({ entryTs: t.entryTs, exitTs: t.exitTs, pnlNet: t.pnlNet, pnlGross: t.pnlGross, costsTotal: t.costSpread + t.costSlippage + t.costCommission + t.costFinancing, atrEntry: t.atrEntry })),
    ];
    const summary = { ...summarize(all2, cfg.risk.initialCapital), maxDrawdownPct: state.maxDrawdownPct, openPositionAtEnd: state.position !== null, finalBalance: state.balance };
    stmts.push(db.prepare(`UPDATE backtest_runs SET status='done', cursor_ts=?, state=?, processed=?, summary=?, finished_at=? WHERE id=?`)
      .bind(rows.length ? rows[rows.length - 1].ts : run.cursor_ts, JSON.stringify(state), processed, JSON.stringify(summary), now, run.id));
  } else {
    stmts.push(db.prepare(`UPDATE backtest_runs SET cursor_ts=?, state=?, processed=? WHERE id=?`).bind(rows[rows.length - 1].ts, JSON.stringify(state), processed, run.id));
  }
  await db.batch(stmts);
  return { status: done ? 'done' : 'running', processed, total: run.total };
}

/** Chamado a cada ciclo agendado: avança no máximo UM backtest ativo por vez. */
export async function advancePendingBacktest(env: Env, now: number): Promise<number | null> {
  const r = await first<{ id: number }>(env.DB, `SELECT id FROM backtest_runs WHERE status = 'running' ORDER BY id LIMIT 1`);
  if (!r) return null;
  try {
    await advanceBacktest(env, r.id, now);
  } catch (e) {
    await env.DB.prepare(`UPDATE backtest_runs SET status='failed', error=?, finished_at=? WHERE id=?`).bind((e as Error).message.slice(0, 300), now, r.id).run();
  }
  return r.id;
}
