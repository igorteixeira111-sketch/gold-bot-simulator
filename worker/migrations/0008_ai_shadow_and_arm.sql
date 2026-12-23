-- AI operation requires an explicit arm command; new/default mode is shadow.
ALTER TABLE simulator_state ADD COLUMN ai_armed INTEGER NOT NULL DEFAULT 0
  CHECK (ai_armed IN (0,1));
ALTER TABLE simulator_state ADD COLUMN ai_shadow_state TEXT;
UPDATE simulator_state
  SET ai_mode = 'shadow', ai_armed = 0,
      state = json_set(state, '$.pending', json('null'), '$.haltedToday', json('false'));
UPDATE virtual_orders
  SET status = 'cancelled', reason = 'ai_disarmed_by_upgrade'
  WHERE mode = 'live' AND run_id = (SELECT epoch FROM simulator_state WHERE id = 'live')
    AND kind = 'entry' AND status = 'created';

CREATE TABLE ai_shadow_signals (
  run_id INTEGER NOT NULL,
  instrument_id TEXT NOT NULL,
  candle_ts INTEGER NOT NULL,
  signal_code INTEGER NOT NULL CHECK (signal_code IN (-1,0,1)),
  pattern TEXT NOT NULL,
  score REAL NOT NULL,
  body_ratio REAL NOT NULL,
  close_location REAL NOT NULL,
  impulse_atr REAL NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, instrument_id, candle_ts)
);
CREATE INDEX idx_ai_shadow_signals_ts ON ai_shadow_signals (instrument_id, candle_ts);

CREATE TABLE ai_shadow_trades (
  run_id INTEGER NOT NULL,
  id TEXT NOT NULL,
  strategy_version_id INTEGER NOT NULL,
  instrument_id TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('long','short')),
  lots REAL NOT NULL,
  entry_ts INTEGER NOT NULL,
  exit_ts INTEGER NOT NULL,
  entry_price REAL NOT NULL,
  exit_price REAL NOT NULL,
  stop REAL NOT NULL,
  target REAL NOT NULL,
  cost_spread REAL NOT NULL,
  cost_slippage REAL NOT NULL,
  cost_commission REAL NOT NULL,
  cost_financing REAL NOT NULL,
  pnl_gross REAL NOT NULL,
  pnl_net REAL NOT NULL,
  risk_usd REAL NOT NULL,
  entry_reason TEXT NOT NULL,
  exit_reason TEXT NOT NULL,
  ambiguous INTEGER NOT NULL CHECK (ambiguous IN (0,1)),
  PRIMARY KEY (run_id, id)
);
CREATE INDEX idx_ai_shadow_trades_exit ON ai_shadow_trades (run_id, exit_ts);

CREATE TABLE ai_shadow_equity (
  run_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  balance REAL NOT NULL,
  equity REAL NOT NULL,
  drawdown_pct REAL NOT NULL,
  PRIMARY KEY (run_id, ts)
);
