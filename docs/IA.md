# IA como analista (GitHub Actions + GitHub Models)

**Operação 100% virtual.** Nenhuma ordem real ou de conta demo é enviada a corretoras. O motor avalia numericamente cada candle M1 fechado e pode propor compra (`+1`), venda (`-1`) ou aguardar (`0`). O modelo externo GitHub Models analisa candles M5 aproximadamente a cada 15 min como camada adicional; ele não acessa corretoras nem define diretamente lote, stop ou alvo.

## Como funciona
1. O workflow `ai-analysis.yml` roda a cada ~15 min (dias úteis, UTC) e chama `scripts/ai-analyze.mjs`.
2. O script lê `GET /api/ai/context` (candles M5 reais já armazenados, ATR, EMA, máx/mín do dia, calendário de notícias). Independentemente desse workflow, o Worker processa os candles M1 recebidos pelo ciclo agendado.
3. Envia o contexto ao GitHub Models (`https://models.github.ai/inference/chat/completions`, modelo padrão `openai/gpt-4o-mini`) com `GITHUB_TOKEN` e `permissions: models: read`.
4. Avalia padrões de candles, direção, confiança e momento, valida a resposta e faz `POST /api/admin/ai/analyses` com o **token de analista**. Um evento oficial A/B na janela de proteção força `wait` e cancela o sinal direcional.

## Modos e armamento (Configurações → IA e notícias)
- **shadow (padrão)**: calcula e grava `+1` compra, `−1` venda ou `0` aguardar e mantém um estado/portfólio hipotético separado. Custos, stops e alvos são aplicados, mas esse livro **nunca abre posições na conta principal**. Resultados aparecem em Configurações.
- **active**: habilita a regra numérica M1 para operação virtual, mas **não arma** a estratégia por si só. Exige primeiro confirmação `ACTIVATE_AI` e, em uma ação separada, confirmação `ARM_AI`. A IA não precisa cumprir um número mínimo de operações antes desse armamento manual.
- **off**: não cria novas entradas; posições que já estão abertas continuam sendo geridas pelo motor.
- **Pausa imediata** bloqueia novas entradas e desarma a IA. Retomar a simulação não rearma; é necessária nova confirmação. Desarmar também não fecha uma posição já aberta, que continua sob gestão de stop/alvo/horário.

O armamento somente autoriza operações **virtuais**. O simulador precisa estar ligado e a fonte validada. Um evento oficial A/B na janela de proteção continua bloqueando uma entrada. A regra ativa exige rompimento confirmado por EMA e candle direcional com corpo ≥55% da amplitude, fechamento na faixa direcional externa de 30%, amplitude ≤2,5 ATR e score ≥0,75. A análise externa ausente ou vencida não interrompe o modelo numérico local.

### Limites operacionais fixos
- Risco máximo de **0,5% do patrimônio por operação** (o tamanho pode resultar em risco menor).
- Até **50 entradas por dia**, inclusive com rearme após retornar à faixa.
- Não há pausa automática por perda diária, drawdown acumulado ou sequência de perdas. Exposição, margem, tamanho mínimo, custos estimados, stops/alvos, bloqueio de notícias e pausa manual permanecem aplicáveis.

As configurações persistidas antes da atualização também passam por esses limites em runtime; eventual `maxDailyLossPct` antigo é ignorado, sem reescrever o histórico de versões.

O sinal de direção usa somente candles fechados disponíveis. A saída numérica é `+1` compra, `-1` venda, `0` aguardar; score, padrão e medidas OHLC ficam registrados. A ordem é simulada na abertura do candle seguinte. `now` só indica ausência de veto temporal; não garante oportunidade ou lucro. `wait` veta entradas durante a validade da análise. A análise numérica acompanha cada candle processado, mas a consulta do provedor é REST agendada (normalmente 1–2 min), não streaming tick a tick. O GitHub Models continua em cadência aproximada de 15 min.

## Avaliação
O livro shadow é forward: sinais e operações hipotéticas são comparados aos dados recebidos depois, sem alterar a conta principal. Para uma comparação histórica de estratégia-base × regra M1, execute o relatório walk-forward com candles reais já armazenados:

```bash
npm run walk-forward -w engine -- --api https://SEU-WORKER.workers.dev \
  --from 2025-01-01 --to 2025-12-31 --windows 3 --out walk-forward.json
```

O relatório reserva cronologicamente 70% inicial para desenvolvimento e divide os 30% finais em janelas OOS; também compara períodos/regimes, eleva os custos em 50% e varia o slippage entre 1,0× e 1,5× usando apenas volatilidade anterior. Faça backfill suficiente antes de rodar. **Não ajuste os parâmetros olhando o OOS**; um número mínimo de operações, sozinho, não demonstra vantagem. A análise histórica do LLM não é uma validação confiável, pois o modelo pode ter visto esses dados no treinamento.

Em Configurações → Dados históricos reais e backtest, habilite **Testar IA quantitativa M1** para reproduzir a regra de candles sobre os candles reais do backfill. Esse replay aplica sizing, custos, limites fixos e bloqueios dos eventos cadastrados. Ele não reexecuta o GitHub Models nem inventa análises externas para o passado; decisões do LLM só podem ser avaliadas forward quando foram efetivamente registradas ao vivo.

## Notícias
- Importe o calendário em Configurações (JSON). Classes: A=1,0 (FOMC, NFP, CPI core), B=0,5, C=0,2, D=0,2. Use datas de fontes oficiais.
- Classe A/B: bloqueio de entradas de 15 min antes a 30 min depois (`news_blackout`).
- Estudo de eventos (Validação): razão de volatilidade 30 min depois/antes e |movimento| em 5/15/60 min, por tipo, com candles reais.
- Ainda **não** existe previsão de direção por "surpresa" (exige consenso de fonte licenciada) nem pesos autoajustáveis: são as fases 2–3 do plano.

## Filtros v2 (Configurações → nova versão)
`strategy.filters.minRangeVsMedian` (faixa ≥ N × mediana das últimas 20; 0=off) e `strategy.filters.maxCostR` (custo ida e volta ≤ N × distância do stop; 0=off). Valem a partir da meia-noite UTC seguinte.

## Publicar
1. Aplique as migrações (modo `shadow`, IA desarmada por padrão): `npm run migrate:remote -w worker`; faça deploy do worker.
2. Em Configurações, gere o **token do analista** (aparece uma vez).
3. No GitHub: Settings → Secrets → `ANALYST_TOKEN`; Variables → `API_URL` (URL do worker) e, opcional, `AI_MODEL`.
4. Rode o workflow manualmente (Actions → ai-analysis → Run workflow) e confira o cartão "Analista de IA" no Dashboard.

## Limites
- GitHub Models gratuito tem limite de requisições (valores podem mudar; o script apenas pula o ciclo ao receber 429).
- Agendamentos do Actions podem atrasar; análises têm validade de 30 min e a IA fica sem efeito se ficarem velhas.
- A camada quantitativa é uma regra mensurável, não um modelo treinado; thresholds podem perder oportunidades e não são garantia de desempenho. O modelo externo pode errar padrões ou direção; confiança não é probabilidade calibrada. Não existe estratégia que garanta lucro máximo.

## Notícias automáticas e IA que decide na notícia (v3)

**Tudo virtual. O app nunca envia ordens a corretoras.**

### Calendário automático
- `scripts/sync-calendar.mjs` lê o arquivo oficial do BLS (`bls.ics`: Employment Situation/NFP, CPI, PPI, ECI, JOLTS), converte o horário do leste dos EUA para UTC e soma as datas do FOMC de `scripts/fomc-dates.json` (calendário do Fed; revise quando o Fed atualizar).
- O workflow `sync-calendar.yml` roda toda segunda e manualmente. Usa a variável `API_URL` e o secret `ANALYST_TOKEN` (o token do analista só pode enviar análises e o calendário).
- Não há consenso/valor divulgado (dados pagos), manchetes em tempo real ou dados do Investing.com. Por isso o app não calcula "surpresa". O calendário é atualizado semanalmente, não em tempo real.
- Os testes usam ICS sintético, sem dados reais. O download real do BLS não foi testado no ambiente de desenvolvimento.

### Livro de notícias da IA
- Após um evento de peso ≥ 0,5, o Worker mede a reação dos 5 primeiros minutos e chama o **Cloudflare Workers AI** (binding `[ai]` no `wrangler.toml`) para decidir `long`, `short` ou `none`, com confiança mínima de 0,6.
- A operação virtual entra no candle seguinte, com stop pela volatilidade normal, alvo 1,5R, saída por tempo em 60 min e custos estimados. Resultados em R.
- O livro é separado da estratégia principal e comparado com duas regras mecânicas: seguir e contrariar a reação inicial.
- Sem candles completos, a decisão fica `sem_dados`. Nada é inventado.
- Limites: cota gratuita de ~15–25 chamadas/dia; poucos eventos por mês, então a amostra demora; a primeira reação costuma se reverter; o desempenho de LLM não pode ser validado no passado (vazamento de informação), só ao vivo.
- Modo padrão `paper`. Pode ser desligado em Configurações. A migração `0004_news_book.sql` roda no deploy.
