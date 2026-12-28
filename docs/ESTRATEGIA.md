# Estratégia `gold_range` e política de execução

Todos os horários são **UTC**. Parâmetros padrão (editáveis em Configurações, sempre em novas **versões**; operações antigas mantêm a versão em que foram feitas):

| Parâmetro | Padrão |
|---|---|
| Faixa de referência | 08:00–09:00 |
| Janela mecânica de entradas | 09:00–21:30 |
| EMA | 50 (semeada com a média simples dos 50 primeiros fechamentos) |
| ATR | 14 (Wilder) |
| Stop | distância = altura da faixa, limitada a [1×ATR, 3×ATR] |
| Alvo | 2 × distância do stop (risco:retorno 2:1) |
| Encerramento por horário | 21:30 |
| Folga do rompimento | US$ 0,00 |
| Mínimo de candles na faixa | 45 de 60 |
| Risco máximo por operação | 0,5% do patrimônio |
| Entradas máximas por dia | 50 |

## Como cada sinal é calculado

1. **Faixa**: máxima (`hi`) e mínima (`lo`) dos candles M1 fechados entre 08:00 e 09:00. Só é válida se houver ao menos `minRangeCandles` (45) candles reais; caso contrário o dia **não opera** (nada é interpolado).
2. **Rompimento válido** (avaliado ao fechamento de cada candle M1, dentro de 09:00–17:00):
   - **Compra**: `close > hi + folga` **e** `close > EMA50` (confirmação de tendência).
   - **Venda**: `close < lo − folga` **e** `close < EMA50`.
3. Exige indicadores prontos (histórico suficiente para EMA e ATR). Sem histórico suficiente o sinal é registrado como *suprimido (warmup)* e não vira operação.
4. A estratégia-base aceita o primeiro rompimento válido durante a janela mecânica. Quando a IA quantitativa está ativa e armada, uma direção `long` ou `short` fornecida pela análise externa pode ser executada a qualquer momento em que houver candle fechado elegível, antes do encerramento às 21:30; sem direção externa, a regra M1 continua usando rompimentos quantitativos. Rearmes permanecem sujeitos ao limite rígido de 50 entradas/dia.
5. **Stop Loss** = preço de execução ∓ distância do stop; **Take Profit** = preço de execução ± distância × R.
6. **Encerramento por horário**: a posição aberta é fechada na abertura do primeiro candle ≥ 21:30 (ou do primeiro candle do dia seguinte, marcado `time_close_late`).
7. **Limites**: cada entrada respeita teto de 0,5% de risco, limite de 50 entradas por dia, exposição e margem. Não há suspensão automática por perda diária, drawdown acumulado ou sequência de perdas; use a pausa imediata para interromper entradas.

## Política de execução (sem otimismo artificial)

- Só **candles fechados** são processados, em ordem cronológica. Candle duplicado/fora de ordem/inválido é descartado e registrado.
- Sinal no **fechamento** do candle *t* → ordem executada na **abertura de *t+1***, e somente se *t+1* for contíguo; se houver buraco, a ordem expira (`expired_gap`).
- A série é de **preço único** (tratado como médio). Compra paga `preço + spread/2 + slippage`; venda recebe `preço − spread/2 − slippage` (valores **estimados**, configuráveis).
- Stop/alvo são avaliados contra Bid/Ask derivados, usando máxima/mínima do candle. **Se stop e alvo são tocados no mesmo candle, vale o stop** e a operação é marcada `ambíguo` (não há dados intrabar para saber a ordem).
- Gap que ultrapassa stop/alvo executa na **abertura** do candle (não no preço do stop/alvo).
- **Dimensionamento**: lotes = mínimo entre (risco até 0,5% ÷ perda por lote até o stop, já com custos de saída), (exposição nominal configurada) e (margem com alavancagem simulada); arredondado para baixo no passo de lote (mín. 0,01; 1 lote = 100 oz — **confira o contrato da sua corretora**, ele não é universal).
- Custos: spread, slippage, comissão por lote, financiamento por lote/noite. Todos rotulados **estimados** (a fonte gratuita não tem Bid/Ask).

## Recuperação e dados desatualizados

- Cada candle tem `fetched_at`. Candle que chega com atraso > `MAX_LATENCY_SEC` (240 s) é processado como **recuperação**: atualiza indicadores e posições abertas, mas **não gera novas entradas retroativas**.
- Candles do bootstrap (histórico inicial) alimentam apenas os indicadores (*warmup*).
- Reinício: o estado completo (posição, ordens pendentes, indicadores, contadores do dia) é persistido; chaves únicas impedem repetir sinal, ordem ou operação.

## v2: filtros opcionais e notícias
- H2 filtro de volatilidade (faixa ≥ N × mediana), H4 portão de custo (custo ≤ N × R), H3 bloqueio por notícias de peso A/B e veto temporal por análise externa recente. Se a análise externa estiver ausente, o sinal quantitativo local continua sujeito aos filtros de candle, risco e notícias; a indisponibilidade não cria um sinal.
- O modo `shadow` é padrão e registra os sinais `+1/−1/0` e operações hipotéticas em estado separado, sem posições na conta principal. `active` só habilita a regra M1: armamento manual separado (`ARM_AI`) é obrigatório. A confirmação quantitativa substitui o gatilho mecânico simples e exige direção do candle alinhada ao rompimento, corpo ≥55% da amplitude, fechamento na faixa direcional externa de 30%, amplitude ≤2,5 ATR e score ≥0,75. A análise externa recente pode vetar divergências/risco alto; indisponibilidade dela não impede a análise quantitativa. Ordens resultantes são exclusivamente virtuais.
- A pausa imediata desarma a IA e bloqueia entradas; retomar não rearma. Posições abertas continuam sendo geridas.

## Auditoria por operação

Em **Operações simuladas** e em **Relatórios → Relatório individual por operação**, cada operação encerrada reúne o resultado do trade com o sinal que autorizou a entrada. O relatório lista as operações encerradas da mais recente para a mais antiga, em páginas de 50. A ficha guarda o candle e a faixa usados, confirmação da EMA, score e métricas quantitativas com seus limites, modo/armamento, controles aplicados, recomendação ou veto externo quando disponível, preços simulados de entrada/saída, custos, motivo de encerramento e resultado líquido em múltiplos de R. O R apresentado é `resultado líquido / risco inicial`; os custos continuam estimados.

O sinal de entrada é associado pelo candle que fechou imediatamente antes da execução no candle seguinte. A mesma ficha é incluída no CSV de operações. Sinais históricos sem esse detalhamento aparecem explicitamente como não registrados; o sistema não reconstrói critérios que não foram persistidos. Esses registros documentam somente simulações virtuais, não execuções em corretora.
