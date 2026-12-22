# Limitações conhecidas

Leia isto antes de interpretar qualquer número do painel.

## Dados
1. **A fonte de preços NÃO foi validada de ponta a ponta neste ambiente de desenvolvimento** (sem acesso à internet para o provedor). O adaptador (Twelve Data), os erros de API, limites e dados atrasados foram testados com um fornecedor simulado. A validação real é a etapa "Validar fonte" no painel e é **obrigatória** antes de ligar a simulação.
2. **Não está confirmado que o XAU/USD está disponível no plano gratuito** da Twelve Data (a documentação pública não é conclusiva para esse símbolo). Se a validação falhar com erro de plano, é preciso outro provedor — a interface `CandleProvider` (`worker/src/adapters/types.ts`) existe para isso; nenhum outro adaptador foi implementado.
3. Plano gratuito (Basic): ~8 chamadas/min e ~800/dia, uso **não comercial**. O sistema usa 1 chamada por ciclo (a cada 2 min no pregão ≈ 400/dia) com orçamento de 700/dia.
4. A série **não tem Bid/Ask nem volume**: o spread é *estimado* e o volume fica nulo. Resultados dependem desse spread/slippage assumido.
5. Latência: o candle chega ao sistema 1–3 min depois de fechar (cron de 2 min + atraso do provedor). Entradas usam o candle seguinte, então a execução simulada é otimista em relação à latência real.
6. Calendário de mercado aproximado (fim de semana e pausa diária 22–23h UTC); feriados não estão modelados. Lacunas fora desse calendário são registradas como *inesperadas*.

## Simulação
7. Sem dados intrabar: a ordem entre stop e alvo no mesmo candle é desconhecida (regra conservadora: stop primeiro).
8. Slippage é constante, não depende de volatilidade/liquidez/notícias.
9. Especificações de contrato (100 oz/lote, passo 0,01, alavancagem 20×) são **padrões configuráveis**, não as de uma corretora específica.
10. Uma estratégia, um instrumento, um sinal por dia. Dezenas de operações são pouco para conclusão estatística.
11. Otimizar parâmetros olhando o mesmo período usado para validar gera sobreajuste; a tela de Validação avisa quando há várias versões testadas sobre o mesmo período, mas não impede.

## Infraestrutura (planos gratuitos)
12. Worker gratuito: **10 ms de CPU por execução**. Por isso: ≤120 candles por ciclo, backtests em fatias de 500 candles, autenticação por token aleatório (hash SHA-256, sem bcrypt/PBKDF2). Um backtest longo leva muitos ciclos de cron (ou chamadas manuais de `advance`).
13. D1 gratuito: limites diários de leitura/escrita e de armazenamento. Candles M1 acumulam (~1.000/dia útil); planeje limpeza/arquivamento (veja MANUTENCAO.md).
14. O cron do Cloudflare não é garantido ao segundo; ciclos podem atrasar. O sistema trata isso como recuperação, nunca inventa operações.
15. Um único administrador (token). Rotação do token exige intervenção no banco (veja MANUTENCAO.md).
16. Limitação de requisições públicas é por instância (melhor esforço); para proteção forte use as regras de rate limiting da Cloudflare.

## Estado do projeto
17. O painel foi **compilado e verificado por tipos**, mas **não foi inspecionado visualmente em navegador** neste ambiente; revise o layout após publicar.
18. Os testes de integração emulam o D1 com `node:sqlite`; o comportamento no D1 real (limites, latência) só se confirma em produção.
19. Nenhum resultado de desempenho é apresentado neste repositório: não há dados reais armazenados. Os testes usam dados sintéticos, claramente marcados, apenas para verificar a mecânica.

## IA e notícias (v2)
- A IA é analista, não operadora; começa em modo observação. Não há evidência ainda de que ela melhore o resultado.
- LLM não pode ser validado com backtest histórico (vazamento de treinamento): só avaliação forward.
- Limites gratuitos do GitHub Models e atrasos do Actions reduzem a cadência.
- Calendário de notícias é manual; não há consenso/“surpresa” nem pesos autoajustáveis ainda.
- Os filtros v2 são hipóteses a validar fora da amostra, não resultados.

## Notícias e IA (v3)
- Calendário: BLS e Fed apenas; não inclui consenso nem valor divulgado. Eventos fora das regras não são importados.
- A IA das notícias usa um modelo pequeno do Workers AI e não tem acesso ao número divulgado. Nenhuma evidência de lucro: avalie só pelos resultados ao vivo contra as duas regras mecânicas.
- Nada disso foi testado contra o Cloudflare Workers AI nem contra o BLS reais no ambiente de desenvolvimento.
