import type { Env } from './env';

const SENSITIVE = /key|token|secret|authorization|password|apikey/i;

/** Remove campos sensíveis e limita tamanho. Também mascara padrões "apikey XXXX" dentro de textos. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[truncado]';
  if (typeof value === 'string') return value
      .replace(/(api[_-]?key|apikey|token|secret|password|authorization)(\s*[=:]\s*|\s+)(bearer\s+)?[^\s,;&"']+/gi, '$1$2[REDACTED]')
      .replace(/bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/\b[a-f0-9]{64}\b/gi, '[REDACTED]')
      .slice(0, 500);
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = SENSITIVE.test(k) ? '[REDACTED]' : redact(v, depth + 1);
    return out;
  }
  return value;
}

export async function logEvent(
  env: Pick<Env, 'DB'>, level: 'info' | 'warn' | 'error', event: string, message: string, context?: unknown, now = Math.floor(Date.now() / 1000),
): Promise<void> {
  try {
    await env.DB.prepare('INSERT INTO logs (ts, level, event, message, context) VALUES (?,?,?,?,?)')
      .bind(now, level, event, String(redact(message)), context === undefined ? null : JSON.stringify(redact(context)))
      .run();
  } catch {
    // log nunca pode derrubar o ciclo
  }
}
