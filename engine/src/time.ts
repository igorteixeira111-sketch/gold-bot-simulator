export const DAY = 86400;
export const MIN = 60;

export function hm(s: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (!m) throw new Error(`hora inválida (use HH:MM): ${s}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export const minuteOfDay = (ts: number): number => Math.floor((ts % DAY) / 60);
export const dayKey = (ts: number): string => new Date(ts * 1000).toISOString().slice(0, 10);
export const dayStart = (ts: number): number => ts - (ts % DAY);
/** 0 = domingo ... 6 = sábado (UTC) */
export const weekday = (ts: number): number => new Date(ts * 1000).getUTCDay();

export function isoWeekKey(ts: number): string {
  const d = new Date(dayStart(ts) * 1000);
  const dow = (d.getUTCDay() + 6) % 7; // segunda = 0
  d.setUTCDate(d.getUTCDate() - dow + 3); // quinta da semana ISO
  const year = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week = 1 + Math.round(((d.getTime() - jan4.getTime()) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

export const monthKey = (ts: number): string => dayKey(ts).slice(0, 7);
