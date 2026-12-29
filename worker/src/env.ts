export interface Env {
  DB: D1Database;
  TWELVE_DATA_API_KEY?: string;
  SETUP_TOKEN?: string;
  ALLOWED_ORIGINS?: string;
  SOURCE_ID?: string;
  SYMBOL?: string;
  DAILY_CREDIT_BUDGET?: string;
  MAX_LATENCY_SEC?: string;
  MAX_CANDLES_PER_CYCLE?: string;
  BACKTEST_CHUNK?: string;
  NEWS_AI_MODEL?: string;
  AI?: { run(model: string, input: Record<string, unknown>): Promise<unknown> };
  REVERSAL_ENABLED?: string;
  REVERSAL_MODE?: string;
  REVERSAL_PRESET?: string;
  REVERSAL_MODEL_VERSION?: string;
}

export const cfgNum = (v: string | undefined, d: number): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};
