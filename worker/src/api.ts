import {
  byHour, byVolatility, byWeekday, deflatedSharpe, drawdownCurve, groupByPeriod, hm, liveGates, marketCalendar, meanStats, minMeanRForT, newState, summarize, validateConfig, dayKey, dayStart,
} from '@gold/engine';
import type { EngineConfig } from '@gold/engine';
import type { CandleProvider } from './adapters/types';
import { ProviderError } from './adapters/types';
import { authenticate, clientIp, newToken, publicRateLimit, safeEqual, sha256Hex } from './auth';
import { advanceBacktest, createBacktest } from './backtest';
import { toCsv, type CsvLocale } from './csv';
import { cfgNum, type Env } from './env';
import { NEWS_MODES, newsBookSummary } from './newsbook';
import { AI_MODES, buildContext, eventStudy, evaluation, getAiMode, latestAnalysis, upsertEvents, validateAnalysis, validateEvents } from './ai';
import { backfill, validateSource } from './ingest';
import { logEvent } from './log';
import { all, creditsToday, ensureInit, first, loadLive, loadVersions, paramsJson, quantitativeConfig, versionFor, type DB } from './store';
import { reversalBootstrap, reversalHealth } from './reversal';

export interface Deps { provider: () => CandleProvider; now: () => number }

const SEC_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" };

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...SEC_HEADERS, ...extra } });
}
const err = (status: number, message: string, extra?: Record<string, unknown>) => json({ error: message, ...extra }, status);

function cors(req: Request, env: Env, res: Response): Response {
  const origin = req.headers.get('Origin');
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const h = new Headers(res.headers);
  h.set('Vary', 'Origin');
  if (origin && allowed.includes(origin)) {
    h.set('Access-Control-Allow-Origin', origin);
    h.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    h.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    h.set('Access-Control-Max-Age', '600');
  }
  return new Response(res.body, { status: res.status, headers: h });
}

/** Aceita segundos (epoch) ou data/hora ISO. */
export function parseTime(s: string | null): number | null {
  if (!s) return null;
  if (/^\d{9,11}$/.test(s)) return Number(s);
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : s);
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
}

const intParam = (v: string | null, d: number, min: number, max: number): number => {
  const n = v === null ? d : Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : d;
};

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  const text = await req.text();
  if (text.length > 20000) return null;
  try {
    const v = JSON.parse(text || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const locale = (u: URL): CsvLocale => (u.searchParams.get('locale') === 'pt-BR' ? 'pt-BR' : 'en');
const csvResponse = (name: string, body: string) => new Response(body, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, ...SEC_HEADERS } });
const iso = (ts: number | null | undefined) => (ts === null || ts === undefined ? null : new Date(ts * 1000).toISOString());

interface TradeRow {
  id: string; mode: string; run_id: number; strategy_version_id: number; side: string; lots: number; entry_ts: number; exit_ts: number;
  entry_price: number; exit_price: number; stop: number; target: number; cost_spread: number; cost_slippage: number; cost_commission: number;
  cost_financing: number; costs_kind: string; pnl_gross: number; pnl_net: number; pnl_pct: number; risk_usd: number; entry_reason: string;
  exit_reason: string; atr_entry: number | null; range_hi: number | null; range_lo: number | null; ambiguous: number; version: number;
  signal_ts: number | null; signal_side: string | null; signal_reason: string | null; signal_price: number | null; signal_details: string | null;
}

const mapTrade = (r: TradeRow) => {
  const details = r.signal_details ? JSON.parse(r.signal_details) as Record<string, unknown> : null;
  return {
    id: r.id, mode: r.mode, runId: r.run_id, strategyVersion: r.version, side: r.side, lots: r.lots,
    entryTs: r.entry_ts, exitTs: r.exit_ts, entryTime: iso(r.entry_ts), exitTime: iso(r.exit_ts),
    entryPrice: r.entry_price, exitPrice: r.exit_price, stop: r.stop, target: r.target,
    costSpread: r.cost_spread, costSlippage: r.cost_slippage, costCommission: r.cost_commission, costFinancing: r.cost_financing,
    costsTotal: r.cost_spread + r.cost_slippage + r.cost_commission + r.cost_financing, costsKind: r.costs_kind,
    pnlGross: r.pnl_gross, pnlNet: r.pnl_net, pnlPct: r.pnl_pct, riskUsd: r.risk_usd,
    rMultiple: r.risk_usd > 0 ? r.pnl_net / r.risk_usd : null,
    result: r.pnl_net > 0 ? 'win' : r.pnl_net < 0 ? 'loss' : 'break_even',
    entryReason: r.entry_reason, exitReason: r.exit_reason, atrEntry: r.atr_entry, rangeHi: r.range_hi, rangeLo: r.range_lo, ambiguous: !!r.ambiguous,
    signalTs: r.signal_ts, signalTime: iso(r.signal_ts), signalSide: r.signal_side, signalReason: r.signal_reason,
    signalPrice: r.signal_price, evaluation: details?.evaluation ?? null,
  };
};

const TRADE_SELECT = `SELECT t.*, v.version AS version,
  s.candle_ts AS signal_ts, s.side AS signal_side, s.reason AS signal_reason, s.price AS signal_price, s.details AS signal_details
  FROM trades t JOIN strategy_versions v ON v.id = t.strategy_version_id
  LEFT JOIN signals s ON s.mode = t.mode AND s.run_id = t.run_id AND s.strategy_version_id = t.strategy_version_id
    AND s.instrument_id = t.instrument_id AND s.candle_ts = t.entry_ts - 60 AND s.side = t.side`;

async function scope(db: DB, u: URL): Promise<{ mode: 'live' | 'backtest'; runId: number } | null> {
  const mode = u.searchParams.get('mode') === 'backtest' ? 'backtest' : 'live';
  if (mode === 'live') {
    const live = await loadLive(db);
    const epoch = u.searchParams.get('epoch');
    return { mode, runId: epoch && /^\d+$/.test(epoch) ? Number(epoch) : live?.epoch ?? 1 };
  }
  const rid = u.searchParams.get('runId');
  if (!rid || !/^\d+$/.test(rid)) return null;
  return { mode, runId: Number(rid) };
}

async function loadTrades(db: DB, u: URL, sc: { mode: string; runId: number }, limit = 100000, offset = 0): Promise<TradeRow[]> {
  const w = ['t.mode = ?', 't.run_id = ?'];
  const p: unknown[] = [sc.mode, sc.runId];
  const from = parseTime(u.searchParams.get('from'));
  const to = parseTime(u.searchParams.get('to'));
  if (from !== null) { w.push('t.exit_ts >= ?'); p.push(from); }
  if (to !== null) { w.push('t.exit_ts <= ?'); p.push(to); }
  const side = u.searchParams.get('side');
  if (side === 'long' || side === 'short') { w.push('t.side = ?'); p.push(side); }
  const strategy = u.searchParams.get('strategy');
  if (strategy === 'reversal_v1' || strategy === 'reversal_v2') { w.push('t.strategy = ?'); p.push(strategy); }
  const res = u.searchParams.get('result');
  if (res === 'win') w.push('t.pnl_net > 0');
  if (res === 'loss') w.push('t.pnl_net < 0');
  if (res === 'break_even') w.push('t.pnl_net = 0');
  return all<TradeRow>(db, `${TRADE_SELECT} WHERE ${w.join(' AND ')} ORDER BY t.exit_ts DESC LIMIT ? OFFSET ?`, ...p, limit, offset);
}

const toLike = (r: TradeRow) => ({ entryTs: r.entry_ts, exitTs: r.exit_ts, pnlNet: r.pnl_net, pnlGross: r.pnl_gross, costsTotal: r.cost_spread + r.cost_slippage + r.cost_commission + r.cost_financing, atrEntry: r.atr_entry });

function downsample<T>(a: T[], max: number): T[] {
  if (a.length <= max) return a;
  const k = Math.ceil(a.length / max);
  return a.filter((_, i) => i % k === 0 || i === a.length - 1);
}

// ---------------------------------------------------------------- públicos

async function dashboard(env: Env, now: number): Promise<Response> {
  const db = env.DB;
  await ensureInit(db, now);
  const live = (await loadLive(db))!;
  const sourceId = env.SOURCE_ID ?? 'twelvedata';
  const symbol = env.SYMBOL ?? 'XAU/USD';
  const src = await first<{ status: string; last_ok_at: number | null; validated_at: number | null; last_error_at: number | null }>(db, 'SELECT status, last_ok_at, validated_at, last_error_at FROM data_sources WHERE id = ?', sourceId);
  const last = await first<{ ts: number; close: number; fetched_at: number }>(db, 'SELECT ts, close, fetched_at FROM candles WHERE instrument_id = ? ORDER BY ts DESC LIMIT 1', symbol);
  const rows = await loadTrades(db, new URL('http://x/'), { mode: 'live', runId: live.epoch });
  const summary = summarize(rows.map(toLike), live.initialCapital);
  const versions = await loadVersions(db);
  const cfg = versionFor(versions, now).cfg;
  const ageSec = last ? now - (last.ts + 60) : null;
  const maxLatency = cfgNum(env.MAX_LATENCY_SEC, 240);
  const cal = marketCalendar(now);
  const stale = ageSec === null ? true : ageSec > maxLatency + 120;
  const market = cal !== 'open' ? 'closed' : last === null ? 'unknown' : stale ? 'stale' : 'open';
  const s = live.state;
  const lastClose = s.lastClose;
  const equity = lastClose === null || !s.position ? s.balance : s.balance + (s.position.side === 'long' ? (lastClose - cfg.costs.spreadUsd / 2 - s.position.entryFill) : (s.position.entryFill - (lastClose + cfg.costs.spreadUsd / 2))) * s.position.lots * cfg.instrument.contractOz;
  const positions = await all(db, 'SELECT trade_id, side, lots, entry_ts, entry_price, stop, target FROM positions WHERE run_id = ?', live.epoch);
  return json({
    now, symbol,
    source: { id: sourceId, status: src?.status ?? 'unknown', lastOkAt: src?.last_ok_at ?? null, validatedAt: src?.validated_at ?? null, lastErrorAt: src?.last_error_at ?? null },
    price: last ? { ts: last.ts, time: iso(last.ts), close: last.close, ageSec, fetchedAt: last.fetched_at } : null,
    market: { calendar: cal, state: market, staleAfterSec: maxLatency + 120 },
    simulator: { enabled: live.enabled, paused: live.paused, aiArmed: live.aiArmed, haltedToday: s.haltedToday, epoch: live.epoch, lastProcessedTs: live.lastCandleTs, status: !live.enabled ? 'desligado' : live.paused ? 'pausado' : s.haltedToday ? 'suspenso_por_risco' : 'ativo' },
    capital: { initial: live.initialCapital, balance: s.balance, equity, pnl: equity - live.initialCapital, returnPct: ((equity - live.initialCapital) / live.initialCapital) * 100 },
    openPositions: positions,
    metrics: { ...summary, maxDrawdownPct: s.maxDrawdownPct, closedTrades: summary.trades, openTrades: positions.length },
  });
}

async function chart(env: Env, u: URL, now: number): Promise<Response> {
  const db = env.DB;
  const symbol = env.SYMBOL ?? 'XAU/USD';
  await ensureInit(db, now); // banco recém-migrado: garante versão 1 e estado do simulador
  const versions = await loadVersions(db);
  const cfg = versionFor(versions, now).cfg;
  const limit = intParam(u.searchParams.get('limit'), 360, 10, 3000);
  const from = parseTime(u.searchParams.get('from'));
  const to = parseTime(u.searchParams.get('to')) ?? now;
  const warm = cfg.strategy.emaPeriod * 4;
  let rows;
  if (from !== null) {
    rows = await all<{ ts: number; open: number; high: number; low: number; close: number }>(db, `SELECT ts, open, high, low, close FROM candles WHERE instrument_id = ? AND ts >= ? AND ts <= ? ORDER BY ts LIMIT 5000`, symbol, from - warm * 60, to);
  } else {
    rows = (await all<{ ts: number; open: number; high: number; low: number; close: number }>(db, `SELECT ts, open, high, low, close FROM candles WHERE instrument_id = ? AND ts <= ? ORDER BY ts DESC LIMIT ?`, symbol, to, limit + warm)).reverse();
  }
  // EMA (semeada com SMA) sobre a série completa carregada; depois corta a janela visível
  const k = 2 / (cfg.strategy.emaPeriod + 1);
  const ema: (number | null)[] = [];
  let e: number | null = null;
  const seed: number[] = [];
  for (const r of rows) {
    if (e === null) { seed.push(r.close); if (seed.length >= cfg.strategy.emaPeriod) e = seed.reduce((a, b) => a + b, 0) / seed.length; }
    else e = e + k * (r.close - e);
    ema.push(e);
  }
  const startIdx = from !== null ? rows.findIndex((r) => r.ts >= from) : Math.max(0, rows.length - limit);
  const idx0 = startIdx < 0 ? rows.length : startIdx;
  const candles = rows.slice(idx0);
  const emaOut = candles.map((r, i) => ({ ts: r.ts, value: ema[idx0 + i] })).filter((x) => x.value !== null);
  // faixas por dia
  const rs = hm(cfg.strategy.rangeStart), re = hm(cfg.strategy.rangeEnd);
  const ranges = new Map<string, { day: string; start: number; end: number; hi: number; lo: number; count: number }>();
  for (const r of candles) {
    const m = Math.floor((r.ts % 86400) / 60);
    if (m < rs || m >= re) continue;
    const d = dayKey(r.ts);
    const x = ranges.get(d) ?? { day: d, start: dayStart(r.ts) + rs * 60, end: dayStart(r.ts) + re * 60, hi: -Infinity, lo: Infinity, count: 0 };
    x.hi = Math.max(x.hi, r.high); x.lo = Math.min(x.lo, r.low); x.count += 1;
    ranges.set(d, x);
  }
  const firstTs = candles[0]?.ts ?? 0;
  const lastTs = candles[candles.length - 1]?.ts ?? 0;
  const live = await loadLive(db);
  const trades = candles.length ? await all<TradeRow>(db, `${TRADE_SELECT} WHERE t.mode = 'live' AND t.run_id = ? AND t.exit_ts >= ? AND t.entry_ts <= ? ORDER BY t.entry_ts`, live?.epoch ?? 1, firstTs, lastTs) : [];
  const signals = candles.length ? await all(db, `SELECT candle_ts AS ts, side, status, reason, price FROM signals WHERE mode = 'live' AND run_id = ? AND candle_ts >= ? AND candle_ts <= ? ORDER BY candle_ts`, live?.epoch ?? 1, firstTs, lastTs) : [];
  const orders = candles.length ? await all(db, `SELECT signal_ts, kind, side, status, reason, filled_ts, fill_price, lots FROM virtual_orders
    WHERE mode = 'live' AND run_id = ? AND signal_ts >= ? AND signal_ts <= ? ORDER BY signal_ts DESC LIMIT 20`, live?.epoch ?? 1, firstTs, lastTs) : [];
  const gaps = candles.length ? await all(db, `SELECT from_ts, to_ts, missing_candles, kind FROM data_gaps WHERE instrument_id = ? AND to_ts >= ? AND from_ts <= ? ORDER BY from_ts`, symbol, firstTs, lastTs) : [];
  const position = live?.state.position ? {
    tradeId: live.state.position.tradeId,
    side: live.state.position.side,
    lots: live.state.position.lots,
    entryTs: live.state.position.entryTs,
    entryPrice: live.state.position.entryFill,
    stop: live.state.position.stop,
    target: live.state.position.target,
  } : null;
  return json({
    symbol, params: {
      emaPeriod: cfg.strategy.emaPeriod,
      rangeStart: cfg.strategy.rangeStart,
      rangeEnd: cfg.strategy.rangeEnd,
      breakoutBufferUsd: cfg.strategy.breakoutBufferUsd,
      rr: cfg.strategy.rr,
    },
    candles, ema: emaOut, ranges: [...ranges.values()].filter((x) => x.count > 0),
    trades: trades.map(mapTrade), signals, orders, position, gaps,
    note: 'Todos os candles vêm da fonte configurada; buracos aparecem em "gaps" e nunca são preenchidos.',
  });
}

async function tradesEndpoint(env: Env, u: URL): Promise<Response> {
  const sc = await scope(env.DB, u);
  if (!sc) return err(400, 'runId é obrigatório para mode=backtest');
  const csv = u.searchParams.get('format') === 'csv';
  const limit = csv ? 100000 : intParam(u.searchParams.get('limit'), 200, 1, 1000);
  const offset = intParam(u.searchParams.get('offset'), 0, 0, 10_000_000);
  const rows = await loadTrades(env.DB, u, sc, limit, offset);
  const trades = rows.map(mapTrade);
  if (csv) {
    const csvTrades = trades.map((t) => ({ ...t, evaluation: JSON.stringify(t.evaluation) }));
    const cols = ['id', 'entryTime', 'exitTime', 'side', 'entryPrice', 'exitPrice', 'lots', 'stop', 'target', 'costSpread', 'costSlippage', 'costCommission', 'costFinancing', 'costsKind', 'pnlGross', 'pnlNet', 'pnlPct', 'riskUsd', 'rMultiple', 'result', 'signalTime', 'signalPrice', 'signalReason', 'evaluation', 'entryReason', 'exitReason', 'strategyVersion', 'ambiguous'];
    return csvResponse('operacoes.csv', toCsv(csvTrades as unknown as Record<string, unknown>[], cols, locale(u)));
  }
  return json({ mode: sc.mode, runId: sc.runId, trades, limit, offset });
}

async function reports(env: Env, u: URL): Promise<Response> {
  const db = env.DB;
  const sc = await scope(db, u);
  if (!sc) return err(400, 'runId é obrigatório para mode=backtest');
  const kindRaw = u.searchParams.get('period');
  const kind = kindRaw === 'weekly' || kindRaw === 'monthly' ? kindRaw : 'daily';
  const rows = await loadTrades(db, u, sc);
  const like = rows.map(toLike);
  let initial = 10000;
  if (sc.mode === 'live') initial = (await loadLive(db))?.initialCapital ?? 10000;
  else {
    const bt = await first<{ state: string; strategy_version_id: number }>(db, 'SELECT state, strategy_version_id FROM backtest_runs WHERE id = ?', sc.runId);
    if (!bt) return err(404, 'backtest inexistente');
    const v = (await loadVersions(db)).find((x) => x.id === bt.strategy_version_id);
    initial = v?.cfg.risk.initialCapital ?? 10000;
  }
  const summary = summarize(like, initial);
  const periods = groupByPeriod(like, kind);
  const eq = await all<{ ts: number; equity: number; balance: number }>(db, `SELECT ts, equity, balance FROM equity_snapshots WHERE mode = ? AND run_id = ? ORDER BY ts`, sc.mode, sc.runId);
  const dd = drawdownCurve(eq);
  const maxDd = dd.reduce((m, d) => Math.max(m, d.drawdownPct), 0);
  if (u.searchParams.get('format') === 'csv') {
    const cols = ['period', 'trades', 'netPnl', 'grossPnl', 'costsTotal', 'winRatePct', 'cumulative'];
    return csvResponse(`relatorio-${kind}.csv`, toCsv(periods as unknown as Record<string, unknown>[], cols, locale(u)));
  }
  return json({
    mode: sc.mode, runId: sc.runId, period: kind, initialCapital: initial, summary: { ...summary, maxDrawdownPct: maxDd },
    periods, equity: downsample(eq, 1500), drawdown: downsample(dd, 1500),
  });
}

/** Portas de decisão da simulação ao vivo (critérios fixados antes dos resultados). Leitura apenas; nada é alterado. */
async function gatesEndpoint(env: Env): Promise<Response> {
  const db = env.DB;
  const live = await loadLive(db);
  const rows = await all<{ pnl_net: number; risk_usd: number; cost_spread: number; cost_slippage: number }>(
    db, `SELECT pnl_net, risk_usd, cost_spread, cost_slippage FROM trades WHERE mode = 'live' AND run_id = ? AND risk_usd > 0 ORDER BY exit_ts`, live?.epoch ?? 1);
  const rs = rows.map((r) => r.pnl_net / r.risk_usd);
  const rsDouble = rows.map((r) => (r.pnl_net - r.cost_spread - r.cost_slippage) / r.risk_usd); // soma de novo spread e deslizamento
  const g = liveGates(rs, rsDouble);
  const st = meanStats(rs);
  const trials = (await all<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM backtest_runs'))[0]?.n ?? 0;
  const d = deflatedSharpe(rs, Math.max(1, trials));
  return json({
    verdict: g.verdict, gates: g.gates,
    stats: { n: st.n, meanR: st.mean, sdR: st.sd, t: st.t, winRatePct: st.winRatePct, minMeanRForT3: st.sd ? minMeanRForT(st.n, st.sd, 3) : null },
    deflatedSharpe: { value: d.dsr, trialsAtLeast: d.trials, benchmarkSr: d.benchmarkSr },
    note: 'Critérios fixados antes dos resultados: 100 operações ao vivo, R médio positivo com custo dobrado e t acima de 2. Sharpe deflacionado usa o número de backtests rodados como mínimo de tentativas; conte também variantes testadas à mão.',
  });
}

async function validation(env: Env, u: URL): Promise<Response> {
  const db = env.DB;
  const live = await loadLive(db);
  const liveRows = await loadTrades(db, new URL('http://x/'), { mode: 'live', runId: live?.epoch ?? 1 });
  const runs = await all<{ id: number; strategy_version_id: number; from_ts: number; to_ts: number; status: string; summary: string | null; data_range: string | null; created_at: number; processed: number; total: number; ai_quantitative: number }>(
    db, `SELECT id, strategy_version_id, from_ts, to_ts, status, summary, data_range, created_at, processed, total, ai_quantitative FROM backtest_runs ORDER BY id DESC LIMIT 20`);
  const wanted = u.searchParams.get('runId');
  const sel = wanted && /^\d+$/.test(wanted) ? runs.find((r) => r.id === Number(wanted)) : runs.find((r) => r.status === 'done');
  let btBlock: unknown = null;
  if (sel) {
    const rows = await all<TradeRow>(db, `${TRADE_SELECT} WHERE t.mode = 'backtest' AND t.run_id = ?`, sel.id);
    const like = rows.map(toLike);
    btBlock = { run: sel.id, aiQuantitative: !!sel.ai_quantitative, summary: sel.summary ? JSON.parse(sel.summary) : null, byHour: byHour(like), byWeekday: byWeekday(like), byVolatility: byVolatility(like), beforeAfterCosts: { grossPnl: summarize(like, 1).grossPnl, netPnl: summarize(like, 1).netPnl, costsTotal: summarize(like, 1).costsTotal } };
  }
  const liveLike = liveRows.map(toLike);
  const ls = summarize(liveLike, live?.initialCapital ?? 10000);
  // risco de sobreajuste: vários backtests, de versões diferentes, sobre o mesmo período
  const overlapping = sel ? runs.filter((r) => r.from_ts < sel.to_ts && r.to_ts > sel.from_ts) : [];
  const versionsOnSamePeriod = new Set(overlapping.map((r) => r.strategy_version_id)).size;
  return json({
    backtests: runs.map((r) => ({ id: r.id, versionId: r.strategy_version_id, aiQuantitative: !!r.ai_quantitative, from: iso(r.from_ts), to: iso(r.to_ts), status: r.status, processed: r.processed, total: r.total, summary: r.summary ? JSON.parse(r.summary) : null, dataRange: r.data_range ? JSON.parse(r.data_range) : null })),
    backtest: btBlock,
    live: { summary: ls, byHour: byHour(liveLike), byWeekday: byWeekday(liveLike), byVolatility: byVolatility(liveLike), beforeAfterCosts: { grossPnl: ls.grossPnl, netPnl: ls.netPnl, costsTotal: ls.costsTotal } },
    warnings: [
      'Backtests e simulação contínua usam custos ESTIMADOS (a fonte gratuita não fornece Bid/Ask).',
      ...(versionsOnSamePeriod >= 2 ? [`Há ${versionsOnSamePeriod} versões de parâmetros testadas sobre o mesmo período: risco de sobreajuste. Valide em período que não foi usado para ajustar (ex.: a simulação contínua).`] : []),
      'Resultados do passado não garantem resultados futuros. Este sistema não envia ordens reais.',
    ],
  });
}

async function settings(env: Env, now: number): Promise<Response> {
  const db = env.DB;
  await ensureInit(db, now);
  const live = (await loadLive(db))!;
  const versions = await loadVersions(db);
  const sourceId = env.SOURCE_ID ?? 'twelvedata';
  return json({
    active: quantitativeConfig(versionFor(versions, now).cfg),
    versions: versions.map((v) => ({ id: v.id, version: v.version, effectiveFrom: v.effectiveFrom, effectiveFromTime: iso(v.effectiveFrom), createdAt: v.createdAt, createdBy: v.createdBy, note: v.note, params: v.cfg })),
    simulator: { enabled: live.enabled, paused: live.paused, aiArmed: live.aiArmed, aiMode: await getAiMode(db), epoch: live.epoch, initialCapital: live.initialCapital },
    limits: { dailyCreditBudget: cfgNum(env.DAILY_CREDIT_BUDGET, 700), creditsToday: await creditsToday(db, sourceId, now), maxLatencySec: cfgNum(env.MAX_LATENCY_SEC, 240) },
  });
}

// ---------------------------------------------------------------- admin

function nextUtcMidnight(now: number): number { return dayStart(now) + 86400; }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Mescla só chaves conhecidas e do mesmo tipo (nada de campos extras). */
function mergeKnown(base: Record<string, unknown>, patch: Record<string, unknown>, path: string, errors: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in base)) { errors.push(`campo desconhecido: ${path}${k}`); continue; }
    const b = base[k];
    if (isObj(b)) { if (!isObj(v)) errors.push(`${path}${k} deve ser objeto`); else out[k] = mergeKnown(b, v, `${path}${k}.`, errors); }
    else if (typeof b !== typeof v) errors.push(`${path}${k} deve ser ${typeof b}`);
    else out[k] = v;
  }
  return out;
}

async function adminRoutes(req: Request, env: Env, u: URL, deps: Deps, user: string): Promise<Response> {
  const db = env.DB;
  const now = deps.now();
  const path = u.pathname;
  if (path === '/api/admin/reversal/bootstrap' && req.method === 'POST') {
    try {
      const result = await reversalBootstrap(env, deps.provider(), now);
      await logEvent(env, 'info', 'admin_action', `${user}: bootstrap do método de reversão`, result, now);
      return json(result);
    } catch (e) {
      const pe = e as ProviderError;
      return err(pe.kind === 'rate_limit' ? 429 : 502, `fonte: ${pe.kind ?? 'erro'}: ${pe.message}`);
    }
  }
  if (path === '/api/admin/reversal/enable' && req.method === 'POST') {
    const health = await reversalHealth(env, now);
    if (!health.ok) return err(409, 'ativação bloqueada pela saúde', health);
    await db.batch([
      db.prepare(`UPDATE reversal_control SET mode='active',disabled_reason=NULL,updated_at=? WHERE id=1`).bind(now),
      db.prepare(`INSERT INTO reversal_audit(mode,reason,updated_at) VALUES('active','ativacao_humana',?)`).bind(now),
    ]);
    await logEvent(env, 'warn', 'admin_action', `${user}: ativou reversão virtual`, health, now);
    return json({ mode: 'active', health });
  }
  const method = req.method;

  if (path === '/api/admin/whoami' && method === 'GET') return json({ username: user });

  if (path === '/api/admin/logs' && method === 'GET') {
    const level = u.searchParams.get('level');
    const lim = intParam(u.searchParams.get('limit'), 100, 1, 500);
    const rows = level === 'info' || level === 'warn' || level === 'error'
      ? await all(db, 'SELECT ts, level, event, message, context FROM logs WHERE level = ? ORDER BY id DESC LIMIT ?', level, lim)
      : await all(db, 'SELECT ts, level, event, message, context FROM logs ORDER BY id DESC LIMIT ?', lim);
    return json({ logs: rows });
  }

  if (path === '/api/admin/source' && method === 'GET') {
    const sourceId = env.SOURCE_ID ?? 'twelvedata';
    const src = await first<Record<string, unknown>>(db, 'SELECT id, name, status, last_ok_at, last_error, last_error_at, validated_at, validation_report, meta FROM data_sources WHERE id = ?', sourceId);
    const runs = await all(db, 'SELECT id, kind, mode, started_at, finished_at, status, candles_fetched, candles_new, candles_processed, detail FROM scheduled_runs ORDER BY id DESC LIMIT 15');
    const gaps = await all(db, `SELECT from_ts, to_ts, missing_candles, kind FROM data_gaps ORDER BY id DESC LIMIT 20`);
    return json({ source: src, creditsToday: await creditsToday(db, sourceId, now), dailyCreditBudget: cfgNum(env.DAILY_CREDIT_BUDGET, 700), apiKeyConfigured: !!env.TWELVE_DATA_API_KEY, runs, gaps });
  }

  if (path === '/api/admin/source/validate' && method === 'POST') {
    await ensureInit(db, now);
    return json(await validateSource(env, deps.provider(), now));
  }

  const simMatch = /^\/api\/admin\/simulator\/(enable|disable|pause|resume|reset)$/.exec(path);
  if (simMatch && method === 'POST') {
    await ensureInit(db, now);
    const action = simMatch[1];
    const live = (await loadLive(db))!;
    if (action === 'enable') {
      const src = await first<{ validated_at: number | null; status: string }>(db, 'SELECT validated_at, status FROM data_sources WHERE id = ?', env.SOURCE_ID ?? 'twelvedata');
      if (!src?.validated_at || src.status !== 'ok') return err(409, 'Valide a fonte de dados antes de ligar a simulação (POST /api/admin/source/validate).');
      await db.prepare(`UPDATE simulator_state SET enabled = 1, updated_at = ? WHERE id = 'live'`).bind(now).run();
    } else if (action === 'disable') {
      await db.prepare(`UPDATE simulator_state SET enabled = 0, updated_at = ? WHERE id = 'live'`).bind(now).run();
    } else if (action === 'pause' || action === 'resume') {
      await db.prepare(`UPDATE simulator_state SET paused = ?, ai_armed = CASE WHEN ? = 1 THEN 0 ELSE ai_armed END, updated_at = ? WHERE id = 'live'`)
        .bind(action === 'pause' ? 1 : 0, action === 'pause' ? 1 : 0, now).run();
    } else {
      const body = await readJson(req);
      if (!body || body.confirm !== 'RESET') return err(400, 'Envie {"confirm":"RESET"} (opcional: initialCapital). Isto abre uma nova época e zera o capital virtual.');
      const versions = await loadVersions(db);
      const cfg: EngineConfig = structuredClone(versionFor(versions, now).cfg);
      if (body.initialCapital !== undefined) {
        const c = Number(body.initialCapital);
        if (!Number.isFinite(c) || c < 100 || c > 1e8) return err(400, 'initialCapital deve estar entre 100 e 100000000');
        cfg.risk.initialCapital = c;
      }
      await db.batch([
        db.prepare('DELETE FROM positions WHERE run_id = ?').bind(live.epoch),
        db.prepare(`UPDATE simulator_state SET epoch = epoch + 1, state = ?, ai_shadow_state = ?, ai_mode = 'shadow', ai_armed = 0, paused = 0, enabled = 0, initial_capital = ?, last_candle_ts = NULL, updated_at = ? WHERE id = 'live'`)
          .bind(JSON.stringify(newState(cfg)), JSON.stringify(newState(cfg)), cfg.risk.initialCapital, now),
      ]);
    }
    await logEvent(env, 'info', 'admin_action', `${user}: simulador ${action}`, undefined, now);
    const after = (await loadLive(db))!;
    return json({ enabled: after.enabled, paused: after.paused, aiArmed: after.aiArmed, epoch: after.epoch, initialCapital: after.initialCapital });
  }

  if (path === '/api/admin/events' && method === 'POST') {
    const body = await readJson(req);
    if (!body) return err(400, 'JSON inválido ou grande demais');
    const v = validateEvents(body.events, parseTime);
    if (!v.ok) return err(400, 'eventos inválidos', { details: v.errors });
    await upsertEvents(db, v.events, now);
    await logEvent(env, 'info', 'admin_action', `${user}: importou ${v.events.length} evento(s) de notícias`, undefined, now);
    return json({ imported: v.events.length }, 201);
  }

  if (path === '/api/admin/ai/analyses' && method === 'POST') {
    const body = await readJson(req);
    if (!body) return err(400, 'JSON inválido');
    const v = validateAnalysis(body, now);
    if (!v.ok) return err(400, 'análise inválida', { details: v.errors });
    const a = v.value;
    const mode = await getAiMode(db);
    const r = await db.prepare(`INSERT OR IGNORE INTO ai_analyses (instrument_id, as_of_ts, created_at, model, prompt_version, ai_mode, regime, risk_level, bias, confidence, news_risk, veto, timing_decision, timing_reason, trade_decision, trade_pattern, trade_reason, summary, input_hash, raw)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(env.SYMBOL ?? 'XAU/USD', a.asOfTs, now, a.model, a.promptVersion, mode, a.regime, a.riskLevel, a.bias, a.confidence, a.newsRisk, a.veto ? 1 : 0, a.timingDecision, a.timingReason,
        a.tradeDecision, a.tradePattern, a.tradeReason, a.summary, a.inputHash, JSON.stringify(body)).run();
    return json({ stored: r.meta.changes > 0, mode }, r.meta.changes > 0 ? 201 : 200);
  }

  if (path === '/api/admin/ai/analyst-token' && method === 'POST') {
    // token restrito: só publica análises. Gira o anterior (revoga os analistas ativos).
    const token = newToken();
    await db.batch([
      db.prepare(`UPDATE admin_users SET active = 0 WHERE role = 'analyst'`),
      db.prepare(`INSERT INTO admin_users (username, token_hash, active, created_at, role) VALUES (?,?,1,?, 'analyst')`).bind(`analyst-${now}-${token.slice(0, 6)}`, await sha256Hex(token), now),
    ]);
    await logEvent(env, 'info', 'admin_action', `${user}: gerou novo token de analista de IA`, undefined, now);
    return json({ token, note: 'Guarde agora (aparece uma vez) como secret ANALYST_TOKEN no GitHub. Este token só consegue enviar análises.' }, 201);
  }

  if (path === '/api/admin/news-ai/mode' && method === 'POST') {
    const body = await readJson(req);
    const mode = body?.mode;
    if (typeof mode !== 'string' || !(NEWS_MODES as readonly string[]).includes(mode)) return err(400, 'mode deve ser off ou paper');
    await ensureInit(db, now);
    await db.prepare(`UPDATE simulator_state SET news_ai_mode = ? WHERE id = 'live'`).bind(mode).run();
    await logEvent(env, 'info', 'admin_action', `${user}: livro de notícias = ${mode}`, undefined, now);
    return json({ mode });
  }

  if (path === '/api/admin/ai/mode' && method === 'POST') {
    const body = await readJson(req);
    const mode = body?.mode;
    if (typeof mode !== 'string' || !(AI_MODES as readonly string[]).includes(mode)) return err(400, 'mode deve ser off, shadow ou active');
    if (mode === 'active' && body?.confirm !== 'ACTIVATE_AI') return err(400, 'Para ativar o veto da IA envie "confirm": "ACTIVATE_AI".');
    await ensureInit(db, now);
    await db.prepare(`UPDATE simulator_state SET ai_mode = ?, ai_armed = CASE WHEN ? = 'active' THEN ai_armed ELSE 0 END WHERE id = 'live'`).bind(mode, mode).run();
    await logEvent(env, 'info', 'admin_action', `${user}: modo da IA = ${mode}`, undefined, now);
    return json({ mode });
  }

  if (path === '/api/admin/ai/arm' && method === 'POST') {
    const body = await readJson(req);
    if (body?.confirm !== 'ARM_AI') return err(400, 'Confirme explicitamente com {"confirm":"ARM_AI"}.');
    await ensureInit(db, now);
    const live = (await loadLive(db))!;
    const mode = await getAiMode(db);
    if (mode !== 'active') return err(409, 'Defina primeiro o modo da IA como active; shadow nunca abre posições.');
    if (live.paused) return err(409, 'Retome a simulação antes de armar a IA.');
    await db.prepare(`UPDATE simulator_state SET ai_armed = 1, updated_at = ? WHERE id = 'live'`).bind(now).run();
    await logEvent(env, 'warn', 'admin_action', `${user}: IA armada para operações exclusivamente virtuais`, undefined, now);
    return json({ aiArmed: true, mode });
  }

  if (path === '/api/admin/ai/disarm' && method === 'POST') {
    await ensureInit(db, now);
    await db.prepare(`UPDATE simulator_state SET ai_armed = 0, updated_at = ? WHERE id = 'live'`).bind(now).run();
    await logEvent(env, 'info', 'admin_action', `${user}: IA desarmada`, undefined, now);
    return json({ aiArmed: false });
  }

  if (path === '/api/admin/versions' && method === 'POST') {
    await ensureInit(db, now);
    const body = await readJson(req);
    if (!body || !isObj(body.params)) return err(400, 'Envie {"params": {...}, "note": "..."}');
    const versions = await loadVersions(db);
    const latest = versions[versions.length - 1];
    const errors: string[] = [];
    const base: Record<string, unknown> = {
      ...latest.cfg,
      risk: { ...latest.cfg.risk, maxDailyLossPct: undefined },
      strategy: {
        ...latest.cfg.strategy,
        filters: {
          minRangeVsMedian: 0,
          rangeHistoryDays: 20,
          maxCostR: 0,
          ...(latest.cfg.strategy.filters ?? {}),
        },
      },
    };
    const merged = mergeKnown(base, body.params, '', errors) as unknown as EngineConfig;
    if ('versionId' in body.params) errors.push('versionId não pode ser definido');
    if (merged.risk.initialCapital !== latest.cfg.risk.initialCapital) errors.push('initialCapital só muda por /api/admin/simulator/reset');
    if (!errors.length) errors.push(...validateConfig(merged));
    if (errors.length) return err(400, 'parâmetros inválidos', { details: errors });
    const nextVersion = Math.max(...versions.map((v) => v.version)) + 1;
    const effective = nextUtcMidnight(now);
    const note = typeof body.note === 'string' ? body.note.slice(0, 300) : null;
    const r = await db.prepare(`INSERT INTO strategy_versions (strategy_id, version, params, effective_from, created_at, created_by, note) VALUES ('gold_range', ?, ?, ?, ?, ?, ?)`)
      .bind(nextVersion, paramsJson(merged), effective, now, user, note).run();
    await logEvent(env, 'info', 'admin_action', `${user}: criou versão ${nextVersion} (vale a partir de ${iso(effective)})`, undefined, now);
    return json({ id: Number(r.meta.last_row_id), version: nextVersion, effectiveFrom: effective, effectiveFromTime: iso(effective) }, 201);
  }

  if (path === '/api/admin/backfill' && method === 'POST') {
    const body = await readJson(req);
    const from = parseTime(typeof body?.from === 'string' ? body.from : null);
    const to = parseTime(typeof body?.to === 'string' ? body.to : null);
    if (from === null || to === null || to <= from) return err(400, 'Informe from e to (ISO ou epoch), com to > from');
    if (to - from > 3 * 86400) return err(400, 'Intervalo máximo por chamada: 3 dias (a fonte devolve no máximo 5000 candles; 3 dias úteis ≈ 4100 candles)');
    try {
      return json(await backfill(env, deps.provider(), from, to, now));
    } catch (e) {
      const pe = e as ProviderError;
      return err(pe.kind === 'rate_limit' ? 429 : 502, `fonte: ${pe.kind ?? 'erro'}: ${pe.message}`);
    }
  }

  if (path === '/api/admin/backtests' && method === 'POST') {
    await ensureInit(db, now);
    const body = await readJson(req);
    const from = parseTime(typeof body?.from === 'string' ? body.from : null);
    const to = parseTime(typeof body?.to === 'string' ? body.to : null);
    if (!body || from === null || to === null || to <= from) return err(400, 'Informe from e to (ISO ou epoch), com to > from');
    if (body.aiQuantitative !== undefined && typeof body.aiQuantitative !== 'boolean') return err(400, 'aiQuantitative deve ser booleano');
    const versionId = typeof body.versionId === 'number' ? body.versionId : null;
    const r = await createBacktest(env, versionId, from, to, now, body.aiQuantitative ?? false);
    if ('error' in r) return err(400, r.error);
    return json({ id: r.id, status: 'running', aiQuantitative: body.aiQuantitative ?? false, note: 'O backtest avança a cada ciclo agendado ou por POST /api/admin/backtests/:id/advance.' }, 201);
  }
  const adv = /^\/api\/admin\/backtests\/(\d+)\/advance$/.exec(path);
  if (adv && method === 'POST') return json(await advanceBacktest(env, Number(adv[1]), now));

  return err(404, 'rota inexistente');
}

async function bootstrap(req: Request, env: Env, deps: Deps): Promise<Response> {
  const now = deps.now();
  const ip = clientIp(req);
  const sent = req.headers.get('X-Setup-Token') ?? '';
  if (!env.SETUP_TOKEN || !(await safeEqual(sent, env.SETUP_TOKEN))) {
    await env.DB.prepare(`INSERT INTO rate_limits (key, window_start, count) VALUES (?,?,1) ON CONFLICT(key) DO UPDATE SET count = count + 1`).bind(`authfail:${ip}`, now).run();
    return err(401, 'token de configuração inválido');
  }
  const body = await readJson(req);
  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  if (!/^[A-Za-z0-9._-]{3,40}$/.test(username)) return err(400, 'username deve ter 3–40 caracteres (letras, números, . _ -)');
  const n = await first<{ n: number }>(env.DB, 'SELECT COUNT(*) AS n FROM admin_users');
  if (n && n.n > 0) return err(409, 'já existe um administrador');
  await ensureInit(env.DB, now);
  const token = newToken();
  await env.DB.prepare('INSERT INTO admin_users (username, token_hash, active, created_at) VALUES (?,?,1,?)').bind(username, await sha256Hex(token), now).run();
  await logEvent(env, 'info', 'admin_bootstrap', `administrador ${username} criado`, undefined, now);
  return json({ username, token, note: 'Guarde este token agora: ele não será mostrado novamente. Use-o no cabeçalho Authorization: Bearer <token>.' }, 201);
}

async function aiLatest(env: Env): Promise<Response> {
  const live = await first<{ last_candle_ts: number | null; ai_armed: number; epoch: number }>(env.DB, `SELECT last_candle_ts, ai_armed, epoch FROM simulator_state WHERE id = 'live'`);
  const currentSignal = live?.last_candle_ts == null ? null
    : await first<{ candle_ts: number; signal_code: number; pattern: string; score: number; body_ratio: number; close_location: number; impulse_atr: number; reason: string }>(
      env.DB, `SELECT candle_ts, signal_code, pattern, score, body_ratio, close_location, impulse_atr, reason
        FROM ai_shadow_signals WHERE run_id = ? AND candle_ts = ? ORDER BY instrument_id LIMIT 1`, live.epoch, live.last_candle_ts,
    );
  const numericSignal = live?.last_candle_ts == null ? null : currentSignal
    ? { candle_ts: currentSignal.candle_ts, side: currentSignal.signal_code === 1 ? 'long' : currentSignal.signal_code === -1 ? 'short' : null,
        status: 'shadow', reason: currentSignal.reason,
        details: { signalCode: currentSignal.signal_code, pattern: currentSignal.pattern, score: currentSignal.score,
          bodyRatio: currentSignal.body_ratio, closeLocation: currentSignal.close_location, impulseAtr: currentSignal.impulse_atr } }
    : { candle_ts: live.last_candle_ts, side: null, status: 'none', reason: 'no_numeric_setup', details: { signalCode: 0, pattern: 'none' } };
  return json({
    latest: await latestAnalysis(env.DB, env.SYMBOL ?? 'XAU/USD'), mode: await getAiMode(env.DB),
    aiArmed: !!live?.ai_armed,
    numericSignal,
  });
}

async function aiShadow(env: Env): Promise<Response> {
  const live = await first<{ epoch: number }>(env.DB, `SELECT epoch FROM simulator_state WHERE id = 'live'`);
  const runId = live?.epoch ?? 1;
  const signals = await all<{ signal_code: number; n: number }>(env.DB,
    `SELECT signal_code, COUNT(*) AS n FROM ai_shadow_signals WHERE run_id = ? GROUP BY signal_code`, runId);
  const totals = await first<{ trades: number; wins: number; pnl_net: number | null; costs: number | null; avg_net: number | null }>(env.DB,
    `SELECT COUNT(*) AS trades, SUM(CASE WHEN pnl_net > 0 THEN 1 ELSE 0 END) AS wins,
      SUM(pnl_net) AS pnl_net, SUM(cost_spread + cost_slippage + cost_commission + cost_financing) AS costs,
      AVG(pnl_net) AS avg_net FROM ai_shadow_trades WHERE run_id = ?`, runId);
  const periods = await all<{ period: string; trades: number; wins: number; pnl_net: number | null }>(env.DB,
    `SELECT strftime('%Y-%m', exit_ts, 'unixepoch') AS period, COUNT(*) AS trades,
      SUM(CASE WHEN pnl_net > 0 THEN 1 ELSE 0 END) AS wins, SUM(pnl_net) AS pnl_net
      FROM ai_shadow_trades WHERE run_id = ? GROUP BY period ORDER BY period`, runId);
  const equity = await first<{ max_drawdown_pct: number | null }>(env.DB,
    `SELECT MAX(drawdown_pct) AS max_drawdown_pct FROM ai_shadow_equity WHERE run_id = ?`, runId);
  return json({
    runId, signals: { buy: signals.find((r) => r.signal_code === 1)?.n ?? 0, sell: signals.find((r) => r.signal_code === -1)?.n ?? 0, wait: signals.find((r) => r.signal_code === 0)?.n ?? 0 },
    trades: totals?.trades ?? 0, wins: totals?.wins ?? 0, winRate: totals?.trades ? (totals.wins ?? 0) / totals.trades : null,
    pnlNet: totals?.pnl_net ?? 0, costs: totals?.costs ?? 0, averageNet: totals?.avg_net ?? null,
    maxDrawdownPct: equity?.max_drawdown_pct ?? null, periods,
    note: 'Livro hipotético separado: sinais e operações não alteram a conta principal. Custos aplicados conforme a configuração da estratégia; resultados passados não garantem desempenho futuro.',
  });
}
async function eventsList(env: Env, now: number): Promise<Response> {
  const rows = await all(env.DB, `SELECT type, title, ts_utc, tier, weight, source, actual, consensus, prior FROM news_events WHERE ts_utc BETWEEN ? AND ? ORDER BY ts_utc`, now - 7 * 86400, now + 14 * 86400);
  return json({ events: rows });
}

// ---------------------------------------------------------------- roteador

export async function handleRequest(req: Request, env: Env, deps: Deps): Promise<Response> {
  const now = deps.now();
  const u = new URL(req.url);
  if (req.method === 'OPTIONS') return cors(req, env, new Response(null, { status: 204 }));
  try {
    if (!u.pathname.startsWith('/api/')) return cors(req, env, err(404, 'não encontrado'));
    if (!publicRateLimit(clientIp(req), now)) return cors(req, env, err(429, 'muitas requisições'));
    let res: Response;
    if (u.pathname === '/api/admin/bootstrap' && req.method === 'POST') {
      res = await bootstrap(req, env, deps);
    } else if (u.pathname.startsWith('/api/admin/')) {
      const a = await authenticate(req, env, now);
      if (!a.ok) res = err(a.status, a.status === 429 ? 'muitas tentativas inválidas; aguarde' : 'não autorizado');
      else if (a.role === 'analyst' && !(req.method === 'POST' && (u.pathname === '/api/admin/ai/analyses' || u.pathname === '/api/admin/events'))) res = err(403, 'token de analista só pode enviar análises e o calendário');
      else res = await adminRoutes(req, env, u, deps, a.username);
    } else if (req.method !== 'GET') {
      res = err(405, 'método não permitido');
    } else {
      switch (u.pathname) {
        case '/api/health': res = json({ ok: true, time: iso(now) }); break;
        case '/api/reversal/health': res = json(await reversalHealth(env, now)); break;
        case '/api/reversal/status': {
          const control = await first<{ mode: string; disabled_reason: string | null; updated_at: number }>(env.DB, `SELECT mode,disabled_reason,updated_at FROM reversal_control WHERE id=1`);
          const state = await first<{ last_ts: number }>(env.DB, `SELECT last_ts FROM reversal_state WHERE id=1`);
          const dayStart = now - (now % 86400);
          const signals = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM reversal_signals WHERE ts>=? AND signal!='NONE'`, dayStart);
          const closed = await all<{ pnl_net: number }>(env.DB, `SELECT pnl_net FROM trades WHERE mode='live' AND strategy IN ('reversal_v1','reversal_v2') AND exit_ts>0 ORDER BY exit_ts DESC LIMIT 200`);
          const wins = closed.filter((t) => t.pnl_net > 0).length;
          const grossWins = closed.filter((t) => t.pnl_net > 0).reduce((a, t) => a + t.pnl_net, 0);
          const grossLosses = -closed.filter((t) => t.pnl_net < 0).reduce((a, t) => a + t.pnl_net, 0);
          const health = await reversalHealth(env, now);
          res = json({
            mode: control?.mode ?? 'off', reason: control?.disabled_reason ?? null,
            lastTs: state?.last_ts ?? null, pDir: null, pVol: null,
            confThreshold: env.REVERSAL_PRESET === 'reversal_v1' ? 0.1357 : 0.0944,
            volThreshold: env.REVERSAL_PRESET === 'reversal_v1' ? 0.60 : 0.80,
            signalsToday: signals?.n ?? 0, closedTrades: closed.length,
            winRatePct: closed.length ? wins / closed.length * 100 : 0,
            profitFactor: grossLosses > 0 ? grossWins / grossLosses : null,
            drawdownPct: 0, countTo100: closed.length,
            health,
          });
          break;
        }
        case '/api/dashboard': res = await dashboard(env, now); break;
        case '/api/chart': res = await chart(env, u, now); break;
        case '/api/trades': res = await tradesEndpoint(env, u); break;
        case '/api/reports': res = await reports(env, u); break;
        case '/api/validation': res = await validation(env, u); break;
        case '/api/settings': res = await settings(env, now); break;
        case '/api/ai/context': res = json(await buildContext(env, now)); break;
        case '/api/ai/latest': res = await aiLatest(env); break;
        case '/api/ai/shadow': res = await aiShadow(env); break;
        case '/api/ai/evaluation': res = json(await evaluation(env.DB, env.SYMBOL ?? 'XAU/USD')); break;
        case '/api/gates': res = await gatesEndpoint(env); break;
        case '/api/news-ai': res = json(await newsBookSummary(env.DB)); break;
        case '/api/events': res = await eventsList(env, now); break;
        case '/api/events/study': res = json(await eventStudy(env.DB, env.SYMBOL ?? 'XAU/USD')); break;
        default: res = err(404, 'rota inexistente');
      }
    }
    return cors(req, env, res);
  } catch (e) {
    await logEvent(env, 'error', 'unhandled', (e as Error).message ?? 'erro', { path: u.pathname }, now);
    return cors(req, env, err(500, 'erro interno'));
  }
}
