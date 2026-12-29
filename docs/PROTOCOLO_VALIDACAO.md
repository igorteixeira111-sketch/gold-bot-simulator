# Protocolo de validação (congelado em 22/12/2026)

Objetivo: decidir se a estratégia tem vantagem estatística real, sem se enganar. **Tudo continua virtual. Nenhuma ordem real ou demonstrativa é enviada.**

## 1. Hipótese e estratégia congeladas
- Hipótese: o rompimento da faixa 08:00–09:00 UTC, na direção da EMA50, rende R médio líquido positivo em XAU/USD, depois de custos.
- Versão da estratégia: a versão ativa na data deste documento. **Não ajustar parâmetros nem filtros** durante o período de validação. Mudou algo? Isso é uma nova estratégia e zera a contagem ao vivo (reset da simulação) e entra no registro de variantes.
- Métrica: R líquido por operação (resultado dividido pelo risco inicial). Acerto (% de ganhos) **não** é critério: uma estratégia pode acertar muito e perder dinheiro.

## 2. Portas de decisão ao vivo (aparecem no painel, em Validação)
1. 100 operações ao vivo.
2. R médio líquido maior que zero com spread e deslizamento dobrados.
3. t maior que 2. Confiança forte só perto de t = 3 (cerca de 250 operações).
Se qualquer porta falhar com 100 operações, a estratégia é encerrada, não ajustada.

## 3. Testes no passado (script `npm run robustness -w engine`)
- Estresse de custos 1×, 2× e 3×.
- Teste contra direção aleatória, com os mesmos horários, stops e alvos.
- Capital de US$ 500: conta as entradas recusadas e mostra por qual limite (risco, exposição ou margem).
- Sharpe deflacionado com o número de variantes do registro abaixo.
Dados até dezembro/2026 já foram vistos para escolher parâmetros: servem para diagnóstico, não como prova.

## 4. Registro de variantes testadas (conte tudo; acrescente uma linha a cada teste novo)
| # | Data | O que foi testado | Resultado resumido |
| --- | --- | --- | --- |
| 1–5 | dez/2026 | Backtests #1 a #5 no painel (janelas e versões diferentes; #2 e #3 truncados pelo limite de 5.000 candles) | #5: 12 operações, R positivo pequeno, não independente |
| 6 | dez/2026 | Versão 2: filtro de volatilidade H2 | sem teste independente |
| 7 | dez/2026 | Versão 2: filtro de custo H4 | sem teste independente |
| 8 | dez/2026 | Bloqueio de notícias (15 min antes a 30 depois) | estudo de eventos com 1 evento |
| 9 | dez/2026 | Rearme após operação (`strategy.rearm`), mais de um sinal por dia | só em diagnóstico offline; não ativado ao vivo |
| 10–73 | 2012–2026 | Busca fechada das 64 configurações de reversão (reversal_v1 e reversal_v2) | parâmetros fixados nos quantis de treino; as variantes integram a contagem do `--trials` |

Use pelo menos 73 como `--trials` até haver contagem melhor. Os critérios pré-registrados de rejeição do método de reversão são: taxa bruta acima de 1% das velas/dia ou 40 sinais/24 h, profit factor líquido < 1 após 200 trades fechados, drawdown acumulado > 10% do capital virtual e saúde da fonte falsa por 3 ciclos. Qualquer gatilho coloca o método em `off`; reativação exige ação humana e saúde verde.
