-- Avaliação temporal da IA: decisão de operar agora ou aguardar.
ALTER TABLE ai_analyses ADD COLUMN timing_decision TEXT NOT NULL DEFAULT 'unavailable'
  CHECK (timing_decision IN ('now', 'wait', 'unavailable'));
ALTER TABLE ai_analyses ADD COLUMN timing_reason TEXT NOT NULL DEFAULT 'legacy_analysis';
