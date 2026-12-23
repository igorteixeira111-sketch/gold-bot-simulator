import { defaultConfig, newState } from '@gold/engine';
import { HARD_MAX_ENTRIES_PER_DAY, HARD_RISK_PER_TRADE_PCT, type EngineConfig, type SimState } from '@gold/engine';
import type { Env } from './env';

export type DB = Env['DB'];

export async function all<T = Record<string, unknown>>(db: DB, sql: string, ...p: unknown[]): Promise<T[]> {
  return (await db.prepare(sql).bind(...p).all<T>()).results ?? [];
}
export async function first<T = Record<string, unknown>>(db: DB, sql: string, ...p: unknown[]): Promise<T | null> {
  return (await db.prepare(sql).bind(...p).first<T>()) ?? null;
}

export interface VersionRow {
  id: number;
  version: number;
  effectiveFrom: number;
  createdAt: number;
  createdBy: string;
  note: string | null;
  cfg: EngineConfig; // com versionId = id
}

/** Parâmetros guardados sem versionId (ele é o próprio id da linha). */
export const paramsJson = (cfg: EngineConfig): string => JSON.stringify({ ...cfg, versionId: undefined });

export async function loadVersions(db: DB): Promise<VersionRow[]> {
  const rows = await all<{ id: number; version: number; params: string; effective_from: number; created_at: number; created_by: string; note: string | null }>(
    db, `SELECT id, version, params, effective_from, created_at, created_by, note FROM strategy_versions WHERE strategy_id = 'gold_range' ORDER BY effective_from, version`);
  return rows.map((r) => ({
    id: r.id, version: r.version, effectiveFrom: r.effective_from, createdAt: r.created_at, createdBy: r.created_by, note: r.note,
    cfg: { ...(JSON.parse(r.params) as EngineConfig), versionId: r.id },
  }));
}

/** Versão vigente para um candle: a de maior effective_from <= ts (as versões nunca mudam retroativamente). */
export function versionFor(versions: VersionRow[], ts: number): VersionRow {
  let best = versions[0];
  for (const v of versions) if (v.effectiveFrom <= ts) best = v;
  return best;
}

/** Cria versão 1 e o estado do simulador, se ainda não existirem. Idempotente. */
export async function ensureInit(db: DB, now: number): Promise<void> {
  const exists = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM strategy_versions');
  const def = defaultConfig(1);
  if (!exists || exists.n === 0) {
    await db.prepare(`INSERT OR IGNORE INTO strategy_versions (strategy_id, version, params, effective_from, created_at, created_by, note) VALUES ('gold_range', 1, ?, 0, ?, 'system', 'Parâmetros iniciais da especificação')`)
      .bind(paramsJson(def), now).run();
  }
  const st = await first<{ id: string }>(db, `SELECT id FROM simulator_state WHERE id = 'live'`);
  if (!st) {
    await db.prepare(`INSERT OR IGNORE INTO simulator_state (id, epoch, state, enabled, paused, initial_capital, last_candle_ts, locked_until, ai_mode, ai_armed, updated_at) VALUES ('live', 1, ?, 0, 0, ?, NULL, 0, 'shadow', 0, ?)`)
      .bind(JSON.stringify(newState(def)), def.risk.initialCapital, now).run();
  }
}

export interface LiveRow {
  epoch: number;
  state: SimState;
  aiShadowState: SimState | null;
  aiArmed: boolean;
  enabled: boolean;
  paused: boolean;
  initialCapital: number;
  lastCandleTs: number | null;
  lockedUntil: number;
}

export async function loadLive(db: DB): Promise<LiveRow | null> {
  const r = await first<{ epoch: number; state: string; ai_shadow_state: string | null; ai_armed: number; enabled: number; paused: number; initial_capital: number; last_candle_ts: number | null; locked_until: number }>(
    db, `SELECT epoch, state, ai_shadow_state, ai_armed, enabled, paused, initial_capital, last_candle_ts, locked_until FROM simulator_state WHERE id = 'live'`);
  if (!r) return null;
  return {
    epoch: r.epoch, state: JSON.parse(r.state) as SimState,
    aiShadowState: r.ai_shadow_state ? JSON.parse(r.ai_shadow_state) as SimState : null,
    aiArmed: !!r.ai_armed, enabled: !!r.enabled, paused: !!r.paused,
    initialCapital: r.initial_capital, lastCandleTs: r.last_candle_ts, lockedUntil: r.locked_until,
  };
}

/** Limites operacionais fixos também se aplicam a versões antigas persistidas no D1. */
export function boundedConfig(cfg: EngineConfig, rearm = false): EngineConfig {
  return {
    ...cfg,
    strategy: { ...cfg.strategy, ...(rearm ? { rearm: true } : {}) },
    risk: {
      ...cfg.risk, riskPerTradePct: Math.min(cfg.risk.riskPerTradePct, HARD_RISK_PER_TRADE_PCT),
      maxDailyLossPct: undefined, maxEntriesPerDay: Math.min(cfg.risk.maxEntriesPerDay, HARD_MAX_ENTRIES_PER_DAY),
      minLotMaxRiskPct: cfg.risk.minLotMaxRiskPct === undefined
        ? undefined : Math.min(cfg.risk.minLotMaxRiskPct, HARD_RISK_PER_TRADE_PCT),
    },
  };
}

/** Aplicação dos limites e da regra quantitativa M1 com rearme para avaliação shadow. */
export const quantitativeConfig = (cfg: EngineConfig): EngineConfig => boundedConfig(cfg, true);

export const utcDay = (sec: number): string => new Date(sec * 1000).toISOString().slice(0, 10);

export async function creditsToday(db: DB, sourceId: string, now: number): Promise<number> {
  const r = await first<{ credits: number }>(db, 'SELECT credits FROM api_usage WHERE day = ? AND source_id = ?', utcDay(now), sourceId);
  return r?.credits ?? 0;
}

export async function addCredits(db: DB, sourceId: string, now: number, n: number): Promise<void> {
  await db.prepare('INSERT INTO api_usage (day, source_id, credits) VALUES (?,?,?) ON CONFLICT(day, source_id) DO UPDATE SET credits = credits + excluded.credits')
    .bind(utcDay(now), sourceId, n).run();
}
