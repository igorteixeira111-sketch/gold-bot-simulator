// Portas de decisão ao vivo: DADOS SINTÉTICOS de teste.
import { describe, expect, it } from 'vitest';
import { handleRequest } from '../src/api';
import { ensureInit } from '../src/store';
import { D0, FakeProvider, breakoutDay, makeEnv } from './fixtures';

const NOW = D0 + 10 * 3600 + 65;

async function seedTrades(env: any, d1: any, n: number, winEvery: number) {
  await ensureInit(env.DB, NOW);
  for (let i = 0; i < n; i++) {
    const win = i % winEvery !== 0;
    const risk = 10;
    const net = win ? 20 : -10;
    await d1.prepare(`INSERT INTO trades (id, mode, run_id, strategy_version_id, instrument_id, side, lots, entry_ts, exit_ts, entry_price, exit_price, stop, target, cost_spread, cost_slippage, cost_commission, cost_financing, pnl_gross, pnl_net, pnl_pct, risk_usd, entry_reason, exit_reason)
      VALUES (?, 'live', 1, 1, 'XAU/USD', 'long', 0.01, ?, ?, 4000, 4000, 3990, 4020, 0.3, 0.2, 0, 0, ?, ?, 0, ?, 't', 't')`)
      .bind(`T1-${i}`, D0 + i * 3600, D0 + i * 3600 + 60, net + 0.5, net, risk).run();
  }
}

describe('/api/gates', () => {
  it('sem operações: em andamento, tudo pendente', async () => {
    const { env } = makeEnv();
    const p = new FakeProvider(breakoutDay());
    const r = await handleRequest(new Request('https://api.test/api/gates', { headers: { 'CF-Connecting-IP': '1.1.1.1' } }), env, { provider: () => p, now: () => NOW });
    expect(r.status).toBe(200);
    const j = (await r.json()) as any;
    expect(j.verdict).toBe('em_andamento');
    expect(j.gates).toHaveLength(3);
    expect(j.stats.n).toBe(0);
  });
  it('120 operações sintéticas com R positivo: aprovada; custo dobrado considerado', async () => {
    const { env, d1 } = makeEnv();
    await seedTrades(env, d1, 120, 3); // 2/3 de ganhos de +2R, 1/3 de perdas de -1R
    const p = new FakeProvider(breakoutDay());
    const r = await handleRequest(new Request('https://api.test/api/gates', { headers: { 'CF-Connecting-IP': '1.1.1.2' } }), env, { provider: () => p, now: () => NOW });
    const j = (await r.json()) as any;
    expect(j.stats.n).toBe(120);
    expect(j.stats.meanR).toBeCloseTo(1, 5);
    expect(j.verdict).toBe('aprovada');
    expect(j.gates.find((g: any) => g.id === 'custo2x').status).toBe('ok');
  });
  it('R positivo que some com custo dobrado: reprovada', async () => {
    const { env, d1 } = makeEnv();
    await seedTrades(env, d1, 100, 2); // metade ganha +2R, metade perde -1R: R médio 0,5; custo dobrado tira 0,05 R: ainda positivo
    await d1.prepare('UPDATE trades SET cost_spread = 6, cost_slippage = 6 WHERE mode = ?').bind('live').run(); // custos grandes: dobrá-los zera o resultado
    const p = new FakeProvider(breakoutDay());
    const r = await handleRequest(new Request('https://api.test/api/gates', { headers: { 'CF-Connecting-IP': '1.1.1.3' } }), env, { provider: () => p, now: () => NOW });
    const j = (await r.json()) as any;
    expect(j.verdict).toBe('reprovada');
  });
});
