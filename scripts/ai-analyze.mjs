// Analista de IA do Gold Bot Simulator V2.
// GitHub Models + Cloudflare Worker.
//
// SOMENTE ANÁLISE:
// - Não envia ordens reais ou demonstrativas.
// - Não altera posições diretamente.
// - Utiliza dados reais armazenados.
// - Envia análises estruturadas ao backend.
// - Mantém autenticação por GitHub Secrets.

import { createHash } from 'node:crypto';

const API_URL = (process.env.API_URL ?? '').replace(/\/+$/, '');
const ANALYST_TOKEN = process.env.ANALYST_TOKEN ?? '';
const GH_TOKEN = process.env.GITHUB_TOKEN ?? '';

const MODEL = process.env.AI_MODEL || 'openai/gpt-4o-mini';
const PROMPT_VERSION = 'v1';

const MODELS_URL =
  'https://models.github.ai/inference/chat/completions';

// ============================================================
// CONFIGURAÇÃO
// ============================================================

if (!API_URL || !ANALYST_TOKEN || !GH_TOKEN) {
  console.error(
    'Faltam API_URL, ANALYST_TOKEN ou GITHUB_TOKEN.'
  );

  process.exit(1);
}

// ============================================================
// INSTRUÇÕES DA INTELIGÊNCIA ARTIFICIAL
// ============================================================

const SYSTEM = `
Você é um analista quantitativo de risco do XAU/USD.

Recebe:
- Candles reais M5 já fechados.
- Indicador ATR.
- Média móvel EMA.
- Máxima e mínima do dia.
- Calendário de notícias econômicas dos EUA.

Classificação das notícias:
A = 1.0 (FOMC, NFP, CPI).
B = 0.5.
C = 0.2.

REGRAS OBRIGATÓRIAS:

1. NÃO envie ordens de compra ou venda.
2. NÃO preveja preços específicos.
3. NÃO invente informações.
4. Analise somente os dados recebidos.
5. Identifique o regime de mercado.
6. Classifique o nível de risco.
7. Identifique o viés provável dos próximos 60 minutos.
8. Utilize baixa confiança quando houver incerteza.
9. Utilize veto=true somente quando houver risco elevado:
   - Notícias A/B em menos de 30 minutos.
   - Volatilidade claramente anormal.

Responda SOMENTE com um objeto JSON válido.

Campos obrigatórios:

{
  "regime": "trend_up|trend_down|range|volatile|unclear",
  "risk_level": "low|medium|high",
  "bias": "up|down|neutral",
  "confidence": 0.0,
  "news_risk": "none|low|high",
  "veto": false,
  "summary": "Resumo em português com até 300 caracteres"
}

Não inclua Markdown, comentários ou texto fora do JSON.
`;

const ENUMS = {
  regime: [
    'trend_up',
    'trend_down',
    'range',
    'volatile',
    'unclear'
  ],

  risk_level: [
    'low',
    'medium',
    'high'
  ],

  bias: [
    'up',
    'down',
    'neutral'
  ],

  news_risk: [
    'none',
    'low',
    'high'
  ]
};

// ============================================================
// LEITURA SEGURA DE JSON
// ============================================================

async function readJsonResponse(response, source) {
  const text = await response.text();

  if (!text.trim()) {
    throw new Error(
      `${source}: resposta vazia (HTTP ${response.status}).`
    );
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      `${source}: resposta HTTP ${response.status} não contém JSON válido.`
    );
  }
}

// ============================================================
// VALIDAÇÃO DA ANÁLISE
// ============================================================

function validateAnalysis(analysis) {
  if (
    !analysis ||
    typeof analysis !== 'object' ||
    Array.isArray(analysis)
  ) {
    throw new Error(
      'A IA não retornou um objeto JSON válido.'
    );
  }

  for (const [field, allowed] of Object.entries(ENUMS)) {
    if (!allowed.includes(analysis[field])) {
      throw new Error(
        `Campo inválido na resposta da IA: ${field}`
      );
    }
  }

  if (
    typeof analysis.confidence !== 'number' ||
    !Number.isFinite(analysis.confidence) ||
    analysis.confidence < 0 ||
    analysis.confidence > 1
  ) {
    throw new Error(
      'Confiança da IA inválida.'
    );
  }

  if (typeof analysis.veto !== 'boolean') {
    throw new Error(
      'Campo veto deve ser booleano.'
    );
  }

  if (
    typeof analysis.summary !== 'string' ||
    !analysis.summary.trim()
  ) {
    throw new Error(
      'Resumo da IA ausente ou inválido.'
    );
  }
}

// ============================================================
// EXECUÇÃO PRINCIPAL
// ============================================================

async function main() {
  console.log('Iniciando análise do XAU/USD.');

  // ----------------------------------------------------------
  // 1. CONSULTAR CONTEXTO DO BACKEND
  // ----------------------------------------------------------

  const ctxRes = await fetch(
    `${API_URL}/api/ai/context`,
    {
      headers: {
        Accept: 'application/json'
      }
    }
  );

  if (!ctxRes.ok) {
    throw new Error(
      `Falha ao consultar contexto: HTTP ${ctxRes.status}`
    );
  }

  const ctx = await readJsonResponse(
    ctxRes,
    'Contexto do backend'
  );

  if (!ctx.ready) {
    console.log(
      'Sem dados suficientes para análise:',
      ctx.reason ?? 'motivo não informado'
    );

    return;
  }

  if (
    !Number.isFinite(ctx.candle_age_sec) ||
    ctx.candle_age_sec > 600 ||
    ctx.candle_age_sec < 0
  ) {
    console.log(
      'Dados ausentes, inválidos ou defasados. Análise ignorada.'
    );

    return;
  }

  if (ctx.ai_mode === 'off') {
    console.log(
      'IA desligada no painel.'
    );

    return;
  }

  if (
    !Array.isArray(ctx.m5_bars) ||
    ctx.m5_bars.length === 0
  ) {
    console.log(
      'Nenhum candle M5 disponível.'
    );

    return;
  }

  console.log(
    `Contexto recebido: ${ctx.m5_bars.length} candles M5.`
  );

  // ----------------------------------------------------------
  // 2. CONSULTAR GITHUB MODELS
  // ----------------------------------------------------------

  console.log(
    `Solicitando análise ao modelo ${MODEL}.`
  );

  const res = await fetch(MODELS_URL, {
    method: 'POST',

    headers: {
      Authorization: `Bearer ${GH_TOKEN}`,
      'Content-Type': 'application/json',
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    },

    body: JSON.stringify({
      model: MODEL,
      temperature: 0.2,
      max_tokens: 400,

      response_format: {
        type: 'json_object'
      },

      messages: [
        {
          role: 'system',
          content: SYSTEM
        },
        {
          role: 'user',
          content: JSON.stringify(ctx)
        }
      ]
    })
  });

  if (res.status === 429) {
    console.log(
      'Limite do GitHub Models atingido. Tentará no próximo ciclo.'
    );

    return;
  }

  if (!res.ok) {
    throw new Error(
      `GitHub Models retornou HTTP ${res.status}.`
    );
  }

  // ----------------------------------------------------------
  // 3. VALIDAR RESPOSTA DO SERVIÇO
  // ----------------------------------------------------------

  const responseData = await readJsonResponse(
    res,
    'GitHub Models'
  );

  const content =
    responseData?.choices?.[0]?.message?.content;

  if (
    typeof content !== 'string' ||
    !content.trim()
  ) {
    throw new Error(
      'GitHub Models não retornou conteúdo de análise válido.'
    );
  }

  // ----------------------------------------------------------
  // 4. INTERPRETAR RESPOSTA DO MODELO
  // ----------------------------------------------------------

  let analysis;

  try {
    analysis = JSON.parse(content);
  } catch {
    throw new Error(
      'O conteúdo produzido pelo modelo não é JSON válido.'
    );
  }

  validateAnalysis(analysis);

  // ----------------------------------------------------------
  // 5. APLICAR SALVAGUARDA DE NOTÍCIAS
  // ----------------------------------------------------------

  const imminentNews = (
    Array.isArray(ctx.events) ? ctx.events : []
  ).some((event) =>
    event.weight >= 0.5 &&
    event.minutes_from_now > -30 &&
    event.minutes_from_now < 30
  );

  if (
    imminentNews &&
    analysis.news_risk === 'none'
  ) {
    analysis.news_risk = 'high';
  }

  // ----------------------------------------------------------
  // 6. PREPARAR ANÁLISE PARA O BACKEND
  // ----------------------------------------------------------

  const out = {
    as_of_ts: ctx.as_of_ts,

    model: MODEL,

    prompt_version: PROMPT_VERSION,

    regime: analysis.regime,

    risk_level: analysis.risk_level,

    bias: analysis.bias,

    confidence: analysis.confidence,

    news_risk: analysis.news_risk,

    veto: analysis.veto,

    summary: analysis.summary.slice(0, 300),

    input_hash: createHash('sha256')
      .update(JSON.stringify(ctx))
      .digest('hex')
  };

  // ----------------------------------------------------------
  // 7. ENVIAR ANÁLISE AO CLOUDFLARE
  // ----------------------------------------------------------

  const post = await fetch(
    `${API_URL}/api/admin/ai/analyses`,
    {
      method: 'POST',

      headers: {
        Authorization: `Bearer ${ANALYST_TOKEN}`,
        'Content-Type': 'application/json'
      },

      body: JSON.stringify(out)
    }
  );

  if (!post.ok) {
    throw new Error(
      `Falha ao registrar análise: HTTP ${post.status}.`
    );
  }

  console.log(
    `Análise enviada com sucesso: ` +
    `regime=${out.regime}, ` +
    `risco=${out.risk_level}, ` +
    `viés=${out.bias}, ` +
    `veto=${out.veto}`
  );
}

// ============================================================
// TRATAMENTO GLOBAL DE ERROS
// ============================================================

main().catch((error) => {
  console.error(
    'Falha na análise:',
    error instanceof Error
      ? error.message
      : 'Erro desconhecido'
  );

  process.exitCode = 1;
});