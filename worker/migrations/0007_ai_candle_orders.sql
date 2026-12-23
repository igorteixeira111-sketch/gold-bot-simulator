-- Decisão direcional por padrões de candles; somente ordens virtuais do motor.
ALTER TABLE ai_analyses ADD COLUMN trade_decision TEXT NOT NULL DEFAULT 'none'
  CHECK (trade_decision IN ('long', 'short', 'none'));
ALTER TABLE ai_analyses ADD COLUMN trade_pattern TEXT NOT NULL DEFAULT 'unavailable';
ALTER TABLE ai_analyses ADD COLUMN trade_reason TEXT NOT NULL DEFAULT 'legacy_analysis';
