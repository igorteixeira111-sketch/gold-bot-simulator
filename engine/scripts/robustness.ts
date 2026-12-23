// Relatório de robustez sobre candles REAIS já coletados pelo seu Worker. Somente leitura e simulação.
// Uso (na raiz do projeto):
//   npm run robustness -w engine -- --api https://SEU-WORKER.workers.dev --from 2026-10-12 --to 2026-11-22 --trials 6
// Opções: --capital 500 (padrão 500), --max-exposure 2000 (teto de exposição em % do patrimônio; padrão = alavancagem x 100),
//   --max-entries 3 (entradas por dia no cenário de rearme),
//   --min-lot-risk 3 (se informado, opera o lote mínimo quando o risco real couber nesse % do patrimônio), --config arquivo.json (mescla com a configuração padrão), --out relatorio.json
import { readFileSync, writeFileSync } from 'node:fs';
import {
  bootstrapCI, costStress, deflatedSharpe, defaultConfig, findGaps, meanStats, minMeanRForT, randomDirectionTest, rMultiples, runBacktest,
} from '../src';
import type { Candle, EngineConfig } from '../src';

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}
const api = (arg('api') ?? '').replace(/\/$/, '');
const from = arg('from'), to = arg('to');
const capital = Number(arg('capital', '500'));
const trials = Number(arg('trials', '0'));
const minLotRisk = arg('min-lot-risk') === undefined ? undefined : Number(arg('min-lot-risk'));
const maxExpArg = arg('max-exposure');
if (!api || !from || !to) {
  console.error('Uso: --api URL --from AAAA-MM-DD --to AAAA-MM-DD [--capital 500] [--trials N] [--config arq.json] [--out arq.json]');
  process.exit(1);
}
if (!(trials >= 1)) console.error('AVISO: --trials não informado. Conte TODAS as variantes e janelas que você já testou; sem isso o Sharpe deflacionado fica otimista. Usando 1.');

const DAY = 86400;
const ts = (d: string) => Math.floor(Date.parse(`${d}T00:00:00Z`) / 1000);

async function fetchCandles(a: number, b: number): Promise<Candle[]> {
  const byTs = new Map<number, Candle>();
  const step = 4 * DAY; // /api/chart devolve no máximo 5000 candles por chamada
  for (let t = a; t < b; t += step) {
    const end = Math.min(b, t + step);
    const r = await fetch(`${api}/api/chart?from=${t}&to=${end}`);
    if (!r.ok) throw new Error(`/api/chart HTTP ${r.status}`);
    const j = (await r.json()) as { candles: Candle[] };
    if (j.candles.length >= 4900) throw new Error(`Resposta com ${j.candles.length} candles (perto do limite de 5000): reduza o trecho ou verifique o backfill. Não uso dados truncados.`);
    for (const c of j.candles) if (c.ts >= t && c.ts < end) byTs.set(c.ts, { ts: c.ts, open: c.open, high: c.high, low: c.low, close: c.close, volume: null });
  }
  return [...byTs.values()].sort((x, y) => x.ts - y.ts);
}

function mergeCfg(base: EngineConfig, over: Partial<EngineConfig>): EngineConfig {
  return {
    ...base, ...over,
    strategy: { ...base.strategy, ...(over.strategy ?? {}) },
    risk: { ...base.risk, ...(over.risk ?? {}) },
    costs: { ...base.costs, ...(over.costs ?? {}) },
    instrument: { ...base.instrument, ...(over.instrument ?? {}) },
  };
}

const f = (x: number | null | undefined, d = 2) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : x.toFixed(d));

async function main() {
  const candles = await fetchCandles(ts(from!), ts(to!) + DAY);
  if (candles.length < 1000) throw new Error(`Só ${candles.length} candles no período. Faça o backfill (máximo 3 dias por vez) e tente de novo.`);
  const gaps = findGaps(candles).filter((g) => g.missing > 0 && Math.floor(g.fromTs / DAY) === Math.floor(g.toTs / DAY));
  const missing = gaps.reduce((s, g) => s + g.missing, 0);

  let cfg = defaultConfig(1);
  const cfgFile = arg('config');
  if (cfgFile) cfg = mergeCfg(cfg, JSON.parse(readFileSync(cfgFile, 'utf8')));
  const asIs = { ...cfg, risk: { ...cfg.risk, initialCapital: capital } }; // configuração como está, só trocando o capital
  const maxExposure = maxExpArg !== undefined ? Number(maxExpArg) : cfg.risk.leverage * 100;
  cfg = { ...cfg, risk: { ...cfg.risk, initialCapital: capital, maxExposurePct: maxExposure, ...(minLotRisk !== undefined ? { minLotMaxRiskPct: minLotRisk } : {}) } };
  const cfg10k = { ...cfg, risk: { ...cfg.risk, initialCapital: 10000 } };
  const refAsIs = runBacktest(asIs, candles);

  const base = runBacktest(cfg, candles);
  const wide = runBacktest(cfg10k, candles);
  const rs = rMultiples(base.trades);
  const st = meanStats(rs);
  const ci = bootstrapCI(rs, 5000, 1);
  const dsr = deflatedSharpe(rs, Math.max(1, trials));
  const stress = costStress(cfg, candles, [1, 2, 3]);
  const closeHM = cfg.strategy.closeAt.split(':').map(Number);
  const closeTsFor = (entryTs: number) => Math.floor(entryTs / DAY) * DAY + closeHM[0] * 3600 + closeHM[1] * 60;
  // O teste de direção aleatória usa as operações do cenário sem recusa por lote mínimo (capital grande), para ter amostra.
  const perm = randomDirectionTest(cfg10k, candles, wide.trades, 5000, 7, closeTsFor);

  // Mais sinais por dia: mesma estratégia com rearme (volta à faixa e novo rompimento), no mesmo capital e custos.
  const maxEntries = Number(arg('max-entries', '3'));
  const cfgRe = { ...cfg, strategy: { ...cfg.strategy, rearm: true }, risk: { ...cfg.risk, maxEntriesPerDay: Math.max(cfg.risk.maxEntriesPerDay, maxEntries) } };
  const reBase = runBacktest(cfgRe, candles);
  const reStress = costStress(cfgRe, candles, [1, 2]);
  const reStats = meanStats(rMultiples(reBase.trades));
  const lines: string[] = [];
  const L = (s = '') => lines.push(s);
  L(`# Relatório de robustez (somente simulação, dados reais do seu Worker)`);
  L(`Período: ${from} a ${to}. Candles M1: ${candles.length}. Buracos dentro do dia: ${gaps.length} (${missing} candles ausentes, nunca preenchidos).`);
  L(`Gerado em ${new Date().toISOString()}. Configuração: padrão do motor${cfgFile ? ` + ${cfgFile}` : ''}; custo ida e volta ${f(cfg.costs.spreadUsd + 2 * cfg.costs.slippageUsd)} US$/oz.`);
  L();
  L(`## 1. Capital de US$ ${capital}: o lote mínimo permite operar?`);
  L(`Com a configuração padrão (teto de exposição ${asIs.risk.maxExposurePct}% do patrimônio): ${refAsIs.signals} sinais, ${refAsIs.trades.length} operações, ${refAsIs.skippedSize} recusas (limite de exposição abaixo do lote mínimo em ${refAsIs.skippedBy.exposure}, de risco em ${refAsIs.skippedBy.risk}).`);
  L(`Para operar 1 oz (lote mínimo 0,01) a US$ ${f(candles[candles.length - 1].close, 0)} o nocional é de cerca de US$ ${f(candles[candles.length - 1].close * cfg.instrument.minLot * cfg.instrument.contractOz, 0)}, isto é, ${f((candles[candles.length - 1].close * cfg.instrument.minLot * cfg.instrument.contractOz / capital) * 100, 0)}% de US$ ${capital}. Isso só é possível com alavancagem; o teto de exposição precisa ser ajustado de forma consciente.`);
  L(`Cenário usado no restante do relatório (teto de exposição ${maxExposure}%${minLotRisk !== undefined ? `, lote mínimo permitido até ${minLotRisk}% de risco real` : ', sem permitir risco acima do configurado'}): sinais ${base.signals}, operações ${base.trades.length}, recusas ${base.skippedSize} (risco ${base.skippedBy.risk}, exposição ${base.skippedBy.exposure}, margem ${base.skippedBy.margin}).`);
  L(`Referência com US$ 10.000: ${wide.trades.length} operações, ${wide.skippedSize} recusas.`);
  if (base.trades.length < wide.trades.length) L(`ATENÇÃO: com US$ ${capital} e risco de ${cfg.risk.riskPerTradePct}% por operação, ${wide.trades.length - base.trades.length} de ${wide.trades.length} entradas são recusadas porque 1 oz já arrisca mais que o permitido. Para operá-las, use --min-lot-risk e aceite o risco maior que isso implica, ou aumente o capital.`);
  L();
  L(`## 2. Resultado em R (capital de US$ ${capital})`);
  L(`Operações: ${st.n}. R médio líquido: ${f(st.mean)}. Acerto: ${f(st.winRatePct, 0)}%. t = ${f(st.t)}. IC 95% bootstrap do R médio: ${ci ? `${f(ci.lo)} a ${f(ci.hi)}` : '—'}.`);
  if (st.sd) L(`Para t = 3 com este desvio (${f(st.sd)} R) e esta amostra seria preciso R médio ≥ ${f(minMeanRForT(st.n, st.sd))}.`);
  L(`Sharpe deflacionado (${dsr.trials} variante(s) testada(s)): ${f(dsr.dsr)} (benchmark de acaso ${f(dsr.benchmarkSr, 3)}). Só valores acima de 0,95 sugerem habilidade; abaixo de 0,5, o resultado é indistinguível de sorte.`);
  L();
  L(`## 3. Estresse de custos`);
  L(`| Custo | US$/oz ida e volta | Operações | Recusas | R médio | t | Acerto % |`);
  L(`| --- | --- | --- | --- | --- | --- | --- |`);
  for (const r of stress) L(`| ${r.mult}× | ${f(r.costPerOz)} | ${r.trades} | ${r.skippedSize} | ${f(r.expectancyR)} | ${f(r.t)} | ${f(r.winRatePct, 0)} |`);
  L(`Critério pré-definido: R médio positivo a 2×.`);
  L();
  L(`## 4. Teste contra direção aleatória (mesmos horários, stops e alvos)`);
  if (perm) {
    L(`Operações comparadas: ${perm.n}. R médio real: ${f(perm.realMeanR)}. Direção sorteada: média ${f(perm.nullMeanR)} (percentil 95: ${f(perm.nullP95)}). Sempre comprado: ${f(perm.alwaysLongMeanR)}. Sempre vendido: ${f(perm.alwaysShortMeanR)}.`);
    L(`Valor-p (fração das direções aleatórias que igualam ou superam a real): ${f(perm.pValue, 3)}. A estratégia só mostra seleção de lado útil se este valor for baixo (por exemplo, abaixo de 0,05).`);
  } else L(`Operações insuficientes para o teste.`);
  L();
  L(`## 5. Mais sinais por dia (rearme, até ${cfgRe.risk.maxEntriesPerDay} entradas)`);
  L(`Sem rearme: ${st.n} operações, R médio ${f(st.mean)}, t ${f(st.t)}. Com rearme: ${reStats.n} operações, R médio ${f(reStats.mean)}, t ${f(reStats.t)}; a 2× o custo: R médio ${f(reStress[1].expectancyR)}.`);
  L(`Cuidado: as operações extras acontecem no mesmo dia e na mesma faixa, então não são amostras independentes. Só vale adotar se o R médio com rearme não piorar, continuar positivo a 2× e o t melhorar. Adotar é uma nova variante: some 1 ao --trials.`);
  L();
  L(`## Leitura`);
  L(`Estes números descrevem o passado já visto e não provam lucro futuro. O teste limpo é a simulação ao vivo, avaliada pelas portas de decisão no painel (Validação).`);
  const out = lines.join('\n');
  console.log(out);
  const outFile = arg('out');
  if (outFile) writeFileSync(outFile, JSON.stringify({ from, to, capital, trials, candles: candles.length, gaps: gaps.length, base: { signals: base.signals, trades: base.trades.length, skippedSize: base.skippedSize }, stats: st, ci, dsr, stress, perm }, null, 2));
}
main().catch((e) => { console.error('Falha:', e instanceof Error ? e.message : e); process.exit(1); });
