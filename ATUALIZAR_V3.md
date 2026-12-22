# Atualização v3: notícias automáticas + IA que decide na notícia

Tudo continua **virtual**. Nenhuma ordem real é enviada a corretoras.

Este pacote contém só os arquivos novos ou alterados (23 arquivos). Ele inclui também as correções anteriores (backfill de no máximo 3 dias e coleta a cada minuto). Se você já aplicou esses patches à mão, os arquivos daqui apenas os substituem pela versão testada.

## Passo 1. Subir os arquivos (Codespaces)
1. Abra o repositório no Codespaces.
2. Arraste `atualizacao-v3.zip` para a lista de arquivos à esquerda (raiz do projeto).
3. No terminal, na raiz do projeto, rode:

```bash
unzip -o atualizacao-v3.zip
rm atualizacao-v3.zip
```

O `-o` sobrescreve os arquivos antigos e mantém o resto. O arquivo `ATUALIZAR_V3.md` também cairá na raiz.

## Passo 2. Conferir antes de enviar (opcional, 2 min)
```bash
npm ci
npm run typecheck
npm test
node --test scripts/*.test.mjs
```
Esperado: motor 49 testes, Worker 82 testes, scripts 4 testes, sem erros.

## Passo 3. Enviar ao GitHub
```bash
git add -A
git commit -m "v3: calendario automatico e IA nas noticias (virtual)"
git push
```
Confira se não aparece nenhum arquivo `.env` ou token na lista do `git status` antes do commit.

## Passo 4. Publicar o backend
1. No GitHub: **Actions → Publicar backend → Run workflow**.
2. Aguarde ficar verde. Ele aplica a migração `0004_news_book.sql` e reinstala o Worker com a coleta a cada minuto e o binding `AI`.
3. Se falhar com erro sobre `AI`/Workers AI, ative o Workers AI na sua conta Cloudflare (painel → AI → Workers AI) e rode de novo.
4. O site (GitHub Pages) é republicado pelo workflow de publicação do frontend. Se não for automático, rode-o manualmente em Actions.

## Passo 5. Token do analista (para o calendário automático)
1. Abra o site → **Configurações** → "IA e notícias" → **Gerar / girar token**.
2. Copie o token que aparece e **não cole em chat nenhum**.
3. No GitHub: **Settings → Secrets and variables → Actions**
   - Secret: `ANALYST_TOKEN` = o token copiado.
   - Variable: `API_URL` = `https://gold-bot-simulator.igorteixeira111.workers.dev`
4. Gerar um novo token revoga o anterior.

## Passo 6. Importar o calendário
1. **Actions → Sincronizar calendário de notícias → Run workflow**.
2. Quando ficar verde, abra `.../api/events` no navegador, ou o painel (Dashboard, tabela de notícias). Devem aparecer CPI, payroll, PPI e FOMC futuros.
3. Depois disso ele roda sozinho toda segunda-feira.

## Passo 7. Conferir a IA das notícias
1. **Configurações → IA nas notícias**: deixe em **Virtual (padrão)**.
2. **Validação → "IA decide na notícia"**: vai aparecer vazio até a primeira notícia forte (peso 0,5 ou mais) acontecer. Depois de cada uma, a decisão é registrada e o resultado fecha 1 hora depois.
3. Compare sempre a IA com as duas regras mecânicas (seguir e contrariar a reação). Só vale a IA se ganhar delas ao longo de muitas notícias.

## Passo 8. Pendências antigas (se ainda não fez)
- Resetar o capital para US$ 500 (o painel não pergunta o valor). No terminal, com seu token de admin em variável de ambiente (não cole em chat):
```bash
curl -X POST "$API_URL/api/admin/simulator/reset" -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" -d '{"confirm":"RESET","initialCapital":500}'
```
- Rodar os backfills em blocos de 3 dias e os backtests em janelas separadas.

## Limites (leia)
- Não foi testado contra o Workers AI nem o BLS reais; o primeiro teste de verdade é o seu.
- A IA não recebe o número divulgado nem o consenso (dados pagos).
- Cota gratuita: cerca de 15 a 25 decisões por dia. Poucas notícias fortes por mês, então a amostra demora.
- Não há evidência de lucro nesse método. O app serve para medir, não para prometer resultado.
- O calendário do FOMC está em `scripts/fomc-dates.json`; revise quando o Fed atualizar as datas.

## Se algo der errado
- Workflow vermelho: abra o log e me envie só o trecho do erro (sem tokens).
- Voltar atrás: `git revert HEAD` e `git push`, depois rode "Publicar backend" de novo. A tabela nova da migração pode ficar; não atrapalha.
