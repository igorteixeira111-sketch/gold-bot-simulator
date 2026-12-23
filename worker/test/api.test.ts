// Testes da API: segurança dos endpoints, validação de entrada, fluxo admin e relatórios.
// Dados SINTÉTICOS (fixtures de teste) — nunca usados em relatórios operacionais.
import { beforeEach, describe, expect, it } from 'vitest';
import { handleRequest, type Deps } from '../src/api';
import { _resetRateLimits } from '../src/auth';
import { ProviderError } from '../src/adapters/types';
import { runCycle } from '../src/ingest';
import { D0, FakeProvider, breakoutDay, makeEnv } from './fixtures';

const T = (h: number, m = 0) => D0 + (h * 60 + m) * 60;
const NOW = T(10) + 65; // terça 10:01:05 UTC (mercado aberto)
const BASE = 'https://api.test';

function setup(over = {}) {
  const { env, d1 } = makeEnv(over);
  const p = new FakeProvider(breakoutDay());
  p.now = NOW;
  const deps: Deps = { provider: () => p, now: () => NOW };
  let ipN = 0;
  const call = (method: string, path: string, opt: { token?: string; body?: unknown; headers?: Record<string, string>; ip?: string } = {}) => {
    const headers: Record<string, string> = { 'CF-Connecting-IP': opt.ip ?? `10.0.0.${++ipN}`, ...(opt.headers ?? {}) };
    if (opt.token) headers.Authorization = `Bearer ${opt.token}`;
    const init: RequestInit = { method, headers };
    if (opt.body !== undefined) init.body = typeof opt.body === 'string' ? opt.body : JSON.stringify(opt.body);
    return handleRequest(new Request(BASE + path, init), env, deps);
  };
  const boot = async () => {
    const r = await call('POST', '/api/admin/bootstrap', { headers: { 'X-Setup-Token': 'setup-secret-123' }, body: { username: 'admin' } });
    return ((await r.json()) as { token: string }).token;
  };
  return { env, d1, p, call, boot };
}

beforeEach(() => _resetRateLimits());

describe('endpoints públicos', () => {
  it('health ok, cabeçalhos de segurança, 404 e 405', async () => {
    const { call } = setup();
    const r = await call('GET', '/api/health');
    expect(r.status).toBe(200);
    expect(r.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(r.headers.get('Cache-Control')).toBe('no-store');
    expect((await call('GET', '/api/nao-existe')).status).toBe(404);
    expect((await call('GET', '/qualquer')).status).toBe(404);
    expect((await call('POST', '/api/dashboard')).status).toBe(405);
  });

  it('dashboard sem dados: mostra "sem preço" e simulador desligado (nada fabricado)', async () => {
    const { call } = setup();
    const j = (await (await call('GET', '/api/dashboard')).json()) as any;
    expect(j.price).toBeNull();
    expect(j.simulator.status).toBe('desligado');
    expect(j.capital.initial).toBe(10000);
    expect(j.capital.equity).toBe(10000);
    expect(j.market.state).not.toBe('open'); // sem candles nunca é "open"
    expect(j.metrics.closedTrades).toBe(0);
  });

  it('chart, trades, reports, validation e settings respondem vazios sem inventar dados', async () => {
    const { call } = setup();
    const c = (await (await call('GET', '/api/chart')).json()) as any;
    expect(c.candles).toEqual([]);
    expect(((await (await call('GET', '/api/trades')).json()) as any).trades).toEqual([]);
    const r = (await (await call('GET', '/api/reports')).json()) as any;
    expect(r.summary.trades).toBe(0);
    const v = (await (await call('GET', '/api/validation')).json()) as any;
    expect(v.backtest).toBeNull();
    expect(v.warnings.length).toBeGreaterThan(0);
    const s = (await (await call('GET', '/api/settings')).json()) as any;
    expect(s.active.strategy.emaPeriod).toBe(50);
    expect(s.versions).toHaveLength(1);
    expect(JSON.stringify(s)).not.toContain('test-key');
  });

  it('mode=backtest exige runId; runId inexistente em relatórios → 404', async () => {
    const { call } = setup();
    expect((await call('GET', '/api/trades?mode=backtest')).status).toBe(400);
    expect((await call('GET', '/api/reports?mode=backtest&runId=99')).status).toBe(404);
  });

  it('CORS: origem permitida recebe cabeçalhos; outra não', async () => {
    const { call } = setup();
    const ok = await call('GET', '/api/health', { headers: { Origin: 'https://ok.example' } });
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('https://ok.example');
    const bad = await call('GET', '/api/health', { headers: { Origin: 'https://evil.example' } });
    expect(bad.headers.get('Access-Control-Allow-Origin')).toBeNull();
    const pre = await call('OPTIONS', '/api/admin/logs', { headers: { Origin: 'https://ok.example' } });
    expect(pre.status).toBe(204);
  });

  it('limitação de requisições públicas por IP (429)', async () => {
    const { call } = setup();
    let last = 200;
    for (let i = 0; i < 125; i++) last = (await call('GET', '/api/health', { ip: '9.9.9.9' })).status;
    expect(last).toBe(429);
    expect((await call('GET', '/api/health', { ip: '8.8.8.8' })).status).toBe(200);
  });
});

describe('segurança dos endpoints administrativos', () => {
  const adminRoutes: [string, string][] = [
    ['GET', '/api/admin/whoami'], ['GET', '/api/admin/logs'], ['GET', '/api/admin/source'], ['POST', '/api/admin/source/validate'],
    ['POST', '/api/admin/simulator/enable'], ['POST', '/api/admin/simulator/reset'], ['POST', '/api/admin/versions'],
    ['POST', '/api/admin/backfill'], ['POST', '/api/admin/backtests'], ['POST', '/api/admin/backtests/1/advance'],
  ];
  it('todas as rotas admin: 401 sem token, com token inválido ou malformado', async () => {
    const { call, boot } = setup();
    await boot();
    for (const [m, p] of adminRoutes) {
      expect((await call(m, p)).status, `${m} ${p} sem token`).toBe(401);
      expect((await call(m, p, { token: 'a'.repeat(64) })).status, `${m} ${p} token errado`).toBe(401);
      expect((await call(m, p, { token: 'abc' })).status, `${m} ${p} token malformado`).toBe(401);
    }
  });

  it('bootstrap: token de configuração errado → 401; correto → 201 uma vez; segundo → 409; token funciona', async () => {
    const { call, d1 } = setup();
    expect((await call('POST', '/api/admin/bootstrap', { headers: { 'X-Setup-Token': 'errado' }, body: { username: 'admin' } })).status).toBe(401);
    expect((await call('POST', '/api/admin/bootstrap', { body: { username: 'admin' } })).status).toBe(401);
    expect((await call('POST', '/api/admin/bootstrap', { headers: { 'X-Setup-Token': 'setup-secret-123' }, body: { username: 'a b' } })).status).toBe(400);
    const r = await call('POST', '/api/admin/bootstrap', { headers: { 'X-Setup-Token': 'setup-secret-123' }, body: { username: 'admin' } });
    expect(r.status).toBe(201);
    const { token } = (await r.json()) as { token: string };
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    // o banco guarda apenas o hash
    expect(d1.scalar(`SELECT COUNT(*) FROM admin_users WHERE token_hash = ?`, token)).toBe(0);
    expect((await call('POST', '/api/admin/bootstrap', { headers: { 'X-Setup-Token': 'setup-secret-123' }, body: { username: 'outro' } })).status).toBe(409);
    const w = await call('GET', '/api/admin/whoami', { token });
    expect(w.status).toBe(200);
    expect(((await w.json()) as any).username).toBe('admin');
  });

  it('sem SETUP_TOKEN configurado o bootstrap fica desabilitado', async () => {
    const { call } = setup({ SETUP_TOKEN: undefined });
    expect((await call('POST', '/api/admin/bootstrap', { headers: { 'X-Setup-Token': '' }, body: { username: 'admin' } })).status).toBe(401);
  });

  it('10 tentativas inválidas do mesmo IP → 429 (mesmo depois com token certo)', async () => {
    const { call, boot } = setup();
    const token = await boot();
    for (let i = 0; i < 10; i++) expect((await call('GET', '/api/admin/whoami', { ip: '7.7.7.7', token: 'b'.repeat(64) })).status).toBe(401);
    expect((await call('GET', '/api/admin/whoami', { ip: '7.7.7.7', token: 'b'.repeat(64) })).status).toBe(429);
    expect((await call('GET', '/api/admin/whoami', { ip: '7.7.7.7', token })).status).toBe(429);
    expect((await call('GET', '/api/admin/whoami', { ip: '7.7.7.8', token })).status).toBe(200);
  });

  it('erro interno não vaza detalhes nem credenciais', async () => {
    const { call, env, d1 } = setup();
    d1.exec('DROP TABLE simulator_state');
    const r = await call('GET', '/api/dashboard');
    expect(r.status).toBe(500);
    const t = await r.text();
    expect(t).toBe(JSON.stringify({ error: 'erro interno' }));
    expect(t).not.toContain('test-key');
    expect(env.TWELVE_DATA_API_KEY).toBe('test-key');
  });

  it('corpo grande e JSON inválido são rejeitados', async () => {
    const { call, boot } = setup();
    const token = await boot();
    expect((await call('POST', '/api/admin/versions', { token, body: 'x'.repeat(30000) })).status).toBe(400);
    expect((await call('POST', '/api/admin/versions', { token, body: '{nao json' })).status).toBe(400);
    expect((await call('POST', '/api/admin/backfill', { token, body: { from: 'lixo', to: 'lixo' } })).status).toBe(400);
  });
});

describe('fluxo administrativo', () => {
  it('não liga a simulação sem validar a fonte; valida (fonte falsa); então liga/pausa/retoma/desliga', async () => {
    const { call, boot, d1 } = setup();
    const token = await boot();
    expect((await call('POST', '/api/admin/simulator/enable', { token })).status).toBe(409);
    const v = (await (await call('POST', '/api/admin/source/validate', { token })).json()) as any;
    expect(v.passed).toBe(true);
    expect(v.checks.find((c: any) => c.name.startsWith('Bid/Ask')).ok).toBe(false); // honesto: sem bid/ask
    const en = (await (await call('POST', '/api/admin/simulator/enable', { token })).json()) as any;
    expect(en.enabled).toBe(true);
    expect(((await (await call('POST', '/api/admin/simulator/pause', { token })).json()) as any).paused).toBe(true);
    expect(((await (await call('POST', '/api/admin/simulator/resume', { token })).json()) as any).paused).toBe(false);
    expect(((await (await call('POST', '/api/admin/simulator/disable', { token })).json()) as any).enabled).toBe(false);
    expect(d1.scalar(`SELECT COUNT(*) FROM logs WHERE event='admin_action'`)).toBeGreaterThanOrEqual(4);
  });

  it('fonte indisponível na validação: não liga e mostra o motivo', async () => {
    const { call, boot, p } = setup();
    const token = await boot();
    p.error = new ProviderError('plan', 'XAU/USD exige plano pago');
    const v = (await (await call('POST', '/api/admin/source/validate', { token })).json()) as any;
    expect(v.passed).toBe(false);
    expect(v.checks[0].detail).toContain('plan');
    expect((await call('POST', '/api/admin/simulator/enable', { token })).status).toBe(409);
    const s = (await (await call('GET', '/api/admin/source', { token })).json()) as any;
    expect(s.source.status).toBe('unavailable');
    expect(s.apiKeyConfigured).toBe(true);
    expect(JSON.stringify(s)).not.toContain('test-key');
  });

  it('versões: rejeita campo desconhecido, horário inválido, mudança de capital; aceita válida (vigência na próxima meia-noite UTC)', async () => {
    const { call, boot, d1 } = setup();
    const token = await boot();
    const post = (params: unknown) => call('POST', '/api/admin/versions', { token, body: { params, note: 'teste' } });
    expect((await post({ strategy: { naoExiste: 1 } })).status).toBe(400);
    expect((await post({ strategy: { rangeStart: '25:00' } })).status).toBe(400);
    expect((await post({ strategy: { emaPeriod: 'cinquenta' } })).status).toBe(400);
    expect((await post({ risk: { initialCapital: 5000 } })).status).toBe(400);
    expect((await post({ risk: { riskPerTradePct: 50 } })).status).toBe(400);
    expect((await post({ versionId: 9 })).status).toBe(400);
    expect(d1.scalar('SELECT COUNT(*) FROM strategy_versions')).toBe(1);
    const ok = await post({ strategy: { emaPeriod: 30 } });
    expect(ok.status).toBe(201);
    const j = (await ok.json()) as any;
    expect(j.version).toBe(2);
    expect(j.effectiveFrom).toBe(D0 + 86400); // próxima meia-noite UTC
    const s = (await (await call('GET', '/api/settings')).json()) as any;
    expect(s.versions).toHaveLength(2);
    expect(s.active.strategy.emaPeriod).toBe(50); // ainda vale a versão 1 hoje
    expect(s.versions[0].params.strategy.emaPeriod).toBe(50); // versão antiga imutável
  });

  it('reset exige confirmação e abre nova época (capital configurável)', async () => {
    const { call, boot } = setup();
    const token = await boot();
    expect((await call('POST', '/api/admin/simulator/reset', { token, body: {} })).status).toBe(400);
    expect((await call('POST', '/api/admin/simulator/reset', { token, body: { confirm: 'RESET', initialCapital: 5 } })).status).toBe(400);
    const r = (await (await call('POST', '/api/admin/simulator/reset', { token, body: { confirm: 'RESET', initialCapital: 20000 } })).json()) as any;
    expect(r.epoch).toBe(2);
    expect(r.initialCapital).toBe(20000);
    expect(r.enabled).toBe(false);
  });

  it('backfill: valida intervalo e traz candles reais da fonte; falha da fonte vira 502/429 sem vazar chave', async () => {
    const { call, boot, d1, p } = setup();
    const token = await boot();
    expect((await call('POST', '/api/admin/backfill', { token, body: { from: '2026-01-06', to: '2026-01-05' } })).status).toBe(400);
    expect((await call('POST', '/api/admin/backfill', { token, body: { from: '2026-01-01', to: '2026-02-01' } })).status).toBe(400);
    const r = await call('POST', '/api/admin/backfill', { token, body: { from: String(T(6)), to: String(T(9)) } });
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).added).toBeGreaterThan(100);
    expect(d1.scalar('SELECT COUNT(*) FROM candles')).toBeGreaterThan(100);
    p.error = new ProviderError('rate_limit', 'limite');
    expect((await call('POST', '/api/admin/backfill', { token, body: { from: String(T(6)), to: String(T(9)) } })).status).toBe(429);
    p.error = new ProviderError('unavailable', 'fora do ar');
    const bad = await call('POST', '/api/admin/backfill', { token, body: { from: String(T(6)), to: String(T(9)) } });
    expect(bad.status).toBe(502);
    expect(await bad.text()).not.toContain('test-key');
  });

  it('logs: endpoint admin devolve registros sem segredos', async () => {
    const { call, boot, env } = setup();
    const token = await boot();
    const { logEvent } = await import('../src/log');
    await logEvent(env, 'warn', 'teste', 'chave apikey=ABC123SECRET vazou', { token: 'segredo-xyz', apiKey: 'k', ok: 1 }, NOW);
    const j = (await (await call('GET', '/api/admin/logs?level=warn', { token })).json()) as any;
    const txt = JSON.stringify(j);
    expect(j.logs.length).toBeGreaterThan(0);
    expect(txt).not.toContain('ABC123SECRET');
    expect(txt).not.toContain('segredo-xyz');
  });
});

describe('relatórios com dados persistidos (ciclo ao vivo real do motor)', () => {
  async function liveWithTrade() {
    const s = setup({ DAILY_CREDIT_BUDGET: '5000' });
    const token = await s.boot();
    await s.call('POST', '/api/admin/source/validate', { token });
    await s.call('POST', '/api/admin/simulator/enable', { token });
    await s.call('POST', '/api/admin/ai/mode', { token, body: { mode: 'active', confirm: 'ACTIVATE_AI' } });
    await s.call('POST', '/api/admin/ai/arm', { token, body: { confirm: 'ARM_AI' } });
    // ciclos de 06:00 a 22:00 (como o cron faria); depois 'now' fixo do handler só afeta dashboard
    for (let t = T(6); t < T(22); t += 120) {
      s.p.now = t + 5;
      await runCycle(s.env, s.p, t + 65);
    }
    return { ...s, token };
  }

  it('operação persistida aparece em trades, relatórios e CSV, e os números são consistentes', async () => {
    const { call, d1 } = await liveWithTrade();
    const trades = (await (await call('GET', '/api/trades')).json()) as any;
    expect(trades.trades).toHaveLength(1);
    const t = trades.trades[0];
    expect(t.side).toBe('long');
    expect(t.pnlNet).toBeCloseTo(t.pnlGross - t.costsTotal, 6);
    expect(t.costsKind).toBeTruthy();
    expect(t.signalTs).toBe(t.entryTs - 60);
    expect(t.evaluation).toMatchObject({
      evaluator: 'quantitative_m1',
      aiMode: 'active',
      aiArmed: true,
      setup: { side: 'long', emaConfirmed: true },
      numeric: { accepted: true },
      controls: { outcome: 'entry_created' },
    });
    expect(t.rMultiple).toBeCloseTo(t.pnlNet / t.riskUsd, 6);
    expect(d1.scalar(`SELECT COUNT(*) FROM trades`)).toBe(1);
    // filtros
    expect(((await (await call('GET', '/api/trades?side=short')).json()) as any).trades).toHaveLength(0);
    expect(((await (await call('GET', '/api/trades?result=win')).json()) as any).trades).toHaveLength(t.pnlNet > 0 ? 1 : 0);
    expect(((await (await call('GET', '/api/trades?result=loss')).json()) as any).trades).toHaveLength(t.pnlNet < 0 ? 1 : 0);
    expect(((await (await call('GET', '/api/trades?result=break_even')).json()) as any).trades).toHaveLength(t.pnlNet === 0 ? 1 : 0);
    // relatório
    const rep = (await (await call('GET', '/api/reports?period=weekly')).json()) as any;
    expect(rep.summary.trades).toBe(1);
    expect(rep.summary.netPnl).toBeCloseTo(t.pnlNet, 6);
    const cumulative = rep.periods[rep.periods.length - 1].cumulative;
    expect(cumulative).toBeCloseTo(t.pnlNet, 6);
    expect(rep.equity.length).toBeGreaterThan(0);
    // CSV compatível com Excel: BOM, ; e vírgula decimal no pt-BR
    const csv = await call('GET', '/api/trades?format=csv&locale=pt-BR');
    expect(csv.headers.get('Content-Type')).toContain('text/csv');
    const bytes = new Uint8Array(await csv.clone().arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // BOM UTF-8 (Excel)
    const body = await csv.text();
    expect(body.split('\n')[0]).toContain(';');
    expect(body.split('\n')[0]).toContain('evaluation');
    expect(body).toContain('accepted');
    expect(body).toMatch(/\d,\d/);
    const csvEn = await (await call('GET', '/api/trades?format=csv')).text();
    expect(csvEn.split('\n')[0]).toContain(',');
    const repCsv = await call('GET', '/api/reports?format=csv&period=daily');
    expect(repCsv.headers.get('Content-Disposition')).toContain('relatorio-daily.csv');
  });

  it('dashboard e gráfico usam só candles persistidos; dados antigos são marcados como desatualizados', async () => {
    const { call, d1 } = await liveWithTrade();
    const j = (await (await call('GET', '/api/dashboard')).json()) as any; // NOW=10:01 mas último candle ~21:59 (futuro em relação ao NOW)
    expect(j.price.close).toBeGreaterThan(0);
    expect(j.metrics.closedTrades).toBe(1);
    expect(j.source.status).toBe('ok');
    const c = (await (await call('GET', '/api/chart?limit=300')).json()) as any;
    expect(c.candles.length).toBe(300);
    expect(c.ema.length).toBeGreaterThan(0);
    expect(c.trades).toHaveLength(1);
    expect(c.ranges.length).toBe(1);
    expect(c.ranges[0].hi).toBeGreaterThan(c.ranges[0].lo);
    // apaga candles recentes: sem nada novo, o painel acusa defasagem (nunca inventa preço)
    d1.exec(`UPDATE candles SET ts = ts - 86400*3, fetched_at = fetched_at - 86400*3`);
    // (migração de ts não importa para o teste: verifica estado do mercado com idade grande)
    const j2 = (await (await call('GET', '/api/dashboard')).json()) as any;
    expect(['stale', 'closed']).toContain(j2.market.state);
    expect(j2.price.ageSec).toBeGreaterThan(3600);
  });

  it('reset isola a nova época: relatórios novos começam zerados, histórico antigo permanece acessível por epoch', async () => {
    const { call, token } = await liveWithTrade();
    await call('POST', '/api/admin/simulator/reset', { token, body: { confirm: 'RESET' } });
    expect(((await (await call('GET', '/api/trades')).json()) as any).trades).toHaveLength(0);
    expect(((await (await call('GET', '/api/trades?epoch=1')).json()) as any).trades).toHaveLength(1);
  });
});
