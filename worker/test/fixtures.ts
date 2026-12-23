// DADOS SINTÉTICOS DE TESTE (nunca usados em relatórios operacionais).
import type { Candle } from '@gold/engine';
import { ProviderError, type CandleProvider, type FetchRequest, type FetchResult } from '../src/adapters/types';
import type { Env } from '../src/env';
import { migratedDb, type FakeD1 } from './d1';

export const D0 = Date.UTC(2026, 0, 6) / 1000; // terça 2026-01-06 (data de TESTE)

export function makeDay(dayStart: number, fromM: number, toM: number, f: (m: number) => number): Candle[] {
  const out: Candle[] = [];
  let prev = f(fromM);
  for (let m = fromM; m < toM; m++) {
    const close = f(m);
    out.push({ ts: dayStart + m * 60, open: prev, high: Math.max(prev, close) + 0.2, low: Math.min(prev, close) - 0.2, close, volume: null });
    prev = close;
  }
  return out;
}
export const baseline = (m: number) => 4000 + (m % 2 === 0 ? 1 : -1) * 0.8;
/** Dia com rompimento de alta às 09:10 e subida firme (take profit). */
export const breakoutDay = (dayStart = D0): Candle[] => makeDay(dayStart, 5 * 60, 22 * 60, (m) => (m < 9 * 60 + 10 ? baseline(m) : 4002 + (m - 550) * 0.6));

/** Fornecedor falso: devolve os últimos N candles já FECHADOS em `now`, mais o candle em formação. */
export class FakeProvider implements CandleProvider {
  id = 'twelvedata';
  calls = 0;
  now = 0;
  error: ProviderError | null = null;
  extra: Candle[] = []; // candles adicionais (ex.: duplicados)
  constructor(public series: Candle[]) {}
  async fetchM1(req: FetchRequest): Promise<FetchResult> {
    this.calls++;
    if (this.error) throw this.error;
    let c = this.series.filter((x) => x.ts <= this.now); // inclui o candle em formação (ts <= now < ts+60)
    if (req.startSec !== undefined && req.endSec !== undefined) c = c.filter((x) => x.ts >= req.startSec! && x.ts <= req.endSec!);
    else c = c.slice(-(req.outputsize ?? 30));
    const all = [...c, ...this.extra];
    return { candles: [...new Map(all.map((x) => [x.ts, x])).values()].sort((a, b) => a.ts - b.ts), meta: { provider: 'twelvedata', symbol: req.symbol, interval: '1min', credits: 1, rawCount: all.length, dropped: 0, warnings: [] } };
  }
}

export function makeEnv(over: Partial<Env> = {}): { env: Env; d1: FakeD1 } {
  const d1 = migratedDb();
  const env: Env = { DB: d1 as unknown as Env['DB'], TWELVE_DATA_API_KEY: 'test-key', SETUP_TOKEN: 'setup-secret-123', ALLOWED_ORIGINS: 'https://ok.example', ...over };
  return { env, d1 };
}

/** Liga o simulador direto no banco (equivale a validar a fonte + enable). */
export function enableSim(d1: FakeD1, now: number) {
  d1.exec(`UPDATE data_sources SET status='ok', validated_at=${now} WHERE id='twelvedata'`);
  d1.exec(`UPDATE simulator_state SET enabled=1, ai_mode='active', ai_armed=1 WHERE id='live'`);
}
