import { describe, it, expect, afterEach, vi } from 'vitest';
import { ageAtDate, currentAge } from '../age';
import { calculateAge, wasUnder13At } from '../coppa-utils';
import { isAgeOn } from '../session-athletes';

afterEach(() => vi.useRealTimers());

describe('ageAtDate', () => {
  it('counts completed years, a leap-day birthday turning on 1 March', () => {
    expect(ageAtDate('2012-06-15', '2025-06-14')).toBe(12);
    expect(ageAtDate('2012-06-15', '2025-06-15')).toBe(13);
    expect(ageAtDate('2012-02-29', '2025-02-28')).toBe(12);
    expect(ageAtDate('2012-02-29', '2025-03-01')).toBe(13);
  });

  it('is NaN for anything but a real YYYY-MM-DD date', () => {
    for (const bad of ['', '2012', '2012-02-30', '2012-06-15T00:00:00Z']) {
      expect(ageAtDate(bad, '2025-01-01')).toBeNaN();
    }
  });

  it('agrees with isAgeOn around a leap day', () => {
    for (const on of ['2025-02-28', '2025-03-01', '2028-02-28', '2028-02-29']) {
      for (const age of [13, 16]) expect(ageAtDate('2012-02-29', on) >= age).toBe(isAgeOn('2012-02-29', age, on));
    }
  });
});

describe('currentAge', () => {
  const at = (y: number, m: number, d: number) => vi.useFakeTimers({ now: new Date(y, m - 1, d, 0, 30) });

  it('changes on the birthday in local time, not the day before', () => {
    at(2026, 6, 14);
    expect(currentAge('2012-06-15')).toBe(13);
    at(2026, 6, 15);
    expect(currentAge('2012-06-15')).toBe(14);
    expect(calculateAge('2012-06-15')).toBe(14);
    expect(wasUnder13At('2012-06-15', new Date(2025, 5, 14))).toBe(true);
  });

  it('prefers the birth date over the birth year, and falls back to the year', () => {
    at(2026, 1, 1);
    expect(currentAge('2012-06-15', 2012)).toBe(13);
    expect(currentAge(null, 2012)).toBe(14);
    expect(currentAge('not-a-date', 2012)).toBe(14);
  });

  it('is null when unknown or in the future', () => {
    at(2026, 1, 1);
    expect(currentAge(null)).toBeNull();
    expect(currentAge(undefined, null)).toBeNull();
    expect(currentAge('2030-01-01')).toBeNull();
  });
});
