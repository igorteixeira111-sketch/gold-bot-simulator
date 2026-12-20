// Analista de IA (GitHub Models). NÃO opera: só lê o contexto público e envia uma análise estruturada.
// Nenhuma ordem real/demo existe neste projeto. Segredos vêm do ambiente (GitHub Secrets).
import { createHash } from 'node:crypto';

const API_URL = (process.env.API_URL ?? '').replace(/\/$/, '');
const ANALYST_TOKEN = process.env.ANALYST_TOKEN ?? '';
const GH_TOKEN = process.env.GITHUB_TOKEN ?? '';
const MODEL = process.env.AI_MODEL || 'openai/gpt-4o-mini';
const PROMPT_VERSION = 'v1';

if (!API_URL || !ANALYST_TOKEN || !GH_TOKEN) { console.error('Faltam API_URL, ANALYST_TOKEN ou GITHUB_TOKEN.'); process.exit(1); }

const SYSTEM = `Você é um analista quantitativo de risco do XAU/USD. Recebe candles reais M5 já fechados, ATR, EMA, máxima/mínima do dia e o calendário de notícias dos EUA (com peso: A=1.0 FOMC/NFP/CPI, B=0.5, C=0.2).
Regras: NÃO dê ordens de compra/venda, NÃO preveja preços, NÃO invente dados. Descreva apenas regime, risco e viés provável de curtíssimo prazo (próximos 60 min), com baixa confiança quando houver dúvida.
Use veto=true somente se houver risco elevado de movimento errático (notícia de peso A/B em menos de 30 min, ou volatilidade claramente anormal).
Responda APENAS um JSON com exatamente as chaves: regime (trend_up|trend_down|range|volatile|unclear), risk_level (low|medium|high), bias (up|down|neutral), confidence (0 a 1), news_risk (none|low|high), veto (boolean), summary (português, até 300 caracteres).`;

const ENUMS = { regime: ['trend_up', 'trend_down', 'range', 'volatile', 'unclear'], risk_level: ['low', 'medium', 'high'], bias: ['up', 'down', 'neutral'], news_risk: ['none', 'low', 'high'] };

async function main() {
  const ctxRes = await fetch(`${API_URL}/api/ai/context`);
  if (!ctxRes.ok) throw new Error(`contexto HTTP ${ctxRes.status}`);
  const ctx = await ctxRes.json();
  if (!ctx.ready) { console.log('Sem dados suficientes; nada a analisar:', ctx.reason); return; }
  if (ctx.candle_age_sec > 600) { console.log('Dados defasados (>10 min); análise ignorada.'); return; }
  if (ctx.ai_mode === 'off') { console.log('IA desligada no app.'); return; }

  const res = await fetch('https://models.github.ai/inference/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${GH_TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    body: JSON.stringify({ model: MODEL, temperature: 0.2, max_tokens: 400, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: JSON.stringify(ctx) }] }),
  });
  if (res.status === 429) { console.log('Limite de uso do GitHub Models atingido; tentará no próximo ciclo.'); return; }
  if (!res.ok) throw new Error(`GitHub Models HTTP ${res.status}`);
  const content = (await res.json()).choices?.[0]?.message?.content ?? '';
  let a;
  try { a = JSON.parse(content); } catch { throw new Error('resposta da IA não é JSON'); }

  const out = {
    as_of_ts: ctx.as_of_ts, model: MODEL, prompt_version: PROMPT_VERSION,
    regime: a.regime, risk_level: a.risk_level, bias: a.bias, confidence: Number(a.confidence),
    news_risk: a.news_risk, veto: a.veto === true, summary: String(a.summary ?? '').slice(0, 400),
    input_hash: createHash('sha256').update(JSON.stringify(ctx)).digest('hex'),
  };
  for (const [k, set] of Object.entries(ENUMS)) if (!set.includes(out[k])) throw new Error(`campo inválido na resposta da IA: ${k}`);
  if (!(out.confidence >= 0 && out.confidence <= 1) || !out.summary) throw new Error('resposta da IA incompleta');
  // salvaguarda local: notícia A/B iminente sempre acende news_risk (a IA não pode ignorar o calendário)
  if ((ctx.events ?? []).some((e) => e.weight >= 0.5 && e.minutes_from_now > -30 && e.minutes_from_now < 30) && out.news_risk === 'none') out.news_risk = 'high';

  const post = await fetch(`${API_URL}/api/admin/ai/analyses`, {
    method: 'POST', headers: { Authorization: `Bearer ${ANALYST_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(out),
  });
  if (!post.ok) throw new Error(`envio da análise HTTP ${post.status}`);
  console.log(`Análise enviada: regime=${out.regime} risco=${out.risk_level} viés=${out.bias} veto=${out.veto}`);
}
main().catch((e) => { console.error('Falha:', e.message); process.exit(1); });
