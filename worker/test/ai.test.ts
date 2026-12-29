// Testes de IA (analista), notícias e modos shadow/active. Dados SINTÉTICOS de teste.
import { beforeEach, describe, expect, it } from 'vitest';
import { handleRequest, type Deps } from '../src/api';
import { _resetRateLimits } from '../src/auth';
import { inBlackout, tradeSignalFor, validateAnalysis, vetoFor } from '../src/ai';
import { runCycle } from '../src/ingest';
import { ensureInit } from '../src/store';
import { D0, FakeProvider, breakoutDay, enableSim, makeEnv } from './fixtures';

const T = (h: number, m = 0) => D0 + (h * 60 + m) * 60;
const NOW = T(10) + 65;
const BASE = 'https://api.test';

function setup() {
  const { env, d1 } = makeEnv();
  const p = new FakeProvider(breakoutDay());
  p.now = NOW;
  const deps: Deps = { provider: () => p, now: () => NOW };
  let n = 0;
  const call = (method: string, path: string, o: { token?: string; body?: unknown } = {}) => {
    const headers: Record<string, string> = { 'CF-Connecting-IP': `10.1.0.${++n}` };
    if (o.token) headers.Authorization = `Bearer ${o.token}`;
    const init: RequestInit = { method, headers };
    if (o.body !== undefined) init.body = JSON.stringify(o.body);
    return handleRequest(new Request(BASE + path, init), env, deps);
  };
  return { env, d1, p, call };
}
async function admin(s: ReturnType<typeof setup>) {
  const r = await handleRequest(new Request(BASE + '/api/admin/bootstrap', { method: 'POST', headers: { 'X-Setup-Token': 'setup-secret-123', 'CF-Connecting-IP': '9.9.9.9' }, body: JSON.stringify({ username: 'admin' }) }), s.env, { provider: () => s.p, now: () => NOW });
  return ((await r.json()) as { token: string }).token;
}
const goodAnalysis = (over: Record<string, unknown> = {}) => ({
  as_of_ts: NOW - 30, model: 'openai/gpt-4o-mini', prompt_version: 'v1', regime: 'range', risk_level: 'medium', bias: 'neutral',
  confidence: 0.4, news_risk: 'none', timing_decision: 'now', timing_reason: 'Sem evento próximo (teste sintético).', veto: false,
  trade_decision: 'none', trade_pattern: 'none', trade_reason: 'Sem padrão claro.', summary: 'teste sintético', ...over,
});

async function liveDay(env: any, p: FakeProvider, from: number, to: number) {
  for (let t = from; t < to; t += 60) { p.now = t + 5; await runCycle(env, p, t + 65); }
}

beforeEach(() => _resetRateLimits());

describe('validação das análises da IA', () => {
  it('aceita análise válida e rejeita enum, campo extra, confiança e janela de tempo', () => {
    expect(validateAnalysis(goodAnalysis(), NOW).ok).toBe(true);
    expect(validateAnalysis(goodAnalysis({ bias: 'comprar' }), NOW).ok).toBe(false);
    expect(validateAnalysis(goodAnalysis({ confidence: 1.5 }), NOW).ok).toBe(false);
    expect(validateAnalysis(goodAnalysis({ order: 'BUY' }), NOW).ok).toBe(false); // a IA não ordena nada
    expect(validateAnalysis(goodAnalysis({ as_of_ts: NOW - 99999 }), NOW).ok).toBe(false);
    expect(validateAnalysis(goodAnalysis({ as_of_ts: NOW + 9999 }), NOW).ok).toBe(false);
    expect(validateAnalysis(goodAnalysis({ summary: 'x'.repeat(401) }), NOW).ok).toBe(false);
    expect(validateAnalysis(goodAnalysis({ veto: 'sim' }), NOW).ok).toBe(false);
    expect(validateAnalysis(goodAnalysis({ timing_decision: 'later' }), NOW).ok).toBe(false);
    expect(validateAnalysis(goodAnalysis({ timing_decision: 'wait', veto: false }), NOW).ok).toBe(false);
    expect(validateAnalysis(goodAnalysis({ trade_decision: 'buy' }), NOW).ok).toBe(false);
    expect(validateAnalysis(goodAnalysis({ trade_decision: 'long' }), NOW).ok).toBe(false);
    expect(validateAnalysis(goodAnalysis({ trade_decision: 'long', confidence: 0.8 }), NOW).ok).toBe(true);
    expect(validateAnalysis(goodAnalysis({ trade_decision: 'short', confidence: 0.8, risk_level: 'high' }), NOW).ok).toBe(false);
    expect(validateAnalysis(goodAnalysis({ timing_reason: 'x'.repeat(301) }), NOW).ok).toBe(false);
  });
});

describe('janela de notícias e veto ponto-no-tempo', () => {
  it('blackout: 15 min antes até 30 min depois', () => {
    const ev = [1000000];
    expect(inBlackout(ev, 1000000 - 901)).toBe(false);
    expect(inBlackout(ev, 1000000 - 900)).toBe(true);
    expect(inBlackout(ev, 1000000 + 1800)).toBe(true);
    expect(inBlackout(ev, 1000000 + 1801)).toBe(false);
  });
  it('veto só usa análise já existente e ainda válida (30 min); sem IA remota a análise numérica continua livre', () => {
    const a = [{ as_of_ts: 1000, veto: 1, summary: 's', timing_reason: 'aguardar evento', regime: 'range', risk_level: 'high' }];
    expect(vetoFor(a, 999, 'active')).toBeUndefined();             // sem análise externa: não impede o sinal quantitativo
    expect(vetoFor(a, 1000 + 1801, 'active')).toBeUndefined();     // análise vencida
    expect(vetoFor(a, 1500, 'active')?.veto).toBe(true);
    expect(vetoFor(a, 1500, 'active')?.reason).toBe('aguardar evento');
    expect(vetoFor(a, 1500, 'off')).toBeUndefined();
    expect(vetoFor([], 1500, 'shadow')).toBeUndefined();
  });
  it('sinal direcional só fica disponível depois da gravação da análise', () => {
    const analyses = [{
      as_of_ts: 1000, created_at: 1100, veto: 0, summary: 's', regime: 'trend_up', risk_level: 'medium',
      confidence: 0.8, trade_decision: 'long', trade_pattern: 'engolfo de alta', trade_reason: 'Fechamento acima da máxima anterior.',
    }];
    expect(tradeSignalFor(analyses, 1099, 'active')?.side).toBeNull();
    expect(tradeSignalFor(analyses, 1100, 'active')).toMatchObject({ side: 'long', pattern: 'engolfo de alta', confidence: 0.8 });
    expect(tradeSignalFor(analyses, 1100 + 1801, 'active')?.side).toBeNull();
  });
});

describe('API de IA e notícias', () => {
  it('analista: token restrito só envia análises; admin cria e gira o token', async () => {
    const s = setup();
    const tk = await admin(s);
    const r = await s.call('POST', '/api/admin/ai/analyst-token', { token: tk });
    expect(r.status).toBe(201);
    const an = ((await r.json()) as { token: string }).token;
    expect((await s.call('POST', '/api/admin/ai/analyses', { token: an, body: goodAnalysis() })).status).toBe(201);
    expect((await s.call('POST', '/api/admin/ai/analyses', { token: an, body: goodAnalysis() })).status).toBe(200); // idempotente
    expect((await s.call('GET', '/api/admin/whoami', { token: an })).status).toBe(403);
    expect((await s.call('POST', '/api/admin/simulator/enable', { token: an })).status).toBe(403);
    expect((await s.call('POST', '/api/admin/ai/mode', { token: an, body: { mode: 'off' } })).status).toBe(403);
    expect((await s.call('POST', '/api/admin/events', { token: an, body: { events: [{ type: 'CPI', title: 'CPI (TESTE)', ts_utc: NOW + 7200, tier: 'A' }] } })).status).toBe(201); // o analista também alimenta o calendário
    expect((await s.call('POST', '/api/admin/versions', { token: an, body: { params: {} } })).status).toBe(403);
    // girar revoga o anterior
    const r2 = await s.call('POST', '/api/admin/ai/analyst-token', { token: tk });
    const an2 = ((await r2.json()) as { token: string }).token;
    expect((await s.call('POST', '/api/admin/ai/analyses', { token: an, body: goodAnalysis({ as_of_ts: NOW - 60 }) })).status).toBe(401);
    expect((await s.call('POST', '/api/admin/ai/analyses', { token: an2, body: goodAnalysis({ as_of_ts: NOW - 60 }) })).status).toBe(201);
    expect((await s.call('POST', '/api/admin/ai/analyses', { body: goodAnalysis() })).status).toBe(401);
  });

  it('análise inválida → 400; latest mostra a última e o modo padrão é shadow', async () => {
    const s = setup();
    const tk = await admin(s);
    expect((await s.call('POST', '/api/admin/ai/analyses', { token: tk, body: goodAnalysis({ regime: 'x' }) })).status).toBe(400);
    await s.call('POST', '/api/admin/ai/analyses', { token: tk, body: goodAnalysis() });
    const j = (await (await s.call('GET', '/api/ai/latest')).json()) as any;
    expect(j.mode).toBe('shadow');
    expect(j.latest.bias).toBe('neutral');
    expect(j.latest.timing_decision).toBe('now');
  });

  it('modo ativo exige confirmação, mas não exige período de teste; off/shadow livres', async () => {
    const s = setup();
    const tk = await admin(s);
    expect((await s.call('POST', '/api/admin/ai/mode', { token: tk, body: { mode: 'off' } })).status).toBe(200);
    expect((await s.call('POST', '/api/admin/ai/mode', { token: tk, body: { mode: 'shadow' } })).status).toBe(200);
    expect((await s.call('POST', '/api/admin/ai/mode', { token: tk, body: { mode: 'turbo' } })).status).toBe(400);
    expect((await s.call('POST', '/api/admin/ai/mode', { token: tk, body: { mode: 'active' } })).status).toBe(400);
    const r = await s.call('POST', '/api/admin/ai/mode', { token: tk, body: { mode: 'active', confirm: 'ACTIVATE_AI' } });
    expect(r.status).toBe(200);
    expect((await (await s.call('GET', '/api/ai/latest')).json() as any).mode).toBe('active');
  });

  it('modo shadow por padrão; active não arma até confirmação separada', async () => {
    const s = setup();
    const tk = await admin(s);
    const initial = (await (await s.call('GET', '/api/settings')).json()) as any;
    expect(initial.simulator).toMatchObject({ aiMode: 'shadow', aiArmed: false });
    expect((await s.call('POST', '/api/admin/ai/arm', { token: tk, body: { confirm: 'ARM_AI' } })).status).toBe(409);
    expect((await s.call('POST', '/api/admin/ai/mode', { token: tk, body: { mode: 'active', confirm: 'ACTIVATE_AI' } })).status).toBe(200);
    expect((await (await s.call('GET', '/api/settings')).json() as any).simulator.aiArmed).toBe(false);
    expect((await s.call('POST', '/api/admin/ai/arm', { token: tk, body: {} })).status).toBe(400);
    expect((await s.call('POST', '/api/admin/ai/arm', { token: tk, body: { confirm: 'ARM_AI' } })).status).toBe(200);
    expect((await (await s.call('GET', '/api/settings')).json() as any).simulator.aiArmed).toBe(true);
    expect((await s.call('POST', '/api/admin/ai/disarm', { token: tk, body: {} })).status).toBe(200);
    expect((await (await s.call('GET', '/api/settings')).json() as any).simulator.aiArmed).toBe(false);
  });

  it('pausa imediata desarma; retomar não rearma automaticamente', async () => {
    const s = setup();
    const tk = await admin(s);
    await s.call('POST', '/api/admin/ai/mode', { token: tk, body: { mode: 'active', confirm: 'ACTIVATE_AI' } });
    await s.call('POST', '/api/admin/ai/arm', { token: tk, body: { confirm: 'ARM_AI' } });
    await s.call('POST', '/api/admin/simulator/pause', { token: tk });
    expect((await (await s.call('GET', '/api/settings')).json() as any).simulator).toMatchObject({ paused: true, aiArmed: false });
    await s.call('POST', '/api/admin/simulator/resume', { token: tk });
    expect((await (await s.call('GET', '/api/settings')).json() as any).simulator).toMatchObject({ paused: false, aiArmed: false });
  });

  it('importa eventos, valida entrada e lista; estudo de eventos não inventa dados sem candles', async () => {
    const s = setup();
    const tk = await admin(s);
    const bad = await s.call('POST', '/api/admin/events', { token: tk, body: { events: [{ type: 'FOMC', title: 'x', ts_utc: 'lixo', tier: 'Z' }] } });
    expect(bad.status).toBe(400);
    const ok = await s.call('POST', '/api/admin/events', { token: tk, body: { events: [{ type: 'NFP', title: 'Payroll (TESTE)', ts_utc: new Date((NOW + 3600) * 1000).toISOString(), tier: 'A', source: 'BLS' }] } });
    expect(ok.status).toBe(201);
    await s.call('POST', '/api/admin/events', { token: tk, body: { events: [{ type: 'NFP', title: 'Payroll (TESTE) v2', ts_utc: NOW + 3600, tier: 'A', source: 'BLS' }] } }); // upsert, sem duplicar
    const list = (await (await s.call('GET', '/api/events')).json()) as any;
    expect(list.events).toHaveLength(1);
    expect(list.events[0].weight).toBe(1);
    expect(list.events[0].source).toBe('BLS');
    const st = (await (await s.call('GET', '/api/events/study')).json()) as any;
    expect(st.eventsUsed).toBe(0);
    const ctx = (await (await s.call('GET', '/api/ai/context')).json()) as any;
    expect(ctx.ready).toBe(false);
  });

  it('contexto e estudo de eventos usam candles reais armazenados', async () => {
    const s = setup();
    await ensureInit(s.env.DB, NOW);
    enableSim(s.d1, NOW);
    await liveDay(s.env, s.p, T(5), T(12));
    const ev = T(9, 30);
    s.d1.exec(`INSERT INTO news_events (type,title,ts_utc,tier,weight,created_at) VALUES ('CPI','CPI (TESTE)',${ev},'A',1,0)`);
    const ctx = (await (await s.call('GET', '/api/ai/context')).json()) as any;
    expect(ctx.ready).toBe(true);
    expect(ctx.m5_bars.length).toBeGreaterThan(10);
    expect(ctx.m5_bars.length).toBeLessThanOrEqual(36);
    expect(ctx.events[0].source).toBe('manual');
    expect(JSON.stringify(ctx)).not.toMatch(/token|apikey/i);
    const st = (await (await s.call('GET', '/api/events/study')).json()) as any;
    expect(st.eventsUsed).toBe(1);
    expect(st.byType[0].type).toBe('CPI');
    expect(st.byType[0].medianVolRatio).toBeGreaterThan(0);
  });
});

describe('versões com filtros v2', () => {
  it('aceita filters válidos, rejeita inválidos e campos desconhecidos', async () => {
    const s = setup();
    const tk = await admin(s);
    const ok = await s.call('POST', '/api/admin/versions', { token: tk, body: { params: { strategy: { filters: { minRangeVsMedian: 1, maxCostR: 0.1 } } }, note: 'H2+H4' } });
    expect(ok.status).toBe(201);
    expect((await s.call('POST', '/api/admin/versions', { token: tk, body: { params: { strategy: { filters: { minRangeVsMedian: 99 } } } } })).status).toBe(400);
    expect((await s.call('POST', '/api/admin/versions', { token: tk, body: { params: { strategy: { filters: { foo: 1 } } } } })).status).toBe(400);
  });
});

describe('integração no ciclo', () => {
  const run = async (prep: (s: ReturnType<typeof setup>) => void) => {
    const s = setup();
    await ensureInit(s.env.DB, NOW);
    enableSim(s.d1, NOW);
    prep(s);
    await liveDay(s.env, s.p, T(5), T(22));
    const sigs = s.d1.rows<{ status: string; reason: string; shadow: string | null }>(`SELECT status, reason, shadow FROM signals WHERE mode='live'`);
    const trades = s.d1.scalar(`SELECT COUNT(*) FROM trades WHERE mode='live'`);
    return { sigs, trades, s };
  };
  const bigNews = (s: ReturnType<typeof setup>) => s.d1.exec(`INSERT INTO news_events (type,title,ts_utc,tier,weight,created_at) VALUES ('NFP','NFP (TESTE)',${T(9, 20)},'A',1,0)`);
  const vetoAll = (s: ReturnType<typeof setup>) => {
    s.d1.exec(`UPDATE simulator_state SET ai_mode='shadow', ai_armed=0`);
    for (let m = 5 * 60; m < 22 * 60; m += 5)
      s.d1.exec(`INSERT INTO ai_analyses (instrument_id,as_of_ts,created_at,model,prompt_version,ai_mode,regime,risk_level,bias,confidence,news_risk,veto,summary,raw) VALUES ('XAU/USD',${D0 + m * 60},0,'t','v1','shadow','range','high','neutral',0.5,'none',1,'veto sintético','{}')`);
  };

  it('controle: IA ativa e armada opera virtualmente', async () => {
    const r = await run(() => {});
    expect(r.trades).toBeGreaterThan(0);
  });
  it('notícia de peso A perto do rompimento bloqueia o sinal com motivo news_blackout', async () => {
    const r = await run(bigNews);
    expect(r.trades).toBe(0);
    expect(r.sigs.some((x) => x.reason === 'news_blackout')).toBe(true);
  });
  it('IA em shadow: registra operações hipotéticas sem abrir posições na conta principal', async () => {
    const r = await run(vetoAll);
    expect(r.trades).toBe(0);
    expect(r.s.d1.scalar(`SELECT COUNT(*) FROM ai_shadow_signals WHERE signal_code != 0`)).toBeGreaterThan(0);
    expect(r.s.d1.scalar(`SELECT COUNT(*) FROM ai_shadow_trades`)).toBeGreaterThan(0);
    expect(r.s.d1.scalar(`SELECT COUNT(*) FROM signals WHERE mode='live'`)).toBe(0);
    const summary = (await (await r.s.call('GET', '/api/ai/shadow')).json()) as any;
    expect(summary).toMatchObject({ trades: r.s.d1.scalar(`SELECT COUNT(*) FROM ai_shadow_trades`) });
  });
  it('IA ativa: veto bloqueia a entrada (ai_veto)', async () => {
    const r = await run((s) => { vetoAll(s); s.d1.exec(`UPDATE simulator_state SET ai_mode='active', ai_armed=1`); });
    expect(r.trades).toBe(0);
    expect(r.sigs.some((x) => x.reason === 'ai_veto')).toBe(true);
  });
  it('modo ativo: sinal quantitativo M1 cria ordem virtual mesmo sem chamada remota', async () => {
    const r = await run((s) => s.d1.exec(`UPDATE simulator_state SET ai_mode='active'`));
    expect(r.trades).toBeGreaterThan(0);
    expect(r.sigs.some((x) => x.reason === 'numeric_candle_pattern')).toBe(true);
    const orders = r.s.d1.rows<{ side: string; status: string }>(`SELECT side, status FROM virtual_orders WHERE mode='live'`);
    expect(orders.some((x) => x.side === 'long' && x.status === 'filled')).toBe(true);
    const latest = (await (await r.s.call('GET', '/api/ai/latest')).json()) as any;
    expect(latest.numericSignal.details.signalCode).toBe(1);
  });
  it('modo ativo: rompimento quantitativo de baixa cria ordem virtual short', async () => {
    const r = await run((s) => {
      s.p.series = breakoutDay().map((c) => ({
        ...c, open: 8000 - c.open, high: 8000 - c.low, low: 8000 - c.high, close: 8000 - c.close,
      }));
      s.d1.exec(`UPDATE simulator_state SET ai_mode='active'`);
    });
    const orders = r.s.d1.rows<{ side: string; status: string }>(`SELECT side, status FROM virtual_orders WHERE mode='live'`);
    expect(orders.some((x) => x.side === 'short' && x.status === 'filled')).toBe(true);
  });
  it('IA ativa: direção da análise remota concordante fica auditada no sinal quantitativo', async () => {
    const r = await run((s) => {
      const asOf = T(9, 10);
      s.d1.exec(`UPDATE simulator_state SET ai_mode='active'`);
      s.d1.exec(`INSERT INTO ai_analyses
        (instrument_id,as_of_ts,created_at,model,prompt_version,ai_mode,regime,risk_level,bias,confidence,news_risk,veto,
         timing_decision,timing_reason,trade_decision,trade_pattern,trade_reason,summary,raw)
        VALUES ('XAU/USD',${asOf},${asOf},'t','v3','active','trend_up','medium','up',0.8,'none',0,
         'now','Sem veto.','long','engolfo de alta','Fechamento confirmou pressão compradora.','Sinal sintético de compra.','{}')`);
    });
    expect(r.trades).toBeGreaterThan(0);
    expect(r.sigs.some((x) => x.reason === 'numeric_candle_pattern')).toBe(true);
    const orders = r.s.d1.rows<{ side: string; status: string }>(`SELECT side, status FROM virtual_orders WHERE mode='live'`);
    expect(orders.some((x) => x.side === 'long' && x.status === 'filled')).toBe(true);
    const details = r.s.d1.rows<{ details: string }>(`SELECT details FROM signals
      WHERE mode='live' AND reason='numeric_candle_pattern'
        AND details LIKE '%"signalSource":"quantitative_m1"%'
      LIMIT 1`);
    expect(JSON.parse(details[0].details)).toMatchObject({ signalSource: 'quantitative_m1', signalCode: 1, aiPattern: 'engolfo de alta', aiConfidence: 0.8 });
  });
  it('IA off: ignora análises', async () => {
    const r = await run((s) => { vetoAll(s); s.d1.exec(`UPDATE simulator_state SET ai_mode='off'`); });
    expect(r.trades).toBe(0);
    expect(r.sigs.every((x) => !x.shadow)).toBe(true);
  });
});
