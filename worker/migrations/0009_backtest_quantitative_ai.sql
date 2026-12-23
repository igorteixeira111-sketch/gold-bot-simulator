ALTER TABLE backtest_runs ADD COLUMN ai_quantitative INTEGER NOT NULL DEFAULT 0
  CHECK (ai_quantitative IN (0,1));
