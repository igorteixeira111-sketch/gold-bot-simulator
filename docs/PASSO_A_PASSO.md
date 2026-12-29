# Passo a passo: integrar o "Método de Reversão Seletiva" ao Gold Bot Simulator (modo ATIVO, 100% virtual, sem limite de entradas)

> Instruções para a IA do GitHub (Copilot agent / Claude Code). Execute os passos NA ORDEM, em uma branch `feat/reversal-method`, com um commit por passo e um PR no final. Não pule os testes. Se algo contradizer o código atual do repositório, **adapte aos nomes existentes** (inspecione `engine/`, `worker/`, `web/` e as migrações `0001`–`0009` antes de criar qualquer coisa) e registre a decisão no PR.

## 0. Regras inegociáveis (vêm da especificação original do projeto)

1. **É proibido enviar ordens reais ou demonstrativas para corretoras.** "Operação" no app é sempre virtual (simulação interna). Não adicione nenhum cliente de corretora, FIX, MT5, API de ordens.
2. Não implementar funcionalidade que permita negociar diretamente com contas financeiras.
3. **Não fabricar candles, preços ou volumes.** Não transformar cotações esparsas em candles M1 "reais". Dados sintéticos só em testes unitários, claramente identificados (`// DADOS SINTÉTICOS: somente teste unitário`).
4. Chaves de API só em secrets do Worker; nada de credencial no frontend. Não commitar tokens/senhas.
5. **Não declarar funcionalidade como concluída se não foi implementada e testada.** O PR só pode dizer "concluído" para itens com teste verde.
6. O projeto continua independente do MetaTrader 5.
7. O método é **experimental**. A UI e a documentação devem dizer isso (texto no Passo 7).

## 1. O que é o método (especificação fechada, não altere os parâmetros)

**Presets** (em `reversalSignal.ts`; o usuário escolheu **`reversal_v2`: agir em toda oportunidade, sem limitar entradas**):

| Item | `reversal_v1` (validado, raro) | **`reversal_v2` (padrão: toda oportunidade)** |
|---|---|---|
| Modelo de direção | `dir60.json` (60 min) | `dir15.json` (15 min) |
| Portão de confiança | `|p_dir-0.5| >= 0.1357` (compra ≥0,6357; venda ≤0,3643) | `|p_dir-0.5| >= 0.0944` (compra ≥0,5944; venda ≤0,4056) |
| Portão de volatilidade (`vol60.json`) | `p_vol >= 0.60` | `p_vol >= 0.80` |
| Saída | 60 min depois | 15 min depois |
| Posições simultâneas | 1 | **sem limite do método**; quem limita é o módulo de risco existente (`maxExposurePct`, risco por operação, minLot) |
| Limite de entradas por dia | nenhum | **nenhum** |
| Frequência fora da amostra (2020–2026) | ~0,35 por dia útil | **~4,5 por dia útil** |

Entrada em ambos: fechamento da vela que gerou o sinal; saída: primeira vela com `ts >= entrada + hold*60 s` (no máximo 1,6× o prazo depois; senão a última vela disponível). Sem stop/alvo (não validados). Uma "oportunidade" é toda vela fechada que passa **os dois portões**; o método não usa nenhum outro limitador de frequência.

**Evidência `reversal_v2` (limiares fixados nos quantis do treino 2012–2019, medido em 2020–2026, cada sinal contado como 1 oz, posições sobrepostas permitidas):** 8.067 entradas (4,5 por dia útil); win rate 59,3%; retorno bruto médio US$ 0,73/oz; líquido US$ 0,48 com custo de 0,25 (**profit factor 1,24**) e US$ 0,33 com custo de 0,40 (**PF 1,16**); positivo em 4 de 7 anos. Mediana de 7,5 posições abertas ao mesmo tempo (máximo 28) nesse teste. **Isso exige exposição muito maior que o limite de risco do projeto (0,5% por operação):** com o módulo de risco limitando o tamanho, o resultado em dólares será proporcionalmente menor e parte dos sinais pode ser pulada por limite de exposição (registre `skipped_by_risk` para cada um). Referência de custo: com o mesmo método, o modelo de 15 minutos com portão de confiança mais baixo (≥0,0801 e vol ≥0,60, ~22 por dia) ficou em PF 1,02, e sem o portão de volatilidade (~49 por dia) em PF 0,94, ou seja, **mais entradas que isso deixam de pagar o custo**. A tabela completa está no CSV `sobreposto.csv` do chat.

**Evidência `reversal_v1`:** regra fixada com dados de 2012–2019 e testada em 2020–2026, sem sobreposição: 117 operações em 94 dias; win rate 56,4%; bruto US$ 1,20/oz; líquido US$ 0,95/oz com custo de US$ 0,25; profit factor 1,40 (1,45 com custo de 0,15; 1,33 com 0,40).

**Atenção:** os limiares foram validados com modelos retreinados a cada trimestre (walk-forward). Os modelos entregues aqui são o treino final com todos os dados até 11/11/2026, então a taxa de sinais deve ser conferida ao vivo (por isso o kill-switch de taxa de sinais do Passo 5) e a ausência de vazamento não pode ser verificada fora da amostra para eles. **Limitações obrigatórias de citar:** `reversal_v1`: só ~17 operações/ano; IC 95% do retorno líquido por operação de −0,54 a +2,95 (inclui zero); sem os 5 melhores dias o profit factor cai a 0,88; 2022 foi negativo (PF 0,60); 64 configurações foram testadas na busca; base de dados de terceiros; custos fixos. Não chega a 70% de acerto. A direção em 1 minuto não é lucrativa (acerto 51,07%, retorno bruto US$ 0,004/oz).

## 2. Passo 1 — Importar o pacote e provar a paridade (bloqueante)

1. Copie a pasta `reversal/` deste pacote para a raiz do repositório (ou para `packages/reversal/` se houver workspaces) e **não altere** `models/*.json`, `data/golden_*.csv.gz`, `python/features.py`, `ts/timeTables.ts`.
2. Mova/importe `ts/featureEngine.ts`, `ts/lgbm.ts`, `ts/reversalSignal.ts` para o módulo do `engine/` (ou compartilhe como pacote) mantendo os mesmos nomes de exportação. O `worker/` deve importar daí. O código não pode depender de Node-only APIs (Worker usa V8): `featureEngine.ts` e `lgbm.ts` já não dependem.
3. Rode `cd reversal/ts && npm i && npm run test:parity`. **Deve imprimir `PARIDADE OK`** (diferença máxima de features < 1e-6 e de probabilidades < 1e-6 em 1.500 velas reais). Adicione esse teste ao CI (`.github/workflows/ci.yml`) e faça o job falhar se não passar.
4. Por que isso importa: os modelos dividem em valores exatos das features de hora do dia; por isso `timeTables.ts` existe (seno/cosseno pré-calculados). Nunca recalcule `Math.sin/cos` para essas features.

## 3. Passo 2 — Banco (migração nova, numeração seguinte à última existente)

Crie `worker/migrations/00NN_reversal.sql` (ajuste o número) com:

```sql
CREATE TABLE IF NOT EXISTS reversal_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  engine_json TEXT NOT NULL,          -- FeatureEngine.toJSON()
  last_ts INTEGER NOT NULL,           -- ts (s, UTC) da última vela processada
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reversal_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL, price REAL NOT NULL,
  p_dir REAL NOT NULL, p_vol REAL NOT NULL,
  signal TEXT NOT NULL,               -- BUY | SELL | NONE
  reason TEXT NOT NULL, acted INTEGER NOT NULL DEFAULT 0,
  model_version TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reversal_signals_ts ON reversal_signals(ts);
CREATE TABLE IF NOT EXISTS reversal_control (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  mode TEXT NOT NULL DEFAULT 'off',   -- off | active (virtual)
  disabled_reason TEXT, updated_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO reversal_control(id, mode, updated_at) VALUES (1, 'off', strftime('%s','now'));
```
- Só grave em `reversal_signals` os sinais `BUY`/`SELL` e, no máximo, 1 amostra `NONE` a cada 15 min (evita estourar o limite de escritas do D1). Estado: **1 escrita por vela**, no máximo (blob de ~300 KB).
- Reaproveite a tabela de trades virtuais existente (não crie outra). Marque os trades com `strategy = 'reversal_v1'` ou `'reversal_v2'` (adicione a coluna se não existir, com migração).

## 4. Passo 3 — Bootstrap do histórico e saúde da fonte de dados (bloqueante, exigência do projeto)

1. Crie `POST /api/admin/reversal/bootstrap` (protegido pelo token de admin existente): busca as últimas **≥ 30.000 velas M1 fechadas** da fonte oficial do projeto (Twelve Data, mesma usada no resto do app), converte para `ts` UTC em segundos, ordena, e passa por `engine.push(c, false)` (emit=false), e salva `reversal_state`. Ordem cronológica estrita, sem duplicatas. **Não preencha lacunas com preços inventados**: lacuna > 4 h nas últimas 60 velas simplesmente impede sinais (a engine já retorna `null`).
2. Crie `GET /api/reversal/health` e rode-o a cada ciclo. Ele devolve `ok:true` somente se **todas** as condições valerem:
   - `models/dir15.json`, `dir60.json` e `vol60.json` carregados e com o hash SHA-256 esperado (registre em `MODEL_HASHES`): `dir15.json` = `f3705f6e76e1584cb45f2e54efc0d785e17a478c35add46e3550c5bcb52a7a91`, `dir60.json` = `eeea6df360cb61a028cc11fd6cde807e26e437e38cfca4150be421159c1a4890`, `vol60.json` = `edc845c2e417e3fb2b31d58e82081afc6f44841004579f4a8f39265ae29b3511`;
   - última vela processada com `ts` atrasada ≤ 180 s durante o horário de mercado;
   - ≥ 30.000 velas no estado (mediana de 20 dias disponível);
   - **volume real**: em pelo menos 90% das últimas 1.000 velas, `volume > 0`. **Bloqueante:** o modelo usa a feature `vol_rel` (volume de ticks). Se a fonte atual não entrega volume real, o método NÃO pode ser ativado com estes modelos. Nesse caso: abra uma issue "retreinar sem vol_rel", adicione a opção `--drop vol_rel` ao `python/train_export.py` (e o ajuste correspondente nas features TS), retreine, **refaça a validação fora da amostra** e só então ative. Não improvise.
   - o teste de paridade do CI está verde no commit implantado.
3. Se `health.ok` for falso, o código força `reversal_control.mode = 'off'` e grava `disabled_reason`. A ativação não é automática: o modo só vai a `active` quando a variável `REVERSAL_ENABLED=true` estiver definida no `wrangler.toml` **e** `health.ok` for verdadeiro (cumpre a regra "não ativar a simulação antes de validar a fonte de dados e as configurações").

## 5. Passo 4 — Ciclo de decisão (cron do Worker, já existente de 1 em 1 min)

A cada vela M1 **fechada** nova (compare com `reversal_state.last_ts`; ignore velas repetidas):
1. Carregue `reversal_state`, `engine = FeatureEngine.fromJSON(...)`.
2. `f = engine.push(candle)`; salve o estado atualizado.
3. `d = decide(PRESETS[REVERSAL_PRESET], models, f, openReversalPositions)` (de `reversalSignal.ts`).
4. Se `mode === 'active'` e `d.signal !== 'NONE'`: tente abrir **trade virtual** com `strategy = preset.strategy` no preço de fechamento da vela, sentido BUY/SELL, com o **custo/spread virtual configurado no projeto** e o dimensionamento do módulo de risco existente. **Não limite o número de entradas por dia nem o número de posições do método.** Se o módulo de risco recusar (exposição máxima, minLot, margem virtual), grave o sinal com `acted = 0` e `reason = 'skipped_by_risk'` e siga em frente. Registre `p_dir`, `p_vol` e `model_version` no trade.
5. Fechamento: a cada ciclo, para cada posição aberta do preset com `now >= entrada + holdMin*60 s`, feche pelo preço de fechamento da primeira vela com `ts >= entrada + holdMin*60` (limite de 1,6× o prazo; sem vela, feche na última disponível e marque `exit_reason = 'timeout_dados'`).
6. Várias entradas na mesma vela ou em velas seguidas são permitidas. Faça as consultas em lote (uma consulta para posições abertas por ciclo) para respeitar os limites do D1 e do Worker.
7. Fora do modo `active`, apenas registre os sinais (nunca abra trade).

## 6. Passo 5 — Proteções automáticas (kill-switch) — obrigatórias porque o método é experimental

A frequência não é limitada, mas o sistema precisa se desligar sozinho se algo estiver errado. Implemente `evaluateKillSwitch()` rodando após cada fechamento e a cada hora:
- **Anomalia de taxa de sinais:** mais de 1,0% das velas de um dia com sinal bruto, ou mais de 40 sinais `BUY/SELL` em 24 h (esperado: ~4,5 por dia útil no `reversal_v2`; ~0,35 no `reversal_v1`; mais de 8 vezes isso indica bug de features, de fonte de dados ou de calibração) → `mode='off'`, motivo `anomalia_taxa_sinais`.
- **Desempenho:** após **≥ 200** trades fechados do preset, se o profit factor líquido (com o custo virtual real, ponderado pelo tamanho) das últimas 200 for < 1,0 → `mode='off'`, motivo `profit_factor_baixo`. Antes de 200 trades, não decida por desempenho, mas mostre os números no cartão (200 trades levam cerca de 45 dias úteis no `reversal_v2`).
- **Perda:** drawdown acumulado do método (virtual) maior que 10% do capital virtual → `mode='off'`, motivo `drawdown`.
- **Saúde:** `health.ok` falso por 3 ciclos seguidos → `mode='off'`, motivo `fonte_de_dados`.
- Reativar exige ação humana: endpoint `POST /api/admin/reversal/enable` (token de admin) que só funciona se `health.ok` for verdadeiro. Registre todas as mudanças de modo em log/auditoria.

## 7. Passo 6 — Interface e relatórios

- Dashboard: cartão **"Reversão Seletiva (experimental)"** com: modo (off/active), motivo de desativação, `p_dir` e `p_vol` atuais, portões (✓/✗), sinais do dia, trades fechados, win rate, profit factor líquido, drawdown e contagem para os 100 trades.
- Texto fixo no cartão: *"Método experimental, 100% virtual. Evidência fora da amostra (preset v2): ~4,5 entradas por dia, profit factor 1,24 com custo de US$ 0,25 e 1,16 com US$ 0,40, positivo em 4 de 7 anos, com exposição simultânea maior que o limite de risco do projeto. Não é recomendação financeira."*
- Relatórios: filtro `strategy = reversal_v1/reversal_v2` na lista de trades (e, se ainda não existir, o seletor de backtest pendente da revisão anterior).
- Gráfico: marcar entradas/saídas `reversal_v1` com cor própria.

## 8. Passo 7 — Testes (todos no CI)

1. `parity.test.ts` (Passo 1), com **dados reais** da janela dourada.
2. Testes unitários de `decide()` com probabilidades fixas (marque como dados sintéticos): no `reversal_v2`, compra em `p_dir15=0.60,p_vol=0.85`; nada se `p_vol=0.79`; venda em `p_dir15=0.40`; abre mesmo com posições abertas (sem limite); no `reversal_v1`, nada se já há 1 posição; nada se `features=null`.
3. Teste de integração do ciclo com as velas da janela dourada: processa em ordem, confere que o estado serializado/restaurado dá as mesmas features; nunca abre trade com `mode='off'`.
4. Teste do kill-switch com sequências sintéticas de trades (identificadas como sintéticas).
5. Teste de contrato: nenhum import ou endpoint relacionado a corretoras (grep falha o CI se encontrar `ordersend`, `broker`, `mt5`, etc. fora de comentários).

## 9. Passo 8 — Ativação (o usuário pediu modo ativo, virtual)

1. No `wrangler.toml` (vars, não secrets): `REVERSAL_ENABLED = "true"`, `REVERSAL_MODE = "active"`, `REVERSAL_PRESET = "reversal_v2"` (os parâmetros vêm de `PRESETS`: modelo 15 min, confiança 0,0944, volatilidade 0,80, saída em 15 min, sem limite de entradas), `REVERSAL_MODEL_VERSION = "v2-2026-11"`. Parâmetros fora dos presets exigem nova validação.
2. Deploy → chame `POST /api/admin/reversal/bootstrap` → confirme `GET /api/reversal/health` com `ok:true` → o modo muda para `active` automaticamente só se tudo passar.
3. Se `health.ok` for falso, **não force**: deixe `off`, mostre o motivo e abra issue.

## 10. Passo 9 — Documentação e protocolo de validação

- Atualize `docs/PROTOCOLO_VALIDACAO.md`: acrescente `reversal_v1` e `reversal_v2` à contagem de variantes testadas (parâmetro `--trials`; conte as **64 configurações** da busca) e descreva os critérios do kill-switch como critérios de rejeição pré-registrados.
- Atualize o README com: o que o método faz, a evidência e as limitações do Passo 1, e que é só simulação.
- Crie `docs/RETREINO.md`: o retreino trimestral (`python/train_export.py <base.pkl> <saida>`) usa a base consolidada M1 2010–2026 (terceiros, não versionada no repositório) e só pode substituir os modelos se (a) o teste de paridade passar com a nova janela dourada e (b) o profit factor fora da amostra do período mais recente não piorar. Versione os modelos como `dir60.vN.json`.

## 11. Critérios de aceite do PR

- [ ] `PARIDADE OK` no CI; todos os testes verdes.
- [ ] Nenhuma ordem real/demonstrativa possível (teste de contrato verde).
- [ ] `health` bloqueia a ativação se a fonte não tiver volume real, estiver atrasada ou tiver histórico insuficiente.
- [ ] Kill-switch implementado e testado.
- [ ] Cartão no dashboard, filtro nos relatórios, documentação atualizada.
- [ ] O PR lista explicitamente o que NÃO foi feito/validado.
