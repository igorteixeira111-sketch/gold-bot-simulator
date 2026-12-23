# Gold Bot Simulator

Plataforma web para **simular e validar estratégias no ouro (XAU/USD)** usando **somente dados reais de mercado** e **operações exclusivamente virtuais**.

> ⛔ **Este projeto não envia ordens reais nem demonstrativas a nenhuma corretora e não contém código de conexão com contas financeiras.** É só pesquisa e simulação.

- Painel responsivo (celular e computador), tema escuro azul/dourado, 6 telas: Dashboard, Gráfico, Operações, Relatórios, Validação e Configurações.
- Simulação contínua na nuvem (Cloudflare Worker + Cron + D1), funciona com o navegador fechado.
- Estratégia inicial `gold_range` (rompimento da faixa 08:00–09:00 UTC, EMA 50, stop por ATR, alvo 2R, encerramento 21:30 UTC).
- Nada de candles inventados: lacunas são registradas como lacunas; dados atrasados bloqueiam entradas.

## Arquitetura

```
GitHub Pages (web/, React+Vite+Tailwind)  ──HTTPS──►  Cloudflare Worker (worker/, REST + Cron */2 min)
                                                         │  usa @gold/engine (engine/, motor puro, sem I/O)
                                                         ├──► Cloudflare D1 (SQLite): candles, sinais, ordens, operações, equity, logs…
                                                         └──► Twelve Data (candles M1 XAU/USD, chave em secret)
```

| Pasta | Conteúdo |
|---|---|
| `engine/` | Motor de simulação puro em TypeScript (indicadores, sinais, execução, risco, custos, métricas) + 70 testes |
| `worker/` | API REST, Cron, adaptadores de dados (`src/adapters/`), persistência D1, migrações (`migrations/`), autenticação admin + 92 testes |
| `web/` | Painel (React + TypeScript + Vite + Tailwind v4 + Lightweight Charts) |
| `.github/workflows/` | `ci.yml` (typecheck/testes/build), `deploy-pages.yml`, `deploy-worker.yml` (manual) |
| `docs/` | `ESTRATEGIA.md`, `LIMITACOES.md`, `PUBLICAR.md`, `MANUTENCAO.md` |

Decisões-chave: execução no **abertura do candle seguinte** ao sinal, só candles fechados, custos separados em *estimados* vs *observados*, stop primeiro quando SL e TP caem no mesmo candle (marcado como ambíguo), idempotência por chave única (mesmo candle nunca gera duas operações), bloqueio por travamento (`locked_until`) e gravações atômicas (`db.batch`).

## Rodar os testes (opcional — o CI do GitHub já faz isso)

Requer Node ≥ 22.13 (os testes usam `node:sqlite` para emular o D1).

```bash
npm ci
npm run typecheck && npm test && npm run build
```

Nada precisa ser instalado no seu computador para publicar: use o navegador ou o GitHub Codespaces — veja **[docs/PUBLICAR.md](docs/PUBLICAR.md)**.

## Documentação

- [Estratégia `gold_range` e política de execução](docs/ESTRATEGIA.md)
- [Limitações conhecidas (leia antes de confiar em qualquer resultado)](docs/LIMITACOES.md)
- [Publicação passo a passo](docs/PUBLICAR.md)
- [Manutenção](docs/MANUTENCAO.md)

Licenças e atribuições: [NOTICE](NOTICE).

## IA (v2)
Veja `docs/IA.md`: instalações novas começam em shadow, com sinais M1 e operações hipotéticas separados da conta principal. Operações virtuais exigem modo `active` e armamento manual confirmado. Limites rígidos: risco máximo de 0,5% por operação e até 50 entradas diárias. A pausa imediata desarma a IA. O relatório walk-forward compara a regra com a estratégia-base em períodos OOS, regimes e stress de custos.

## v3: notícias e avaliação temporal por IA
Calendário oficial BLS/FOMC importado semanalmente; a análise numérica propõe compra/venda **virtual** a partir de candles M1, sujeita aos controles do motor. A fonte REST é consultada em ciclos de 1–2 min; não é streaming tick a tick. Não há manchetes em tempo real nem integração com Investing.com, e não há garantia de lucro. Veja `docs/IA.md`.
