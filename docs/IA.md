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
