ALTER TABLE trades ADD COLUMN strategy TEXT;
ALTER TABLE trades ADD COLUMN p_dir REAL;
ALTER TABLE trades ADD COLUMN p_vol REAL;
ALTER TABLE trades ADD COLUMN model_version TEXT;

CREATE TABLE IF NOT EXISTS reversal_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  engine_json TEXT NOT NULL,
  last_ts INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reversal_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  price REAL NOT NULL,
  p_dir REAL NOT NULL,
  p_vol REAL NOT NULL,
  signal TEXT NOT NULL,
  reason TEXT NOT NULL,
  acted INTEGER NOT NULL DEFAULT 0,
  model_version TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reversal_signals_ts ON reversal_signals(ts);

CREATE TABLE IF NOT EXISTS reversal_control (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  mode TEXT NOT NULL DEFAULT 'off',
  disabled_reason TEXT,
  updated_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO reversal_control(id, mode, updated_at)
VALUES (1, 'off', strftime('%s','now'));
ALTER TABLE reversal_control ADD COLUMN unhealthy_cycles INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS reversal_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  strategy TEXT NOT NULL,
  side TEXT NOT NULL,
  lots REAL NOT NULL,
  entry_ts INTEGER NOT NULL,
  entry_price REAL NOT NULL,
  p_dir REAL NOT NULL,
  p_vol REAL NOT NULL,
  model_version TEXT NOT NULL,
  risk_usd REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
);

CREATE TABLE IF NOT EXISTS reversal_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mode TEXT NOT NULL,
  reason TEXT,
  updated_at INTEGER NOT NULL
);
