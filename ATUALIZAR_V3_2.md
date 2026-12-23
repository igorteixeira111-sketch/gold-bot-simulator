# Atualização v3.2: mais sinais por dia (cumulativa, inclui v3 e v3.1)

Tudo continua **virtual**. Nenhuma ordem real é enviada. Este pacote contém todos os arquivos novos ou alterados desde a v2. Se você já aplicou a v3, pode aplicar este por cima sem problema.

## O que há de novo
- **Mais de um sinal por dia (v3.2):** opção `strategy.rearm`, desligada por padrão. Depois de uma operação fechar, o motor aceita novo sinal quando o preço volta para dentro da faixa e rompe de novo. A estratégia atual e a simulação ao vivo **não mudam** até você ligar a opção.
- **Módulo de robustez** no motor: R por operação, t, intervalo de confiança, Sharpe deflacionado, estresse de custos (1×, 2×, 3×) e teste contra direção aleatória.
- **Script de relatório** que roda nos seus candles reais: `npm run robustness -w engine`.
- **Portas de decisão ao vivo** no painel (tela Validação): 100 operações, R médio positivo com custo dobrado e t acima de 2.
- **Política opcional de lote mínimo** (`risk.minLotMaxRiskPct`), desligada por padrão.
- **Protocolo congelado** em `docs/PROTOCOLO_VALIDACAO.md`, com o registro de variantes testadas.
- Da v3: calendário automático (BLS + FOMC) e livro de notícias da IA.

## Passo 1. Subir os arquivos (Codespaces)
1. Abra o repositório no Codespaces.
2. Arraste `atualizacao-v3-2.zip` para a raiz do projeto.
3. No terminal:
```bash
unzip -o atualizacao-v3-2.zip
rm atualizacao-v3-2.zip
```

## Passo 2. Conferir (2 min)
```bash
npm ci
npm run typecheck
npm test
node --test scripts/*.test.mjs
```
Esperado: motor 68 testes, Worker 85, scripts 4, sem erros.

## Passo 3. Enviar ao GitHub
```bash
git add -A
git status
git commit -m "v3.2: rearme e validacao, portas de decisao e calendario automatico"
git push
```
Confira no `git status` que não há `.env` nem tokens.

## Passo 4. Publicar o backend
**Actions → Publicar backend → Run workflow.** Aplica a migração `0004` (se ainda não aplicada) e publica o Worker. O painel é republicado pelo workflow do frontend; se não for automático, rode-o também.

## Passo 5. Rodar o relatório de robustez nos seus dados
Na raiz do projeto, no Codespaces (precisa de internet para chamar o seu Worker):
```bash
npm run robustness -w engine -- --api https://gold-bot-simulator.igorteixeira111.workers.dev --from 2026-10-12 --to 2026-12-20 --capital 500 --trials 8
```
- Antes, confirme o backfill (máximo 3 dias por vez). O script recusa dados truncados e avisa dos buracos.
- Para ver o cenário em que o lote mínimo é aceito mesmo arriscando mais que 0,5%, acrescente `--min-lot-risk 3` (aceita até 3% de risco real por operação). Entenda o risco antes de usar.
- Para guardar o resultado: `--out relatorio.json`.
- A seção 5 do relatório compara a estratégia com e sem rearme (`--max-entries 3` define o máximo de entradas por dia). Só adote o rearme se o R médio não piorar, continuar positivo com custo dobrado e o t melhorar. As operações extras não são independentes.
- Cole aqui só o texto do relatório (ele não contém segredos).

## Passo 6. Acompanhar ao vivo
Painel → **Validação → Portas de decisão**. Não mude parâmetros durante a validação (veja o protocolo). Se uma porta falhar com 100 operações, a estratégia é encerrada em vez de ajustada.

## Passo 7. Pendências antigas
- Capital: `POST /api/admin/simulator/reset` com `{"confirm":"RESET","initialCapital":500}` (use seu token de admin em variável de ambiente; não cole em chat). **Antes,** rode o relatório do Passo 5: com US$ 500 e o teto de exposição padrão (100%) nenhuma operação seria aberta.
- Token do analista (`ANALYST_TOKEN`) e `API_URL` no GitHub, depois o workflow "Sincronizar calendário de notícias".

## Limites
- Nada disto foi executado contra o seu Worker real; no ambiente de desenvolvimento só foi testado com dados sintéticos identificados como tal.
- O relatório descreve o passado já visto. Não prova lucro futuro.
- A evidência acadêmica de base é negativa para day trade de varejo.
