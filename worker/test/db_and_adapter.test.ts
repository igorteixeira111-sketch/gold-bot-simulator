import { describe, expect, it } from 'vitest';
import { TwelveDataProvider, parseDatetimeUtc } from '../src/adapters/twelvedata';
import { ProviderError } from '../src/adapters/types';
import { toCsv } from '../src/csv';
import { redact } from '../src/log';
import { migratedDb } from './d1';

const TABLES = ['instruments', 'data_sources', 'candles', 'strategies', 'strategy_versions', 'signals', 'virtual_orders', 'trades', 'positions', 'equity_snapshots', 'risk_events', 'simulator_state', 'scheduled_runs', 'logs', 'admin_users'];

describe('migrações e integridade do banco', () => {
  it('aplicam do zero e criam todas as tabelas exigidas', () => {
    const d = migratedDb();
    const names = d.rows<{ name: string }>(`SELECT name FROM sqlite_master WHERE type='table'`).map((r) => r.name);
    for (const t of TABLES) expect(names, `tabela ${t}`).toContain(t);
    expect(d.scalar(`SELECT COUNT(*) FROM instruments WHERE id='XAU/USD'`)).toBe(1);
  });

  it('candle: chave única, OHLC consistente e ts alinhado ao minuto', () => {
    const d = migratedDb();
    const ins = (ts: number, o: number, h: number, l: number, c: number) =>
      d.exec(`INSERT INTO candles (instrument_id, ts, open, high, low, close, volume, source_id, fetched_at) VALUES ('XAU/USD', ${ts}, ${o}, ${h}, ${l}, ${c}, NULL, 'twelvedata', 1)`);
    ins(60, 1, 2, 0.5, 1.5);
    expect(() => ins(60, 1, 2, 0.5, 1.5)).toThrow(); // duplicado
    expect(() => ins(120, 1, 0.9, 0.5, 1.5)).toThrow(); // high < open
    expect(() => ins(121, 1, 2, 0.5, 1.5)).toThrow(); // não alinhado
  });

  it('chaves estrangeiras e uma única linha por candle/trade', () => {
    const d = migratedDb();
    expect(() => d.exec(`INSERT INTO candles (instrument_id, ts, open, high, low, close, source_id, fetched_at) VALUES ('NAO/EXISTE', 60, 1, 2, 1, 1, 'twelvedata', 1)`)).toThrow();
    expect(() => d.exec(`INSERT INTO trades (id, mode, run_id, strategy_version_id, instrument_id, side, lots, entry_ts, exit_ts, entry_price, exit_price, stop, target, cost_spread, cost_slippage, cost_commission, cost_financing, pnl_gross, pnl_net, pnl_pct, risk_usd, entry_reason, exit_reason)
      VALUES ('T1-1','live',1,999,'XAU/USD','long',0.1,1,2,1,1,1,1,0,0,0,0,0,0,0,0,'a','b')`)).toThrow(); // versão inexistente
  });
});

const ok = (values: unknown[], extra: object = {}) => new Response(JSON.stringify({ meta: { symbol: 'XAU/USD', interval: '1min' }, values, status: 'ok', ...extra }), { status: 200 });
const row = (dt: string, o = '4000.1', h = '4001', l = '3999', c = '4000.5') => ({ datetime: dt, open: o, high: h, low: l, close: c });
const prov = (res: Response | Error, key: string | undefined = 'k') => new TwelveDataProvider(key, (async () => { if (res instanceof Error) throw res; return res; }) as unknown as typeof fetch);

describe('adaptador Twelve Data', () => {
  it('lê candles, ordena, converte para UTC e deixa volume nulo quando ausente', async () => {
    const r = await prov(ok([row('2026-01-06 10:01:00'), row('2026-01-06 10:00:00')])).fetchM1({ symbol: 'XAU/USD', outputsize: 2 });
    expect(r.candles.map((c) => c.ts)).toEqual([Date.UTC(2026, 0, 6, 10, 0) / 1000, Date.UTC(2026, 0, 6, 10, 1) / 1000]);
    expect(r.candles[0].volume).toBeNull();
  });
  it('envia a chave no cabeçalho (não na URL) e pede UTC', async () => {
    let seen: { url: string; init?: RequestInit } | null = null;
    const p = new TwelveDataProvider('segredo', (async (url: string, init?: RequestInit) => { seen = { url, init }; return ok([row('2026-01-06 10:00:00')]); }) as unknown as typeof fetch);
    await p.fetchM1({ symbol: 'XAU/USD', outputsize: 1 });
    expect(seen!.url).not.toContain('segredo');
    expect(seen!.url).toContain('timezone=UTC');
    expect((seen!.init!.headers as Record<string, string>).Authorization).toBe('apikey segredo');
  });
  it('descarta candles inválidos e duplicados (sem inventar substitutos)', async () => {
    const r = await prov(ok([row('2026-01-06 10:00:00'), row('2026-01-06 10:01:00', '1', '0.5', '0.4', '1'), row('lixo'), row('2026-01-06 10:00:00')])).fetchM1({ symbol: 'XAU/USD' });
    expect(r.candles).toHaveLength(1);
    expect(r.meta.dropped).toBe(2);
    expect(r.meta.warnings.join()).toMatch(/duplicado/);
  });
  it.each([
    [new Response('{}', { status: 429 }), 'rate_limit'],
    [new Response('x', { status: 503 }), 'unavailable'],
    [new Response(JSON.stringify({ code: 429, status: 'error', message: 'run out of API credits' }), { status: 200 }), 'rate_limit'],
    [new Response(JSON.stringify({ code: 401, status: 'error', message: 'apikey invalid' }), { status: 200 }), 'auth'],
    [new Response(JSON.stringify({ code: 400, status: 'error', message: '**symbol** not found: XAU/USD' }), { status: 200 }), 'not_found'],
    [new Response(JSON.stringify({ code: 400, status: 'error', message: 'This symbol is available starting with Grow plan' }), { status: 200 }), 'plan'],
    [new Response('<html>', { status: 200 }), 'bad_response'],
    [new Response(JSON.stringify({ status: 'ok' }), { status: 200 }), 'bad_response'],
    [new Error('ECONNRESET'), 'unavailable'],
  ])('mapeia falhas da API (%#)', async (res, kind) => {
    await expect(prov(res as Response | Error).fetchM1({ symbol: 'XAU/USD' })).rejects.toMatchObject({ kind });
  });
  it('sem chave configurada falha com erro de configuração', async () => {
    await expect(prov(ok([]), '').fetchM1({ symbol: 'XAU/USD' })).rejects.toBeInstanceOf(ProviderError);
  });
  it('parseDatetimeUtc só aceita formato exato', () => {
    expect(parseDatetimeUtc('2026-01-06 10:00:00')).toBe(Date.UTC(2026, 0, 6, 10) / 1000);
    expect(Number.isNaN(parseDatetimeUtc('06/01/2026'))).toBe(true);
  });
});

describe('segurança utilitária', () => {
  it('redact remove segredos em chaves e em textos', () => {
    const r = redact({ apiKey: 'abc', nested: { Authorization: 'Bearer x', ok: 1 }, msg: 'falhou com apikey SEGREDO123 e Bearer TOKEN9' }) as Record<string, any>;
    expect(r.apiKey).toBe('[REDACTED]');
    expect(r.nested.Authorization).toBe('[REDACTED]');
    expect(r.msg).not.toMatch(/SEGREDO123|TOKEN9/);
  });
  it('CSV: BOM, separador por localidade e proteção contra injeção de fórmula', () => {
    const rows = [{ a: '=1+1', b: 1.5, c: 'x;y' }];
    const en = toCsv(rows, ['a', 'b', 'c'], 'en');
    expect(en.startsWith('\uFEFF')).toBe(true);
    expect(en).toContain("'=1+1,1.5,");
    const pt = toCsv(rows, ['a', 'b', 'c'], 'pt-BR');
    expect(pt).toContain("'=1+1;1,5;\"x;y\"");
  });
});
