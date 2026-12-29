import { TwelveDataProvider } from './adapters/twelvedata';
import { handleRequest } from './api';
import { advancePendingBacktest } from './backtest';
import type { Env } from './env';
import { pollThisMinute, runCycle } from './ingest';
import { logEvent } from './log';
import { processNewsBook } from './newsbook';
import { evaluateKillSwitch, processReversal, reversalHealth } from './reversal';

const nowSec = () => Math.floor(Date.now() / 1000);

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    return handleRequest(req, env, { provider: () => new TwelveDataProvider(env.TWELVE_DATA_API_KEY), now: nowSec });
  },

  /** Cron a cada minuto (a cadência real é decidida por pollThisMinute): ciclo ao vivo (só em horário de pregão e com simulação ligada) + fatia de backtest. */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const now = nowSec();
    ctx.waitUntil((async () => {
      try {
        if (pollThisMinute(now)) await runCycle(env, new TwelveDataProvider(env.TWELVE_DATA_API_KEY), now);
        await reversalHealth(env, now);
        await evaluateKillSwitch(env, now);
        const pending = await env.DB.prepare(
          `SELECT ts,open,high,low,close,volume FROM candles WHERE instrument_id=? AND ts>? ORDER BY ts LIMIT 120`
        ).bind(env.SYMBOL ?? 'XAU/USD', now - 3600).all();
        await processReversal(env, (pending.results ?? []).map((r: any) => ({
          ts: r.ts, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume ?? 0,
        })), now);
        await processNewsBook(env, now);
        await advancePendingBacktest(env, now);
      } catch (e) {
        await logEvent(env, 'error', 'scheduled', (e as Error).message, undefined, now);
      }
    })());
  },
};
