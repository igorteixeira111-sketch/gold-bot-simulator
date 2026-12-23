# Publicação passo a passo (sem instalar nada no seu computador)

Tudo é feito pelo navegador. Custo: planos gratuitos (GitHub, Cloudflare, Twelve Data).

## 1. Repositório
1. Crie um repositório no GitHub e suba o **conteúdo** desta pasta na raiz (pelo botão *Add file → Upload files*; precisa incluir `.github/workflows/`, que é pasta oculta — se o upload do navegador ignorar pastas ocultas, use o GitHub Codespaces e arraste os arquivos para lá, ou crie os 3 arquivos de workflow pelo editor web).
2. Confirme que o workflow **CI** passou (aba *Actions*).

## 2. Chave de dados (Twelve Data)
Crie conta gratuita em twelvedata.com e copie a *API key*. **Não a cole no código.**

## 3. Cloudflare (D1 + Worker)
1. Em dash.cloudflare.com → *Storage & Databases → D1 → Create database*, nome **gold-bot**. Copie o **Database ID**.
2. Crie um *API Token* (My Profile → API Tokens → modelo *Edit Cloudflare Workers* + permissão *D1: Edit*) e anote também o **Account ID**.
3. No GitHub → *Settings → Secrets and variables → Actions*:
   - **Secrets**: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
   - **Variables**: `D1_DATABASE_ID` (passo 1), `ALLOWED_ORIGINS` = `https://SEU-USUARIO.github.io` (sem barra final)
4. *Actions → Publicar backend → Run workflow*. Ele roda testes, aplica as migrações no D1 e publica o Worker. A simulação **continua desligada**.
5. Cloudflare → *Workers & Pages → gold-bot-simulator → Settings → Variables and secrets* → adicione como **Secret**: `TWELVE_DATA_API_KEY` e `SETUP_TOKEN` (um texto longo e aleatório). Anote a URL do worker (`https://gold-bot-simulator.<sub>.workers.dev`).

## 4. Painel (GitHub Pages)
1. GitHub → *Settings → Pages → Source: GitHub Actions*.
2. Variável do repositório `VITE_API_URL` = URL do worker (sem barra final).
3. *Actions → Publicar painel → Run workflow*. O painel abre em `https://SEU-USUARIO.github.io/NOME-DO-REPO/`.
   (Se o domínio do painel for diferente do informado em `ALLOWED_ORIGINS`, ajuste a variável e publique o backend de novo.)

## 5. Criar o administrador (uma vez)
Pelo navegador não há formulário para isso (de propósito). Use o Codespaces do repositório (ou qualquer terminal) e rode:

```bash
curl -X POST https://SEU-WORKER.workers.dev/api/admin/bootstrap \
  -H "X-Setup-Token: O_SETUP_TOKEN_DO_PASSO_3" -H "Content-Type: application/json" \
  -d '{"username":"admin"}'
```
A resposta traz um `token`: **guarde-o agora** (não é mostrado de novo). Depois disso, remova o secret `SETUP_TOKEN` se quiser.

## 6. Validar a fonte e iniciar a simulação
1. Painel → **Configurações** → entre com o token → **Validar fonte**. Leia cada verificação. Se falhar por plano/símbolo, **não prossiga** (veja LIMITACOES.md).
2. Opcional: **Backfill** de alguns dias e **Backtest** para ver a mecânica com dados reais.
3. Revise os parâmetros e custos estimados. Só então **Ligar simulação**.
4. Acompanhe por ~24 h: Dashboard (preço/idade do dado), Logs e lacunas.

## v3: notícias automáticas
1. Faça push e publique o Worker com as migrações mais recentes (inclui `0008_ai_shadow_and_arm.sql`, que inicia em shadow e desarma operações existentes). Confirme que o Workers AI está disponível na sua conta Cloudflare.
2. Em Configurações, gere o token do analista. Salve-o como secret `ANALYST_TOKEN` e a URL do Worker como variável `API_URL` no GitHub.
3. Rode o workflow "Sincronizar calendário de notícias" uma vez e confira a lista em /api/events.
