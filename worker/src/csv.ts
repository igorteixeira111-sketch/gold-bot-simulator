export type CsvLocale = 'en' | 'pt-BR';

/** CSV para Excel: UTF-8 com BOM, CRLF. pt-BR usa ';' e vírgula decimal; en usa ',' e ponto. Evita injeção de fórmulas. */
export function toCsv(rows: Record<string, unknown>[], columns: string[], locale: CsvLocale = 'en'): string {
  const sep = locale === 'pt-BR' ? ';' : ',';
  const cell = (v: unknown): string => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? (locale === 'pt-BR' ? String(v).replace('.', ',') : String(v)) : '';
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[";,\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.join(sep), ...rows.map((r) => columns.map((c) => cell(r[c])).join(sep))];
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
