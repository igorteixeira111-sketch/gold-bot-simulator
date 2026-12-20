-- Gold Bot Simulator: esquema inicial (D1 / SQLite). Somente simulação: não existe tabela de ordens reais.
PRAGMA foreign_keys = ON;

CREATE TABLE instruments (
  id TEXT PRIMARY KEY,                    -- ex.: 'XAU/USD'
  name TEXT NOT NULL,
  base TEXT NOT NULL,
  quote TEXT NOT NULL,
  contract_oz REAL NOT NULL CHECK (contract_oz > 0),
  min_lot REAL NOT NULL CHECK (min_lot > 0),
  lot_step REAL NOT NULL CHECK (lot_step > 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
);

CREATE TABLE data_sources (
  id TEXT PRIMARY KEY,                    -- ex.: 'twelvedata'
  name TEXT NOT NULL,
  kind TEXT NOT NULL,                     -- 'rest_candles'
  status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('unknown','ok','degraded','unavailable')),
  last_ok_at INTEGER,
  last_error TEXT,
  last_error_at INTEGER,
  validated_at INTEGER,                   -- só depois disso a simulação pode ser ligada
  validation_report TEXT,                 -- JSON do último teste de validação
  meta TEXT,                              -- JSON: limites, observações
  updated_at INTEGER NOT NULL
);

CREATE TABLE api_usage (                  -- créditos gastos por dia (limite do plano gratuito)
  day TEXT NOT NULL,
  source_id TEXT NOT NULL REFERENCES data_sources(id),
  credits INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, source_id)
);

CREATE TABLE scheduled_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                     -- 'cycle' | 'maintenance' | 'backfill' | 'validate'
  mode TEXT NOT NULL DEFAULT 'normal',    -- 'normal' | 'recovery'
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL DEFAULT 'running', -- 'running' | 'ok' | 'skipped' | 'error'
  candles_fetched INTEGER NOT NULL DEFAULT 0,
  candles_new INTEGER NOT NULL DEFAULT 0,
  candles_processed INTEGER NOT NULL DEFAULT 0,
  detail TEXT
);
CREATE INDEX idx_runs_started ON scheduled_runs(started_at);

CREATE TABLE candles (
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  ts INTEGER NOT NULL,                    -- início do minuto, segundos UTC
  open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL,
  volume REAL,                            -- NULL = a fonte não informa (nunca inventado)
  source_id TEXT NOT NULL REFERENCES data_sources(id),
  fetched_at INTEGER NOT NULL,            -- quando recebemos (rastreabilidade/atraso)
  run_id INTEGER REFERENCES scheduled_runs(id),
  PRIMARY KEY (instrument_id, ts),
  CHECK (high >= low AND high >= open AND high >= close AND low <= open AND low <= close),
  CHECK (ts % 60 = 0)
) WITHOUT ROWID;

CREATE TABLE data_gaps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  from_ts INTEGER NOT NULL,               -- último candle antes do buraco
  to_ts INTEGER NOT NULL,                 -- primeiro candle depois do buraco
  missing_candles INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('scheduled_closure','unexpected')),
  detected_at INTEGER NOT NULL,
  UNIQUE (instrument_id, from_ts, to_ts)
);

CREATE TABLE strategies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT
);

CREATE TABLE strategy_versions (          -- imutável: nunca UPDATE em params
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  strategy_id TEXT NOT NULL REFERENCES strategies(id),
  version INTEGER NOT NULL,
  params TEXT NOT NULL,                   -- JSON completo (estratégia, risco, custos, instrumento)
  effective_from INTEGER NOT NULL,        -- vale para candles com ts >= este valor
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  note TEXT,
  UNIQUE (strategy_id, version)
);

CREATE TABLE simulator_state (
  id TEXT PRIMARY KEY DEFAULT 'live',
  epoch INTEGER NOT NULL DEFAULT 1,       -- incrementa a cada reinício da simulação (novo capital)
  state TEXT NOT NULL,                    -- JSON do SimState
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0,1)),
  initial_capital REAL NOT NULL,
  last_candle_ts INTEGER,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE backtest_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  strategy_version_id INTEGER NOT NULL REFERENCES strategy_versions(id),
  from_ts INTEGER NOT NULL,
  to_ts INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed')),
  cursor_ts INTEGER,                      -- último candle processado
  state TEXT,                             -- JSON do SimState (retomável)
  processed INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  data_range TEXT,                        -- JSON: primeiro/último candle, buracos
  summary TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  error TEXT
);

CREATE TABLE signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mode TEXT NOT NULL CHECK (mode IN ('live','backtest')),
  run_id INTEGER NOT NULL,                -- live: epoch; backtest: backtest_runs.id
  strategy_version_id INTEGER NOT NULL REFERENCES strategy_versions(id),
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  candle_ts INTEGER NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('long','short')),
  status TEXT NOT NULL CHECK (status IN ('acted','suppressed')),
  reason TEXT NOT NULL,
  price REAL NOT NULL,
  details TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (mode, run_id, strategy_version_id, instrument_id, candle_ts, side)
);

CREATE TABLE virtual_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mode TEXT NOT NULL CHECK (mode IN ('live','backtest')),
  run_id INTEGER NOT NULL,
  strategy_version_id INTEGER NOT NULL REFERENCES strategy_versions(id),
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  signal_ts INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('entry','exit')),
  side TEXT,
  status TEXT NOT NULL CHECK (status IN ('created','filled','cancelled')),
  reason TEXT NOT NULL,
  filled_ts INTEGER,
  fill_price REAL,
  lots REAL,
  created_at INTEGER NOT NULL,
  UNIQUE (mode, run_id, strategy_version_id, instrument_id, signal_ts, kind)
);

CREATE TABLE trades (
  id TEXT NOT NULL,                       -- 'T<versão>-<ts da entrada>'
  mode TEXT NOT NULL CHECK (mode IN ('live','backtest')),
  run_id INTEGER NOT NULL,
  strategy_version_id INTEGER NOT NULL REFERENCES strategy_versions(id),
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  side TEXT NOT NULL CHECK (side IN ('long','short')),
  lots REAL NOT NULL,
  entry_ts INTEGER NOT NULL,
  exit_ts INTEGER NOT NULL,
  entry_price REAL NOT NULL,              -- preço executado (com custos)
  exit_price REAL NOT NULL,
  stop REAL NOT NULL,
  target REAL NOT NULL,
  cost_spread REAL NOT NULL,
  cost_slippage REAL NOT NULL,
  cost_commission REAL NOT NULL,
  cost_financing REAL NOT NULL,
  costs_kind TEXT NOT NULL DEFAULT 'estimated' CHECK (costs_kind IN ('estimated','observed')),
  pnl_gross REAL NOT NULL,
  pnl_net REAL NOT NULL,
  pnl_pct REAL NOT NULL,
  risk_usd REAL NOT NULL,
  entry_reason TEXT NOT NULL,
  exit_reason TEXT NOT NULL,
  atr_entry REAL,
  range_hi REAL,
  range_lo REAL,
  ambiguous INTEGER NOT NULL DEFAULT 0 CHECK (ambiguous IN (0,1)),
  PRIMARY KEY (mode, run_id, id)
);
CREATE INDEX idx_trades_exit ON trades(mode, run_id, exit_ts);

CREATE TABLE positions (                  -- posições abertas da simulação ao vivo
  trade_id TEXT NOT NULL,
  run_id INTEGER NOT NULL,
  strategy_version_id INTEGER NOT NULL REFERENCES strategy_versions(id),
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  side TEXT NOT NULL CHECK (side IN ('long','short')),
  lots REAL NOT NULL,
  entry_ts INTEGER NOT NULL,
  entry_price REAL NOT NULL,
  stop REAL NOT NULL,
  target REAL NOT NULL,
  opened_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, trade_id)
);

CREATE TABLE equity_snapshots (
  mode TEXT NOT NULL CHECK (mode IN ('live','backtest')),
  run_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  balance REAL NOT NULL,
  equity REAL NOT NULL,
  drawdown_pct REAL NOT NULL,
  exposure_pct REAL NOT NULL,
  PRIMARY KEY (mode, run_id, ts)
) WITHOUT ROWID;

CREATE TABLE risk_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mode TEXT NOT NULL CHECK (mode IN ('live','backtest')),
  run_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT,
  UNIQUE (mode, run_id, ts, kind)
);

CREATE TABLE logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('info','warn','error')),
  event TEXT NOT NULL,
  message TEXT NOT NULL,
  context TEXT
);
CREATE INDEX idx_logs_ts ON logs(ts);

CREATE TABLE admin_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,        -- SHA-256 do token (256 bits aleatórios); o token nunca é guardado
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
