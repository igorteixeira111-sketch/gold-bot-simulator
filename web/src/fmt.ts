export const usd = (v: number | null | undefined, d = 2): string => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'USD', minimumFractionDigits: d, maximumFractionDigits: d }));
export const num = (v: number | null | undefined, d = 2): string => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d }));
export const pct = (v: number | null | undefined, d = 2): string => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${num(v, d)}%`);
export const dt = (s: string | number | null | undefined): string => {
  if (s === null || s === undefined) return '—';
  const d = typeof s === 'number' ? new Date(s * 1000) : new Date(s);
  return Number.isNaN(d.getTime()) ? '—' : `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
};
export const ago = (sec: number | null | undefined): string => {
  if (sec === null || sec === undefined) return '—';
  if (sec < 90) return `${Math.max(0, Math.round(sec))} s`;
  if (sec < 5400) return `${Math.round(sec / 60)} min`;
  if (sec < 172800) return `${(sec / 3600).toFixed(1)} h`;
  return `${Math.round(sec / 86400)} d`;
};
export const tone = (v: number | null | undefined): string => (v === null || v === undefined || v === 0 ? 'text-white' : v > 0 ? 'text-up' : 'text-down');
