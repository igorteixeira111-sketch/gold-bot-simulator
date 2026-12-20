# Estratégia `gold_range` e política de execução

Todos os horários são **UTC**. Parâmetros padrão (editáveis em Configurações, sempre em novas **versões**; operações antigas mantêm a versão em que foram feitas):

| Parâmetro | Padrão |
|---|---|
| Faixa de referência | 08:00–09:00 |
| Janela de entradas | 09:00–17:00 |
| EMA | 50 (semeada com a média simples dos 50 primeiros fechamentos) |
| ATR | 14 (Wilder) |
| Stop | distância = altura da faixa, limitada a [1×ATR, 3×ATR] |
| Alvo | 2 × distância do stop (risco:retorno 2:1) |
| Encerramento por horário | 21:30 |
| Folga do rompimento | US$ 0,00 |
| Mínimo de candles na faixa | 45 de 60 |

## Como cada sinal é calculado

1. **Faixa**: máxima (`hi`) e mínima (`lo`) dos candles M1 fechados entre 08:00 e 09:00. Só é válida se houver ao menos `minRangeCandles` (45) candles reais; caso contrário o dia **não opera** (nada é interpolado).
2. **Rompimento válido** (avaliado ao fechamento de cada candle M1, dentro de 09:00–17:00):
   - **Compra**: `close > hi + folga` **e** `close > EMA50` (confirmação de tendência).
   - **Venda**: `close < lo − folga` **e** `close < EMA50`.
3. Exige indicadores prontos (histórico suficiente para EMA e ATR). Sem histórico suficiente o sinal é registrado como *suprimido (warmup)* e não vira operação.
4. **Um sinal por dia** (o primeiro rompimento válido). Por isso o limite de 2 entradas/dia funciona como teto, mas esta estratégia, sozinha, não chega a usá-lo.
5. **Stop Loss** = preço de execução ∓ distância do stop; **Take Profit** = preço de execução ± distância × R.
6. **Encerramento por horário**: a posição aberta é fechada na abertura do primeiro candle ≥ 21:30 (ou do primeiro candle do dia seguinte, marcado `time_close_late`).
7. **Suspensão por risco**: se a queda do patrimônio marcado a mercado no dia (realizado + aberto) atingir o limite (2% do patrimônio no início do dia), novas entradas ficam bloqueadas no dia e a posição aberta é encerrada na abertura do candle seguinte.

## Política de execução (sem otimismo artificial)

- Só **candles fechados** são processados, em ordem cronológica. Candle duplicado/fora de ordem/inválido é descartado e registrado.
- Sinal no **fechamento** do candle *t* → ordem executada na **abertura de *t+1***, e somente se *t+1* for contíguo; se houver buraco, a ordem expira (`expired_gap`).
- A série é de **preço único** (tratado como médio). Compra paga `preço + spread/2 + slippage`; venda recebe `preço − spread/2 − slippage` (valores **estimados**, configuráveis).
- Stop/alvo são avaliados contra Bid/Ask derivados, usando máxima/mínima do candle. **Se stop e alvo são tocados no mesmo candle, vale o stop** e a operação é marcada `ambíguo` (não há dados intrabar para saber a ordem).
- Gap que ultrapassa stop/alvo executa na **abertura** do candle (não no preço do stop/alvo).
- **Dimensionamento**: lotes = mínimo entre (risco 0,5% ÷ perda por lote até o stop, já com custos de saída), (exposição nominal ≤ 100% do patrimônio) e (margem com alavancagem simulada 20×); arredondado para baixo no passo de lote (mín. 0,01; 1 lote = 100 oz — **confira o contrato da sua corretora**, ele não é universal).
- Custos: spread, slippage, comissão por lote, financiamento por lote/noite. Todos rotulados **estimados** (a fonte gratuita não tem Bid/Ask).

## Recuperação e dados desatualizados

- Cada candle tem `fetched_at`. Candle que chega com atraso > `MAX_LATENCY_SEC` (240 s) é processado como **recuperação**: atualiza indicadores e posições abertas, mas **não gera novas entradas retroativas**.
- Candles do bootstrap (histórico inicial) alimentam apenas os indicadores (*warmup*).
- Reinício: o estado completo (posição, ordens pendentes, indicadores, contadores do dia) é persistido; chaves únicas impedem repetir sinal, ordem ou operação.

## v2: filtros opcionais e notícias
- H2 filtro de volatilidade (faixa ≥ N × mediana), H4 portão de custo (custo ≤ N × R), H3 bloqueio por notícias de peso A/B, veto de IA (observação por padrão). Todos desligados/observação até validação fora da amostra (60/20/20, no máximo 8 variantes).
