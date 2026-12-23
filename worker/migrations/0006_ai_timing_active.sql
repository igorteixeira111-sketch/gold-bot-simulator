-- Ativa o veto temporal por padrão também em instalações já existentes.
UPDATE simulator_state SET ai_mode = 'active' WHERE id = 'live';
