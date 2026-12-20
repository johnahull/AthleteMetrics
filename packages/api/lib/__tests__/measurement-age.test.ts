import { describe, it, expect } from 'vitest';
import { measurementAge } from '../measurement-age';

describe('measurementAge', () => {
  it.each([
    ['2010-03-09', 16],
    ['2010-03-10', 16],
    ['2010-03-11', 15],
  ])('born %s, measured 2026-03-10: %i', (birth, expected) => {
    expect(measurementAge(birth, '2026-03-10')).toBe(expected);
  });

  it('accepts a datetime measurement date', () => {
    expect(measurementAge('2010-03-10', '2026-03-10T00:00:00.000Z')).toBe(16);
  });

  it('accepts the other date formats the API lets through', () => {
    expect(measurementAge('2010-03-10', '03/10/2026')).toBe(16);
  });

  it.each([null, undefined, ''])('is 0 without a birth date (%s)', (birth) => {
    expect(measurementAge(birth, '2026-03-10')).toBe(0);
  });
});
