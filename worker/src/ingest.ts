import { findGaps, gapIsScheduledClosure, isClosed, marketCalendar, minuteOfDay, newState, weekday } from '@gold/engine';
import type { Candle } from '@gold/engine';
import { ProviderError, type CandleProvider } from './adapters/types';
import { cfgNum, type Env } from './env';
import { logEvent } from './log';
import { blackoutEvents, getAiMode, inBlackout, recentAnalyses, tradeSignalFor, vetoFor } from './ai';
import { eventStatements, positionStatements, processCandles, shadowStatements } from './sim';
import { addCredits, all, creditsToday, ensureInit, first, loadLive, loadVersions, quantitativeConfig, versionFor, type DB } from './store';

export interface CycleResult {
  status: 'ok' | 'skipped' | 'error';
  reason?: string;
  fetched: number;
  newCandles: number;
  processed: number;
  mode: 'normal' | 'recovery';
}

const empty = (status: CycleResult['status'], reason: string): CycleResult => ({ status, reason, fetched: 0, newCandles: 0, processed: 0, mode: 'normal' });

/**
 * Cadência: a cada minuto entre 08:55 e 17:00 UTC (rompimento e entradas); a cada 2 min no resto da janela.
 * Orçamento: ~485 + ~178 = ~663 créditos/dia (< 700 do orçamento e < 800 do plano gratuito).
 */
export function pollThisMinute(now: number): boolean {
  if (!shouldPoll(now)) return false;
  const m = minuteOfDay(now);
  if (m >= 8 * 60 + 55 && m < 17 * 60) return true;
  return m % 2 === 0;
}

/** Janela em que vale gastar créditos: seg–sex, 07:50–21:50 UTC (cobre faixa, entradas e encerramento 21:30). */
export function shouldPoll(now: number): boolean {
  const wd = weekday(now);
  const m = minuteOfDay(now);
  return wd >= 1 && wd <= 5 && m >= 7 * 60 + 50 && m <= 21 * 60 + 50;
}

export const insertCandle = (db: DB, instrument: string, c: Candle, sourceId: string, fetchedAt: number, runId: number | null) =>
  db.prepare(`INSERT OR IGNORE INTO candles (instrument_id, ts, open, high, low, close, volume, source_id, fetched_at, run_id) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .bind(instrument, c.ts, c.open, c.high, c.low, c.close, c.volume, sourceId, fetchedAt, runId);

/** Grava candles novos e os buracos detectados (inclusive em relação ao último candle já guardado). */
export async function storeCandles(db: DB, instrument: string, sourceId: string, candles: Candle[], now: number, runId: number | null): Promise<{ added: number; gaps: number }> {
  if (!candles.length) return { added: 0, gaps: 0 };
  const prev = await first<{ ts: number }>(db, 'SELECT MAX(ts) AS ts FROM candles WHERE instrument_id = ? AND ts < ?', instrument, candles[0].ts);
  const series = prev?.ts ? [{ ts: prev.ts } as Candle, ...candles] : candles;
  const gaps = findGaps(series);
  const stmts = candles.map((c) => insertCandle(db, instrument, c, sourceId, now, runId));
  for (const g of gaps) {
    const kind = gapIsScheduledClosure(g.fromTs, g.toTs) ? 'scheduled_closure' : 'unexpected';
    stmts.push(db.prepare(`INSERT OR IGNORE INTO data_gaps (instrument_id, from_ts, to_ts, missing_candles, kind, detected_at) VALUES (?,?,?,?,?,?)`).bind(instrument, g.fromTs, g.toTs, g.missing, kind, now));
  }
  const res = await db.batch(stmts);
  const added = res.slice(0, candles.length).reduce((a, r) => a + (r.meta?.changes ?? 0), 0);
  return { added, gaps: gaps.length };
}

async function markSource(db: DB, id: string, now: number, ok: boolean, err?: string, status?: 'degraded' | 'unavailable') {
  if (ok) await db.prepare(`UPDATE data_sources SET status='ok', last_ok_at=?, updated_at=? WHERE id=?`).bind(now, now, id).run();
  else await db.prepare(`UPDATE data_sources SET status=?, last_error=?, last_error_at=?, updated_at=? WHERE id=?`).bind(status ?? 'unavailable', (err ?? '').slice(0, 300), now, now, id).run();
}

/**
 * Um ciclo de execução agendada: consulta a fonte, guarda candles reais, detecta buracos,
 * processa cronologicamente os candles ainda não processados e persiste TUDO de forma atômica.
 */
export async function runCycle(env: Env, provider: CandleProvider, now: number): Promise<CycleResult> {
  const db = env.DB;
  const sourceId = env.SOURCE_ID ?? 'twelvedata';
  const symbol = env.SYMBOL ?? 'XAU/USD';
  const maxPerCycle = cfgNum(env.MAX_CANDLES_PER_CYCLE, 120);
  const maxLatency = cfgNum(env.MAX_LATENCY_SEC, 240);
  await ensureInit(db, now);
  const live = await loadLive(db);
  if (!live) return empty('skipped', 'sem_estado');
  if (!live.enabled) return empty('skipped', 'simulacao_desligada');

  // trava: impede dois ciclos simultâneos
  const lock = await db.prepare(`UPDATE simulator_state SET locked_until = ? WHERE id = 'live' AND locked_until <= ?`).bind(now + 90, now).run();
  if (!lock.meta.changes) return empty('skipped', 'trava_ativa');

  const run = await db.prepare(`INSERT INTO scheduled_runs (kind, started_at) VALUES ('cycle', ?)`).bind(now).run();
  const runId = Number(run.meta.last_row_id);
  const result: CycleResult = { status: 'ok', fetched: 0, newCandles: 0, processed: 0, mode: 'normal' };
  let detail = '';
  try {
    // 1) busca candles reais (respeitando o orçamento diário de créditos)
    const budget = cfgNum(env.DAILY_CREDIT_BUDGET, 700);
    if ((await creditsToday(db, sourceId, now)) >= budget) {
      result.status = 'skipped'; result.reason = 'orcamento_de_creditos'; detail = 'limite diário de créditos atingido';
      await logEvent(env, 'warn', 'credit_budget', 'Orçamento diário de créditos esgotado: ciclo sem consulta', undefined, now);
    } else {
      const lastTs = live.lastCandleTs;
      const missingEst = lastTs === null ? 300 : Math.floor((now - lastTs) / 60) + 3;
      const outputsize = Math.max(5, Math.min(missingEst, 1000));
      await addCredits(db, sourceId, now, 1);
      try {
        const fr = await provider.fetchM1({ symbol, outputsize });
        const closed = fr.candles.filter((c) => isClosed(c, now));
        result.fetched = closed.length;
        const st = await storeCandles(db, symbol, sourceId, closed, now, runId);
        result.newCandles = st.added;
        if (fr.meta.warnings.length) await logEvent(env, 'warn', 'provider_warning', fr.meta.warnings.join('; '), { count: fr.meta.rawCount }, now);
        await markSource(db, sourceId, now, true);
      } catch (e) {
        const pe = e as ProviderError;
        const kind = pe instanceof ProviderError ? pe.kind : 'unavailable';
        await markSource(db, sourceId, now, false, `${kind}: ${pe.message}`, kind === 'rate_limit' ? 'degraded' : 'unavailable');
        await logEvent(env, 'error', 'provider_error', `${kind}: ${pe.message}`, undefined, now);
        detail = `fonte: ${kind}`;
        // segue: ainda processamos candles já guardados (gerenciar posição aberta), sem inventar nada
      }
    }

    // 2) processa candles ainda não processados, em ordem, com limite por ciclo (CPU do plano gratuito)
    const versions = await loadVersions(db);
    const pending = await all<{ ts: number; open: number; high: number; low: number; close: number; volume: number | null; fetched_at: number }>(
      db, `SELECT ts, open, high, low, close, volume, fetched_at FROM candles WHERE instrument_id = ? AND ts > ? ORDER BY ts LIMIT ?`,
      symbol, live.lastCandleTs ?? 0, maxPerCycle);
    if (pending.length) {
      const fetchedAt = new Map(pending.map((r) => [r.ts, r.fetched_at]));
      const bootstrap = live.lastCandleTs === null;
      let stale = 0;
      const firstTs = pending[0].ts, lastPendingTs = pending[pending.length - 1].ts;
      const aiMode = await getAiMode(db);
      const newsTimes = await blackoutEvents(db, firstTs, lastPendingTs + 60);
      const analyses = aiMode === 'off' ? [] : await recentAnalyses(db, symbol, firstTs, lastPendingTs + 60);
      const { state, tagged } = processCandles(
        live.state,
        pending.map((r) => ({ ts: r.ts, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume })),
        (ts) => quantitativeConfig(versionFor(versions, ts).cfg),
        (c) => {
          const late = (fetchedAt.get(c.ts) ?? now) - (c.ts + 60) > maxLatency;
          if (late) stale++;
          const canEnter = live.aiArmed && aiMode === 'active' && !live.paused && !late && !bootstrap;
          return {
            entriesAllowed: canEnter,
            suppressReason: live.paused ? 'paused' : aiMode !== 'active' ? 'ai_mode_not_active' : !live.aiArmed ? 'ai_unarmed' : late ? bootstrap ? 'warmup' : 'stale' : undefined,
            blackout: inBlackout(newsTimes, c.ts + 60), aiMode, aiArmed: live.aiArmed,
            aiVeto: vetoFor(analyses, c.ts + 60, aiMode),
            aiTrade: tradeSignalFor(analyses, c.ts + 60, aiMode),
          };
        },
      );
      const shadowStart = live.aiShadowState ?? newState(quantitativeConfig(versionFor(versions, pending[0].ts).cfg));
      const { state: aiShadowState, tagged: shadowTagged } = processCandles(
        shadowStart,
        pending.map((r) => ({ ts: r.ts, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume })),
        (ts) => quantitativeConfig(versionFor(versions, ts).cfg),
        (c) => {
          const late = (fetchedAt.get(c.ts) ?? now) - (c.ts + 60) > maxLatency;
          return {
            entriesAllowed: !late && !bootstrap, suppressReason: bootstrap ? 'warmup' : 'stale',
            blackout: inBlackout(newsTimes, c.ts + 60), aiMode: 'active', aiArmed: true, numericAnalysis: true,
          };
        },
      );
      if (stale > 0 && !bootstrap) result.mode = 'recovery';
      const lastTs = pending[pending.length - 1].ts;
      const ctx = { mode: 'live' as const, runId: live.epoch, instrument: symbol, now };
      const stmts = [
        ...eventStatements(db, ctx, tagged),
        ...shadowStatements(db, ctx, shadowTagged),
        ...positionStatements(db, ctx, state),
        db.prepare(`UPDATE simulator_state SET state = ?, ai_shadow_state = ?, last_candle_ts = ?, updated_at = ? WHERE id = 'live'`)
          .bind(JSON.stringify(state), JSON.stringify(aiShadowState), lastTs, now),
      ];
      await db.batch(stmts); // atômico: eventos + posição + estado avançam juntos
      result.processed = pending.length;
      if (result.mode === 'recovery') await logEvent(env, 'warn', 'recovery_mode', `${stale} candle(s) atrasado(s): sem novas entradas retroativas`, undefined, now);
    }
  } catch (e) {
    result.status = 'error';
    result.reason = (e as Error).message;
    detail = (e as Error).message;
    await logEvent(env, 'error', 'cycle_error', (e as Error).message, undefined, now);
  } finally {
    await db.prepare(`UPDATE simulator_state SET locked_until = 0 WHERE id = 'live'`).run();
    await db.prepare(`UPDATE scheduled_runs SET finished_at = ?, status = ?, mode = ?, candles_fetched = ?, candles_new = ?, candles_processed = ?, detail = ? WHERE id = ?`)
      .bind(now, result.status, result.mode, result.fetched, result.newCandles, result.processed, detail || null, runId).run();
  }
  return result;
}

export interface ValidationCheck { name: string; ok: boolean; required: boolean; detail: string }

/** Teste explícito da fonte (admin): 1 crédito. Só com `passed` a simulação pode ser ligada. */
export async function validateSource(env: Env, provider: CandleProvider, now: number): Promise<{ passed: boolean; checks: ValidationCheck[] }> {
  const db = env.DB;
  const sourceId = env.SOURCE_ID ?? 'twelvedata';
  const symbol = env.SYMBOL ?? 'XAU/USD';
  const maxLatency = cfgNum(env.MAX_LATENCY_SEC, 240);
  const checks: ValidationCheck[] = [];
  const add = (name: string, ok: boolean, required: boolean, detail: string) => checks.push({ name, ok, required, detail });
  await addCredits(db, sourceId, now, 1);
  try {
    const fr = await provider.fetchM1({ symbol, outputsize: 120 });
    add('símbolo disponível no plano', true, true, `${symbol} respondeu com ${fr.meta.rawCount} linhas`);
    add('candles retornados', fr.candles.length > 0, true, `${fr.candles.length} candles válidos`);
    add('candles íntegros (OHLC e timestamps)', fr.meta.dropped === 0, true, fr.meta.dropped ? `${fr.meta.dropped} descartados` : 'todos válidos');
    add('sem timestamps duplicados', !fr.meta.warnings.some((w) => w.includes('duplicado')), true, fr.meta.warnings.join('; ') || 'ok');
    const closed = fr.candles.filter((c) => isClosed(c, now));
    const last = closed[closed.length - 1];
    if (marketCalendar(now) === 'open' && last) {
      const age = now - (last.ts + 60);
      add('dados atualizados (mercado aberto)', age <= maxLatency + 120, true, `último candle fechado há ${age}s`);
    } else {
      add('dados atualizados', true, true, 'não avaliado: mercado fechado pelo calendário aproximado (valide de novo com o mercado aberto)');
    }
    const gaps = findGaps(closed).filter((g) => !gapIsScheduledClosure(g.fromTs, g.toTs));
    add('sem buracos inesperados na janela', gaps.length === 0, false, gaps.length ? `${gaps.length} buraco(s)` : 'nenhum');
    add('volume informado', closed.some((c) => c.volume !== null), false, 'ouro spot normalmente não tem volume: ficará nulo');
    add('Bid/Ask disponível', false, false, 'a série é de preço único: spread é ESTIMADO (configurável)');
    const passed = checks.filter((c) => c.required).every((c) => c.ok);
    await db.prepare(`UPDATE data_sources SET status = ?, last_ok_at = ?, validated_at = ?, validation_report = ?, updated_at = ? WHERE id = ?`)
      .bind(passed ? 'ok' : 'degraded', now, passed ? now : null, JSON.stringify(checks), now, sourceId).run();
    await logEvent(env, passed ? 'info' : 'warn', 'source_validation', passed ? 'Fonte validada' : 'Fonte reprovada na validação', checks, now);
    return { passed, checks };
  } catch (e) {
    const pe = e as ProviderError;
    add('símbolo disponível no plano', false, true, `${pe.kind ?? 'erro'}: ${pe.message}`);
    await db.prepare(`UPDATE data_sources SET status = 'unavailable', validated_at = NULL, validation_report = ?, last_error = ?, last_error_at = ?, updated_at = ? WHERE id = ?`)
      .bind(JSON.stringify(checks), `${pe.kind ?? 'erro'}: ${pe.message}`.slice(0, 300), now, now, sourceId).run();
    await logEvent(env, 'error', 'source_validation', `Falha: ${pe.message}`, undefined, now);
    return { passed: false, checks };
  }
}

/** Busca histórico real num intervalo (admin). 1 crédito por chamada, até 5000 candles. */
export async function backfill(env: Env, provider: CandleProvider, fromSec: number, toSec: number, now: number): Promise<{ fetched: number; added: number; gaps: number }> {
  const db = env.DB;
  const sourceId = env.SOURCE_ID ?? 'twelvedata';
  const symbol = env.SYMBOL ?? 'XAU/USD';
  if ((await creditsToday(db, sourceId, now)) >= cfgNum(env.DAILY_CREDIT_BUDGET, 700)) throw new ProviderError('rate_limit', 'orçamento diário de créditos esgotado');
  await addCredits(db, sourceId, now, 1);
  const run = await db.prepare(`INSERT INTO scheduled_runs (kind, mode, started_at) VALUES ('backfill', 'recovery', ?)`).bind(now).run();
  const runId = Number(run.meta.last_row_id);
  try {
    const fr = await provider.fetchM1({ symbol, startSec: fromSec, endSec: toSec });
    if (fr.candles.length >= 5000) throw new ProviderError('unavailable', 'resposta no limite de 5000 candles: o início do intervalo pode ter sido cortado; use intervalos de até 3 dias');
    const closed = fr.candles.filter((c) => isClosed(c, now));
    const st = await storeCandles(db, symbol, sourceId, closed, now, runId);
    await db.prepare(`UPDATE scheduled_runs SET finished_at=?, status='ok', candles_fetched=?, candles_new=?, detail=? WHERE id=?`)
      .bind(now, closed.length, st.added, fr.meta.warnings.join('; ') || null, runId).run();
    return { fetched: closed.length, added: st.added, gaps: st.gaps };
  } catch (e) {
    await db.prepare(`UPDATE scheduled_runs SET finished_at=?, status='error', detail=? WHERE id=?`).bind(now, (e as Error).message.slice(0, 300), runId).run();
    throw e;
  }
}
