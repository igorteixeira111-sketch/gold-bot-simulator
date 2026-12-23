// Importa automaticamente o calendário oficial (BLS + FOMC) para o app.
// Uso: API_URL=... ANALYST_TOKEN=... node scripts/sync-calendar.mjs [--dry]
import { readFileSync } from 'node:fs';
import { blsEvents, fomcEvents, windowed } from './calendar-lib.mjs';

const dry = process.argv.includes('--dry');
const API_URL = (process.env.API_URL ?? '').replace(/\/$/, '');
const TOKEN = process.env.ANALYST_TOKEN ?? '';
const BLS_ICS = 'https://www.bls.gov/schedule/news_release/bls.ics';
if (!dry && (!API_URL || !TOKEN)) { console.error('Faltam API_URL ou ANALYST_TOKEN.'); process.exit(1); }

async function main() {
  const res = await fetch(BLS_ICS, { headers: { 'User-Agent': 'gold-bot-simulator calendar sync (simulacao, sem fins comerciais)', Accept: 'text/calendar,*/*' } });
  if (!res.ok) throw new Error(`BLS HTTP ${res.status}`);
  const bls = blsEvents(await res.text());
  const fomc = fomcEvents(JSON.parse(readFileSync(new URL('./fomc-dates.json', import.meta.url), 'utf8')).dates);
  const now = Math.floor(Date.now() / 1000);
  const events = windowed([
    ...bls.map((e) => ({ ...e, source: 'BLS' })),
    ...fomc.map((e) => ({ ...e, source: 'FOMC' })),
  ], now - 86400, now + 120 * 86400);
  console.log(`Eventos na janela (-1 a +120 dias): ${events.length} (BLS ${bls.length} no arquivo, FOMC ${fomc.length} no arquivo).`);
  if (dry) { for (const e of events) console.log(new Date(e.ts_utc * 1000).toISOString(), e.tier, e.type); return; }
  if (events.length === 0) { console.log('Nada a importar.'); return; }
  for (let i = 0; i < events.length; i += 50) {
    const r = await fetch(`${API_URL}/api/admin/events`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ events: events.slice(i, i + 50) }) });
    if (!r.ok) throw new Error(`importação HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
  console.log('Calendário importado.');
}
main().catch((e) => { console.error('Falha:', e.message); process.exit(1); });
