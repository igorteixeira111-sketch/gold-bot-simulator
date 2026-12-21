import type { Candle } from '@gold/engine';
import { validateCandle } from '@gold/engine';
import {
  ProviderError,
  type CandleProvider,
  type FetchRequest,
  type FetchResult
} from './types';

const BASE = 'https://api.twelvedata.com/time_series';

const fmt = (sec: number) =>
  new Date(sec * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');

/**
 * Converte uma data UTC para segundos.
 * Retorna NaN quando o formato não é reconhecido.
 */
export function parseDatetimeUtc(s: unknown): number {
  if (typeof s !== 'string') return NaN;

  const m =
    /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/.exec(s);

  if (!m) return NaN;

  return Date.UTC(
    +m[1],
    +m[2] - 1,
    +m[3],
    +(m[4] ?? 0),
    +(m[5] ?? 0),
    +(m[6] ?? 0)
  ) / 1000;
}

const num = (v: unknown): number =>
  typeof v === 'string' && v.trim() !== ''
    ? Number(v)
    : typeof v === 'number'
      ? v
      : NaN;

/**
 * Adaptador Twelve Data (REST).
 *
 * Utiliza exclusivamente dados reais.
 * Nunca fabrica candles.
 *
 * Linhas inválidas são descartadas e contabilizadas.
 *
 * Para ouro spot, o volume pode ser nulo.
 *
 * A chamada fetch utiliza globalThis.fetch diretamente,
 * evitando a perda de contexto em Cloudflare Workers.
 */
export class TwelveDataProvider implements CandleProvider {
  readonly id = 'twelvedata';

  constructor(
    private apiKey: string | undefined,
    private fetchImpl: typeof fetch = (...args) =>
      globalThis.fetch(...args)
  ) {}

  async fetchM1(req: FetchRequest): Promise<FetchResult> {
    if (!this.apiKey) {
      throw new ProviderError(
        'config',
        'TWELVE_DATA_API_KEY não configurada'
      );
    }

    const q = new URLSearchParams({
      symbol: req.symbol,
      interval: '1min',
      order: 'ASC',
      timezone: 'UTC',
      format: 'JSON'
    });

    if (
      req.startSec !== undefined &&
      req.endSec !== undefined
    ) {
      q.set('start_date', fmt(req.startSec));
      q.set('end_date', fmt(req.endSec));
      q.set('outputsize', '5000');
    } else {
      q.set(
        'outputsize',
        String(
          Math.min(
            5000,
            Math.max(1, req.outputsize ?? 30)
          )
        )
      );
    }

    let res: Response;

    try {
      res = await this.fetchImpl(`${BASE}?${q}`, {
        headers: {
          Authorization: `apikey ${this.apiKey}`,
          Accept: 'application/json'
        }
      });
    } catch (e) {
      throw new ProviderError(
        'unavailable',
        `falha de rede: ${(e as Error).message}`
      );
    }

    if (res.status === 429) {
      throw new ProviderError(
        'rate_limit',
        'HTTP 429',
        Number(res.headers.get('retry-after')) || 60
      );
    }

    if (res.status >= 500) {
      throw new ProviderError(
        'unavailable',
        `HTTP ${res.status}`
      );
    }

    let body: any;

    try {
      body = await res.json();
    } catch {
      throw new ProviderError(
        'bad_response',
        `resposta não é JSON (HTTP ${res.status})`
      );
    }

    // Twelve Data pode retornar erros com HTTP 200.
    if (
      body?.status === 'error' ||
      (
        typeof body?.code === 'number' &&
        body.code >= 400
      )
    ) {
      const code = Number(body.code ?? res.status);

      const msg = String(
        body.message ?? 'erro do provedor'
      ).slice(0, 300);

      if (code === 429) {
        throw new ProviderError(
          'rate_limit',
          msg,
          60
        );
      }

      if (code === 401 || code === 403) {
        throw new ProviderError('auth', msg);
      }

      if (/\bplan\b|upgrad/i.test(msg)) {
        throw new ProviderError('plan', msg);
      }

      if (
        code === 404 ||
        /symbol|not found|invalid/i.test(msg)
      ) {
        throw new ProviderError('not_found', msg);
      }

      throw new ProviderError(
        'bad_response',
        `código ${code}: ${msg}`
      );
    }

    if (!res.ok) {
      throw new ProviderError(
        'bad_response',
        `HTTP ${res.status}`
      );
    }

    const values: unknown = body?.values;

    if (!Array.isArray(values)) {
      throw new ProviderError(
        'bad_response',
        'campo "values" ausente'
      );
    }

    const warnings: string[] = [];
    const byTs = new Map<number, Candle>();

    let dropped = 0;

    for (const v of values as Record<string, unknown>[]) {
      const ts = parseDatetimeUtc(v.datetime);

      const volRaw = v.volume;

      const volume =
        volRaw === undefined ||
        volRaw === null ||
        volRaw === ''
          ? null
          : num(volRaw);

      const c: Candle = {
        ts,
        open: num(v.open),
        high: num(v.high),
        low: num(v.low),
        close: num(v.close),
        volume
      };

      if (validateCandle(c).length) {
        dropped++;
        continue;
      }

      if (byTs.has(ts)) {
        warnings.push(
          `timestamp duplicado ${ts}`
        );
      }

      byTs.set(ts, c);
    }

    if (dropped) {
      warnings.push(
        `${dropped} candle(s) inválido(s) descartado(s)`
      );
    }

    const candles = [...byTs.values()].sort(
      (a, b) => a.ts - b.ts
    );

    const metaSym = body?.meta?.symbol;

    if (
      metaSym &&
      String(metaSym).toUpperCase() !==
        req.symbol.toUpperCase()
    ) {
      warnings.push(
        `símbolo retornado difere: ${metaSym}`
      );
    }

    return {
      candles,
      meta: {
        provider: this.id,
        symbol: req.symbol,
        interval: '1min',
        credits: 1,
        rawCount: values.length,
        dropped,
        warnings
      }
    };
  }
}