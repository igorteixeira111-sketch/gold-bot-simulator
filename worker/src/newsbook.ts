// Livro de notícias (SIMULAÇÃO). Após um evento forte, a IA lê o tipo do evento e a reação real do preço
// nos primeiros 5 minutos e decide: long, short ou none. A decisão vira uma operação VIRTUAL medida em R,
// comparada com duas regras mecânicas (seguir a reação / contrariar a reação). Nenhuma ordem sai do sistema.
import type { Env } from './env';
import { all, first, type DB } from './store';

export const NEWS_MODES = ['off', 'paper'] as const;
export type NewsMode = (typeof NEWS_MODES)[number];

export const REACTION_SEC = 300;      // janela de reação observada pela IA
export const DECIDE_WINDOW_SEC = 900; // depois disso, o evento é descartado (decisão tardia seria olhar o futuro)
export const HOLD_SEC = 3600;         // saída por tempo
export const RR = 1.5;                // alvo = 1,5 × stop
export const MIN_CONF = 0.6;          // abaixo disso a decisão vira "none"
export const COST_OZ = 0.3 + 2 * 0.1; // spread + slippage por lado (estimados, iguais aos da estratégia principal)
const MIN_STOP = 1.5;
const DEFAULT_MODEL = '@cf/meta/llama-3.1-8b-instruct';

export interface Bar { ts: number; open: number; high: number; low: number; close: number }
export type Side = 'long' | 'short';
export interface SimResult { ok: boolean; reason: 'stop' | 'target' | 'time' | 'sem_dados'; rNet: number; rGross: number; costR: number; ambiguous: boolean; exitTs: number }

/** Simula uma operação a partir da abertura da candle de entrada. Stop primeiro se stop e alvo caem na mesma candle. */
export function simulate(bars: Bar[], side: Side, entryTs: number, stopDist: number, costOz = COST_OZ): SimResult {
  const bad: SimResult = { ok: false, reason: 'sem_dados', rNet: 0, rGross: 0, costR: 0, ambiguous: false, exitTs: 0 };
  if (!(stopDist > 0) || bars.length === 0 || bars[0].ts - entryTs > 120) return bad;
  const dir = side === 'long' ? 1 : -1;
  const entry = bars[0].open;
  const stop = entry - dir * stopDist, target = entry + dir * RR * stopDist;
  const costR = costOz / stopDist;
  const fin = (price: number, reason: SimResult['reason'], ts: number, ambiguous = false): SimResult => {
    const g = ((price - entry) * dir) / stopDist;
    return { ok: true, reason, rGross: g, costR, rNet: g - costR, ambiguous, exitTs: ts };
  };
  let prev = bars[0].ts - 60;
  for (const b of bars) {
    if (b.ts - prev > 60) return bad; // buraco nos dados: não preenche
    prev = b.ts;
    const hitStop = side === 'long' ? b.low <= stop : b.high >= stop;
    const hitTarget = side === 'long' ? b.high >= target : b.low <= target;
    if (hitStop) return fin(stop, 'stop', b.ts, hitTarget);
    if (hitTarget) return fin(target, 'target', b.ts);
  }
  const last = bars[bars.length - 1];
  if (last.ts < entryTs + HOLD_SEC - 120) return bad; // janela incompleta
  return fin(last.close, 'time', last.ts);
}

// ------------------------------------------------------------ IA

const SYSTEM = `Você é um analista de mercado de ouro (XAU/USD). Um evento econômico forte dos EUA acabou de sair e você recebe: o tipo do evento, a reação real do preço nos primeiros 5 minutos e a volatilidade normal antes do evento.
Decida: long (comprar), short (vender) ou none (não operar). REGRAS: a primeira reação do ouro a notícias costuma reverter e você NÃO recebe o número divulgado nem o consenso; na dúvida responda none. Só escolha long ou short com motivo claro e confiança alta.
Responda APENAS um JSON: {"action":"long|short|none","confidence":0 a 1,"reason":"até 200 caracteres, em português"}.`;

export interface AiDecision { action: 'long' | 'short' | 'none'; confidence: number; reason: string }

export function parseDecision(text: unknown): AiDecision | null {
  if (typeof text !== 'string') return null;
  const m = /\{[\s\S]*\}/.exec(text);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]) as Record<string, unknown>;
    const a = o.action, c = Number(o.confidence);
    if (a !== 'long' && a !== 'short' && a !== 'none') return null;
    if (!Number.isFinite(c) || c < 0 || c > 1) return null;
    const reason = typeof o.reason === 'string' && o.reason.trim() ? o.reason.trim().slice(0, 200) : 'sem justificativa';
    return { action: a, confidence: c, reason };
  } catch { return null; }
}

async function askAi(env: Env, facts: Record<string, unknown>): Promise<{ d: AiDecision | null; why: string; model: string }> {
  const model = env.NEWS_AI_MODEL || DEFAULT_MODEL;
  if (!env.AI) return { d: null, why: 'ia_indisponivel', model };
  try {
    const run = env.AI.run(model, { messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: JSON.stringify(facts) }], max_tokens: 200, temperature: 0.1 });
    const out = (await Promise.race([run, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 12000))])) as { response?: unknown };
    const d = parseDecision(out?.response);
    return d ? { d, why: '', model } : { d: null, why: 'resposta_invalida', model };
  } catch (e) {
    return { d: null, why: `ia_erro: ${(e as Error).message}`.slice(0, 80), model };
  }
}

// ------------------------------------------------------------ ciclo

export async function getNewsMode(db: DB): Promise<NewsMode> {
  const r = await first<{ m: string }>(db, `SELECT news_ai_mode AS m FROM simulator_state WHERE id = 'live'`);
  return r?.m === 'off' ? 'off' : 'paper';
}

const sym = (env: Env) => env.SYMBOL ?? 'XAU/USD';

/** Reação medida só com candles já fechados; devolve null se faltarem dados reais. */
export function measure(pre: Bar[], react: Bar[], eventTs: number): { move: number; dir: 'up' | 'down' | 'flat'; stopDist: number } | null {
  if (pre.length < 40 || react.length < 4) return null;
  if (eventTs - pre[pre.length - 1].ts > 120 || eventTs + REACTION_SEC - 60 - react[react.length - 1].ts > 60) return null;
  const buckets = new Map<number, { hi: number; lo: number }>();
  for (const b of pre) {
    const k = Math.floor((b.ts - (eventTs - 3600)) / 300);
    const x = buckets.get(k);
    if (x) { x.hi = Math.max(x.hi, b.high); x.lo = Math.min(x.lo, b.low); } else buckets.set(k, { hi: b.high, lo: b.low });
  }
  if (buckets.size < 8) return null;
  const ranges = [...buckets.values()].map((v) => v.hi - v.lo);
  const stopDist = Math.max(MIN_STOP, 1.5 * (ranges.reduce((s, x) => s + x, 0) / ranges.length));
  const move = react[react.length - 1].close - pre[pre.length - 1].close;
  const dir = Math.abs(move) < 0.3 * stopDist ? 'flat' : move > 0 ? 'up' : 'down';
  return { move, dir, stopDist };
}

async function bars(db: DB, instrument: string, from: number, to: number): Promise<Bar[]> {
  return all<Bar>(db, `SELECT ts, open, high, low, close FROM candles WHERE instrument_id = ? AND ts >= ? AND ts < ? ORDER BY ts`, instrument, from, to);
}

export async function processNewsBook(env: Env, now: number): Promise<{ decided: number; settled: number }> {
  const db = env.DB, instrument = sym(env);
  const out = { decided: 0, settled: 0 };
  const mode = await getNewsMode(db);

  if (mode === 'paper') {
    const evs = await all<{ id: number; type: string; title: string; ts_utc: number; tier: string }>(db,
      `SELECT e.id, e.type, e.title, e.ts_utc, e.tier FROM news_events e
       WHERE e.weight >= 0.5 AND e.ts_utc BETWEEN ? AND ? AND NOT EXISTS (SELECT 1 FROM news_decisions d WHERE d.event_id = e.id) ORDER BY e.ts_utc LIMIT 2`,
      now - REACTION_SEC - DECIDE_WINDOW_SEC, now - REACTION_SEC);
    for (const e of evs) {
      const pre = await bars(db, instrument, e.ts_utc - 3600, e.ts_utc);
      const react = await bars(db, instrument, e.ts_utc, e.ts_utc + REACTION_SEC);
      const m = measure(pre, react, e.ts_utc);
      const entryTs = (Math.floor(now / 60) + 1) * 60; // abre depois da decisão: nunca no preço que a IA já viu
      const late = now > e.ts_utc + REACTION_SEC + 600;
      if (!m && !late) continue; // dados ainda chegando; tenta no próximo ciclo
      let action: 'long' | 'short' | 'none' = 'none', confidence: number | null = null, reason = 'sem_dados', model: string | null = null;
      if (m) {
        const ai = await askAi(env, {
          evento: e.title, tipo: e.type, classe: e.tier, reacao_5min_usd: Math.round(m.move * 100) / 100, direcao_reacao: m.dir,
          volatilidade_normal_usd: Math.round(m.stopDist / 1.5 * 100) / 100, minutos_desde_o_evento: Math.round((now - e.ts_utc) / 60),
        });
        model = ai.model;
        if (!ai.d) reason = ai.why;
        else { confidence = ai.d.confidence; reason = ai.d.reason; action = ai.d.confidence >= MIN_CONF ? ai.d.action : 'none'; if (action === 'none' && ai.d.action !== 'none') reason = `confiança baixa (${ai.d.confidence}): ${ai.d.reason}`.slice(0, 200); }
      }
      await db.prepare(
        `INSERT OR IGNORE INTO news_decisions (event_id, event_type, event_title, event_ts, tier, decided_at, entry_ts, model, action, confidence, reason, reaction_dir, move_usd, stop_dist, status)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(e.id, e.type, e.title, e.ts_utc, e.tier, now, entryTs, model, action, confidence, reason, m?.dir ?? null, m?.move ?? null, m?.stopDist ?? null, m ? 'open' : 'sem_dados').run();
      out.decided++;
    }
  }

  // liquidação: só depois que a janela de 60 min fechou, com candles reais armazenados
  const open = await all<{ id: number; entry_ts: number; action: string; reaction_dir: string | null; stop_dist: number }>(db,
    `SELECT id, entry_ts, action, reaction_dir, stop_dist FROM news_decisions WHERE status = 'open' AND entry_ts + ? + 180 <= ? ORDER BY entry_ts LIMIT 3`, HOLD_SEC, now);
  for (const d of open) {
    const bs = await bars(db, instrument, d.entry_ts, d.entry_ts + HOLD_SEC);
    const run = (s: Side | null) => (s ? simulate(bs, s, d.entry_ts, d.stop_dist) : null);
    const ai = run(d.action === 'long' || d.action === 'short' ? d.action : null);
    const fol = run(d.reaction_dir === 'up' ? 'long' : d.reaction_dir === 'down' ? 'short' : null);
    const fad = run(d.reaction_dir === 'up' ? 'short' : d.reaction_dir === 'down' ? 'long' : null);
    const need = [ai, fol, fad].filter((x): x is SimResult => x !== null);
    const noData = need.length > 0 && need.some((x) => !x.ok);
    await db.prepare(`UPDATE news_decisions SET status = ?, ai_r = ?, ai_exit = ?, follow_r = ?, fade_r = ?, settled_at = ? WHERE id = ?`)
      .bind(noData ? 'sem_dados' : 'settled', ai?.ok ? ai.rNet : null, ai?.ok ? ai.reason : null, fol?.ok ? fol.rNet : null, fad?.ok ? fad.rNet : null, now, d.id).run();
    out.settled++;
  }
  return out;
}

// ------------------------------------------------------------ resumo público

interface Agg { n: number; wins: number; sumR: number }
const add = (a: Agg, r: number | null) => { if (r !== null) { a.n++; a.sumR += r; if (r > 0) a.wins++; } };
const fmt = (a: Agg) => ({ trades: a.n, winRate: a.n ? a.wins / a.n : null, avgR: a.n ? a.sumR / a.n : null, totalR: a.sumR });

export async function newsBookSummary(db: DB): Promise<Record<string, unknown>> {
  const mode = await getNewsMode(db);
  const rows = await all<Record<string, unknown>>(db,
    `SELECT id, event_type, event_title, event_ts, tier, decided_at, entry_ts, model, action, confidence, reason, reaction_dir, move_usd, stop_dist, status, ai_r, ai_exit, follow_r, fade_r
     FROM news_decisions ORDER BY event_ts DESC LIMIT 100`);
  const ai: Agg = { n: 0, wins: 0, sumR: 0 }, fol: Agg = { n: 0, wins: 0, sumR: 0 }, fad: Agg = { n: 0, wins: 0, sumR: 0 };
  let none = 0;
  for (const r of rows) {
    if (r.status !== 'settled') continue;
    if (r.action === 'none') none++;
    add(ai, r.ai_r as number | null); add(fol, r.follow_r as number | null); add(fad, r.fade_r as number | null);
  }
  return {
    mode, decisions: rows.length, settledWithoutTrade: none,
    results: { ia: fmt(ai), seguirReacao: fmt(fol), contrariarReacao: fmt(fad) },
    recent: rows.slice(0, 15),
    note: 'Resultados em R, depois dos custos estimados. Operações virtuais, sem ordens reais. Com poucos eventos por mês, a amostra demora a ser relevante; compare a IA com as duas regras mecânicas.',
  };
}
