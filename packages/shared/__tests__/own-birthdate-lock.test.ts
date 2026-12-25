import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isOwnBirthDateLocked } from '../coppa-utils';

const NO_EVIDENCE = { isMinor: null, coppaStatus: null, parentEmail: null };
const PARENT = { parentEmail: 'parent@example.com' };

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
    expect(isOwnBirthDateLocked({ ...NO_EVIDENCE, ...stored }, submitted)).toBe(locked);
  });

  // No birth date or year on file, but the account is known to be a minor's
  describe.each([
    ['isMinor', { isMinor: true }],
    ['a consent status', { coppaStatus: 'consented' }],
    ['a parent email', PARENT],
  ])('nothing on file but %s', (_label, evidence) => {
    it.each([
      ['an adult date', '1990-01-01', true],
      ['a minor date', '2012-01-01', false],
      ['18 today', '2008-06-15', true],
      ['still 17', '2008-06-16', false],
      ['junk', 'junk', true],
      ['a blank', ' ', true],
      ['year 90', '0090-01-01', true],
      ['before 1900', '1899-01-01', true],
      ['another format', '1/1/1990', true],
      ['not a calendar date', '2012-02-30', true],
      ['a future date', '2027-01-01', true],
      ['an empty string', '', false],
      ['null', null, false],
    ])('%s', (_case, submitted, locked) => {
      expect(isOwnBirthDateLocked({ ...NO_EVIDENCE, birthDate: null, birthYear: null, ...evidence }, submitted)).toBe(locked);
    });
  });

  it.each([
    ['a new invitee: every field null', {}],
    ['the column defaults', { isMinor: false, coppaStatus: 'not_applicable' }],
    ['empty strings', { coppaStatus: '', parentEmail: ' ' }],
  ])('is no evidence: %s', (_label, evidence) => {
    expect(isOwnBirthDateLocked({ ...NO_EVIDENCE, ...evidence }, '1990-01-01')).toBe(false);
  });

  it('lets an adult birth date or year on file override stale evidence', () => {
    const stale = { ...NO_EVIDENCE, isMinor: true, ...PARENT };
    expect(isOwnBirthDateLocked({ ...stale, birthDate: '1990-01-01' }, '1991-01-01')).toBe(false);
    expect(isOwnBirthDateLocked({ ...stale, birthYear: 1990 }, '1990-05-05')).toBe(false);
  });
});
