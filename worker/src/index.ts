import { TwelveDataProvider } from './adapters/twelvedata';
import { handleRequest } from './api';
import { advancePendingBacktest } from './backtest';
import type { Env } from './env';
import { pollThisMinute, runCycle } from './ingest';
import { logEvent } from './log';
import { processNewsBook } from './newsbook';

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
        await processNewsBook(env, now);
        await advancePendingBacktest(env, now);
      } catch (e) {
        await logEvent(env, 'error', 'scheduled', (e as Error).message, undefined, now);
      }
    })());
  },
};
