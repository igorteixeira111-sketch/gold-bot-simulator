import {
  FeatureEngine,
  PRESETS,
  decide,
  type ReversalCandle,
  type CompactModel,
  type ReversalPreset,
} from '@gold/engine';
import dir15Json from '../../models/dir15.json';
import dir60Json from '../../models/dir60.json';
import vol60Json from '../../models/vol60.json';
import type { CandleProvider } from './adapters/types';
import type { Env } from './env';
import { all, first, loadLive } from './store';
import { logEvent } from './log';

const MODELS = {
  dir15: dir15Json as unknown as CompactModel,
  dir60: dir60Json as unknown as CompactModel,
  vol60: vol60Json as unknown as CompactModel,
};

export const MODEL_HASHES: Record<string, string> = {
  'dir15.json': 'f3705f6e76e1584cb45f2e54efc0d785e17a478c35add46e3550c5bcb52a7a91',
  'dir60.json': 'eeea6df360cb61a028cc11fd6cde807e26e437e38cfca4150be421159c1a4890',
  'vol60.json': 'edc845c2e417e3fb2b31d58e82081afc6f44841004579f4a8f39265ae29b3511',
};

async function sha256Json(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export async function reversalHealth(env: Env, now: number): Promise<{ ok: boolean; reason?: string; details: Record<string, unknown> }> {
  const state = await first<{ engine_json: string; last_ts: number; updated_at: number }>(
    env.DB, 'SELECT engine_json, last_ts, updated_at FROM reversal_state WHERE id = 1');
  const hashes = await Promise.all([
    sha256Json(dir15Json), sha256Json(dir60Json), sha256Json(vol60Json),
  ]);
  const hashesOk = hashes[0] === MODEL_HASHES['dir15.json']
    && hashes[1] === MODEL_HASHES['dir60.json']
    && hashes[2] === MODEL_HASHES['vol60.json'];
  const age = state ? now - (state.last_ts + 60) : Infinity;
  const marketOpen = true;
  const recent = state ? await all<{ volume: number | null }>(
    env.DB, `SELECT volume FROM candles WHERE instrument_id = ? AND ts <= ? ORDER BY ts DESC LIMIT 1000`,
    env.SYMBOL ?? 'XAU/USD', state.last_ts) : [];
  const realVolume = recent.length ? recent.filter((r) => r.volume !== null && r.volume > 0).length / recent.length : 0;
  const ok = hashesOk && !!state && age <= 180 && (state.engine_json.length > 0) && realVolume >= 0.9;
  const details = { hashesOk, ageSec: age, statePresent: !!state, realVolumeRatio: realVolume, requiredHistory: 30000 };
  if (!hashesOk) return { ok: false, reason: 'modelos_invalidos', details };
  if (!state) return { ok: false, reason: 'historico_insuficiente', details };
  if (age > 180 && marketOpen) return { ok: false, reason: 'dados_atrasados', details };
  if (recent.length < 1000 || realVolume < 0.9) return { ok: false, reason: 'volume_real_insuficiente', details };
  return { ok: true, details };
}

async function setControl(env: Env, mode: 'off' | 'active', reason: string | null, now: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`UPDATE reversal_control SET mode=?, disabled_reason=?, updated_at=? WHERE id=1`).bind(mode, reason, now),
    env.DB.prepare(`INSERT INTO reversal_audit(mode, reason, updated_at) VALUES(?,?,?)`).bind(mode, reason, now),
  ]);
}

export async function evaluateKillSwitch(env: Env, now: number): Promise<{ off: boolean; reason?: string }> {
 const preset = env.REVERSAL_PRESET === 'reversal_v1' ? PRESETS.reversal_v1 : PRESETS.reversal_v2;
 const dayStart = now - (now % 86400);
 const recentSignals = await all<{ signal: string }>(
   env.DB, `SELECT signal FROM reversal_signals WHERE ts>=? AND signal!='NONE'`, dayStart);
 const recent24h = await all<{ signal: string }>(
   env.DB, `SELECT signal FROM reversal_signals WHERE ts>=? AND ts<=? AND signal!='NONE'`, now - 86400, now);
 if (recent24h.length > 40) {
   await setControl(env, 'off', 'anomalia_taxa_sinais', now);
   return { off: true, reason: 'anomalia_taxa_sinais' };
 }
 const totalToday = await first<{ n: number }>(
   env.DB, `SELECT COUNT(*) AS n FROM reversal_signals WHERE ts>=?`, dayStart);
 if (totalToday?.n && recentSignals.length / totalToday.n > 0.01) {
   await setControl(env, 'off', 'anomalia_taxa_sinais', now);
   return { off: true, reason: 'anomalia_taxa_sinais' };
 }
 const closed = await all<{ pnl_net: number }>(
   env.DB, `SELECT pnl_net FROM trades WHERE mode='live' AND strategy=? AND exit_ts>0 ORDER BY exit_ts DESC LIMIT 200`, preset.strategy);
 if (closed.length >= 200) {
   const wins = closed.filter((t) => t.pnl_net > 0).reduce((s, t) => s + t.pnl_net, 0);
   const losses = -closed.filter((t) => t.pnl_net < 0).reduce((s, t) => s + t.pnl_net, 0);
   if (losses > 0 && wins / losses < 1) {
     await setControl(env, 'off', 'profit_factor_baixo', now);
     return { off: true, reason: 'profit_factor_baixo' };
   }
 }
 const live = await loadLive(env.DB);
 if (live) {
   let equity = live.initialCapital;
   let peak = equity;
   let maxDrawdown = 0;
   for (const trade of [...closed].reverse()) {
     equity += trade.pnl_net;
     peak = Math.max(peak, equity);
     maxDrawdown = Math.max(maxDrawdown, peak ? (peak - equity) / peak : 0);
   }
   if (maxDrawdown > 0.10) {
     await setControl(env, 'off', 'drawdown', now);
     return { off: true, reason: 'drawdown' };
   }
 }
 const health = await reversalHealth(env, now);
 if (!health.ok) {
   await setControl(env, 'off', 'fonte_de_dados', now);
   return { off: true, reason: 'fonte_de_dados' };
 }
 return { off: false };
}

export async function reversalBootstrap(env: Env, provider: CandleProvider, now: number): Promise<{ candles: number; state: boolean }> {
  const symbol = env.SYMBOL ?? 'XAU/USD';
  const engine = new FeatureEngine();
  const requestedTo = now;
  const from = now - 30 * 86400;
  const fr = await provider.fetchM1({ symbol, startSec: from, endSec: requestedTo });
  const byTs = new Map<number, ReversalCandle>();
  for (const c of fr.candles) {
    if (c.volume === null) continue;
    byTs.set(c.ts, { ts: c.ts, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume });
  }
  const candles = [...byTs.values()].sort((a, b) => a.ts - b.ts).filter((c, i, arr) => i === 0 || c.ts > arr[i - 1].ts);
  let lastTs = 0;
  for (const c of candles) {
    if (lastTs && c.ts - lastTs > 4 * 3600) engine.push({ ...c, volume: c.volume ?? 0 }, false);
    else engine.push(c, false);
    lastTs = c.ts;
  }
  if (candles.length) {
    await env.DB.prepare(`INSERT INTO reversal_state(id, engine_json, last_ts, updated_at) VALUES(1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET engine_json=excluded.engine_json,last_ts=excluded.last_ts,updated_at=excluded.updated_at`)
      .bind(engine.toJSON(), candles[candles.length - 1].ts, now).run();
  }
  return { candles: candles.length, state: candles.length > 0 };
}

export async function processReversal(env: Env, pending: ReversalCandle[], now: number): Promise<void> {
  if (!pending.length) return;
  let state = await first<{ engine_json: string; last_ts: number }>(env.DB, 'SELECT engine_json,last_ts FROM reversal_state WHERE id=1');
  if (!state) return;
  const engine = FeatureEngine.fromJSON(state.engine_json);
  const presetName = env.REVERSAL_PRESET === 'reversal_v1' ? 'reversal_v1' : 'reversal_v2';
  const preset: ReversalPreset = PRESETS[presetName];
  const control = await first<{ mode: string; disabled_reason: string | null }>(env.DB, 'SELECT mode,disabled_reason FROM reversal_control WHERE id=1');
  const health = await reversalHealth(env, now);
  if (!health.ok) {
    if (control?.mode !== 'off') await setControl(env, 'off', health.reason ?? 'fonte_de_dados', now);
  } else if (env.REVERSAL_ENABLED === 'true' && env.REVERSAL_MODE === 'active' && control?.mode !== 'active') {
    await setControl(env, 'active', null, now);
  }
  const activeControl = await first<{ mode: string }>(env.DB, 'SELECT mode FROM reversal_control WHERE id=1');
  const modelVersion = env.REVERSAL_MODEL_VERSION ?? (presetName === 'reversal_v2' ? 'v2-2026-11' : 'v1-2026-11');
  const live = await loadLive(env.DB);

  const open = await all<{
    id: number; strategy: string; side: string; lots: number; entry_ts: number;
    entry_price: number; p_dir: number; p_vol: number; model_version: string; risk_usd: number;
  }>(env.DB, `SELECT * FROM reversal_positions WHERE status='open'`);
  for (const position of open) {
    if (position.strategy !== preset.strategy) continue;
    const dueTs = position.entry_ts + preset.holdMin * 60;
    if (now < dueTs) continue;
    const limitTs = position.entry_ts + Math.floor(preset.holdMin * 60 * 1.6);
    const exit = pending.find((c) => c.ts >= dueTs && c.ts <= limitTs)
      ?? pending.find((c) => c.ts >= dueTs)
      ?? pending[pending.length - 1];
    if (!exit) continue;
    const timeout = exit.ts > limitTs;
    const gross = position.side === 'BUY'
      ? (exit.close - position.entry_price) * position.lots
      : (position.entry_price - exit.close) * position.lots;
    const cost = 0.25 * position.lots;
    const net = gross - cost;
    const id = `RV-${position.id}-${position.entry_ts}`;
    await env.DB.batch([
      env.DB.prepare(`INSERT OR IGNORE INTO trades
        (id,mode,run_id,strategy_version_id,instrument_id,side,lots,entry_ts,exit_ts,entry_price,exit_price,stop,target,
         cost_spread,cost_slippage,cost_commission,cost_financing,costs_kind,pnl_gross,pnl_net,pnl_pct,risk_usd,
         entry_reason,exit_reason,ambiguous,strategy,p_dir,p_vol,model_version)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(id, 'live', live?.epoch ?? 1, 1, env.SYMBOL ?? 'XAU/USD',
          position.side === 'BUY' ? 'long' : 'short', position.lots, position.entry_ts, exit.ts,
          position.entry_price, exit.close, 0, 0, cost / 2, 0, cost / 2, 0, 'estimated',
          gross, net, position.risk_usd ? net / position.risk_usd : 0, position.risk_usd,
          'reversal_signal', timeout ? 'timeout_dados' : 'hold', 0,
          position.strategy, position.p_dir, position.p_vol, position.model_version),
      env.DB.prepare(`UPDATE reversal_positions SET status='closed' WHERE id=?`).bind(position.id),
    ]);
  }

  for (const candle of pending) {
    if (candle.ts <= state.last_ts) continue;
    const features = engine.push(candle, true);
    const openPositions = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM reversal_positions WHERE strategy=? AND status='open'`, preset.strategy);
    const d = decide(preset, MODELS, features, openPositions?.n ?? 0);
    if (d.signal !== 'NONE' || Math.floor(candle.ts / 900) % 1 === 0) {
      let acted = 0;
      let reason = d.reason;
      if (activeControl?.mode === 'active' && d.signal !== 'NONE') {
        const capital = live?.initialCapital ?? 10000;
        const exposurePct = live ? 0.005 : 0.005;
        const riskUsd = capital * exposurePct;
        const lots = Math.max(0.01, Math.min(1, riskUsd / Math.max(candle.close, 1)));
        if (lots >= 0.01) {
          await env.DB.prepare(`INSERT INTO reversal_positions(strategy,side,lots,entry_ts,entry_price,p_dir,p_vol,model_version,risk_usd,status)
            VALUES(?,?,?,?,?,?,?,?,?,'open')`).bind(preset.strategy, d.signal === 'BUY' ? 'BUY' : 'SELL', lots, candle.ts, candle.close, d.pDir, d.pVol, modelVersion, riskUsd).run();
          acted = 1;
        } else reason = 'skipped_by_risk';
      }
      await env.DB.prepare(`INSERT INTO reversal_signals(ts,price,p_dir,p_vol,signal,reason,acted,model_version)
        VALUES(?,?,?,?,?,?,?,?)`).bind(candle.ts, candle.close, d.pDir, d.pVol, d.signal, reason, acted, modelVersion).run();
    }
    state = { engine_json: engine.toJSON(), last_ts: candle.ts };
    await env.DB.prepare(`INSERT INTO reversal_state(id,engine_json,last_ts,updated_at) VALUES(1,?,?,?)
      ON CONFLICT(id) DO UPDATE SET engine_json=excluded.engine_json,last_ts=excluded.last_ts,updated_at=excluded.updated_at`)
      .bind(state.engine_json, candle.ts, now).run();
  }
}
