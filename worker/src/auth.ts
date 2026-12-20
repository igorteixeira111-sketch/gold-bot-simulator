import type { Env } from './env';

const enc = new TextEncoder();

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Comparação em tempo constante (compara os hashes, não os segredos). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([sha256Hex(a), sha256Hex(b)]);
  let diff = ha.length ^ hb.length;
  for (let i = 0; i < ha.length; i++) diff |= ha.charCodeAt(i) ^ (hb.charCodeAt(i) || 0);
  return diff === 0;
}

export function newToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const FAIL_LIMIT = 10;
const FAIL_WINDOW = 900; // 15 min

export const clientIp = (req: Request): string => req.headers.get('CF-Connecting-IP') ?? req.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ?? 'unknown';

async function failures(env: Env, ip: string, now: number): Promise<number> {
  const r = await env.DB.prepare('SELECT window_start, count FROM rate_limits WHERE key = ?').bind(`authfail:${ip}`).first<{ window_start: number; count: number }>();
  return r && now - r.window_start < FAIL_WINDOW ? r.count : 0;
}

async function recordFailure(env: Env, ip: string, now: number): Promise<void> {
  await env.DB.prepare(`INSERT INTO rate_limits (key, window_start, count) VALUES (?,?,1)
    ON CONFLICT(key) DO UPDATE SET count = CASE WHEN ? - window_start >= ? THEN 1 ELSE count + 1 END,
      window_start = CASE WHEN ? - window_start >= ? THEN ? ELSE window_start END`)
    .bind(`authfail:${ip}`, now, now, FAIL_WINDOW, now, FAIL_WINDOW, now).run();
}

export type AuthResult = { ok: true; username: string; role: 'admin' | 'analyst' } | { ok: false; status: 401 | 429 };

/** Token Bearer -> SHA-256 -> admin_users. Tentativas falhas por IP são limitadas (só grava no banco quando falha). */
export async function authenticate(req: Request, env: Env, now: number): Promise<AuthResult> {
  const ip = clientIp(req);
  if ((await failures(env, ip, now)) >= FAIL_LIMIT) return { ok: false, status: 429 };
  const h = req.headers.get('Authorization') ?? '';
  const m = /^Bearer ([A-Fa-f0-9]{64})$/.exec(h);
  if (!m) {
    await recordFailure(env, ip, now);
    return { ok: false, status: 401 };
  }
  const hash = await sha256Hex(m[1].toLowerCase());
  const u = await env.DB.prepare('SELECT username, role FROM admin_users WHERE token_hash = ? AND active = 1').bind(hash).first<{ username: string; role: string }>();
  if (!u) {
    await recordFailure(env, ip, now);
    return { ok: false, status: 401 };
  }
  return { ok: true, username: u.username, role: u.role === 'analyst' ? 'analyst' : 'admin' };
}

/** Limitador em memória por isolate para endpoints públicos (melhor esforço; a Cloudflare também protege na borda). */
const buckets = new Map<string, { start: number; n: number }>();
export function publicRateLimit(ip: string, now: number, limit = 120, windowSec = 60): boolean {
  if (buckets.size > 5000) buckets.clear();
  const b = buckets.get(ip);
  if (!b || now - b.start >= windowSec) {
    buckets.set(ip, { start: now, n: 1 });
    return true;
  }
  b.n += 1;
  return b.n <= limit;
}
export const _resetRateLimits = () => buckets.clear();
