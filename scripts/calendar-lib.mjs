// Calendário econômico automático (fontes oficiais):
// BLS (arquivo .ics) e FOMC (datas publicadas pelo Fed).
//
// Sem dependências externas.
// Horários oficiais em Eastern Time (ET), convertidos para UTC.

// ============================================================
// NORMALIZAÇÃO DOS FUSOS HORÁRIOS
// ============================================================

/**
 * Converte identificadores antigos de fuso horário
 * para identificadores IANA compatíveis com Node.js.
 *
 * America/New_York considera automaticamente:
 * - Horário padrão: UTC-5
 * - Horário de verão: UTC-4
 */
function normalizeTimeZone(tz) {
  const aliases = {
    'US-Eastern': 'America/New_York',
    'US/Eastern': 'America/New_York',
    'EST5EDT': 'America/New_York'
  };

  const value = String(tz ?? 'America/New_York').trim();

  return aliases[value] ?? value;
}

// ============================================================
// LEITURA DO CALENDÁRIO ICALENDAR
// ============================================================

/**
 * Desdobra linhas do iCalendar.
 *
 * Retorna eventos no formato:
 *
 * {
 *   summary,
 *   dtstart: {
 *     value,
 *     tzid,
 *     dateOnly
 *   }
 * }
 */
export function parseIcs(text) {
  const lines = String(text)
    .replace(/\r\n/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n');

  const events = [];
  let cur = null;

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      cur = {};
    } else if (line === 'END:VEVENT') {
      if (cur?.summary && cur.dtstart) {
        events.push(cur);
      }

      cur = null;
    } else if (cur) {
      const i = line.indexOf(':');

      if (i < 0) continue;

      const head = line.slice(0, i);
      const val = line.slice(i + 1);

      const name = head.split(';')[0].toUpperCase();

      if (name === 'SUMMARY') {
        cur.summary = val
          .replace(/\\,/g, ',')
          .replace(/\\;/g, ';')
          .trim();
      } else if (name === 'DTSTART') {
        const rawTzid =
          /TZID=([^;:]+)/i.exec(head)?.[1] ?? null;

        const tzid = rawTzid
          ? normalizeTimeZone(rawTzid)
          : null;

        cur.dtstart = {
          value: val.trim(),
          tzid,
          dateOnly:
            /VALUE=DATE(?!-)/i.test(head) ||
            /^\d{8}$/.test(val.trim())
        };
      }
    }
  }

  return events;
}

// ============================================================
// CÁLCULO DO DESLOCAMENTO UTC
// ============================================================

function tzOffsetMs(utcMs, tz) {
  const normalizedTz = normalizeTimeZone(tz);

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: normalizedTz,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric'
  }).formatToParts(new Date(utcMs));

  const g = (type) => {
    const part = parts.find((p) => p.type === type);

    if (!part) {
      throw new Error(
        `Componente de data ausente: ${type}`
      );
    }

    return Number(part.value);
  };

  return Date.UTC(
    g('year'),
    g('month') - 1,
    g('day'),
    g('hour'),
    g('minute'),
    g('second')
  ) - Math.floor(utcMs / 1000) * 1000;
}

// ============================================================
// CONVERSÃO DE HORÁRIO LOCAL PARA UTC
// ============================================================

/**
 * Converte hora local de um fuso para epoch UTC.
 *
 * Retorna o timestamp em segundos.
 */
export function zonedToUtcSec(
  y,
  mo,
  d,
  h,
  mi,
  tz = 'America/New_York'
) {
  const normalizedTz = normalizeTimeZone(tz);

  const wall = Date.UTC(
    y,
    mo - 1,
    d,
    h,
    mi
  );

  let guess = wall;

  for (let i = 0; i < 3; i++) {
    guess = wall - tzOffsetMs(
      guess,
      normalizedTz
    );
  }

  return Math.floor(guess / 1000);
}

// ============================================================
// CONVERSÃO DTSTART PARA UTC
// ============================================================

/**
 * Converte DTSTART para epoch UTC.
 *
 * Regras:
 * - Eventos de dia inteiro são ignorados.
 * - Datas terminadas em Z já estão em UTC.
 * - Horários sem fuso são interpretados como ET.
 * - US-Eastern é convertido para America/New_York.
 */
export function dtstartToUtc(dt) {
  if (!dt || dt.dateOnly) {
    return null;
  }

  const m =
    /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/
      .exec(dt.value);

  if (!m) {
    return null;
  }

  const [y, mo, d, h, mi] = [
    m[1],
    m[2],
    m[3],
    m[4],
    m[5]
  ].map(Number);

  if (m[7]) {
    return Math.floor(
      Date.UTC(y, mo - 1, d, h, mi) / 1000
    );
  }

  return zonedToUtcSec(
    y,
    mo,
    d,
    h,
    mi,
    normalizeTimeZone(dt.tzid)
  );
}

// ============================================================
// CLASSIFICAÇÃO DAS NOTÍCIAS
// ============================================================

const RULES = [
  {
    re: /^Employment Situation(?!\s+of\b)/i,
    type: 'NFP',
    tier: 'A',
    title: 'Payroll (Employment Situation)'
  },
  {
    re: /^Consumer Price Index/i,
    type: 'CPI',
    tier: 'A',
    title: 'CPI (inflação ao consumidor)'
  },
  {
    re: /^Producer Price Index/i,
    type: 'PPI',
    tier: 'B',
    title: 'PPI (inflação ao produtor)'
  },
  {
    re: /^Employment Cost Index/i,
    type: 'ECI',
    tier: 'C',
    title: 'Custo do emprego (ECI)'
  },
  {
    re: /^Job Openings and Labor Turnover/i,
    type: 'JOLTS',
    tier: 'C',
    title: 'JOLTS (vagas de emprego)'
  }
];

const WEIGHT = {
  A: 1.0,
  B: 0.5,
  C: 0.2,
  D: 0.2
};

/**
 * Classifica notícias econômicas.
 *
 * Somente eventos reconhecidos são utilizados.
 */
export function classify(summary) {
  for (const rule of RULES) {
    if (rule.re.test(summary)) {
      return {
        type: rule.type,
        tier: rule.tier,
        title: rule.title,
        weight: WEIGHT[rule.tier]
      };
    }
  }

  return null;
}

// ============================================================
// EVENTOS DO BLS
// ============================================================

/**
 * Converte o calendário BLS em eventos do aplicativo.
 *
 * Não inventa eventos ou datas.
 */
export function blsEvents(icsText) {
  const out = [];

  for (const event of parseIcs(icsText)) {
    const classification = classify(
      event.summary
    );

    const ts = dtstartToUtc(
      event.dtstart
    );

    if (classification && ts !== null) {
      out.push({
        type: classification.type,
        title: classification.title,
        ts_utc: ts,
        tier: classification.tier
      });
    }
  }

  return out;
}

// ============================================================
// EVENTOS DO FOMC
// ============================================================

/**
 * Datas oficiais do FOMC.
 *
 * O comunicado é considerado às 14:00 ET.
 *
 * Exemplo de entrada:
 * ["2027-01-27"]
 */
export function fomcEvents(dates) {
  return dates.map((date) => {
    const [y, m, d] = date
      .split('-')
      .map(Number);

    return {
      type: 'FOMC',
      title: 'Decisão do FOMC',
      ts_utc: zonedToUtcSec(
        y,
        m,
        d,
        14,
        0,
        'America/New_York'
      ),
      tier: 'A'
    };
  });
}

// ============================================================
// FILTRO, DEDUPLICAÇÃO E ORDENAÇÃO
// ============================================================

/**
 * Filtra eventos dentro da janela [from, to].
 *
 * Remove duplicatas e ordena cronologicamente.
 */
export function windowed(events, from, to) {
  const seen = new Set();

  return events
    .filter(
      (event) =>
        event.ts_utc >= from &&
        event.ts_utc <= to
    )
    .filter((event) => {
      const key =
        `${event.type}@${event.ts_utc}`;

      if (seen.has(key)) {
        return false;
      }

      seen.add(key);

      return true;
    })
    .sort(
      (a, b) =>
        a.ts_utc - b.ts_utc
    );
}