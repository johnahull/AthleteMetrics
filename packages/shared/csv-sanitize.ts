/**
 * A spreadsheet runs a cell that starts with one of these characters as a formula. Prefix such a cell with a quote
 * so it stays text. A plain negative number is left alone; anything else starting with "-" is not a number.
 */
export function neutralizeCsvFormula(value: string): string {
  if (/^-(\d+(\.\d*)?|\.\d+)$/.test(value)) return value;
  // Leading blanks do not hide a formula; the full-width characters are formula starters in some locales
  return /^\s*[=+\-@|%\uFF1D\uFF0B\uFF0D\uFF20]|^[\t\r\n]/.test(value) ? `'${value}` : value;
}

/**
 * One cell of a CSV we hand to a spreadsheet: neutralized, then quoted. A line break or ";" left unquoted would
 * start a new cell that was never checked.
 */
export function csvCell(value: string): string {
  const safe = neutralizeCsvFormula(value);
  return /[",;\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
