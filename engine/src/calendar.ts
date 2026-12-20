import { minuteOfDay, weekday } from './time';

export type MarketCalendarState = 'open' | 'closed_weekend' | 'daily_break';

/**
 * Calendário APROXIMADO do ouro spot/CFD (UTC): abre domingo ~22:00, fecha sexta ~22:00,
 * pausa diária ~22:00–23:00 de segunda a quinta. Não modela feriados nem a mudança de horário de verão.
 * Serve só para rotular "mercado fechado" e classificar buracos esperados; nunca para gerar dados.
 */
export function marketCalendar(ts: number): MarketCalendarState {
  const wd = weekday(ts);
  const m = minuteOfDay(ts);
  const h22 = 22 * 60;
  if (wd === 6) return 'closed_weekend';
  if (wd === 0 && m < h22) return 'closed_weekend';
  if (wd === 5 && m >= h22) return 'closed_weekend';
  if (wd >= 1 && wd <= 4 && m >= h22 && m < h22 + 60) return 'daily_break';
  return 'open';
}

/** Verdadeiro se todo o intervalo (amostrado a cada 5 min) cai em mercado fechado. */
export function gapIsScheduledClosure(fromTs: number, toTs: number): boolean {
  for (let t = fromTs + 60; t < toTs; t += 300) if (marketCalendar(t) === 'open') return false;
  return true;
}
