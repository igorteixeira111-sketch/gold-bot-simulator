# Manutenção

- **Atualizar o código**: suba as mudanças no GitHub; o CI roda testes. Backend: *Actions → Publicar backend* (aplica migrações novas, nunca edite migrações já aplicadas: crie `000N_nome.sql`). Painel: publica sozinho ao alterar `web/`.
- **Criar nova versão de parâmetros**: Configurações → *Nova versão*. Vale a partir da próxima meia-noite UTC; não altera operações antigas.
- **Pausar entradas**: Configurações → *Pausar novas entradas* (posições abertas continuam sendo geridas). *Desligar* interrompe o processamento.
- **Reiniciar capital**: botão *Reiniciar capital* (abre nova "época"; histórico anterior fica no banco, acessível por `?epoch=N` na API).
- **Monitorar**: Dashboard (idade do preço), Configurações → Fonte (créditos do dia, últimas execuções, lacunas) e Logs. Se o status da fonte ficar `unavailable/degraded`, as entradas são suprimidas.
- **Limites gratuitos**: acompanhe o uso do D1 no painel da Cloudflare. Para limpar candles antigos já fora de qualquer backtest/relatório (execute no console do D1, com cuidado):
  `DELETE FROM candles WHERE ts < strftime('%s','now') - 90*86400;`
- **Rotacionar o token admin**: defina o secret `SETUP_TOKEN`, rode no console do D1 `DELETE FROM admin_users;` e repita o passo 5 de PUBLICAR.md.
- **Trocar de fonte de dados**: implemente `CandleProvider` em `worker/src/adapters/`, ajuste `SOURCE_ID` e rode a validação. Candles de fontes diferentes nunca devem ser misturados num mesmo backtest sem revisão.
- **Desenvolvimento local**: Node ≥ 22.13; `npm ci && npm run typecheck && npm test`.
