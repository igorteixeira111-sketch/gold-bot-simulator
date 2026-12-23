// DADOS SINTÉTICOS: testes unitários identificados. Nenhum resultado daqui representa mercado real.
import { describe, expect, it } from 'vitest';
import {
  bootstrapCI, costStress, deflatedSharpe, liveGates, meanStats, minMeanRForT, normCdf, normInv, probabilisticSharpe,
  randomDirectionTest, rMultiples, rng, runBacktest, rWithExtraCost, simulateBothSides,
} from '../src';
import type { Candle } from '../src';
import { D0, baseline, cfgTest, makeDay } from './helpers';

const DAY = 86400;
/** Dia sintético: faixa plana e rompimento às 09:10 na direção dir, seguindo tendência suave. */
function day(k: number, dir: 1 | -1): Candle[] {
  const t0 = D0 + k * DAY;
  return makeDay(t0, 7 * 60, 22 * 60, (m) => (m < 9 * 60 + 10 ? baseline(m) : 4000 + dir * (2 + (m - 550) * 0.05)));
}
/** Dia com rompimento para cima que reverte e derruba o stop. */
function reversal(k: number): Candle[] {
  const t0 = D0 + k * DAY;
  return makeDay(t0, 7 * 60, 22 * 60, (m) => (m < 9 * 60 + 10 ? baseline(m) : m < 9 * 60 + 25 ? 4002 : 4002 - (m - 565) * 0.3));
}
const DAYS = [0, 1, 2, 6, 7, 8]; // ter, qua, qui, seg, ter, qua
const series = (dir: 1 | -1) => DAYS.flatMap((k) => day(k, dir));
const closeTsFor = (entryTs: number) => Math.floor(entryTs / DAY) * DAY + 21 * 3600 + 1800;

describe('numérica', () => {
  it('normInv e normCdf são inversas', () => {
    for (const p of [0.01, 0.1, 0.5, 0.9, 0.99]) expect(normCdf(normInv(p))).toBeCloseTo(p, 5);
    expect(normInv(0.975)).toBeCloseTo(1.95996, 3);
  });
  it('gerador é determinístico', () => {
    const a = rng(5), b = rng(5);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
  it('R médio mínimo para t = 3 bate com a tabela do documento', () => {
    expect(minMeanRForT(12, 1.2)).toBeCloseTo(1.039, 2);
    expect(minMeanRForT(50, 1.2)).toBeCloseTo(0.509, 2);
    expect(minMeanRForT(100, 1.2)).toBeCloseTo(0.36, 2);
    expect(minMeanRForT(250, 1.2)).toBeCloseTo(0.2277, 2);
  });
});

describe('estatística por operação', () => {
  it('meanStats e bootstrap', () => {
    const rs = [1, -1, 2, -1, 1.5, -1, 2, -1, 1, -1];
    const s = meanStats(rs);
    expect(s.n).toBe(10);
    expect(s.mean).toBeCloseTo(0.25, 5);
    expect(s.winRatePct).toBe(50);
    const ci = bootstrapCI(rs, 1000, 3)!;
    expect(ci.lo).toBeLessThan(0.25);
    expect(ci.hi).toBeGreaterThan(0.25);
    expect(bootstrapCI(rs, 1000, 3)).toEqual(ci); // determinístico
    expect(bootstrapCI([1], 100)).toBeNull();
    expect(meanStats([])).toMatchObject({ n: 0, mean: null, t: null });
  });
  it('rMultiples ignora operação sem risco', () => {
    expect(rMultiples([{ pnlNet: 5, riskUsd: 10 }, { pnlNet: 1, riskUsd: 0 }])).toEqual([0.5]);
  });
  it('Sharpe deflacionado cai quando aumentam as tentativas', () => {
    const r = rng(11);
    const rs = Array.from({ length: 60 }, () => (r() < 0.45 ? 2 : -1)); // média positiva modesta
    const one = deflatedSharpe(rs, 1);
    const many = deflatedSharpe(rs, 50);
    expect(one.dsr).toBeCloseTo(probabilisticSharpe(rs, 0)!, 10);
    expect(many.dsr!).toBeLessThan(one.dsr!);
    expect(many.benchmarkSr).toBeGreaterThan(0);
  });
  it('amostra curta não gera Sharpe', () => {
    expect(probabilisticSharpe([1, 2, 3], 0)).toBeNull();
  });
});

describe('backtest offline e estresse de custos', () => {
  it('uma operação por dia e R líquido cai quando o custo sobe', () => {
    const cfg = cfgTest();
    const r = runBacktest(cfg, series(1));
    expect(r.trades.length).toBe(DAYS.length);
    const mixed = [...series(1), ...reversal(9)];
    const rows = costStress(cfg, mixed, [1, 2, 3]);
    expect(rows[0].trades).toBe(DAYS.length + 1);
    expect(rows.map((x) => x.mult)).toEqual([1, 2, 3]);
    expect(rows[0].costPerOz).toBeCloseTo(0.5, 6);
    expect(rows[1].expectancyR!).toBeLessThan(rows[0].expectancyR!);
    expect(rows[2].expectancyR!).toBeLessThan(rows[1].expectancyR!);
  });
  it('conta entradas recusadas por lote mínimo com capital pequeno', () => {
    const cfg = cfgTest();
    cfg.risk.initialCapital = 500;
    cfg.risk.riskPerTradePct = 0.1; // risco de US$ 0,50 por operação: abaixo do que 1 oz exige
    const r = runBacktest(cfg, series(1));
    expect(r.skippedSize).toBeGreaterThan(0);
    expect(r.skippedBy.risk).toBe(r.skippedSize);
    expect(r.skippedBy.exposure).toBe(r.skippedSize); // o teto de exposição de 100% também barra 1 oz com US$ 500
    expect(r.trades.length).toBe(0);
    const ok = runBacktest(cfgTest(), series(1));
    expect(ok.skippedSize).toBe(0);
  });
  it('lote mínimo com teto de risco explícito opera e registra o risco real; sem teto continua recusando', () => {
    const cfg = cfgTest();
    cfg.risk.initialCapital = 500;
    cfg.risk.riskPerTradePct = 0.1;
    cfg.risk.maxExposurePct = 2000; // com alavancagem 20 o teto de exposição não é o limite
    expect(runBacktest(cfg, series(1)).trades.length).toBe(0);
    cfg.risk.minLotMaxRiskPct = 5; // teto de 5% do patrimônio
    const r = runBacktest(cfg, series(1));
    expect(r.trades.length).toBe(DAYS.length);
    expect(r.events.some((e) => e.type === 'risk' && e.kind === 'min_lot_risk_override')).toBe(true);
    expect(r.trades[0].lots).toBe(0.01);
    cfg.risk.minLotMaxRiskPct = 0.01; // teto menor que o risco do lote mínimo: recusa
    expect(runBacktest(cfg, series(1)).trades.length).toBe(0);
  });
  it('custo extra por onça reduz o R', () => {
    expect(rWithExtraCost({ pnlNet: 10, riskUsd: 10, lots: 0.1 }, 0.5, 100)).toBeCloseTo((10 - 5) / 10, 8);
    expect(rWithExtraCost({ pnlNet: 10, riskUsd: 0, lots: 0.1 }, 0.5, 100)).toBeNull();
  });
});

describe('teste de direção aleatória', () => {
  it('a simulação do mesmo lado reproduz o R da operação real', () => {
    const cfg = cfgTest();
    const candles = series(1);
    const r = runBacktest(cfg, candles);
    const t = r.trades[0];
    const sim = simulateBothSides(cfg, candles, t.entryTs, Math.abs(t.entryPrice - t.stop), closeTsFor(t.entryTs));
    expect(sim.rLong).toBeCloseTo(t.pnlNet / t.riskUsd, 2);
  });
  it('estratégia que acerta o lado supera a direção sorteada', () => {
    const cfg = cfgTest();
    const candles = series(1); // sempre sobe: o motor sempre compra
    const trades = runBacktest(cfg, candles).trades;
    const res = randomDirectionTest(cfg, candles, trades, 2000, 9, closeTsFor)!;
    expect(res.n).toBe(DAYS.length);
    expect(res.realMeanR).toBeGreaterThan(res.nullMeanR);
    expect(res.alwaysLongMeanR).toBeGreaterThan(res.alwaysShortMeanR);
    expect(res.pValue).toBeLessThan(0.1);
  });
  it('com poucas operações devolve null', () => {
    const cfg = cfgTest();
    const candles = day(0, 1);
    expect(randomDirectionTest(cfg, candles, runBacktest(cfg, candles).trades, 100, 1, closeTsFor)).toBeNull();
  });
});

describe('portas de decisão ao vivo', () => {
  it('pendente com menos de 100 operações', () => {
    const g = liveGates([1, -1, 1], [0.5, -1.5, 0.5]);
    expect(g.verdict).toBe('em_andamento');
    expect(g.gates.every((x) => x.status === 'pendente')).toBe(true);
  });
  it('reprovada quando o R com custo dobrado não é positivo', () => {
    const rs = Array.from({ length: 100 }, (_, i) => (i % 2 ? 1.2 : -1));
    const dbl = rs.map((x) => x - 0.4);
    const g = liveGates(rs, dbl);
    expect(g.gates[0].status).toBe('ok');
    expect(g.gates[1].status).toBe('falha');
    expect(g.verdict).toBe('reprovada');
  });
  it('aprovada só com as três portas', () => {
    const rs = Array.from({ length: 120 }, (_, i) => (i % 3 === 0 ? -1 : 1.5));
    const g = liveGates(rs, rs.map((x) => x - 0.1));
    expect(g.verdict).toBe('aprovada');
  });
});

describe('rearme após operação (opcional)', () => {
  /** Sintético: rompe para cima, bate o alvo, volta para dentro da faixa e rompe para baixo. */
  function twoBreaks(): Candle[] {
    return makeDay(D0, 7 * 60, 22 * 60, (m) => {
      if (m < 550) return baseline(m);
      if (m < 600) return 4002 + (m - 550) * 0.1;
      if (m < 660) return 4007 - ((m - 600) / 60) * 7.1;
      return 3999.9 - (m - 660) * 0.3;
    });
  }
  it('desligado (padrão): uma operação por dia', () => {
    const cfg = cfgTest();
    cfg.risk.maxEntriesPerDay = 5;
    expect(runBacktest(cfg, twoBreaks()).trades.length).toBe(1);
  });
  it('ligado: novo sinal só depois de voltar para dentro da faixa, limitado por maxEntriesPerDay', () => {
    const cfg = cfgTest();
    cfg.risk.maxEntriesPerDay = 5;
    cfg.strategy.rearm = true;
    const r = runBacktest(cfg, twoBreaks());
    expect(r.trades.length).toBe(2);
    expect(r.trades[0].side).toBe('long');
    expect(r.trades[1].side).toBe('short');
    expect(r.trades[1].entryTs).toBeGreaterThan(r.trades[0].exitTs);
    cfg.risk.maxEntriesPerDay = 1;
    expect(runBacktest(cfg, twoBreaks()).trades.length).toBe(1);
  });
});
