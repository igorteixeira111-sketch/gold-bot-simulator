// Testes do livro de notícias. DADOS SINTÉTICOS DE TESTE; a "IA" é um dublê.
import { describe, expect, it } from 'vitest';
import { HOLD_SEC, measure, parseDecision, processNewsBook, simulate, newsBookSummary, type Bar } from '../src/newsbook';
import { ensureInit } from '../src/store';
import { D0, makeDay, makeEnv } from './fixtures';

const E = D0 + 810 * 60; // evento 13:30 UTC (data de TESTE)
const bar = (ts: number, o: number, h: number, l: number, c: number): Bar => ({ ts, open: o, high: h, low: l, close: c });
const flatBars = (entryTs: number, n: number, price = 100): Bar[] => Array.from({ length: n }, (_, i) => bar(entryTs + i * 60, price, price + 0.1, price - 0.1, price));

describe('simulate', () => {
  it('compra: alvo 1,5R acertado, custo descontado', () => {
    const bs = flatBars(1000, 60);
    bs[3] = bar(bs[3].ts, 100, 103.2, 99.95, 103); // alvo = 100 + 1,5*2 = 103
    const r = simulate(bs, 'long', 1000, 2, 0.5);
    expect(r.reason).toBe('target');
    expect(r.rGross).toBeCloseTo(1.5, 6);
    expect(r.costR).toBeCloseTo(0.25, 6);
    expect(r.rNet).toBeCloseTo(1.25, 6);
  });
  it('venda: stop atingido = −1R menos custo', () => {
    const bs = flatBars(1000, 60);
    bs[2] = bar(bs[2].ts, 100, 102.5, 99.9, 102);
    const r = simulate(bs, 'short', 1000, 2, 0.5);
    expect(r.reason).toBe('stop');
    expect(r.rNet).toBeCloseTo(-1.25, 6);
  });
  it('stop e alvo na mesma candle: assume o stop e marca ambígua', () => {
    const bs = flatBars(1000, 60);
    bs[1] = bar(bs[1].ts, 100, 104, 97, 100);
    const r = simulate(bs, 'long', 1000, 2, 0.5);
    expect(r.reason).toBe('stop');
    expect(r.ambiguous).toBe(true);
  });
  it('saída por tempo na última candle da janela', () => {
    const bs = flatBars(1000, 60, 100);
    const r = simulate(bs, 'long', 1000, 2, 0.5);
    expect(r.reason).toBe('time');
    expect(r.rGross).toBeCloseTo(0, 6);
  });
  it('buraco nos dados ou janela incompleta = sem_dados (nada é preenchido)', () => {
    const gap = flatBars(1000, 60).filter((_, i) => i !== 10);
    expect(simulate(gap, 'long', 1000, 2).ok).toBe(false);
    expect(simulate(flatBars(1000, 20), 'long', 1000, 2).ok).toBe(false);
    expect(simulate([], 'long', 1000, 2).ok).toBe(false);
    expect(simulate(flatBars(2000, 60), 'long', 1000, 2).ok).toBe(false); // primeira candle tarde demais
  });
});

describe('decisão da IA', () => {
  it('parseDecision aceita JSON válido (mesmo com texto em volta) e rejeita o resto', () => {
    expect(parseDecision('Claro: {"action":"long","confidence":0.7,"reason":"ok"} fim')?.action).toBe('long');
    expect(parseDecision('{"action":"comprar","confidence":0.7}')).toBeNull();
    expect(parseDecision('{"action":"short","confidence":2}')).toBeNull();
    expect(parseDecision('sem json')).toBeNull();
    expect(parseDecision(undefined)).toBeNull();
  });
  it('measure: sem candles suficientes devolve null; com dados mede direção e stop', () => {
    expect(measure([], [], E)).toBeNull();
    const pre = makeDay(D0, 750, 810, (m) => 4000 + (m % 2 ? -0.4 : 0.4));
    const react = makeDay(D0, 810, 815, (m) => 4000 + (m - 809) * 2);
    const m = measure(pre, react, E);
    expect(m?.dir).toBe('up');
    expect(m!.move).toBeGreaterThan(5);
    expect(m!.stopDist).toBeGreaterThanOrEqual(1.5);
  });
});

function setup(ai?: (() => unknown) | null, tier = 'A', weight = 1) {
  const { env, d1 } = makeEnv();
  if (ai !== null) env.AI = { run: async () => (ai ? ai() : { response: '{"action":"long","confidence":0.8,"reason":"teste"}' }) };
  const f = (m: number) => (m < 810 ? 4000 + (m % 2 ? -0.4 : 0.4) : m < 815 ? 4000 + (m - 809) * 2 : 4010 + (m - 814) * 0.5);
  const insert = (fromM: number, toM: number) => {
    for (const c of makeDay(D0, fromM, toM, f))
      d1.exec(`INSERT OR IGNORE INTO candles (instrument_id, ts, open, high, low, close, source_id, fetched_at) VALUES ('XAU/USD', ${c.ts}, ${c.open}, ${c.high}, ${c.low}, ${c.close}, 'twelvedata', 0)`);
  };
  d1.exec(`INSERT INTO news_events (type, title, ts_utc, tier, weight, created_at) VALUES ('NFP', 'NFP (TESTE)', ${E}, '${tier}', ${weight}, 0)`);
  return { env, d1, insert };
}
const T1 = E + 300 + 90;

describe('livro de notícias', () => {
  it('decide após 5 min, abre depois da decisão e liquida depois de 60 min; compara com regras mecânicas', async () => {
    const { env, d1, insert } = setup();
    await ensureInit(env.DB, T1);
    insert(750, 815);
    expect((await processNewsBook(env, T1)).decided).toBe(1);
    const d = d1.rows<any>('SELECT * FROM news_decisions')[0];
    expect(d.action).toBe('long');
    expect(d.reaction_dir).toBe('up');
    expect(d.entry_ts).toBeGreaterThan(T1); // nunca no preço que a IA já viu
    expect(d.status).toBe('open');
    expect((await processNewsBook(env, T1 + 60)).decided).toBe(0); // idempotente
    insert(815, 900);
    const T2 = d.entry_ts + HOLD_SEC + 200;
    expect((await processNewsBook(env, T2)).settled).toBe(1);
    const s = d1.rows<any>('SELECT * FROM news_decisions')[0];
    expect(s.status).toBe('settled');
    expect(s.ai_r).toBeGreaterThan(0.5);
    expect(s.follow_r).toBeCloseTo(s.ai_r, 6);
    expect(s.fade_r).toBeLessThan(0);
    const sum = (await newsBookSummary(env.DB)) as any;
    expect(sum.results.ia.trades).toBe(1);
    expect(sum.results.contrariarReacao.trades).toBe(1);
  });

  it('confiança baixa, resposta inválida e IA ausente viram "none" com motivo', async () => {
    for (const [ai, expected] of [
      [() => ({ response: '{"action":"long","confidence":0.3,"reason":"incerto"}' }), 'confiança baixa'],
      [() => ({ response: 'não sei' }), 'resposta_invalida'],
      [() => { throw new Error('limite'); }, 'ia_erro'],
      [null, 'ia_indisponivel'],
    ] as const) {
      const { env, d1, insert } = setup(ai as never);
      await ensureInit(env.DB, T1);
      insert(750, 815);
      await processNewsBook(env, T1);
      const d = d1.rows<any>('SELECT * FROM news_decisions')[0];
      expect(d.action).toBe('none');
      expect(d.reason).toContain(expected);
    }
  });

  it('modo off não decide; evento de classe C é ignorado; sem candles reais vira sem_dados só depois do prazo', async () => {
    let a = setup();
    await ensureInit(a.env.DB, T1);
    a.d1.exec(`UPDATE simulator_state SET news_ai_mode = 'off'`);
    a.insert(750, 815);
    expect((await processNewsBook(a.env, T1)).decided).toBe(0);

    const c = setup(undefined, 'C', 0.2);
    await ensureInit(c.env.DB, T1);
    c.insert(750, 815);
    expect((await processNewsBook(c.env, T1)).decided).toBe(0);

    const n = setup();
    await ensureInit(n.env.DB, T1);
    expect((await processNewsBook(n.env, T1)).decided).toBe(0); // dados ainda podem chegar
    expect((await processNewsBook(n.env, E + 300 + 700)).decided).toBe(1);
    const d = n.d1.rows<any>('SELECT * FROM news_decisions')[0];
    expect(d.status).toBe('sem_dados');
    expect(d.action).toBe('none');
  });

  it('não decide depois da janela de 15 min (seria olhar o futuro)', async () => {
    const { env, insert } = setup();
    await ensureInit(env.DB, E);
    insert(750, 900);
    expect((await processNewsBook(env, E + 300 + 901)).decided).toBe(0);
  });
});
