import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isOwnBirthDateLocked } from '../coppa-utils';

describe('isOwnBirthDateLocked', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 5, 15, 12)); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    ['minor, changed', { birthDate: '2012-01-01' }, '1990-01-01', true],
    ['minor, cleared', { birthDate: '2012-01-01' }, null, true],
    ['minor, unchanged', { birthDate: '2012-01-01' }, '2012-01-01', false],
    ['18 tomorrow', { birthDate: '2008-06-16' }, '1990-01-01', true],
    ['18 today', { birthDate: '2008-06-15' }, '1990-01-01', false],
    ['unusable stored date', { birthDate: '2999-01-01' }, '1990-01-01', true],
    ['nothing on file', { birthDate: null, birthYear: null }, '1990-01-01', false],
    ['minor year only, other year', { birthDate: null, birthYear: 2012 }, '1990-01-01', true],
    ['minor year only, same year', { birthDate: null, birthYear: 2012 }, '2012-03-04', false],
    ['minor year only, still no date', { birthDate: null, birthYear: 2012 }, null, false],
    ['year only, may still be 17', { birthDate: null, birthYear: 2008 }, '1990-01-01', true],
    ['adult year only', { birthDate: null, birthYear: 2007 }, '1990-01-01', false],
  ])('%s', (_label, stored, submitted, locked) => {
    expect(isOwnBirthDateLocked(stored, submitted)).toBe(locked);
  });
});
