# IA como analista (GitHub Actions + GitHub Models)

**Operação 100% virtual.** Nenhuma ordem real ou de conta demo é enviada a corretoras. A IA **não opera**: ela só devolve uma análise estruturada (regime, risco, viés, risco de notícia, veto) que o simulador pode, no máximo, usar para **bloquear uma entrada virtual**.

## Como funciona
1. O workflow `ai-analysis.yml` roda a cada ~15 min (dias úteis, UTC) e chama `scripts/ai-analyze.mjs`.
2. O script lê `GET /api/ai/context` (candles M5 reais já armazenados, ATR, EMA, máx/mín do dia, calendário de notícias).
3. Envia o contexto ao GitHub Models (`https://models.github.ai/inference/chat/completions`, modelo padrão `openai/gpt-4o-mini`) com `GITHUB_TOKEN` e `permissions: models: read`.
4. Valida a resposta (enums fechados) e faz `POST /api/admin/ai/analyses` com o **token de analista**, que só tem permissão para isso.

## Modos (Configurações → IA e notícias)
- **off**: análises são ignoradas pelo simulador.
- **shadow (padrão)**: o simulador registra no sinal "ai_would_veto" quando a IA teria vetado, **sem mudar operações**. Aparece em Validação.
- **active**: o veto bloqueia a entrada (motivo `ai_veto`). Exige `confirm: "ACTIVATE_AI"` e ao menos **100 análises avaliadas**.

## Avaliação
Só **forward** (análises gravadas ao vivo comparadas com os candles seguintes). Backtest com LLM sobre dados históricos não é confiável (o modelo pode ter visto esse período no treinamento). Compare o acerto direcional com a participação de altas no período; amostra pequena não prova nada.

## Notícias
- Importe o calendário em Configurações (JSON). Classes: A=1,0 (FOMC, NFP, CPI core), B=0,5, C=0,2, D=0,2. Use datas de fontes oficiais.
- Classe A/B: bloqueio de entradas de 15 min antes a 30 min depois (`news_blackout`).
- Estudo de eventos (Validação): razão de volatilidade 30 min depois/antes e |movimento| em 5/15/60 min, por tipo, com candles reais.
- Ainda **não** existe previsão de direção por "surpresa" (exige consenso de fonte licenciada) nem pesos autoajustáveis: são as fases 2–3 do plano.

## Filtros v2 (Configurações → nova versão)
`strategy.filters.minRangeVsMedian` (faixa ≥ N × mediana das últimas 20; 0=off) e `strategy.filters.maxCostR` (custo ida e volta ≤ N × distância do stop; 0=off). Valem a partir da meia-noite UTC seguinte.

## Publicar
1. Aplique a migração: `npm run migrate:remote -w worker`; faça deploy do worker.
2. Em Configurações, gere o **token do analista** (aparece uma vez).
3. No GitHub: Settings → Secrets → `ANALYST_TOKEN`; Variables → `API_URL` (URL do worker) e, opcional, `AI_MODEL`.
4. Rode o workflow manualmente (Actions → ai-analysis → Run workflow) e confira o cartão "Analista de IA" no Dashboard.

## Limites
- GitHub Models gratuito tem limite de requisições (valores podem mudar; o script apenas pula o ciclo ao receber 429).
- Agendamentos do Actions podem atrasar; análises têm validade de 30 min e a IA fica sem efeito se ficarem velhas.
- O modelo pode errar; por isso começa em shadow.

## Notícias automáticas e IA que decide na notícia (v3)

**Tudo virtual. O app nunca envia ordens a corretoras.**

### Calendário automático
- `scripts/sync-calendar.mjs` lê o arquivo oficial do BLS (`bls.ics`: Employment Situation/NFP, CPI, PPI, ECI, JOLTS), converte o horário do leste dos EUA para UTC e soma as datas do FOMC de `scripts/fomc-dates.json` (calendário do Fed; revise quando o Fed atualizar).
- O workflow `sync-calendar.yml` roda toda segunda e manualmente. Usa a variável `API_URL` e o secret `ANALYST_TOKEN` (o token do analista só pode enviar análises e o calendário).
- Não há consenso/valor divulgado (dados pagos). Por isso o app não calcula "surpresa".
- Os testes usam ICS sintético, sem dados reais. O download real do BLS não foi testado no ambiente de desenvolvimento.

### Livro de notícias da IA
- Após um evento de peso ≥ 0,5, o Worker mede a reação dos 5 primeiros minutos e chama o **Cloudflare Workers AI** (binding `[ai]` no `wrangler.toml`) para decidir `long`, `short` ou `none`, com confiança mínima de 0,6.
- A operação virtual entra no candle seguinte, com stop pela volatilidade normal, alvo 1,5R, saída por tempo em 60 min e custos estimados. Resultados em R.
- O livro é separado da estratégia principal e comparado com duas regras mecânicas: seguir e contrariar a reação inicial.
- Sem candles completos, a decisão fica `sem_dados`. Nada é inventado.
- Limites: cota gratuita de ~15–25 chamadas/dia; poucos eventos por mês, então a amostra demora; a primeira reação costuma se reverter; o desempenho de LLM não pode ser validado no passado (vazamento de informação), só ao vivo.
- Modo padrão `paper`. Pode ser desligado em Configurações. A migração `0004_news_book.sql` roda no deploy.
