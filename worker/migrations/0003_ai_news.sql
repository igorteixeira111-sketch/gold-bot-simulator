-- v2: calendário de notícias, análises de IA (apenas observação/veto), papel "analyst".
CREATE TABLE news_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  ts_utc INTEGER NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('A','B','C','D')),
  weight REAL NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  actual REAL, consensus REAL, prior REAL,
  created_at INTEGER NOT NULL,
  UNIQUE (type, ts_utc)
);
CREATE INDEX idx_news_ts ON news_events (ts_utc);

CREATE TABLE ai_analyses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instrument_id TEXT NOT NULL,
  as_of_ts INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  ai_mode TEXT NOT NULL,
  regime TEXT NOT NULL,
  risk_level TEXT NOT NULL,
  bias TEXT NOT NULL,
  confidence REAL NOT NULL,
  news_risk TEXT NOT NULL,
  veto INTEGER NOT NULL,
  summary TEXT NOT NULL,
  input_hash TEXT,
  raw TEXT NOT NULL,
  UNIQUE (instrument_id, as_of_ts, model, prompt_version)
);
CREATE INDEX idx_ai_asof ON ai_analyses (instrument_id, as_of_ts);

ALTER TABLE signals ADD COLUMN shadow TEXT;
ALTER TABLE simulator_state ADD COLUMN ai_mode TEXT NOT NULL DEFAULT 'shadow';
ALTER TABLE admin_users ADD COLUMN role TEXT NOT NULL DEFAULT 'admin';
