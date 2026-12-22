-- Livro de notícias: a IA decide (virtualmente) após eventos fortes. Somente simulação; sem ordens reais.
ALTER TABLE simulator_state ADD COLUMN news_ai_mode TEXT NOT NULL DEFAULT 'paper';

CREATE TABLE news_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  event_title TEXT NOT NULL,
  event_ts INTEGER NOT NULL,
  tier TEXT NOT NULL,
  decided_at INTEGER NOT NULL,
  entry_ts INTEGER NOT NULL,
  model TEXT,
  action TEXT NOT NULL CHECK (action IN ('long','short','none')),
  confidence REAL,
  reason TEXT NOT NULL,
  reaction_dir TEXT,
  move_usd REAL,
  stop_dist REAL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','settled','sem_dados')),
  ai_r REAL, ai_exit TEXT, follow_r REAL, fade_r REAL,
  settled_at INTEGER
);
CREATE INDEX idx_news_dec_status ON news_decisions (status, entry_ts);
