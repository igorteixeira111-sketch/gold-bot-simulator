// Testes com ICS SINTÉTICO de teste (formato típico; não são datas reais de divulgação).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blsEvents, classify, dtstartToUtc, fomcEvents, parseIcs, windowed, zonedToUtcSec } from './calendar-lib.mjs';

const ICS = [
  'BEGIN:VCALENDAR',
  'BEGIN:VEVENT', 'DTSTART;TZID=America/New_York:20270108T083000', 'SUMMARY:Employment Situation for December 2026', 'END:VEVENT',
  'BEGIN:VEVENT', 'DTSTART;TZID=America/New_York:20270713T083000', 'SUMMARY:Consumer Price Index ', ' for June 2027', 'END:VEVENT',
  'BEGIN:VEVENT', 'DTSTART:20270114T133000Z', 'SUMMARY:Producer Price Index for December 2026', 'END:VEVENT',
  'BEGIN:VEVENT', 'DTSTART:20270201T100000', 'SUMMARY:Job Openings and Labor Turnover Survey for December 2026', 'END:VEVENT',
  'BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20270101', 'SUMMARY:New Year\'s Day', 'END:VEVENT',
  'BEGIN:VEVENT', 'DTSTART;TZID=America/New_York:20270428T100000', 'SUMMARY:Employment Situation of Veterans for Annual 2026', 'END:VEVENT',
  'BEGIN:VEVENT', 'DTSTART;TZID=America/New_York:20270113T083000', 'SUMMARY:Real Earnings for December 2026', 'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

test('ET para UTC respeita horário de inverno (UTC-5) e de verão (UTC-4)', () => {
  assert.equal(zonedToUtcSec(2027, 1, 8, 8, 30), Date.UTC(2027, 0, 8, 13, 30) / 1000);
  assert.equal(zonedToUtcSec(2027, 7, 13, 8, 30), Date.UTC(2027, 6, 13, 12, 30) / 1000);
});

test('parse: desdobra linhas, ignora dia inteiro e converte fusos', () => {
  const ev = parseIcs(ICS);
  assert.equal(ev.length, 7);
  assert.equal(ev.find((e) => e.summary.startsWith('Consumer')).summary, 'Consumer Price Index for June 2027');
  assert.equal(dtstartToUtc(ev.find((e) => e.summary.startsWith('New Year')).dtstart), null);
  assert.equal(dtstartToUtc(ev[2].dtstart), Date.UTC(2027, 0, 14, 13, 30) / 1000); // UTC explícito
  assert.equal(dtstartToUtc(ev[3].dtstart), Date.UTC(2027, 1, 1, 15, 0) / 1000);   // flutuante = ET
});

test('classificação: só o que tem regra; "Veterans" e "Real Earnings" ficam de fora', () => {
  assert.deepEqual(classify('Employment Situation for March 2027')?.type, 'NFP');
  assert.equal(classify('Employment Situation of Veterans for Annual 2026'), null);
  assert.equal(classify('Real Earnings for December 2026'), null);
  const out = blsEvents(ICS);
  assert.deepEqual(out.map((e) => e.type).sort(), ['CPI', 'JOLTS', 'NFP', 'PPI']);
  assert.equal(out.find((e) => e.type === 'NFP').tier, 'A');
  assert.equal(out.find((e) => e.type === 'PPI').tier, 'B');
});

test('FOMC: 14:00 ET do dia do comunicado; janela e deduplicação', () => {
  const f = fomcEvents(['2027-01-27', '2027-07-28']);
  assert.equal(f[0].ts_utc, Date.UTC(2027, 0, 27, 19, 0) / 1000);
  assert.equal(f[1].ts_utc, Date.UTC(2027, 6, 28, 18, 0) / 1000);
  const dup = [...f, ...f];
  assert.equal(windowed(dup, 0, 4e9).length, 2);
  assert.equal(windowed(dup, f[0].ts_utc + 1, 4e9).length, 1);
});
