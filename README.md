# Gold Bot Simulator

Simulador 100% virtual de estratégias mecânicas para XAU/USD com dados reais. Nenhuma ordem real ou demonstrativa é enviada a corretoras.

## Método de Reversão Seletiva (experimental)

O método usa modelos exportados para detectar compra/venda em candles M1 fechados e saídas em 15 ou 60 minutos. Os presets disponíveis são `reversal_v1` e `reversal_v2`; a configuração padrão ativa usa `reversal_v2`, sem limite de entradas ou posições do método, sujeito ao módulo de risco existente.

Evidência fora da amostra 2020–2026 do preset v2: cerca de 4,5 entradas por dia útil, win rate de 59,3%, profit factor líquido de 1,24 com custo de US$ 0,25 por onça e 1,16 com custo de US$ 0,40, positivo em 4 de 7 anos. O teste permitiu posições sobrepostas e exposição simultânea muito maior que o limite de 0,5% por operação deste projeto.

Limitações: resultados dependem de custos fixos, de uma base de terceiros e de modelos treinados até 11/11/2026; não há garantia de lucro; o preset v1 tem cerca de 17 operações por ano, IC 95% da operação inclui zero, pode ter PF abaixo de 1 em stress e não acerta 70%; a direção em M1 não é lucrativa. O método não conclui o modelo como válido automaticamente: saúde da fonte, volume real, paridade e kill-switch precisam estar verdes.
