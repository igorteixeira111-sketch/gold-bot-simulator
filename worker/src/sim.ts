import { step } from '@gold/engine';
import type { Candle, EngineConfig, EngineEvent, SimState, StepOptions } from '@gold/engine';
import type { DB } from './store';

export interface Tagged { ev: EngineEvent; versionId: number }

/** Processa candles em ordem. cfgFor/optsFor deixam o chamador trocar de versão e bloquear entradas por candle. */
export function processCandles(
  state: SimState, candles: Candle[], cfgFor: (ts: number) => EngineConfig, optsFor: (c: Candle) => StepOptions,
): { state: SimState; tagged: Tagged[] } {
  let s = state;
  const tagged: Tagged[] = [];
  for (const c of candles) {
    const cfg = cfgFor(c.ts);
    const out = step(cfg, s, c, optsFor(c));
    s = out.state;
    for (const ev of out.events) tagged.push({ ev, versionId: cfg.versionId });
  }
  return { state: s, tagged };
}

export interface PersistCtx {
  mode: 'live' | 'backtest';
  runId: number; // live: epoch; backtest: id da execução
  instrument: string;
  now: number;
}

/** Converte eventos do motor em comandos SQL idempotentes (INSERT OR IGNORE / upsert). */
export function eventStatements(db: DB, ctx: PersistCtx, tagged: Tagged[]): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  const { mode, runId, instrument, now } = ctx;
  for (const { ev, versionId } of tagged) {
    switch (ev.type) {
      case 'signal':
        out.push(db.prepare(`INSERT OR IGNORE INTO signals (mode, run_id, strategy_version_id, instrument_id, candle_ts, side, status, reason, price, details, created_at, shadow) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
          .bind(mode, runId, versionId, instrument, ev.ts, ev.side, ev.status, ev.reason, ev.price,
            JSON.stringify({ stopDist: ev.stopDist, targetDist: ev.targetDist, ema: ev.ema, atr: ev.atr, rangeHi: ev.rangeHi, rangeLo: ev.rangeLo, costR: ev.costR,
              ...(ev.numeric ? { signalSource: 'quantitative_m1', ...ev.numeric } : {}),
              ...(ev.ai ? { aiPattern: ev.ai.pattern, aiReason: ev.ai.reason, aiConfidence: ev.ai.confidence } : {}),
              evaluation: ev.evaluation }), now, ev.shadow ?? null));
        break;
      case 'order':
        out.push(db.prepare(`INSERT INTO virtual_orders (mode, run_id, strategy_version_id, instrument_id, signal_ts, kind, side, status, reason, filled_ts, fill_price, lots, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(mode, run_id, strategy_version_id, instrument_id, signal_ts, kind) DO UPDATE SET status = excluded.status, reason = excluded.reason,
            filled_ts = COALESCE(excluded.filled_ts, filled_ts), fill_price = COALESCE(excluded.fill_price, fill_price), lots = COALESCE(excluded.lots, lots)`)
          .bind(mode, runId, versionId, instrument, ev.signalTs, ev.kind, ev.side, ev.status, ev.reason,
            ev.status === 'filled' ? ev.ts : null, ev.price ?? null, ev.lots ?? null, now));
        break;
      case 'trade_close': {
        const t = ev.trade;
        out.push(db.prepare(`INSERT OR IGNORE INTO trades (id, mode, run_id, strategy_version_id, instrument_id, side, lots, entry_ts, exit_ts, entry_price, exit_price, stop, target,
          cost_spread, cost_slippage, cost_commission, cost_financing, costs_kind, pnl_gross, pnl_net, pnl_pct, risk_usd, entry_reason, exit_reason, atr_entry, range_hi, range_lo, ambiguous)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'estimated',?,?,?,?,?,?,?,?,?,?)`)
          .bind(t.id, mode, runId, t.versionId, instrument, t.side, t.lots, t.entryTs, t.exitTs, t.entryPrice, t.exitPrice, t.stop, t.target,
            t.costSpread, t.costSlippage, t.costCommission, t.costFinancing, t.pnlGross, t.pnlNet, t.pnlPct, t.riskUsd,
            t.entryReason, t.exitReason, t.atrEntry, t.rangeHi, t.rangeLo, t.ambiguous ? 1 : 0));
        break;
      }
      case 'equity':
        out.push(db.prepare(`INSERT OR IGNORE INTO equity_snapshots (mode, run_id, ts, balance, equity, drawdown_pct, exposure_pct) VALUES (?,?,?,?,?,?,?)`)
          .bind(mode, runId, ev.ts, ev.balance, ev.equity, ev.drawdownPct, ev.exposurePct));
        break;
      case 'risk':
        out.push(db.prepare(`INSERT OR IGNORE INTO risk_events (mode, run_id, ts, kind, detail) VALUES (?,?,?,?,?)`).bind(mode, runId, ev.ts, ev.kind, JSON.stringify(ev.detail)));
        break;
      case 'anomaly':
        out.push(db.prepare(`INSERT OR IGNORE INTO risk_events (mode, run_id, ts, kind, detail) VALUES (?,?,?,?,?)`).bind(mode, runId, ev.ts, `anomaly:${ev.kind}`, JSON.stringify(ev.detail)));
        break;
      case 'trade_open':
        break; // posição aberta é sincronizada a partir do estado final (positionStatements)
      case 'quant_signal':
        break; // decisões M1 são gravadas separadamente pelo portfólio shadow
    }
  }
  return out;
}

/** Persiste sinais de todos os candles elegíveis e operações hipotéticas sem tocar em trades/positions live. */
export function shadowStatements(db: DB, ctx: PersistCtx, tagged: Tagged[]): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  for (const { ev } of tagged) {
    if (ev.type === 'quant_signal') {
      out.push(db.prepare(`INSERT OR IGNORE INTO ai_shadow_signals
        (run_id, instrument_id, candle_ts, signal_code, pattern, score, body_ratio, close_location, impulse_atr, reason, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(ctx.runId, ctx.instrument, ev.ts, ev.signalCode, ev.pattern, ev.score, ev.bodyRatio, ev.closeLocation, ev.impulseAtr, ev.reason, ctx.now));
    } else if (ev.type === 'trade_close') {
      const t = ev.trade;
      out.push(db.prepare(`INSERT OR IGNORE INTO ai_shadow_trades
        (run_id,id,strategy_version_id,instrument_id,side,lots,entry_ts,exit_ts,entry_price,exit_price,stop,target,
         cost_spread,cost_slippage,cost_commission,cost_financing,pnl_gross,pnl_net,risk_usd,entry_reason,exit_reason,ambiguous)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(ctx.runId, t.id, t.versionId, ctx.instrument, t.side, t.lots, t.entryTs, t.exitTs, t.entryPrice, t.exitPrice,
          t.stop, t.target, t.costSpread, t.costSlippage, t.costCommission, t.costFinancing, t.pnlGross, t.pnlNet,
          t.riskUsd, t.entryReason, t.exitReason, t.ambiguous ? 1 : 0));
    } else if (ev.type === 'equity') {
      out.push(db.prepare(`INSERT OR IGNORE INTO ai_shadow_equity (run_id,ts,balance,equity,drawdown_pct) VALUES (?,?,?,?,?)`)
        .bind(ctx.runId, ev.ts, ev.balance, ev.equity, ev.drawdownPct));
    }
  }
  return out;
}

/** Mantém a tabela positions igual ao estado do motor (0 ou 1 linha por execução ao vivo). */
export function positionStatements(db: DB, ctx: PersistCtx, state: SimState): D1PreparedStatement[] {
  const out = [db.prepare('DELETE FROM positions WHERE run_id = ?').bind(ctx.runId)];
  const p = state.position;
  if (p && ctx.mode === 'live') {
    out.push(db.prepare(`INSERT INTO positions (trade_id, run_id, strategy_version_id, instrument_id, side, lots, entry_ts, entry_price, stop, target, opened_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(p.tradeId, ctx.runId, p.versionId, ctx.instrument, p.side, p.lots, p.entryTs, p.entryFill, p.stop, p.target, ctx.now));
  }
  return out;
}
