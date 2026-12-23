import { readFileSync, writeFileSync } from 'node:fs';
import { defaultConfig, findGaps, gapIsScheduledClosure, walkForward } from '../src';
import type { Candle, EngineConfig } from '../src';

function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? fallback : process.argv[index + 1];
}

const api = (arg('api') ?? '').replace(/\/$/, '');
const from = arg('from');
const to = arg('to');
const windows = Number(arg('windows', '3'));
const day = 86400;
const parseDay = (value: string) => {
  const time = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(time)) throw new Error(`Data inválida: ${value}`);
  return Math.floor(time / 1000);
};

function mergeConfig(base: EngineConfig, patch: Partial<EngineConfig>): EngineConfig {
  return {
    ...base, ...patch,
    strategy: { ...base.strategy, ...(patch.strategy ?? {}) },
    risk: { ...base.risk, ...(patch.risk ?? {}) },
    costs: { ...base.costs, ...(patch.costs ?? {}) },
    instrument: { ...base.instrument, ...(patch.instrument ?? {}) },
  };
}

async function fetchCandles(start: number, end: number): Promise<Candle[]> {
  const byTime = new Map<number, Candle>();
  for (let cursor = start; cursor < end; cursor += 4 * day) {
    const until = Math.min(end, cursor + 4 * day);
    const response = await fetch(`${api}/api/chart?from=${cursor}&to=${until}`);
    if (!response.ok) throw new Error(`/api/chart retornou HTTP ${response.status}`);
    const result = await response.json() as { candles: Candle[] };
    if (result.candles.length >= 4900) throw new Error('Resposta perto do limite de 5000 candles; reduza o intervalo e faça o backfill em partes.');
    for (const candle of result.candles) {
      if (candle.ts >= cursor && candle.ts < until) byTime.set(candle.ts, { ...candle, volume: null });
    }
  }
  return [...byTime.values()].sort((a, b) => a.ts - b.ts);
}

async function main() {
  if (!api || !from || !to) throw new Error('Uso: --api URL --from AAAA-MM-DD --to AAAA-MM-DD [--windows 3] [--config arquivo.json] [--out arquivo.json]');
  const start = parseDay(from), end = parseDay(to) + day;
  if (end <= start) throw new Error('--to deve ser igual ou posterior a --from');
  const candles = await fetchCandles(start, end);
  if (candles.length < 1000) throw new Error(`Amostra insuficiente: ${candles.length} candles; faça backfill de mais candles reais (mínimo 1000).`);
  const gaps = findGaps(candles).filter((gap) => gap.missing > 0 && !gapIsScheduledClosure(gap.fromTs, gap.toTs));
  let cfg = defaultConfig(1);
  const configFile = arg('config');
  if (configFile) cfg = mergeConfig(cfg, JSON.parse(readFileSync(configFile, 'utf8')) as Partial<EngineConfig>);
  const report = {
    from, to, candles: candles.length, unexpectedGaps: gaps.length, windows,
    result: walkForward(candles, cfg, windows),
    warnings: [
      'Resultados são simulações históricas, não previsões nem garantia de lucro.',
      'Datas sem candles não são preenchidas; lacunas podem distorcer os resultados.',
      'O período OOS não deve ser usado para ajustar parâmetros; qualquer ajuste exige novo período futuro.',
    ],
  };
  const output = JSON.stringify(report, null, 2);
  console.log(output);
  const outputFile = arg('out');
  if (outputFile) writeFileSync(outputFile, output);
}

main().catch((error: unknown) => {
  console.error('Walk-forward falhou:', error instanceof Error ? error.message : error);
  process.exit(1);
});
