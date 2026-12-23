// Analista de IA do Gold Bot Simulator.
// GitHub Models + Cloudflare Worker.
//
// - Pode propor entradas exclusivamente virtuais; o motor aplica risco e execução.
// - Nunca envia ordens reais ou demonstrativas.
// - Utiliza dados reais armazenados.
// - Envia análises estruturadas ao backend.
// - Mantém autenticação por GitHub Secrets.

import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const API_URL = (process.env.API_URL ?? '').replace(/\/+$/, '');
const ANALYST_TOKEN = process.env.ANALYST_TOKEN ?? '';
const GH_TOKEN = process.env.GITHUB_TOKEN ?? '';

const MODEL = process.env.AI_MODEL || 'openai/gpt-4o-mini';
const PROMPT_VERSION = 'v3';

const MODELS_URL =
  'https://models.github.ai/inference/chat/completions';

// ============================================================
// CONFIGURAÇÃO
// ============================================================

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
8. Examine os candles M5 OHLC e nomeie apenas padrões reconhecíveis nos dados (ex.: engolfo, pin bar/hammer, doji, inside bar ou momentum). Se não houver padrão claro, use "none".
9. Emita uma decisão direcional somente quando um padrão sustentado pelos candles indicar uma oportunidade clara:
   - "long": propor compra virtual.
   - "short": propor venda virtual.
   - "none": não propor entrada.
   A decisão será apenas um sinal para o motor de simulação, que ainda aplica janela, notícias, risco, lote mínimo, stop, alvo e custos.
   Só use long/short com confiança >= 0.65, risco diferente de "high" e timing_decision "now". Confiança não é probabilidade calibrada.
10. Utilize baixa confiança quando houver incerteza.
11. Avalie explicitamente o MOMENTO atual:
   - "now": não há motivo temporal claro para esperar; não significa que exista sinal de entrada.
   - "wait": evento econômico A/B entre 15 minutos antes e 30 minutos depois, volatilidade claramente anormal, dados insuficientes ou incerteza relevante.
   - Não invente uma hora futura ótima. A decisão será reavaliada na próxima análise.
12. Use somente o calendário informado, que contém eventos oficiais BLS/FOMC; ele não contém manchetes nem surpresas de mercado.

Responda SOMENTE com um objeto JSON válido.

Campos obrigatórios:

{
  "regime": "trend_up|trend_down|range|volatile|unclear",
  "risk_level": "low|medium|high",
  "bias": "up|down|neutral",
  "confidence": 0.0,
  "news_risk": "none|low|high",
  "timing_decision": "now|wait",
  "timing_reason": "Motivo temporal em português com até 300 caracteres",
  "trade_decision": "long|short|none",
  "trade_pattern": "Padrão identificado ou none, até 80 caracteres",
  "trade_reason": "Justificativa baseada nos candles, até 300 caracteres",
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

export function parseModelsResponse(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;

  const candidates = [raw];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      const envelopeContent = parsed?.choices?.[0]?.message?.content;
      if (typeof envelopeContent === 'string') return envelopeContent;
      if (parsed && typeof parsed === 'object') return candidate;
    } catch {
      // Continua procurando um objeto JSON completo no texto.
    }

    for (let start = candidate.indexOf('{'); start >= 0; start = candidate.indexOf('{', start + 1)) {
      for (let end = candidate.lastIndexOf('}'); end > start; end = candidate.lastIndexOf('}', end - 1)) {
        try {
          const parsed = JSON.parse(candidate.slice(start, end + 1));
          const envelopeContent = parsed?.choices?.[0]?.message?.content;
          if (typeof envelopeContent === 'string') return envelopeContent;
          if (parsed && typeof parsed === 'object' && !parsed.choices) return candidate.slice(start, end + 1);
        } catch {
          // O próximo delimitador pode formar um objeto JSON válido.
        }
      }
    }
  }
  return null;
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

  if (analysis.timing_decision !== 'now' && analysis.timing_decision !== 'wait') {
    throw new Error('Campo timing_decision inválido.');
  }

  if (
    typeof analysis.timing_reason !== 'string' ||
    !analysis.timing_reason.trim() ||
    analysis.timing_reason.length > 300
  ) {
    throw new Error('Campo timing_reason ausente ou inválido.');
  }

  if (!['long', 'short', 'none'].includes(analysis.trade_decision)) {
    throw new Error('Campo trade_decision inválido.');
  }
  if (
    typeof analysis.trade_pattern !== 'string' ||
    !analysis.trade_pattern.trim() ||
    analysis.trade_pattern.length > 80
  ) {
    throw new Error('Campo trade_pattern ausente ou inválido.');
  }
  if (
    typeof analysis.trade_reason !== 'string' ||
    !analysis.trade_reason.trim() ||
    analysis.trade_reason.length > 300
  ) {
    throw new Error('Campo trade_reason ausente ou inválido.');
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
  if (!API_URL || !ANALYST_TOKEN || !GH_TOKEN) {
    throw new Error(
      'Faltam API_URL, ANALYST_TOKEN ou GITHUB_TOKEN.'
    );
  }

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

  const modelText = await res.text();
  const content = parseModelsResponse(modelText);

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
  analysis.veto = analysis.timing_decision === 'wait';
  if (analysis.trade_decision !== 'none' && (
    analysis.confidence < 0.65 ||
    analysis.risk_level === 'high' ||
    analysis.timing_decision !== 'now'
  )) {
    analysis.trade_decision = 'none';
    analysis.trade_reason = 'Sinal descartado pelo limite de confiança, risco ou espera.';
  }

  // ----------------------------------------------------------
  // 5. APLICAR SALVAGUARDA DE NOTÍCIAS
  // ----------------------------------------------------------

  const imminentEvent = (
    Array.isArray(ctx.events) ? ctx.events : []
  ).some((event) =>
    event.weight >= 0.5 &&
    event.minutes_from_now >= -30 &&
    event.minutes_from_now <= 15
  );

  if (imminentEvent) {
    analysis.timing_decision = 'wait';
    analysis.timing_reason = 'Evento oficial A/B dentro da janela de proteção; aguardar e reavaliar.';
    analysis.veto = true;
    analysis.news_risk = 'high';
    analysis.trade_decision = 'none';
    analysis.trade_reason = 'Sinal cancelado pela janela de proteção de notícia.';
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

    timing_decision: analysis.timing_decision,

    timing_reason: analysis.timing_reason.slice(0, 300),

    trade_decision: analysis.trade_decision,

    trade_pattern: analysis.trade_pattern.slice(0, 80),

    trade_reason: analysis.trade_reason.slice(0, 300),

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
    `timing=${out.timing_decision}, ` +
    `trade=${out.trade_decision}, ` +
    `pattern=${out.trade_pattern}, ` +
    `veto=${out.veto}`
  );
}

// ============================================================
// TRATAMENTO GLOBAL DE ERROS
// ============================================================

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(
      'Falha na análise:',
      error instanceof Error
        ? error.message
        : 'Erro desconhecido'
    );

    process.exitCode = 1;
  });
}