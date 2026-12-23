// Calendário econômico automático (fontes oficiais): BLS (arquivo .ics) e FOMC (datas publicadas pelo Fed).
// Sem dependências. Horários oficiais são em horário do leste dos EUA (ET) e são convertidos para UTC.

/** Desdobra linhas do iCalendar e devolve os VEVENT como { summary, dtstart: { value, tzid, dateOnly } }. */
export function parseIcs(text) {
  const lines = String(text).replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const events = [];
  let cur = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') cur = {};
    else if (line === 'END:VEVENT') { if (cur?.summary && cur.dtstart) events.push(cur); cur = null; }
    else if (cur) {
      const i = line.indexOf(':');
      if (i < 0) continue;
      const head = line.slice(0, i), val = line.slice(i + 1);
      const name = head.split(';')[0].toUpperCase();
      if (name === 'SUMMARY') cur.summary = val.replace(/\\,/g, ',').replace(/\\;/g, ';').trim();
      else if (name === 'DTSTART') {
        const tzid = /TZID=([^;:]+)/i.exec(head)?.[1] ?? null;
        cur.dtstart = { value: val.trim(), tzid, dateOnly: /VALUE=DATE(?!-)/i.test(head) || /^\d{8}$/.test(val.trim()) };
      }
    }
  }
  return events;
}

function tzOffsetMs(utcMs, tz) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(utcMs));
  const g = (t) => Number(parts.find((p) => p.type === t).value);
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - Math.floor(utcMs / 1000) * 1000;
}

/** Hora local de um fuso para epoch UTC em segundos. */
export function zonedToUtcSec(y, mo, d, h, mi, tz = 'America/New_York') {
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let guess = wall;
  for (let i = 0; i < 3; i++) guess = wall - tzOffsetMs(guess, tz);
  return Math.floor(guess / 1000);
}

/** DTSTART -> epoch UTC (s). Sem fuso (flutuante) = ET, como o BLS informa. Eventos de dia inteiro são ignorados. */
export function dtstartToUtc(dt) {
  if (dt.dateOnly) return null;
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(dt.value);
  if (!m) return null;
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4], m[5]].map(Number);
  if (m[7]) return Math.floor(Date.UTC(y, mo - 1, d, h, mi) / 1000);
  return zonedToUtcSec(y, mo, d, h, mi, dt.tzid || 'America/New_York');
}

const RULES = [
  { re: /^Employment Situation(?!\s+of\b)/i, type: 'NFP', tier: 'A', title: 'Payroll (Employment Situation)' },
  { re: /^Consumer Price Index/i, type: 'CPI', tier: 'A', title: 'CPI (inflação ao consumidor)' },
  { re: /^Producer Price Index/i, type: 'PPI', tier: 'B', title: 'PPI (inflação ao produtor)' },
  { re: /^Employment Cost Index/i, type: 'ECI', tier: 'C', title: 'Custo do emprego (ECI)' },
  { re: /^Job Openings and Labor Turnover/i, type: 'JOLTS', tier: 'C', title: 'JOLTS (vagas de emprego)' },
];
const WEIGHT = { A: 1.0, B: 0.5, C: 0.2, D: 0.2 };

export function classify(summary) {
  for (const r of RULES) if (r.re.test(summary)) return { type: r.type, tier: r.tier, title: r.title, weight: WEIGHT[r.tier] };
  return null;
}

/** BLS .ics -> eventos do app. Só o que tem regra (nada é inventado). */
export function blsEvents(icsText) {
  const out = [];
  for (const e of parseIcs(icsText)) {
    const c = classify(e.summary);
    const ts = dtstartToUtc(e.dtstart);
    if (c && ts) out.push({ type: c.type, title: c.title, ts_utc: ts, tier: c.tier });
  }
  return out;
}

/** Datas do FOMC (dia do comunicado, 14:00 ET). `dates` = ["2027-01-27", ...] vindas do calendário do Fed. */
export function fomcEvents(dates) {
  return dates.map((s) => {
    const [y, m, d] = s.split('-').map(Number);
    return { type: 'FOMC', title: 'Decisão do FOMC', ts_utc: zonedToUtcSec(y, m, d, 14, 0), tier: 'A' };
  });
}

/** Filtra a janela [from, to] (epoch s), remove duplicatas e ordena. */
export function windowed(events, from, to) {
  const seen = new Set();
  return events
    .filter((e) => e.ts_utc >= from && e.ts_utc <= to)
    .filter((e) => { const k = `${e.type}@${e.ts_utc}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.ts_utc - b.ts_utc);
}
