// Camada externa de análise/veto e calendário; sinais numéricos M1 são calculados no motor.
import type { Env } from './env';
import { all, first, type DB } from './store';

export const AI_MODES = ['off', 'shadow', 'active'] as const;
export type AiMode = (typeof AI_MODES)[number];
export const AI_VALIDITY_SEC = 1800;      // uma análise vale 30 min
export const BLACKOUT_BEFORE_SEC = 900;   // 15 min antes
export const BLACKOUT_AFTER_SEC = 1800;   // 30 min depois
const NEUTRAL_BAND_USD = 0.5;             // movimento < 0,50 USD em 60 min = "neutro" na avaliação

export const TIER_WEIGHT: Record<string, number> = { A: 1.0, B: 0.5, C: 0.2, D: 0.2 };

const REGIMES = ['trend_up', 'trend_down', 'range', 'volatile', 'unclear'];
const RISKS = ['low', 'medium', 'high'];
const BIASES = ['up', 'down', 'neutral'];
const NEWS_RISKS = ['none', 'low', 'high'];

export interface AnalysisInput {
  asOfTs: number; model: string; promptVersion: string; regime: string; riskLevel: string; bias: string;
  confidence: number; newsRisk: string; veto: boolean; timingDecision: 'now' | 'wait'; timingReason: string;
  tradeDecision: 'long' | 'short' | 'none'; tradePattern: string; tradeReason: string;
  summary: string; inputHash: string | null;
}

/** Validação estrita: só campos conhecidos, enums fechados, limites de tamanho. */
export function validateAnalysis(body: Record<string, unknown>, now: number): { ok: true; value: AnalysisInput } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const allowed = new Set(['as_of_ts', 'model', 'prompt_version', 'regime', 'risk_level', 'bias', 'confidence', 'news_risk', 'veto', 'timing_decision', 'timing_reason', 'trade_decision', 'trade_pattern', 'trade_reason', 'summary', 'input_hash']);
  for (const k of Object.keys(body)) if (!allowed.has(k)) errors.push(`campo desconhecido: ${k}`);
  const asOf = body.as_of_ts;
  if (typeof asOf !== 'number' || !Number.isInteger(asOf) || asOf > now + 60 || asOf < now - 3600) errors.push('as_of_ts deve ser inteiro (epoch s) dentro da última hora');
  const str = (k: string, max: number, re?: RegExp) => {
    const v = body[k];
    if (typeof v !== 'string' || v.length < 1 || v.length > max || (re && !re.test(v))) { errors.push(`${k} inválido`); return ''; }
    return v;
  };
  const en = (k: string, set: string[]) => {
    const v = body[k];
    if (typeof v !== 'string' || !set.includes(v)) { errors.push(`${k} deve ser um de: ${set.join(', ')}`); return ''; }
    return v;
  };
  const model = str('model', 64, /^[A-Za-z0-9._\/:-]+$/);
  const promptVersion = str('prompt_version', 32, /^[A-Za-z0-9._-]+$/);
  const regime = en('regime', REGIMES), riskLevel = en('risk_level', RISKS), bias = en('bias', BIASES), newsRisk = en('news_risk', NEWS_RISKS);
  const conf = body.confidence;
  if (typeof conf !== 'number' || !(conf >= 0 && conf <= 1)) errors.push('confidence deve estar entre 0 e 1');
  if (typeof body.veto !== 'boolean') errors.push('veto deve ser booleano');
  const timingDecision = body.timing_decision === undefined
    ? ((body.veto === true ? 'wait' : 'now') as 'now' | 'wait')
    : body.timing_decision;
  if (timingDecision !== 'now' && timingDecision !== 'wait') errors.push('timing_decision deve ser now ou wait');
  if (body.timing_decision !== undefined && body.veto !== (timingDecision === 'wait')) errors.push('veto deve corresponder a timing_decision');
  const timingReason = body.timing_reason === undefined
    ? (typeof body.summary === 'string' ? body.summary : '')
    : str('timing_reason', 300);
  if (!timingReason.trim()) errors.push('timing_reason inválido');
  const summary = str('summary', 400);
  const tradeDecision = body.trade_decision === undefined ? 'none' : en('trade_decision', ['long', 'short', 'none']);
  const tradePattern = body.trade_pattern === undefined ? 'não informado' : str('trade_pattern', 80);
  const tradeReason = body.trade_reason === undefined ? summary : str('trade_reason', 300);
  if (!tradePattern.trim()) errors.push('trade_pattern inválido');
  if (!tradeReason.trim()) errors.push('trade_reason inválido');
  if (tradeDecision !== 'none' && typeof conf === 'number' && conf >= 0 && conf < 0.65) errors.push('sinais direcionais exigem confiança mínima de 0,65');
  if (tradeDecision !== 'none' && (timingDecision !== 'now' || body.veto === true || riskLevel === 'high')) errors.push('sinal direcional incompatível com veto, espera ou risco alto');
  let inputHash: string | null = null;
  if (body.input_hash !== undefined) { const h = str('input_hash', 64, /^[a-f0-9]{16,64}$/); inputHash = h || null; }
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: {
    asOfTs: asOf as number, model, promptVersion, regime, riskLevel, bias, confidence: conf as number, newsRisk,
    veto: body.veto as boolean, timingDecision: timingDecision as 'now' | 'wait', timingReason, summary, inputHash,
    tradeDecision: tradeDecision as AnalysisInput['tradeDecision'], tradePattern, tradeReason,
  } };
}

export async function getAiMode(db: DB): Promise<AiMode> {
  const r = await first<{ ai_mode: string }>(db, `SELECT ai_mode FROM simulator_state WHERE id = 'live'`);
  return (AI_MODES as readonly string[]).includes(r?.ai_mode ?? '') ? (r!.ai_mode as AiMode) : 'shadow';
}

// ------------------------------------------------------------ notícias

export interface NewsEvent { id: number; type: string; title: string; ts_utc: number; tier: string; weight: number; source: string; actual: number | null; consensus: number | null; prior: number | null }

export interface EventInput { type: string; title: string; tsUtc: number; tier: string; weight: number; source: 'manual' | 'BLS' | 'FOMC'; actual: number | null; consensus: number | null; prior: number | null }

export function validateEvents(list: unknown, parse: (s: string | null) => number | null): { ok: true; events: EventInput[] } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!Array.isArray(list) || list.length < 1 || list.length > 100) return { ok: false, errors: ['events deve ser lista de 1 a 100 itens'] };
  const out: EventInput[] = [];
  list.forEach((e, i) => {
    const p = `events[${i}]`;
    if (!e || typeof e !== 'object') { errors.push(`${p} inválido`); return; }
    const o = e as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!['type', 'title', 'ts_utc', 'tier', 'weight', 'source', 'actual', 'consensus', 'prior'].includes(k)) errors.push(`${p}: campo desconhecido ${k}`);
    const type = typeof o.type === 'string' && /^[A-Za-z0-9_.-]{2,40}$/.test(o.type) ? o.type : (errors.push(`${p}.type inválido`), '');
    const title = typeof o.title === 'string' && o.title.length >= 2 && o.title.length <= 120 ? o.title : (errors.push(`${p}.title inválido`), '');
    const ts = typeof o.ts_utc === 'number' ? o.ts_utc : typeof o.ts_utc === 'string' ? parse(o.ts_utc) : null;
    if (ts === null || !Number.isFinite(ts) || ts < 946684800 || ts > 4102444800) errors.push(`${p}.ts_utc inválido`);
    const tier = typeof o.tier === 'string' && 'ABCD'.includes(o.tier) && o.tier.length === 1 ? o.tier : (errors.push(`${p}.tier deve ser A, B, C ou D`), 'C');
    let weight = TIER_WEIGHT[tier];
    if (o.weight !== undefined) { if (typeof o.weight === 'number' && o.weight >= 0 && o.weight <= 1) weight = o.weight; else errors.push(`${p}.weight deve estar entre 0 e 1`); }
    const source = o.source === undefined ? 'manual' : o.source;
    if (source !== 'manual' && source !== 'BLS' && source !== 'FOMC') errors.push(`${p}.source deve ser manual, BLS ou FOMC`);
    const num = (k: string): number | null => {
      const v = o[k];
      if (v === undefined || v === null) return null;
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      errors.push(`${p}.${k} deve ser número`); return null;
    };
    out.push({ type, title, tsUtc: ts ?? 0, tier, weight, source: source as EventInput['source'], actual: num('actual'), consensus: num('consensus'), prior: num('prior') });
  });
  return errors.length ? { ok: false, errors } : { ok: true, events: out };
}

export async function upsertEvents(db: DB, events: EventInput[], now: number): Promise<void> {
  await db.batch(events.map((e) => db.prepare(
    `INSERT INTO news_events (type, title, ts_utc, tier, weight, source, actual, consensus, prior, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(type, ts_utc) DO UPDATE SET title = excluded.title, tier = excluded.tier, weight = excluded.weight, source = excluded.source, actual = excluded.actual, consensus = excluded.consensus, prior = excluded.prior`)
    .bind(e.type, e.title, e.tsUtc, e.tier, e.weight, e.source, e.actual, e.consensus, e.prior, now)));
}

/** Eventos relevantes (peso >= 0,5) que podem afetar o intervalo [from, to]. */
export async function blackoutEvents(db: DB, from: number, to: number): Promise<number[]> {
  const rows = await all<{ ts_utc: number }>(db, `SELECT ts_utc FROM news_events WHERE weight >= 0.5 AND ts_utc >= ? AND ts_utc <= ? ORDER BY ts_utc`, from - BLACKOUT_AFTER_SEC, to + BLACKOUT_BEFORE_SEC);
  return rows.map((r) => r.ts_utc);
}
/** O sinal nasce no fechamento do candle t, ou seja, em t+60. */
export const inBlackout = (events: number[], signalTime: number): boolean =>
  events.some((e) => signalTime >= e - BLACKOUT_BEFORE_SEC && signalTime <= e + BLACKOUT_AFTER_SEC);

export interface StoredAnalysis {
  as_of_ts: number; created_at?: number; veto: number; summary: string; timing_reason?: string;
  regime: string; risk_level: string; confidence?: number; trade_decision?: string; trade_pattern?: string; trade_reason?: string;
}
export async function recentAnalyses(db: DB, instrument: string, from: number, to: number): Promise<StoredAnalysis[]> {
  return all<StoredAnalysis>(db, `SELECT as_of_ts, created_at, veto, summary, CASE WHEN timing_decision = 'unavailable' THEN summary ELSE timing_reason END AS timing_reason, regime, risk_level, confidence, trade_decision, trade_pattern, trade_reason FROM ai_analyses WHERE instrument_id = ? AND as_of_ts >= ? AND as_of_ts <= ? ORDER BY as_of_ts`,
    instrument, from - AI_VALIDITY_SEC, to);
}
function analysisAt(analyses: StoredAnalysis[], signalTime: number): StoredAnalysis | undefined {
  let best: StoredAnalysis | undefined;
  for (const a of analyses) {
    const availableAt = a.created_at ?? a.as_of_ts;
    if (a.as_of_ts <= signalTime && availableAt <= signalTime && signalTime - a.as_of_ts <= AI_VALIDITY_SEC) best = a;
  }
  return best;
}
/** Ponto-no-tempo: só usa análises já existentes no momento do sinal e ainda válidas. */
export function vetoFor(analyses: StoredAnalysis[], signalTime: number, mode: AiMode): { veto: boolean; mode: 'shadow' | 'active'; reason: string } | undefined {
  if (mode === 'off') return undefined;
  const best = analysisAt(analyses, signalTime);
  if (!best) {
    return undefined;
  }
  const riskVeto = mode === 'active' && best.risk_level === 'high';
  const reason = best.veto === 1 ? best.timing_reason ?? best.summary : riskVeto ? 'risco alto informado pela IA' : best.timing_reason ?? best.summary;
  return { veto: best.veto === 1 || riskVeto, mode, reason: reason.slice(0, 120) };
}
export function tradeSignalFor(
  analyses: StoredAnalysis[], signalTime: number, mode: AiMode,
): { mode: 'shadow' | 'active'; side: 'long' | 'short' | null; pattern: string; reason: string; confidence: number } | undefined {
  if (mode === 'off') return undefined;
  const best = analysisAt(analyses, signalTime);
  if (!best) return mode === 'active'
    ? { mode, side: null, pattern: 'indisponível', reason: 'análise ausente ou vencida', confidence: 0 }
    : undefined;
  const decision = best.trade_decision;
  return {
    mode, side: decision === 'long' || decision === 'short' ? decision : null,
    pattern: best.trade_pattern ?? 'não informado', reason: best.trade_reason ?? best.summary,
    confidence: best.confidence ?? 0,
  };
}

// ------------------------------------------------------------ contexto, avaliação, estudo

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Contexto compacto e point-in-time para a IA: apenas candles reais já armazenados. */
export async function buildContext(env: Env, now: number): Promise<Record<string, unknown>> {
  const db = env.DB;
  const inst = env.SYMBOL ?? 'XAU/USD';
  const rows = await all<{ ts: number; open: number; high: number; low: number; close: number }>(
    db, `SELECT ts, open, high, low, close FROM (SELECT ts, open, high, low, close FROM candles WHERE instrument_id = ? ORDER BY ts DESC LIMIT 300) ORDER BY ts`, inst);
  const events = await all<NewsEvent>(db, `SELECT id, type, title, ts_utc, tier, weight, source, actual, consensus, prior FROM news_events WHERE ts_utc BETWEEN ? AND ? ORDER BY ts_utc`, now - 7200, now + 86400);
  const mode = await getAiMode(db);
  if (rows.length < 30) return { instrument: inst, as_of_ts: now, ready: false, reason: 'candles insuficientes', events, ai_mode: mode };
  const last = rows[rows.length - 1];
  const m5: { ts: number; o: number; h: number; l: number; c: number }[] = [];
  for (const c of rows) {
    const b = c.ts - (c.ts % 300);
    const cur = m5[m5.length - 1];
    if (cur && cur.ts === b) { cur.h = Math.max(cur.h, c.high); cur.l = Math.min(cur.l, c.low); cur.c = c.close; }
    else m5.push({ ts: b, o: c.open, h: c.high, l: c.low, c: c.close });
  }
  const bars = m5.slice(-36).map((b) => ({ ts: b.ts, o: r2(b.o), h: r2(b.h), l: r2(b.l), c: r2(b.c) }));
  let atr = 0;
  const tr = m5.slice(-15).map((b, i, a) => (i === 0 ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - a[i - 1].c), Math.abs(b.l - a[i - 1].c))));
  if (tr.length > 1) atr = tr.slice(1).reduce((s, x) => s + x, 0) / (tr.length - 1);
  const k = 2 / 51;
  let ema = rows[0].close;
  for (const c of rows) ema = c.close * k + ema * (1 - k);
  const dayStartTs = last.ts - (last.ts % 86400);
  const today = rows.filter((c) => c.ts >= dayStartTs);
  const live = await first<{ enabled: number; paused: number }>(db, `SELECT enabled, paused FROM simulator_state WHERE id = 'live'`);
  return {
    ready: true, instrument: inst, as_of_ts: last.ts + 60, last_close: r2(last.close), candle_age_sec: now - (last.ts + 60),
    m5_bars: bars, atr_m5_14: r2(atr), ema50_m1: r2(ema),
    day_high: r2(Math.max(...today.map((c) => c.high))), day_low: r2(Math.min(...today.map((c) => c.low))),
    events: events.map((e) => ({ type: e.type, title: e.title, ts_utc: e.ts_utc, tier: e.tier, weight: e.weight, source: e.source, minutes_from_now: Math.round((e.ts_utc - now) / 60) })),
    simulator: { enabled: !!live?.enabled, paused: !!live?.paused }, ai_mode: mode,
    note: 'Dados reais armazenados, sem preenchimento. Sem bid/ask nem volume.',
  };
}

export async function latestAnalysis(db: DB, instrument: string): Promise<Record<string, unknown> | null> {
  return first(db, `SELECT id, as_of_ts, created_at, model, prompt_version, ai_mode, regime, risk_level, bias, confidence, news_risk, veto, timing_decision, timing_reason, trade_decision, trade_pattern, trade_reason, summary FROM ai_analyses WHERE instrument_id = ? ORDER BY as_of_ts DESC LIMIT 1`, instrument);
}

/** Avaliação FORWARD (só análises já gravadas, contra o que realmente aconteceu depois). Nada de backtest com LLM (vazamento). */
export async function evaluation(db: DB, instrument: string): Promise<Record<string, unknown>> {
  const lastC = await first<{ ts: number }>(db, 'SELECT MAX(ts) AS ts FROM candles WHERE instrument_id = ?', instrument);
  const latest = lastC?.ts ?? 0;
  const total = (await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM ai_analyses WHERE instrument_id = ?', instrument))?.n ?? 0;
  const rows = await all<{ id: number; bias: string; risk_level: string; veto: number; timing_decision: string; prompt_version: string; c0: number | null; c60: number | null; range60: number | null; n: number }>(db,
    `SELECT a.id, a.bias, a.risk_level, a.veto, a.timing_decision, a.prompt_version,
      (SELECT close FROM candles WHERE instrument_id = a.instrument_id AND ts < a.as_of_ts ORDER BY ts DESC LIMIT 1) AS c0,
      (SELECT close FROM candles WHERE instrument_id = a.instrument_id AND ts < a.as_of_ts + 3600 ORDER BY ts DESC LIMIT 1) AS c60,
      (SELECT MAX(high) - MIN(low) FROM candles WHERE instrument_id = a.instrument_id AND ts >= a.as_of_ts AND ts < a.as_of_ts + 3600) AS range60,
      (SELECT COUNT(*) FROM candles WHERE instrument_id = a.instrument_id AND ts >= a.as_of_ts AND ts < a.as_of_ts + 3600) AS n
     FROM ai_analyses a WHERE a.instrument_id = ? AND a.as_of_ts + 3600 <= ? ORDER BY a.as_of_ts DESC LIMIT 400`, instrument, latest);
  const ok = rows.filter((r) => r.c0 !== null && r.c60 !== null && r.n >= 50);
  const timingRows = ok.filter((r) => r.prompt_version === 'v2' && (r.timing_decision === 'now' || r.timing_decision === 'wait'));
  const timingSummary = (decision: 'now' | 'wait') => {
    const selected = timingRows.filter((r) => r.timing_decision === decision && r.range60 !== null);
    return { evaluated: selected.length, avgNext60mRangeUsd: selected.length ? r2(selected.reduce((sum, r) => sum + r.range60!, 0) / selected.length) : null };
  };
  let dirN = 0, dirHit = 0, ups = 0;
  const risk: Record<string, { n: number; sum: number }> = { low: { n: 0, sum: 0 }, medium: { n: 0, sum: 0 }, high: { n: 0, sum: 0 } };
  for (const r of ok) {
    const mv = r.c60! - r.c0!;
    const real = Math.abs(mv) < NEUTRAL_BAND_USD ? 'neutral' : mv > 0 ? 'up' : 'down';
    if (r.bias !== 'neutral') { dirN++; if (r.bias === real) dirHit++; }
    if (real === 'up') ups++;
    if (r.range60 !== null) { risk[r.risk_level].n++; risk[r.risk_level].sum += r.range60; }
  }
  const shadow = await all<{ n: number; trades: number; pnl: number | null }>(db,
    `SELECT COUNT(DISTINCT s.id) AS n, COUNT(t.id) AS trades, SUM(t.pnl_net) AS pnl FROM signals s
     LEFT JOIN trades t ON t.mode = s.mode AND t.run_id = s.run_id AND t.instrument_id = s.instrument_id AND t.side = s.side AND t.entry_ts = s.candle_ts + 60
     WHERE s.shadow IS NOT NULL AND s.mode = 'live'`);
  return {
    totalAnalyses: total, evaluated: ok.length, timingEvaluated: timingRows.length,
    timingOutcomes: { now: timingSummary('now'), wait: timingSummary('wait') },
    direction: { calls: dirN, hits: dirHit, hitRate: dirN ? dirHit / dirN : null, baselineUpShare: ok.length ? ups / ok.length : null, neutralBandUsd: NEUTRAL_BAND_USD },
    riskVsRealizedRange60: Object.fromEntries(Object.entries(risk).map(([k, v]) => [k, { n: v.n, avgRangeUsd: v.n ? r2(v.sum / v.n) : null }])),
    shadowVetoes: { signals: shadow[0]?.n ?? 0, tradesThatWouldBeBlocked: shadow[0]?.trades ?? 0, pnlOfThoseTrades: shadow[0]?.pnl ?? null },
    note: 'Avaliação somente forward. A amplitude seguinte é descritiva, não prova que esperar foi melhor nem indica um horário futuro ótimo. Amostra pequena não prova nada.',
  };
}

/** Estudo de eventos: razão de volatilidade 30 min depois / 30 min antes e |movimento| em 5/15/60 min, por tipo. */
export async function eventStudy(db: DB, instrument: string): Promise<Record<string, unknown>> {
  const lastC = await first<{ ts: number }>(db, 'SELECT MAX(ts) AS ts FROM candles WHERE instrument_id = ?', instrument);
  const latest = lastC?.ts ?? 0;
  const q = (off: number) => `(SELECT close FROM candles WHERE instrument_id = ?1 AND ts < e.ts_utc + ${off} ORDER BY ts DESC LIMIT 1)`;
  const rows = await all<{ type: string; tier: string; ts_utc: number; pre: number | null; post: number | null; npre: number; npost: number; c0: number | null; c5: number | null; c15: number | null; c60: number | null }>(db,
    `SELECT e.type, e.tier, e.ts_utc,
      (SELECT MAX(high) - MIN(low) FROM candles WHERE instrument_id = ?1 AND ts >= e.ts_utc - 1800 AND ts < e.ts_utc) AS pre,
      (SELECT MAX(high) - MIN(low) FROM candles WHERE instrument_id = ?1 AND ts >= e.ts_utc AND ts < e.ts_utc + 1800) AS post,
      (SELECT COUNT(*) FROM candles WHERE instrument_id = ?1 AND ts >= e.ts_utc - 1800 AND ts < e.ts_utc) AS npre,
      (SELECT COUNT(*) FROM candles WHERE instrument_id = ?1 AND ts >= e.ts_utc AND ts < e.ts_utc + 1800) AS npost,
      ${q(0)} AS c0, ${q(300)} AS c5, ${q(900)} AS c15, ${q(3600)} AS c60
     FROM news_events e WHERE e.weight >= 0.2 AND e.ts_utc + 3600 <= ?2 ORDER BY e.ts_utc DESC LIMIT 30`, instrument, latest);
  const by = new Map<string, { tier: string; ratios: number[]; m5: number[]; m15: number[]; m60: number[] }>();
  let used = 0;
  for (const r of rows) {
    if (r.npre < 20 || r.npost < 20 || !r.pre || r.post === null || r.c0 === null) continue; // exige candles reais suficientes; não preenche buracos
    used++;
    const g = by.get(r.type) ?? { tier: r.tier, ratios: [], m5: [], m15: [], m60: [] };
    g.ratios.push(r.post / r.pre);
    if (r.c5 !== null) g.m5.push(Math.abs(r.c5 - r.c0));
    if (r.c15 !== null) g.m15.push(Math.abs(r.c15 - r.c0));
    if (r.c60 !== null) g.m60.push(Math.abs(r.c60 - r.c0));
    by.set(r.type, g);
  }
  const avg = (a: number[]) => (a.length ? r2(a.reduce((s, x) => s + x, 0) / a.length) : null);
  const med = (a: number[]) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return r2(s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2); };
  return {
    eventsConsidered: rows.length, eventsUsed: used,
    byType: [...by.entries()].map(([type, g]) => ({ type, tier: g.tier, n: g.ratios.length, medianVolRatio: med(g.ratios), meanAbsMove5m: avg(g.m5), meanAbsMove15m: avg(g.m15), meanAbsMove60m: avg(g.m60) })),
    note: 'Razão de volatilidade = amplitude (máx−mín) 30 min depois / 30 min antes. Amostras pequenas: descritivo, sem significância estatística. Limitado aos 30 eventos mais recentes.',
  };
}
