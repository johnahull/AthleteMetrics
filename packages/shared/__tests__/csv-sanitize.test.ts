import { describe, it, expect } from 'vitest';
import { prepareCsvValue, sanitizeCSVValue } from '../../api/utils/csv-utils';
import { arrayToCSV, sanitizeCSVCell } from '../../web/src/lib/csv';
import { recordingSheetToCsv } from '../../web/src/lib/recording-sheet';

describe.each([
  ['server', sanitizeCSVValue],
  ['web', sanitizeCSVCell],
])('%s CSV formula sanitizer', (_name, sanitize) => {
  it.each(['=1+1', '+1', '@x', '|x', '%x', '-2+3', '-1e1+x', '- 1', '-x', ' =1+1', '\n=1+1', '\uFF1D1+1'])('quotes %s', (value) => {
    // The server trims before it checks
    expect(sanitize(value)).toBe(`'${_name === 'server' ? value.trim() : value}`);
  });

  it.each(['-10', '-5.5', '-.5', '12', 'Jane', ''])('leaves %s alone', (value) => {
    expect(sanitize(value)).toBe(value);
  });
});

describe('CSV export writers', () => {
  const evil = 'B\n=cmd|x';
  const semicolon = '555;=cmd|x';

  it('quotes line breaks and semicolons so no unchecked cell can start', () => {
    expect(arrayToCSV([{ a: evil, b: semicolon }])).toBe(`a,b\n"${evil}","${semicolon}"`);
    expect(prepareCsvValue('B\r=x')).toBe('"B\r=x"');
  });

  it('neutralizes a multi-line cell on the recording sheet', () => {
    const csv = recordingSheetToCsv({ eventName: '=1+1\nx', eventDate: '2026-01-01', eventId: 'e', metrics: [], athletes: [] });
    expect(csv).toContain(`"'=1+1\nx"`);
  });
});
