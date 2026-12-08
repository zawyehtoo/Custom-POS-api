export interface CsvColumn<T> {
  header: string;
  value: (row: T) => string | number | null | undefined;
  /** Free text from users (names, labels): guarded against spreadsheet formulas. */
  text?: boolean;
}

/** A cell Excel would run as a formula (=, +, -, @) gets a leading apostrophe, so it shows as text. */
const FORMULA = /^[=+\-@\t\r]/;

function cell(value: string | number | null | undefined, text: boolean): string {
  let v = value == null ? '' : String(value);
  if (text && FORMULA.test(v)) v = `'${v}`;
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/**
 * RFC 4180 CSV, UTF-8 with a byte-order mark so Excel reads Burmese text correctly
 * (Technical Plan Part 2 §7.3). Numbers are plain (no thousands separators) so Excel can sum them.
 */
export function toCsv<T>(columns: CsvColumn<T>[], rows: T[]): string {
  const lines = [columns.map((c) => cell(c.header, false)).join(',')];
  for (const row of rows) lines.push(columns.map((c) => cell(c.value(row), !!c.text)).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export interface CsvFile {
  filename: string;
  body: string;
}
