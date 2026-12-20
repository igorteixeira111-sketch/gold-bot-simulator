-- Dados de referência (não são dados de mercado).
INSERT INTO instruments (id, name, base, quote, contract_oz, min_lot, lot_step, active)
VALUES ('XAU/USD', 'Ouro (onça troy) em dólares', 'XAU', 'USD', 100, 0.01, 0.01, 1);

INSERT INTO data_sources (id, name, kind, status, meta, updated_at)
VALUES ('twelvedata', 'Twelve Data (time_series, 1min)', 'rest_candles', 'unknown',
        '{"freePlan":"8 créditos/min, 800/dia","bidAsk":false,"volume":false,"note":"Confirme com a sua chave se XAU/USD está liberado no seu plano (use Validar fonte)."}',
        0);

INSERT INTO strategies (id, name, description)
VALUES ('gold_range', 'Gold Range', 'Rompimento da faixa 08:00-09:00 UTC, filtro EMA 50, stop por ATR, alvo 2R, encerramento 21:30 UTC.');
