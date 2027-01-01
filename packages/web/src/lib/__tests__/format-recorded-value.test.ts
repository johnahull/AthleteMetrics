import { describe, it, expect } from 'vitest';
import { formatRecordedValue } from '../metrics';

describe('formatRecordedValue', () => {
  it('drops stored trailing zeros down to the minimum for the unit', () => {
    expect(formatRecordedValue('1.100', 's')).toBe('1.10 s');
    expect(formatRecordedValue('0.183', 's')).toBe('0.183 s');
    expect(formatRecordedValue('28.000', 'in')).toBe('28.0 in');
    expect(formatRecordedValue('31.125', 'in')).toBe('31.125 in');
    expect(formatRecordedValue('2.000', '')).toBe('2.00');
    expect(formatRecordedValue('225.000', 'lbs')).toBe('225 lbs');
  });

  it('leaves a non-numeric value as it is', () => {
    expect(formatRecordedValue('', 's')).toBe('');
  });
});
