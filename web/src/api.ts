// Cliente da API. O token de administrador fica só na sessão do navegador (sessionStorage) e nunca é enviado a terceiros.
export const API_URL: string = ((import.meta.env.VITE_API_URL as string | undefined) ?? '').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: unknown) { super(message); }
}

const KEY = 'gold_admin_token';
export const getToken = (): string => { try { return sessionStorage.getItem(KEY) ?? ''; } catch { return ''; } };
export const setToken = (t: string): void => { try { t ? sessionStorage.setItem(KEY, t) : sessionStorage.removeItem(KEY); } catch { /* ignora */ } };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type J = any;

export async function api(path: string, opt: { method?: string; body?: unknown; admin?: boolean } = {}): Promise<J> {
  if (!API_URL) throw new ApiError(0, 'VITE_API_URL não configurada: o painel não sabe onde está o backend.');
  const headers: Record<string, string> = {};
  if (opt.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opt.admin) headers.Authorization = `Bearer ${getToken()}`;
  let res: Response;
  try {
    res = await fetch(API_URL + path, { method: opt.method ?? 'GET', headers, body: opt.body === undefined ? undefined : JSON.stringify(opt.body) });
  } catch {
    throw new ApiError(0, 'Backend inacessível (rede, CORS ou URL incorreta).');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as J).error ?? `Erro ${res.status}`, (data as J).details);
  return data;
}

export const csvUrl = (path: string): string => `${API_URL}${path}`;
